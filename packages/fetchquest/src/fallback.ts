export interface Strategy<T> {
	name: string;
	run(signal?: AbortSignal): Promise<T>;
}

export interface FailedAttempt {
	error: Error;
	name: string;
}

export interface FallbackOptions {
	/** Called each time a strategy fails and the next one is about to be tried. */
	onFailure?: ((attempt: FailedAttempt) => void) | undefined;
	signal?: AbortSignal | undefined;
}

export interface FallbackResult<T> {
	/** The strategies that failed before this one succeeded. */
	failed: FailedAttempt[];
	name: string;
	value: T;
}

/** Thrown when every strategy failed. `attempts` says why, in the order they were tried. */
export class AllStrategiesFailedError extends AggregateError {
	public override readonly name = 'AllStrategiesFailedError';

	public constructor(public readonly attempts: FailedAttempt[]) {
		super(
			attempts.map(({ error }) => error),
			attempts.length === 0
				? 'No strategies are available'
				: `Every strategy failed: ${attempts.map(({ name, error }) => `${name} (${error.message})`).join('; ')}`,
		);
	}
}

/**
 * Runs strategies in order and returns the first success. Stops as soon as the signal is aborted.
 */
export async function firstSuccess<T>(
	strategies: Iterable<Strategy<T>>,
	{ signal, onFailure }: FallbackOptions = {},
): Promise<FallbackResult<T>> {
	const failed: FailedAttempt[] = [];
	for (const { name, run } of strategies) {
		signal?.throwIfAborted();
		try {
			return { name, value: await run(signal), failed };
		} catch (cause) {
			signal?.throwIfAborted();
			const attempt = { name, error: cause instanceof Error ? cause : new Error(String(cause)) };
			failed.push(attempt);
			onFailure?.(attempt);
		}
	}

	throw new AllStrategiesFailedError(failed);
}
