import { afterEach, describe, expect, test, vi } from 'vitest';
import {
	AllStrategiesFailedError,
	BlockedRequestError,
	firstSuccess,
	getJson,
	getText,
	HttpError,
	isAllowedHost,
	ResponseTooLargeError,
} from '../src/index.js';

const allowedHosts = ['example.com'];
const respond = (...responses: (Error | Response)[]) => {
	const mock = vi.fn(async (_url: URL, _init?: RequestInit) => {
		const next = responses.shift();
		if (!next) throw new Error('Unexpected request');
		if (next instanceof Error) throw next;
		return next;
	});
	vi.stubGlobal('fetch', mock);
	return mock;
};
const redirect = (location: string, status = 302) => new Response(null, { status, headers: { location } });

afterEach(() => vi.unstubAllGlobals());

describe('host allowlist', () => {
	test('matches exact hosts and opted-in subdomains only', () => {
		expect(isAllowedHost('example.com', ['example.com'])).toBe(true);
		expect(isAllowedHost('a.example.com', ['example.com'])).toBe(false);
		expect(isAllowedHost('a.example.com', ['.example.com'])).toBe(true);
		expect(isAllowedHost('evilexample.com', ['.example.com'])).toBe(false);
	});

	test.each([
		'http://example.com/',
		'https://example.com:8443/',
		'https://user:pass@example.com/',
		'https://example.com.evil.test/',
		'https://127.0.0.1/',
		'file:///etc/passwd',
	])('refuses %s without sending anything', async (url) => {
		const mock = respond();
		await expect(getText(url, { allowedHosts })).rejects.toThrow(BlockedRequestError);
		expect(mock).not.toHaveBeenCalled();
	});

	test('refuses redirects to other hosts', async () => {
		const mock = respond(redirect('https://169.254.169.254/latest/meta-data'));
		await expect(getText('https://example.com/', { allowedHosts })).rejects.toThrow(BlockedRequestError);
		expect(mock).toHaveBeenCalledOnce();
	});

	test('follows allowed redirects, and gives up on loops', async () => {
		respond(redirect('/next'), new Response('done'));
		expect(await getText('https://example.com/', { allowedHosts })).toBe('done');
		respond(...Array.from({ length: 6 }, () => redirect('/again')));
		await expect(getText('https://example.com/', { allowedHosts, retries: 0 })).rejects.toThrow('Too many redirects');
	});

	test('does not repeat a POST body after a 302', async () => {
		const mock = respond(redirect('/next'), new Response('done'));
		await getText('https://example.com/', { allowedHosts, method: 'POST', body: 'secret' });
		expect(mock.mock.calls[1]![1]).toMatchObject({ method: 'GET', body: undefined });
	});
});

describe('retries and limits', () => {
	test('retries temporary failures', async () => {
		const mock = respond(new TypeError('network'), new Response('', { status: 503 }), new Response('{"ok":true}'));
		expect(await getJson('https://example.com/', { allowedHosts })).toEqual({ ok: true });
		expect(mock).toHaveBeenCalledTimes(3);
	});

	test('does not retry permanent failures', async () => {
		const mock = respond(new Response('', { status: 404 }));
		await expect(getText('https://example.com/', { allowedHosts })).rejects.toMatchObject({ status: 404 });
		expect(mock).toHaveBeenCalledOnce();
	});

	test('does not wait for a long Retry-After', async () => {
		const mock = respond(new Response('', { status: 429, headers: { 'retry-after': '3600' } }));
		await expect(getText('https://example.com/', { allowedHosts })).rejects.toThrow(HttpError);
		expect(mock).toHaveBeenCalledOnce();
	});

	test('stops reading a body that is too large', async () => {
		respond(new Response('x'.repeat(100)));
		await expect(getText('https://example.com/', { allowedHosts, maxBytes: 99 })).rejects.toThrow(ResponseTooLargeError);
	});

	test('stops when aborted', async () => {
		const mock = respond(new TypeError('network'));
		const signal = AbortSignal.abort();
		await expect(getText('https://example.com/', { allowedHosts, signal })).rejects.toThrow();
		expect(mock.mock.calls.length).toBeLessThanOrEqual(1);
	});
});

describe('firstSuccess', () => {
	const fail = (name: string) => ({ name, run: async () => Promise.reject(new Error(`${name} broke`)) });

	test('returns the first success and what failed before it', async () => {
		const last = vi.fn(async () => 'c');
		const onFailure = vi.fn();
		const result = await firstSuccess<string>(
			[fail('a'), { name: 'b', run: async () => 'b' }, { name: 'c', run: last }],
			{ onFailure },
		);
		expect(result).toMatchObject({ name: 'b', value: 'b', failed: [{ name: 'a' }] });
		expect(last).not.toHaveBeenCalled();
		expect(onFailure).toHaveBeenCalledOnce();
	});

	test('explains every failure', async () => {
		const error = await firstSuccess([fail('a'), fail('b')]).catch((cause: unknown) => cause);
		expect(error).toBeInstanceOf(AllStrategiesFailedError);
		expect((error as Error).message).toBe('Every strategy failed: a (a broke); b (b broke)');
		await expect(firstSuccess([])).rejects.toThrow('No strategies are available');
	});

	test('stops when aborted instead of trying the next one', async () => {
		const controller = new AbortController();
		const second = vi.fn(async () => 'b');
		const first = async () => {
			controller.abort();
			throw new Error('a');
		};
		await expect(
			firstSuccess([{ name: 'a', run: first }, { name: 'b', run: second }], { signal: controller.signal }),
		).rejects.toMatchObject({ name: 'AbortError' });
		expect(second).not.toHaveBeenCalled();
	});
});
