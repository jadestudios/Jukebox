import { Readable } from 'node:stream';
import { setTimeout as sleep } from 'node:timers/promises';
import { firstSuccess, open, type FallbackOptions, type FallbackResult, type Strategy } from '@jadestudios/fetchquest';
import { openLive } from './hls.js';
import { PLAYER_CLIENTS, type PlayerClientName } from './innertube.js';
import { assertVideoId } from './links.js';
import { fetchPlayer } from './video.js';
import { findYtDlp, locateLiveWithYtDlp, streamWithYtDlp } from './ytdlp.js';

export type StreamBackend = PlayerClientName | 'yt-dlp';
export const STREAM_BACKENDS: readonly StreamBackend[] = [...(Object.keys(PLAYER_CLIENTS) as PlayerClientName[]), 'yt-dlp'];

export interface AudioStream {
	/** `webm/opus` is 48kHz stereo Opus, which Discord can play without FFmpeg. */
	format: 'unknown' | 'webm/opus';
	source: Readable;
}

export interface StreamOptions extends FallbackOptions {
	/** Which backends to use, in order. Defaults to all of them. */
	backends?: readonly StreamBackend[];
	/** Whether the video is live, if that is known. It is found out otherwise, which may take longer. */
	isLive?: boolean;
	quality?: 'high' | 'low';
}

interface AudioFormat {
	audioChannels?: number;
	audioSampleRate?: string;
	bitrate: number;
	contentLength?: string;
	itag: number;
	mimeType: string;
	url?: string;
}

const MEDIA_HOSTS = ['.googlevideo.com'];
const CHUNK_SIZE = 1024 * 1024;
const MAX_FAILURES = 4;

class MediaError extends Error {
	public constructor(public readonly status: number) {
		super(`The audio server responded with status ${status}`);
	}
}

/** Thrown for a live video that a client cannot open. yt-dlp has to treat those differently. */
class LiveError extends Error {}

const isDiscordReady = (format: AudioFormat) =>
	format.mimeType === 'audio/webm; codecs="opus"' && format.audioSampleRate === '48000' && format.audioChannels === 2;

/** Picks a format, preferring ones that need no transcoding over a slightly different bitrate. */
export function chooseFormat(formats: readonly AudioFormat[], quality: 'high' | 'low'): AudioFormat | undefined {
	const direction = quality === 'high' ? -1 : 1;
	return formats
		.filter(({ mimeType, url, contentLength }) => mimeType.startsWith('audio/') && url && Number(contentLength) > 0)
		.sort((a, b) => Number(isDiscordReady(b)) - Number(isDiscordReady(a)) || direction * (a.bitrate - b.bitrate))[0];
}

async function fetchRange(url: string, start: number, end: number, client: PlayerClientName, signal: AbortSignal) {
	const deadline = AbortSignal.any([signal, AbortSignal.timeout(20_000)]);
	const headers = { range: `bytes=${start}-${end}`, 'user-agent': PLAYER_CLIENTS[client].userAgent };
	const response = await open(url, { allowedHosts: MEDIA_HOSTS, headers }, deadline);
	if (response.status !== 206) {
		await response.body?.cancel();
		throw new MediaError(response.status);
	}

	const data = Buffer.from(await response.arrayBuffer());
	if (data.length !== end - start + 1) throw new Error('The audio server sent an incomplete response');
	return data;
}

/**
 * Downloads a file in ranges. A failed range is retried, and an expired address is replaced, without
 * interrupting whoever is reading.
 */
async function* download(
	first: { size: number; url: string },
	client: PlayerClientName,
	renew: (signal: AbortSignal) => Promise<string>,
	signal: AbortSignal,
): AsyncGenerator<Buffer> {
	let { url } = first;
	let failures = 0;
	for (let position = 0; position < first.size; ) {
		const end = Math.min(position + CHUNK_SIZE, first.size) - 1;
		try {
			const data = await fetchRange(url, position, end, client, signal);
			failures = 0;
			position = end + 1;
			yield data;
		} catch (error) {
			if (signal.aborted || ++failures > MAX_FAILURES) throw error;
			await sleep(250 * 2 ** failures, undefined, { signal });
			// A failed renewal counts as another failure on the next attempt
			if (error instanceof MediaError) url = await renew(signal).catch(() => url);
		}
	}
}

async function fromClient(id: string, client: PlayerClientName, quality: 'high' | 'low', signal?: AbortSignal): Promise<AudioStream> {
	const { streamingData, videoDetails } = await fetchPlayer(id, client, signal);
	if (videoDetails.isLive) {
		const locate = (details: typeof streamingData) => {
			const manifest: unknown = details?.hlsManifestUrl;
			if (typeof manifest !== 'string') throw new LiveError('The live stream has no HLS manifest');
			return manifest;
		};
		let known: string | undefined = locate(streamingData);
		const source = await openLive(
			async (liveSignal) => {
				const manifest = known ?? locate((await fetchPlayer(id, client, liveSignal)).streamingData);
				known = undefined;
				return manifest;
			},
			quality,
			signal,
		);
		return { source, format: 'unknown' };
	}

	const format = chooseFormat(streamingData?.adaptiveFormats ?? [], quality);
	if (!format) throw new Error('No audio formats are available');
	const size = Number(format.contentLength);
	// YouTube may serve the first part of a file and then refuse the rest, so test the end of it
	const probe = AbortSignal.timeout(10_000);
	await fetchRange(format.url!, size - 1, size - 1, client, signal ? AbortSignal.any([signal, probe]) : probe);

	const controller = new AbortController();
	const renew = async (renewSignal: AbortSignal) => {
		const fresh = await fetchPlayer(id, client, renewSignal);
		const match = (fresh.streamingData?.adaptiveFormats as AudioFormat[] | undefined)?.find(
			({ itag, contentLength, url }) => itag === format.itag && Number(contentLength) === size && url,
		);
		if (!match) throw new Error('The audio format is no longer available');
		return match.url!;
	};
	const source = Readable.from(download({ url: format.url!, size }, client, renew, controller.signal), {
		objectMode: false,
		highWaterMark: CHUNK_SIZE,
	});
	// Destroying the stream waits for the generator, which waits for its request, so cancel that first
	const destroy = source._destroy;
	source._destroy = (error, done) => {
		controller.abort();
		destroy.call(source, error, done);
	};
	return { source, format: isDiscordReady(format) ? 'webm/opus' : 'unknown' };
}

const FAILURES_TO_DEMOTE = 3;
const DEMOTION_TIME = 10 * 60_000;
const health = new Map<StreamBackend, { failures: number; until: number }>();

function recordResult(name: StreamBackend, succeeded: boolean) {
	const failures = succeeded ? 0 : (health.get(name)?.failures ?? 0) + 1;
	health.set(name, { failures, until: failures >= FAILURES_TO_DEMOTE ? Date.now() + DEMOTION_TIME : 0 });
}

/** Moves backends that keep failing to the end, so they stop delaying every song but are never given up on. */
function byHealth(backends: readonly StreamBackend[]): StreamBackend[] {
	const isDemoted = (name: StreamBackend) => (health.get(name)?.until ?? 0) > Date.now();
	return [...backends.filter((name) => !isDemoted(name)), ...backends.filter(isDemoted)];
}

/** Forgets which backends have been failing. */
export function resetBackendHealth(): void {
	health.clear();
}

/**
 * Opens the audio of a video. A backend is only accepted once the whole file is known to be available.
 */
export async function getAudioStream(id: string, options: StreamOptions = {}): Promise<FallbackResult<AudioStream>> {
	assertVideoId(id);
	const { backends = STREAM_BACKENDS, quality = 'high', isLive = false, ...fallback } = options;
	let live = isLive;
	const fromYtDlp = async (signal?: AbortSignal) => {
		try {
			if (!live) return await streamWithYtDlp(id, quality, signal);
		} catch (error) {
			// yt-dlp hands live streams to FFmpeg, so if that is what failed, this one is live after all
			if (signal?.aborted || !/ffmpeg/i.test((error as Error).message)) throw error;
			live = true;
		}

		return openLive((liveSignal) => locateLiveWithYtDlp(id, liveSignal), quality, signal);
	};
	const strategies: Strategy<AudioStream>[] = byHealth(backends)
		.filter((name) => name !== 'yt-dlp' || findYtDlp())
		.map((name) => ({
			name,
			async run(signal) {
				try {
					const stream: AudioStream =
						name === 'yt-dlp'
							? { source: await fromYtDlp(signal), format: 'unknown' }
							: await fromClient(id, name, quality, signal);
					recordResult(name, true);
					return stream;
				} catch (error) {
					if (error instanceof LiveError) live = true;
					else if (!signal?.aborted) recordResult(name, false);
					throw error;
				}
			},
		}));
	return firstSuccess(strategies, fallback);
}
