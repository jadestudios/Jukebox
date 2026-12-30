import { spawnSync } from 'node:child_process';
import { accessSync, constants, readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import { delimiter, dirname, isAbsolute, join } from 'node:path';
import { Duplex } from 'node:stream';
import type { Engine } from './engine.js';
import { startNative } from './native.js';
import { startWasm } from './wasm.js';

export interface FFmpegOptions {
	/**
	 * Arguments passed to FFmpeg, without the output. `-i -` is prepended when no input is given, and stands for
	 * what is written to the stream.
	 */
	args?: readonly string[];
}

export interface FFmpegInfo {
	/** The program that is used. Missing for WebAssembly. */
	command?: string;
	/** What `ffmpeg -version` prints. Empty for WebAssembly. */
	output: string;
	type: 'native' | 'wasm';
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

function check(command: string | null | undefined): FFmpegInfo | undefined {
	if (!command) return undefined;
	const result = spawnSync(command, ['-version'], { windowsHide: true, encoding: 'utf8', timeout: 10_000 });
	if (result.error || result.status !== 0) return undefined;
	const output = result.stdout + result.stderr;
	return { type: 'native', command, output, version: /version (\S+)/i.exec(output)?.[1] ?? 'unknown' };
}

function findWasm(): FFmpegInfo | undefined {
	try {
		// The package does not export its package.json
		const folder = dirname(require.resolve('@ffmpeg/core/jspi'));
		const { version } = JSON.parse(readFileSync(join(folder, '..', '..', 'package.json'), 'utf8')) as { version: string };
		return { type: 'wasm', output: '', version: `@ffmpeg/core ${version}` };
	} catch {
		return undefined;
	}
}

function findStatic(): string | null | undefined {
	try {
		return require('ffmpeg-static') as string | null;
	} catch {
		// An optional extra
		return undefined;
	}
}

/**
 * A duplex stream around FFmpeg: write encoded media in, read the converted output.
 */
export class FFmpeg extends Duplex {
	private readonly engine: Engine;

	public constructor({ args = [] }: FFmpegOptions = {}) {
		super();
		const all = [
			...(args.includes('-loglevel') ? [] : ['-loglevel', 'error']),
			...(args.includes('-i') ? [] : ['-i', '-']),
			...args,
		];
		const hooks = {
			push: (chunk: Buffer) => this.push(chunk),
			finish: (error?: Error) => {
				if (error) this.destroy(error);
				else this.push(null);
			},
		};
		let info = FFmpeg.getInfo();
		if (info.type === 'wasm' && /^[a-z][\w+.-]+:\/\//i.test(all[all.indexOf('-i') + 1] ?? '')) {
			// WebAssembly has no network access
			const native = check(findOnPath('ffmpeg')) ?? check(findStatic());
			if (!native) throw new Error('Reading from an address needs an installed FFmpeg');
			info = native;
		}

		this.engine = info.command === undefined ? startWasm(all, hooks) : startNative(info.command, all, hooks);
	}

	public override _read() {
		this.engine.resume();
	}

	public override _write(chunk: Buffer, _encoding: BufferEncoding, done: (error?: Error | null) => void) {
		this.engine.write(chunk, done);
	}

	public override _final(done: (error?: Error | null) => void) {
		this.engine.end();
		done();
	}

	public override _destroy(error: Error | null, done: (error?: Error | null) => void) {
		this.engine?.kill();
		done(error);
	}

	/**
	 * Finds FFmpeg: the program named by `FFMPEG_PATH`, then WebAssembly from the `@ffmpeg/core` package, then PATH,
	 * then the `ffmpeg-static` package.
	 *
	 * @param force - Search again instead of using the cached result
	 */
	public static getInfo(force = false): FFmpegInfo {
		if (cached && !force) return cached;
		cached = check(process.env.FFMPEG_PATH) ?? findWasm() ?? check(findOnPath('ffmpeg')) ?? check(findStatic());
		if (!cached) throw new Error('FFmpeg not found. Install the @ffmpeg/core package, or FFmpeg itself.');
		return cached;
	}
}
