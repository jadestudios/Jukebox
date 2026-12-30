import { basename, dirname, resolve } from 'node:path';
import { Worker } from 'node:worker_threads';
import { failure, type Engine, type EngineHooks } from './engine.js';
import { COUNTERS, IN_ENDED, IN_READ, IN_WRITTEN, MASK, OUT_READ, OUT_WRITTEN, RING_SIZE, TO_MAIN, TO_WORKER, type WorkerInput, type WorkerResult } from './shared.js';

const WORKER = new URL(import.meta.url.endsWith('.ts') ? './worker.ts' : './worker.js', import.meta.url);
const MAX_CHUNK = 64 * 1024;

/**
 * Runs FFmpeg as WebAssembly on its own thread. It has no network access, and sees no files other than the folder
 * of a local input file.
 */
export function startWasm(args: readonly string[], { push, finish }: EngineHooks): Engine {
	const counters = new Int32Array(new SharedArrayBuffer(COUNTERS * 4));
	const input = new Uint8Array(new SharedArrayBuffer(RING_SIZE));
	const output = new Uint8Array(new SharedArrayBuffer(RING_SIZE));

	const command = ['-nostdin', '-y', ...args, '/dev/out'];
	const at = command.indexOf('-i') + 1;
	let folder: string | undefined;
	if (command[at] === '-') {
		command[at] = '/dev/in';
	} else {
		const path = resolve(command[at]!);
		folder = dirname(path);
		command[at] = `/input/${basename(path)}`;
	}

	const workerData: WorkerInput = { args: command, counters, folder, input, output };
	const worker = new Worker(WORKER, { workerData, env: {} });
	let stopped = false;
	let paused = false;
	let result: WorkerResult | undefined;
	let waiting: { chunk: Buffer; done(): void; offset: number } | undefined;

	const notify = () => {
		Atomics.add(counters, TO_WORKER, 1);
		Atomics.notify(counters, TO_WORKER);
	};

	/** Moves as much as possible of the waiting chunk into the input buffer. */
	const feed = () => {
		while (waiting) {
			const { chunk, offset, done } = waiting;
			// Once FFmpeg is finished, it needs no more input
			if (offset === chunk.length || result) {
				waiting = undefined;
				done();
				continue;
			}

			const position = Atomics.load(counters, IN_WRITTEN);
			const free = RING_SIZE - ((position - Atomics.load(counters, IN_READ)) | 0);
			if (free === 0) return;
			const start = position & MASK;
			const count = Math.min(free, chunk.length - offset, RING_SIZE - start);
			input.set(chunk.subarray(offset, offset + count), start);
			waiting.offset += count;
			Atomics.store(counters, IN_WRITTEN, (position + count) | 0);
			notify();
		}
	};

	/** Hands out what is in the output buffer, and finishes once it is empty and FFmpeg is done. */
	const drain = () => {
		while (!stopped && !paused) {
			const position = Atomics.load(counters, OUT_READ);
			const available = (Atomics.load(counters, OUT_WRITTEN) - position) | 0;
			if (available === 0) {
				if (!result) return;
				stop();
				finish(result.failed ? failure(result.log, 'unknown error') : undefined);
				return;
			}

			const start = position & MASK;
			const count = Math.min(available, MAX_CHUNK, RING_SIZE - start);
			const chunk = Buffer.from(output.subarray(start, start + count));
			Atomics.store(counters, OUT_READ, (position + count) | 0);
			notify();
			paused = !push(chunk);
		}
	};

	const stop = () => {
		stopped = true;
		void worker.terminate();
		// Releases the loop below
		Atomics.add(counters, TO_MAIN, 1);
		Atomics.notify(counters, TO_MAIN);
	};

	const settle = (value: WorkerResult) => {
		result ??= value;
		if (stopped) return;
		feed();
		drain();
	};
	worker.on('message', settle);
	worker.on('error', (error) => settle({ failed: true, log: [String(error)] }));
	worker.on('exit', () => settle({ failed: true, log: ['the FFmpeg thread stopped'] }));

	void (async () => {
		while (!stopped) {
			const change = Atomics.load(counters, TO_MAIN);
			feed();
			drain();
			const wait = Atomics.waitAsync(counters, TO_MAIN, change);
			if (wait.async) await wait.value;
		}
	})();

	return {
		write(chunk, done) {
			waiting = { chunk, done, offset: 0 };
			feed();
		},
		end() {
			Atomics.store(counters, IN_ENDED, 1);
			notify();
		},
		resume() {
			paused = false;
			drain();
		},
		kill() {
			if (!stopped) stop();
		},
	};
}
