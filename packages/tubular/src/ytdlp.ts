import { spawn } from 'node:child_process';
import { accessSync, constants, statSync } from 'node:fs';
import { delimiter, isAbsolute, join } from 'node:path';
import { PassThrough, type Readable } from 'node:stream';
import { assertVideoId, watchUrl } from './links.js';
import type { Video } from './types.js';

/**
 * Optional fallback through an installed yt-dlp. It is never downloaded, only used when it is already there.
 */

const MAX_OUTPUT = 32 * 1024 * 1024;
const BASE_ARGS = ['--ignore-config', '--no-warnings', '--no-progress', '--no-playlist'];

let cached: string | null | undefined;
let chosen: string | undefined;

/** Uses the yt-dlp at this path from now on, unless `YTDLP_PATH` is set. `undefined` undoes that. */
export function setYtDlpPath(path: string | undefined): void {
	chosen = path;
	cached = undefined;
}

/** Finds yt-dlp through `YTDLP_PATH`, the path that was set, or the absolute entries of PATH. */
export function findYtDlp(refresh = false): string | null {
	if (cached !== undefined && !refresh) return cached;
	const file = process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp';
	const options = (process.env.PATH ?? '').split(delimiter).filter(isAbsolute);
	cached =
		[process.env.YTDLP_PATH, chosen, ...options.map((dir) => join(dir, file))].find((path) => {
			try {
				if (!path) return false;
				accessSync(path, constants.X_OK);
				return statSync(path).isFile();
			} catch {
				return false;
			}
		}) ?? null;
	return cached;
}

function start(args: string[], signal?: AbortSignal) {
	const command = findYtDlp();
	if (!command) throw new Error('yt-dlp is not installed');
	// Arguments go straight to the process, never through a shell
	const child = spawn(command, [...BASE_ARGS, ...args], {
		windowsHide: true,
		stdio: ['ignore', 'pipe', 'pipe'],
		signal,
		killSignal: 'SIGKILL',
	});
	let stderr = '';
	child.stderr.setEncoding('utf8').on('data', (text: string) => {
		stderr = (stderr + text).slice(-2_000);
	});
	return { child, reason: () => stderr.trim().split('\n').at(-1) || 'yt-dlp produced no output' };
}

async function readJson(args: string[], signal?: AbortSignal): Promise<any> {
	const deadline = AbortSignal.timeout(45_000);
	const { child, reason } = start(args, signal ? AbortSignal.any([signal, deadline]) : deadline);
	return new Promise((resolve, reject) => {
		const chunks: Buffer[] = [];
		let size = 0;
		child.stdout.on('data', (chunk: Buffer) => {
			size += chunk.length;
			if (size > MAX_OUTPUT) child.kill('SIGKILL');
			else chunks.push(chunk);
		});
		child.on('error', reject);
		child.on('close', (code) => {
			if (code !== 0) {
				reject(new Error(reason()));
				return;
			}

			try {
				resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
			} catch (error) {
				reject(error as Error);
			}
		});
	});
}

function toVideo(entry: any): Video {
	return {
		id: assertVideoId(String(entry.id)),
		title: String(entry.title),
		author: String(entry.channel ?? entry.uploader ?? 'N/A'),
		duration: Math.floor(Number(entry.duration) || 0),
		isLive: entry.is_live === true || entry.live_status === 'is_live',
		url: watchUrl(entry.id),
		thumbnail: `https://i.ytimg.com/vi/${entry.id}/hqdefault.jpg`,
	};
}

export async function searchWithYtDlp(query: string, limit: number, signal?: AbortSignal): Promise<Video[]> {
	const result = await readJson(['--flat-playlist', '-J', '--', `ytsearch${limit}:${query}`], signal);
	return (result.entries ?? []).map(toVideo);
}

export async function getVideoWithYtDlp(id: string, signal?: AbortSignal): Promise<Video> {
	return toVideo(await readJson(['-J', '--', watchUrl(assertVideoId(id))], signal));
}

/** Gets the address of a live stream's playlist. yt-dlp itself would need FFmpeg to follow it. */
export async function locateLiveWithYtDlp(id: string, signal?: AbortSignal): Promise<string> {
	const { manifest_url: manifest } = await readJson(['-f', 'ba/b', '-J', '--', watchUrl(assertVideoId(id))], signal);
	if (typeof manifest !== 'string') throw new Error('The live stream has no HLS manifest');
	return manifest;
}

const STREAM_ATTEMPTS = 3;
/** Lets yt-dlp solve YouTube's challenges with this Node.js. By itself it only looks for Deno. */
const NODE_RUNTIME = ['--js-runtimes', `node:${process.execPath}`];
/** YouTube refuses some downloads at random. The same video usually works right after. */
const TEMPORARY = /HTTP Error (403|429|5\d\d)/;
const PERMANENT = /private video|members-only|has been removed|no longer available|not available in your country|took too long|ffmpeg/i;

/**
 * Streams audio through yt-dlp. Resolves once the first bytes have arrived. The signal only cancels the start:
 * after that, destroying the stream ends the process.
 */
export async function streamWithYtDlp(id: string, quality: 'high' | 'low', signal?: AbortSignal): Promise<Readable> {
	let args: string[] = [];
	for (let attempt = 1; ; attempt++) {
		try {
			return await openStream(id, quality, args, signal);
		} catch (error) {
			const { message } = error as Error;
			if (signal?.aborted || attempt >= STREAM_ATTEMPTS || args.length > 0 || PERMANENT.test(message)) throw error;
			// Solving challenges takes several seconds, so just try again if that is likely to be enough
			if (attempt > 1 || !TEMPORARY.test(message)) args = NODE_RUNTIME;
		}
	}
}

async function openStream(id: string, quality: 'high' | 'low', args: string[], signal?: AbortSignal): Promise<Readable> {
	const format = quality === 'high' ? 'bestaudio/best' : 'worstaudio/worst';
	const { child, reason } = start([...args, '-f', format, '-o', '-', '--', watchUrl(assertVideoId(id))]);
	// yt-dlp's output closes before its exit code is known. Ending on the code instead keeps a download that
	// dies halfway from looking like the end of the song.
	const output = new PassThrough();
	child.stdout.pipe(output, { end: false });
	output.on('close', () => child.kill('SIGKILL'));
	return new Promise((resolve, reject) => {
		const settle = () => {
			clearTimeout(timer);
			signal?.removeEventListener('abort', cancel);
		};
		const stop = (error: unknown) => {
			settle();
			child.kill('SIGKILL');
			reject(error);
		};
		const cancel = () => stop(signal!.reason);
		const timer = setTimeout(() => stop(new Error('yt-dlp took too long to start')), 30_000);
		signal?.addEventListener('abort', cancel);
		child.on('error', (error) => {
			settle();
			reject(error);
			output.destroy(error);
		});
		child.on('close', (code) => {
			settle();
			if (code === 0 && received) {
				output.end();
				return;
			}

			const error = new Error(reason());
			reject(error);
			if (received) output.destroy(error);
		});
		let received = false;
		child.stdout.once('data', () => {
			received = true;
			settle();
			resolve(output);
		});
	});
}
