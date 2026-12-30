import { Readable } from 'node:stream';
import { setTimeout as sleep } from 'node:timers/promises';
import { BlockedRequestError, open } from '@jadestudios/fetchquest';

const HOSTS = ['.googlevideo.com', '.youtube.com'];
const ATTEMPTS = 3;
/** How far behind the live edge to start. Fewer segments mean less delay, but more risk of stuttering. */
const START_SEGMENTS = 3;
const MAX_SEGMENT = 32 * 1024 * 1024;

async function fetchBytes(url: string, signal: AbortSignal): Promise<Buffer> {
	for (let attempt = 1; ; attempt++) {
		try {
			const response = await open(url, { allowedHosts: HOSTS }, AbortSignal.any([signal, AbortSignal.timeout(10_000)]));
			if (!response.ok || Number(response.headers.get('content-length')) > MAX_SEGMENT) {
				await response.body?.cancel();
				throw new Error(`The live stream server responded with status ${response.status}`);
			}

			return Buffer.from(await response.arrayBuffer());
		} catch (error) {
			if (signal.aborted || attempt >= ATTEMPTS || error instanceof BlockedRequestError) throw error;
			await sleep(300 * attempt, undefined, { signal });
		}
	}
}

/** Picks the audio from a master playlist, or returns `null` if it is a playlist of segments already. */
export function chooseRendition(playlist: string, base: string, quality: 'high' | 'low'): string | null {
	const pick = (urls: string[]) => urls.at(quality === 'high' ? -1 : 0);
	const audio = [...playlist.matchAll(/^#EXT-X-MEDIA:.*$/gm)]
		.filter(([line]) => line.includes('TYPE=AUDIO'))
		.flatMap(([line]) => /URI="([^"]+)"/.exec(line)?.[1] ?? []);
	// Without a rendition for audio alone, take the one with the smallest video
	const [smallest] = [...playlist.matchAll(/^#EXT-X-STREAM-INF:.*?BANDWIDTH=(\d+).*\r?\n(?!#)(.+)$/gm)].sort((a, b) => Number(a[1]) - Number(b[1]));
	const chosen = pick(audio) ?? smallest?.[2]?.trim();
	return chosen ? new URL(chosen, base).href : null;
}

interface Segments {
	ended: boolean;
	first: number;
	interval: number;
	urls: string[];
}

function parseSegments(playlist: string, base: string): Segments {
	if (!playlist.startsWith('#EXTM3U')) throw new Error('The live stream has no valid playlist');
	const number = (tag: string) => Number(new RegExp(`^#${tag}:(\\d+)`, 'm').exec(playlist)?.[1] ?? 0);
	return {
		ended: /^#EXT-X-ENDLIST/m.test(playlist),
		first: number('EXT-X-MEDIA-SEQUENCE'),
		interval: Math.min(Math.max(number('EXT-X-TARGETDURATION'), 1), 10) * 500,
		urls: playlist
			.split(/\r?\n/)
			.filter((line) => line && !line.startsWith('#'))
			.map((line) => new URL(line, base).href),
	};
}

/**
 * Follows a live stream, yielding its segments as they appear.
 *
 * @param locate - Gets the address of the playlist. Called again when the address stops working.
 */
async function* follow(first: string, locate: (signal: AbortSignal) => Promise<string>, quality: 'high' | 'low', signal: AbortSignal) {
	let master: string | undefined = first;
	let playlistUrl = '';
	let next = -1;
	let failures = 0;
	for (;;) {
		let segments: Segments;
		try {
			master ??= await locate(signal);
			if (!playlistUrl) {
				playlistUrl = chooseRendition((await fetchBytes(master, signal)).toString('utf8'), master, quality) ?? master;
			}

			segments = parseSegments((await fetchBytes(playlistUrl, signal)).toString('utf8'), playlistUrl);
			failures = 0;
		} catch (error) {
			if (signal.aborted || ++failures > 1 || error instanceof BlockedRequestError) throw error;
			master = undefined;
			playlistUrl = '';
			continue;
		}

		const end = segments.first + segments.urls.length;
		// Start near the live edge. After falling too far behind, or if the numbering restarted, skip ahead.
		if (next < segments.first || next > end) next = Math.max(segments.first, end - START_SEGMENTS);
		const isNew = next < end;
		for (; next < end; next++) yield await fetchBytes(segments.urls[next - segments.first]!, signal);
		if (segments.ended) return;
		if (!isNew) await sleep(segments.interval, undefined, { signal });
	}
}

/** Opens a live stream. Resolves once the first segment has arrived. */
export async function openLive(locate: (signal: AbortSignal) => Promise<string>, quality: 'high' | 'low', signal?: AbortSignal): Promise<Readable> {
	const controller = new AbortController();
	const cancel = () => controller.abort(signal!.reason);
	signal?.throwIfAborted();
	signal?.addEventListener('abort', cancel);
	try {
		const segments = follow(await locate(controller.signal), locate, quality, controller.signal);
		const first = await segments.next();
		if (first.done) throw new Error('The live stream has ended');
		const source = Readable.from(
			(async function* () {
				yield first.value;
				yield* segments;
			})(),
			{ objectMode: false, highWaterMark: 256 * 1024 },
		);
		// Destroying the stream waits for the generator, which waits for its request, so cancel that first
		const destroy = source._destroy;
		source._destroy = (error, done) => {
			controller.abort();
			destroy.call(source, error, done);
		};
		return source;
	} catch (error) {
		controller.abort();
		throw error;
	} finally {
		// From here on, the stream is stopped by destroying it
		signal?.removeEventListener('abort', cancel);
	}
}
