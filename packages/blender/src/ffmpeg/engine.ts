/** What runs a conversion. Data goes in through `write`, and comes out through the hooks. */
export interface Engine {
	/** No more input will follow. */
	end(): void;
	/** Stops immediately. No hook is called afterwards. */
	kill(): void;
	/** Continues after `push` returned `false`. */
	resume(): void;
	/** `done` is called when more input is welcome. */
	write(chunk: Buffer, done: () => void): void;
}

export interface EngineHooks {
	/** Called once, after all output was pushed. */
	finish(error?: Error): void;
	/** Returns `false` to pause the output. */
	push(chunk: Buffer): boolean;
}

/** The first line is the cause. The ones after it only say what that led to. */
export function failure(log: readonly string[], fallback: string): Error {
	const cause = log.map((line) => line.replace(/^\[[^\]]* @ [^\]]*\]\s*/, '').trim()).find(Boolean);
	return new Error(`FFmpeg failed: ${cause ?? fallback}`);
}
