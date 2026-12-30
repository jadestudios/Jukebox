import { setTimeout as sleep } from 'node:timers/promises';

export interface RequestOptions {
	/** Hostnames that may be contacted, including through redirects. A leading dot also allows subdomains. */
	allowedHosts: readonly string[];
	body?: string;
	headers?: Record<string, string>;
	/** The largest response body to accept, in bytes. Defaults to 16 MiB. */
	maxBytes?: number;
	method?: 'GET' | 'HEAD' | 'POST';
	/** How many times to try again after a network error or a 408, 429 or 5xx response. Defaults to 2. */
	retries?: number;
	signal?: AbortSignal | undefined;
	/** Time limit for each attempt, in milliseconds. Defaults to 10 seconds. */
	timeout?: number;
}

export class HttpError extends Error {
	public override readonly name = 'HttpError';

	public constructor(
		public readonly status: number,
		host: string,
		public readonly retryAfter?: number,
	) {
		super(`${host} responded with status ${status}`);
	}
}

/** Thrown when a request is refused before it is sent. Never retried. */
export class BlockedRequestError extends Error {
	public override readonly name = 'BlockedRequestError';
}

/** Thrown when a response is larger than allowed. Never retried. */
export class ResponseTooLargeError extends Error {
	public override readonly name = 'ResponseTooLargeError';
}

const MAX_REDIRECTS = 5;
const MAX_RETRY_DELAY = 5_000;
const REDIRECTS = new Set([301, 302, 303, 307, 308]);

export function isAllowedHost(host: string, allowed: readonly string[]): boolean {
	return allowed.some((entry) => (entry.startsWith('.') ? host === entry.slice(1) || host.endsWith(entry) : host === entry));
}

function assertAllowed(url: URL, allowed: readonly string[]) {
	if (url.protocol !== 'https:') throw new BlockedRequestError(`Refusing to use ${url.protocol} for a request`);
	if (url.port !== '' || url.username !== '' || url.password !== '' || !isAllowedHost(url.hostname, allowed)) {
		throw new BlockedRequestError(`Refusing to contact ${url.host}`);
	}
}

/**
 * Sends a single request. Every redirect is checked against the allowlist before it is followed.
 * The caller must consume or cancel the body.
 */
export async function open(input: URL | string, options: RequestOptions, signal?: AbortSignal): Promise<Response> {
	let url = new URL(input);
	let { method = 'GET', body, headers } = options;
	for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
		assertAllowed(url, options.allowedHosts);
		const response = await fetch(url, { method, body, headers, signal, redirect: 'manual' });
		const location = REDIRECTS.has(response.status) ? response.headers.get('location') : null;
		if (!location) return response;
		await response.body?.cancel();
		url = new URL(location, url);
		if (method === 'POST' && response.status !== 307 && response.status !== 308) {
			method = 'GET';
			body = undefined;
			const { 'content-type': _, ...rest } = headers ?? {};
			headers = rest;
		}
	}

	throw new Error(`Too many redirects from ${new URL(input).host}`);
}

async function readBody(response: Response, maxBytes: number): Promise<string> {
	const chunks: Uint8Array[] = [];
	let size = 0;
	for await (const chunk of response.body ?? []) {
		size += chunk.byteLength;
		// Leaving the loop cancels the body
		if (size > maxBytes) throw new ResponseTooLargeError(`Response is larger than ${maxBytes} bytes`);
		chunks.push(chunk);
	}

	return new TextDecoder().decode(Buffer.concat(chunks));
}

function isRetryable(error: unknown): boolean {
	if (error instanceof HttpError) return error.status === 408 || error.status === 429 || error.status >= 500;
	return !(error instanceof BlockedRequestError || error instanceof ResponseTooLargeError);
}

/**
 * Requests a URL and returns its body, retrying temporary failures.
 */
export async function getText(url: URL | string, options: RequestOptions): Promise<string> {
	const { retries = 2, timeout = 10_000, maxBytes = 16 * 1024 * 1024, signal } = options;
	for (let attempt = 0; ; attempt++) {
		try {
			const deadline = AbortSignal.timeout(timeout);
			const response = await open(url, options, signal ? AbortSignal.any([signal, deadline]) : deadline);
			if (!response.ok) {
				await response.body?.cancel();
				const retryAfter = Number(response.headers.get('retry-after')) || undefined;
				throw new HttpError(response.status, new URL(url).host, retryAfter);
			}

			return await readBody(response, maxBytes);
		} catch (error) {
			if (signal?.aborted || attempt >= retries || !isRetryable(error)) throw error;
			const wait = error instanceof HttpError && error.retryAfter ? error.retryAfter * 1_000 : 250 * 2 ** attempt;
			if (wait > MAX_RETRY_DELAY) throw error;
			await sleep(wait + Math.random() * 100, undefined, { signal });
		}
	}
}

/**
 * Requests a URL and parses its body as JSON, retrying temporary failures.
 */
export async function getJson<T = unknown>(url: URL | string, options: RequestOptions): Promise<T> {
	return JSON.parse(await getText(url, options)) as T;
}

export {
	AllStrategiesFailedError,
	firstSuccess,
	type FailedAttempt,
	type FallbackOptions,
	type FallbackResult,
	type Strategy,
} from './fallback.js';
