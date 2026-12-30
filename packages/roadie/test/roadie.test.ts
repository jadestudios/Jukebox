import type { ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { ensureYtDlp } from '../src/index.js';
import { ytDlpAsset } from '../src/sources.js';

// The fake programs are scripts, which Windows cannot start directly
vi.mock('node:child_process', async (original) => {
	const actual = await original<typeof import('node:child_process')>();
	const { promisify } = await import('node:util');
	const execFile = (script: string, args: string[], options: object, done: () => void): ChildProcess =>
		actual.execFile(process.execPath, [script, ...args], options, done);
	Object.assign(execFile, {
		[promisify.custom]: (script: string, args: string[], options: object) =>
			promisify(actual.execFile)(process.execPath, [script, ...args], options),
	});
	return { ...actual, execFile };
});

const sha256 = (data: Buffer | string) => createHash('sha256').update(data).digest('hex');
const WORKS = 'process.exit(0)';

let directory: string;
let requests: string[];

/** Imitates the release servers. */
function serve(version: string, program: string, { checksum }: { checksum?: string } = {}) {
	requests = [];
	const asset = ytDlpAsset();
	const redirect = (location: string) => new Response(null, { status: 302, headers: { location } });
	vi.stubGlobal('fetch', async (url: URL) => {
		requests.push(url.href);
		const response = ((): Response => {
			if (url.pathname.endsWith('/releases/latest')) return redirect(`/yt-dlp/yt-dlp/releases/tag/${version}`);
			if (url.pathname.includes('/releases/tag/')) return new Response('');
			if (url.pathname.endsWith('/SHA2-256SUMS')) {
				return new Response(`${sha256('other')}  other\n${checksum ?? sha256(program)}  ${asset}\n`);
			}
			if (url.pathname.endsWith(`/${version}/${asset}`)) return new Response(program);
			return new Response('', { status: 404 });
		})();
		Object.defineProperty(response, 'url', { value: url.href });
		return response;
	});
}

beforeEach(() => void (directory = mkdtempSync(join(tmpdir(), 'roadie-'))));
afterEach(() => {
	vi.unstubAllGlobals();
	rmSync(directory, { recursive: true, force: true });
});

describe('ensureYtDlp', () => {
	test('installs once, then updates and removes the old version', async () => {
		serve('1.0', WORKS);
		const first = await ensureYtDlp({ directory });
		expect(first).toMatchObject({ version: '1.0', updated: true });
		expect(readFileSync(first.path, 'utf8')).toBe(WORKS);

		requests = [];
		expect(await ensureYtDlp({ directory })).toEqual({ ...first, updated: false });
		expect(requests).toEqual([]);

		serve('1.1', `${WORKS};`);
		const second = await ensureYtDlp({ directory, maxAge: 0 });
		expect(second).toMatchObject({ version: '1.1', updated: true });
		expect(existsSync(first.path)).toBe(false);
		expect(readdirSync(join(directory, 'yt-dlp'))).toHaveLength(2);
	});

	test('does not download a version it already has', async () => {
		serve('1.0', WORKS);
		await ensureYtDlp({ directory });
		requests = [];
		expect(await ensureYtDlp({ directory, maxAge: 0 })).toMatchObject({ updated: false });
		expect(requests.some((url) => url.includes('/download/') && !url.endsWith('SUMS'))).toBe(false);
	});

	test.each([
		['the checksum is wrong', WORKS, { checksum: 'a'.repeat(64) }, 'does not match its published checksum'],
		['the program does not start', 'process.exit(1)', {}, 'Command failed'],
	])('keeps the installed version when %s', async (_reason, program, options, message) => {
		serve('1.0', WORKS);
		const good = await ensureYtDlp({ directory });
		serve('1.1', program, options);
		const kept = await ensureYtDlp({ directory, maxAge: 0 });
		expect(kept).toMatchObject({ path: good.path, version: '1.0', updated: false });
		expect(kept.updateError?.message).toContain(message);
		expect(readdirSync(join(directory, 'yt-dlp')).sort()).toEqual(['1.0', 'current.json']);

		rmSync(good.path);
		await expect(ensureYtDlp({ directory })).rejects.toThrow(message);
	});

	test('downloads once for simultaneous requests', async () => {
		serve('1.0', WORKS);
		await Promise.all([ensureYtDlp({ directory }), ensureYtDlp({ directory })]);
		expect(requests.filter((url) => url.endsWith('SUMS'))).toHaveLength(1);
	});

	test('does not let a version leave its folder', async () => {
		serve('..%2f..', WORKS);
		await expect(ensureYtDlp({ directory })).rejects.toThrow('unexpected version');
		mkdirSync(join(directory, 'yt-dlp'));
		writeFileSync(join(directory, 'yt-dlp', 'current.json'), JSON.stringify({ id: '../..', checkedAt: Date.now() }));
		serve('1.0', WORKS);
		expect((await ensureYtDlp({ directory })).version).toBe('1.0');
	});

	test('names a build for each system', () => {
		expect(ytDlpAsset('win32', 'x64')).toBe('yt-dlp.exe');
		expect(ytDlpAsset('linux', 'arm64', false)).toBe('yt-dlp_linux_aarch64');
		expect(ytDlpAsset('linux', 'x64', true)).toBe('yt-dlp_musllinux');
		expect(() => ytDlpAsset('aix', 'ppc64')).toThrow('no yt-dlp build');
	});
});
