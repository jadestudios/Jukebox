import { fileURLToPath } from 'node:url';
import { parentPort, workerData } from 'node:worker_threads';
// Tests run this file without building it, so it needs the real extension
import {
	IN_ENDED,
	IN_READ,
	IN_WRITTEN,
	MASK,
	OUT_READ,
	OUT_WRITTEN,
	TO_MAIN,
	TO_WORKER,
	type WorkerInput,
	type WorkerResult,
} from './shared.ts';

const { args, counters, folder, input, output } = workerData as WorkerInput;

function notify() {
	Atomics.add(counters, TO_MAIN, 1);
	Atomics.notify(counters, TO_MAIN);
}

/** Blocks this thread until there is input, and returns 0 at the end of it. */
function read(target: Uint8Array, offset: number, length: number): number {
	for (;;) {
		const change = Atomics.load(counters, TO_WORKER);
		const position = Atomics.load(counters, IN_READ);
		const ended = Atomics.load(counters, IN_ENDED);
		const available = (Atomics.load(counters, IN_WRITTEN) - position) | 0;
		if (available > 0) {
			const start = position & MASK;
			const count = Math.min(available, length, input.length - start);
			target.set(input.subarray(start, start + count), offset);
			Atomics.store(counters, IN_READ, (position + count) | 0);
			notify();
			return count;
		}

		if (ended) return 0;
		Atomics.wait(counters, TO_WORKER, change);
	}
}

/** Blocks this thread until everything fits into the buffer. */
function write(source: Uint8Array, offset: number, length: number): number {
	for (let done = 0; done < length; ) {
		const change = Atomics.load(counters, TO_WORKER);
		const position = Atomics.load(counters, OUT_WRITTEN);
		const free = output.length - ((position - Atomics.load(counters, OUT_READ)) | 0);
		if (free === 0) {
			Atomics.wait(counters, TO_WORKER, change);
			continue;
		}

		const start = position & MASK;
		const count = Math.min(free, length - done, output.length - start);
		output.set(source.subarray(offset + done, offset + done + count), start);
		Atomics.store(counters, OUT_WRITTEN, (position + count) | 0);
		notify();
		done += count;
	}

	return length;
}

async function run(): Promise<WorkerResult> {
	const log: string[] = [];
	const { default: createCore } = await import(import.meta.resolve('@ffmpeg/core/jspi'));
	const wasm = fileURLToPath(import.meta.resolve('@ffmpeg/core/jspi/wasm'));
	const core = await createCore({ locateFile: (path: string, prefix: string) => (path.endsWith('.wasm') ? wasm : prefix + path) });
	core.setLogger(({ message }: { message: string }) => {
		if (log.length < 50) log.push(message);
	});

	const { FS } = core;
	const open = (stream: { seekable: boolean }) => {
		stream.seekable = false;
	};
	const [source, target] = [FS.makedev(80, 0), FS.makedev(80, 1)];
	FS.registerDevice(source, { open, read: (_: unknown, to: Uint8Array, at: number, length: number) => read(to, at, length) });
	FS.registerDevice(target, { open, write: (_: unknown, from: Uint8Array, at: number, length: number) => write(from, at, length) });
	FS.mkdev('/dev/in', source);
	FS.mkdev('/dev/out', target);
	if (folder !== undefined) {
		FS.mkdir('/input');
		FS.mount(FS.filesystems.NODEFS, { root: folder }, '/input');
	}

	try {
		await core.exec(...args);
		return { failed: core.ret !== 0, log };
	} catch (error) {
		return { failed: true, log: [...log, String(error)] };
	}
}

parentPort!.postMessage(await run());
