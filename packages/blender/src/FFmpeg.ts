import { spawn, spawnSync, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { accessSync, constants, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { delimiter, isAbsolute, join } from 'node:path';
import { Duplex } from 'node:stream';

export interface FFmpegOptions {
	/** Arguments passed to FFmpeg. `-i -` is prepended when no input is given. Output always goes to stdout. */
	args?: readonly string[];
}

export interface FFmpegInfo {
	command: string;
	output: string;
	version: string;
}

const require = createRequire(import.meta.url);
let cached: FFmpegInfo | undefined;

function isFile(path: string): boolean {
	try {
		accessSync(path, constants.X_OK);
		return statSync(path).isFile();
	} catch {
		return false;
	}
}

/**
 * Looks a binary up in the absolute entries of PATH. Spawning a bare name would also search the working
 * directory on Windows, which lets a planted executable run.
 */
function findOnPath(name: string): string | undefined {
	const file = process.platform === 'win32' ? `${name}.exe` : name;
	for (const dir of (process.env.PATH ?? '').split(delimiter)) {
		if (!isAbsolute(dir)) continue;
		const candidate = join(dir, file);
		if (isFile(candidate)) return candidate;
	}

	return undefined;
}

function* candidates(): Generator<string> {
	if (process.env.FFMPEG_PATH) yield process.env.FFMPEG_PATH;
	const onPath = findOnPath('ffmpeg');
	if (onPath) yield onPath;
	try {
		const bundled = require('ffmpeg-static') as string | null;
		if (bundled) yield bundled;
	} catch {
		// ffmpeg-static is an optional extra
	}
}

/**
 * A duplex stream around an FFmpeg process: write encoded media in, read the converted output.
 */
export class FFmpeg extends Duplex {
	public readonly process: ChildProcessWithoutNullStreams;

	public constructor({ args = [] }: FFmpegOptions = {}) {
		super();
		const input = args.includes('-i') ? [] : ['-i', '-'];
		this.process = spawn(FFmpeg.getInfo().command, [...input, ...args, 'pipe:1'], { windowsHide: true });

		const { stdin, stdout, stderr } = this.process;
		stdout.on('data', (chunk) => {
			if (!this.push(chunk)) stdout.pause();
		});
		stdout.on('error', (error) => this.destroy(error));
		// FFmpeg closes stdin as soon as it has everything it needs, so a broken pipe is not a failure
		stdin.on('error', (error: NodeJS.ErrnoException) => {
			if (error.code !== 'EPIPE' && error.code !== 'EOF' && error.code !== 'ECONNRESET') this.destroy(error);
		});
		let log = '';
		stderr.setEncoding('utf8').on('data', (text: string) => {
			log = (log + text).slice(-2_000);
		});
		this.process.on('error', (error) => this.destroy(error));
		this.process.on('close', (code) => {
			if (code === 0) this.push(null);
			else this.destroy(new Error(`FFmpeg failed: ${log.trim().split('\n').at(-1) || `exit code ${code}`}`));
		});
	}

	public override _read() {
		this.process.stdout.resume();
	}

	public override _write(chunk: Buffer, _encoding: BufferEncoding, done: (error?: Error | null) => void) {
		const { stdin } = this.process;
		if (!stdin.writable) {
			done();
			return;
		}

		stdin.write(chunk, () => done());
	}

	public override _final(done: (error?: Error | null) => void) {
		this.process.stdin.end();
		done();
	}

	public override _destroy(error: Error | null, done: (error?: Error | null) => void) {
		this.process.kill('SIGKILL');
		done(error);
	}

	/**
	 * Finds FFmpeg: the `FFMPEG_PATH` variable, then PATH, then the optional `ffmpeg-static` package.
	 *
	 * @param force - Search again instead of using the cached result
	 */
	public static getInfo(force = false): FFmpegInfo {
		if (cached && !force) return cached;
		for (const command of candidates()) {
			const result = spawnSync(command, ['-version'], { windowsHide: true, encoding: 'utf8', timeout: 10_000 });
			if (result.error || result.status !== 0) continue;
			const output = result.stdout + result.stderr;
			cached = { command, output, version: /version (\S+)/i.exec(output)?.[1] ?? 'unknown' };
			return cached;
		}

		throw new Error('FFmpeg not found. Install it on PATH, set FFMPEG_PATH, or install the ffmpeg-static package.');
	}
}
