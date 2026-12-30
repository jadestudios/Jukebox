/**
 * How the main thread and the FFmpeg thread share memory: one ring buffer for each direction, and counters.
 *
 * Positions only ever grow and wrap around at 32 bits. Buffer sizes are powers of two, so that masking a position
 * stays correct when it does.
 */
export const RING_SIZE = 1024 * 1024;
export const MASK = RING_SIZE - 1;

export const IN_READ = 0;
export const IN_WRITTEN = 1;
export const IN_ENDED = 2;
export const OUT_READ = 3;
export const OUT_WRITTEN = 4;
/** Increased whenever something changed that the FFmpeg thread may be waiting for. */
export const TO_WORKER = 5;
/** Increased whenever something changed that the main thread may be waiting for. */
export const TO_MAIN = 6;
export const COUNTERS = 7;

export interface WorkerInput {
	args: string[];
	counters: Int32Array<SharedArrayBuffer>;
	/** The folder of a local input file, available as `/input`. */
	folder: string | undefined;
	input: Uint8Array<SharedArrayBuffer>;
	output: Uint8Array<SharedArrayBuffer>;
}

export interface WorkerResult {
	failed: boolean;
	log: string[];
}
