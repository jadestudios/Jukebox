import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { access, chmod, mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { promisify } from 'node:util';
import { open } from '@jadestudios/fetchquest';
import { ALLOWED_HOSTS, isReleaseId, latestRelease, type Release } from './sources.js';

export interface YtDlpOptions {
	/** Where to keep it. Defaults to a folder named `roadie` in the user's cache folder. */
	directory?: string | undefined;
	/** Look for an update if the last look was longer ago than this, in milliseconds. Defaults to a day. */
	maxAge?: number;
	signal?: AbortSignal | undefined;
}

export interface InstalledYtDlp {
	/** The absolute path of the program. */
	path: string;
	/** Whether this call installed a new version. */
	updated: boolean;
	/** Why looking for an update failed, when an older version is used instead. */
	updateError?: Error;
	version: string;
}

interface State {
	checkedAt: number;
	id: string;
}

const DAY = 24 * 60 * 60_000;
const CHECK_TIMEOUT = 30_000;
const DOWNLOAD_TIMEOUT = 15 * 60_000;
const MAX_DOWNLOAD = 200 * 1024 * 1024;

const run = promisify(execFile);
const pending = new Map<string, Promise<InstalledYtDlp>>();

export function defaultDirectory(): string {
	const { LOCALAPPDATA, XDG_CACHE_HOME } = process.env;
	if (process.platform === 'win32') return join(LOCALAPPDATA || join(homedir(), 'AppData', 'Local'), 'roadie');
	if (process.platform === 'darwin') return join(homedir(), 'Library', 'Caches', 'roadie');
	return join(XDG_CACHE_HOME || join(homedir(), '.cache'), 'roadie');
}

const programPath = (root: string, id: string) => join(root, id, process.platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp');

async function readState(root: string): Promise<State | undefined> {
	try {
		const state = JSON.parse(await readFile(join(root, 'current.json'), 'utf8')) as State;
		if (!isReleaseId(state.id)) return undefined;
		await access(programPath(root, state.id));
		return { id: state.id, checkedAt: Number(state.checkedAt) || 0 };
	} catch {
		return undefined;
	}
}

/** Replaces the file in one step, so a crash or another process never sees half of it. */
async function writeState(root: string, state: State): Promise<void> {
	const temporary = join(root, `${randomUUID()}.tmp`);
	await writeFile(temporary, JSON.stringify(state));
	await rename(temporary, join(root, 'current.json')).catch(async (error) => {
		await rm(temporary, { force: true });
		throw error;
	});
}

async function download({ url, sha256 }: Release, target: string, signal: AbortSignal): Promise<void> {
	const response = await open(url, { allowedHosts: ALLOWED_HOSTS }, signal);
	if (!response.ok || !response.body) {
		await response.body?.cancel();
		throw new Error(`${new URL(url).host} responded with status ${response.status}`);
	}

	const hash = createHash('sha256');
	let size = 0;
	const check = new Transform({
		transform(chunk: Buffer, _encoding, done) {
			size += chunk.length;
			hash.update(chunk);
			done(size > MAX_DOWNLOAD ? new Error('The download is too large') : null, chunk);
		},
	});
	await pipeline(response.body, check, createWriteStream(target, { flags: 'wx' }), { signal });
	if (hash.digest('hex') !== sha256) throw new Error('The download does not match its published checksum');
}

/** Downloads a release and puts it in place, but only after its checksum matched and it was able to start. */
async function install(root: string, release: Release, signal: AbortSignal): Promise<void> {
	const staging = join(root, `${randomUUID()}.tmp`);
	await mkdir(staging);
	try {
		const program = programPath(staging, '.');
		await download(release, program, signal);
		await chmod(program, 0o755);
		await run(program, ['--version'], { timeout: 60_000, windowsHide: true, signal });

		const final = join(root, release.id);
		await rename(staging, final).catch(async (error) => {
			// Another process may have installed the same version in the meantime
			await access(programPath(root, release.id)).catch(() => Promise.reject(error));
		});
	} finally {
		await rm(staging, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
	}
}

/** Deletes old versions. One that is still running cannot be deleted on Windows and is left for next time. */
async function cleanUp(root: string, keep: string): Promise<void> {
	for (const entry of await readdir(root, { withFileTypes: true })) {
		if (entry.name === keep || entry.name === 'current.json') continue;
		const path = join(root, entry.name);
		try {
			// Another process may still be installing. After a day it must have crashed.
			if (entry.name.endsWith('.tmp') && Date.now() - (await stat(path)).mtimeMs < DAY) continue;
			await rm(path, { recursive: true, force: true });
		} catch {
			// Still in use
		}
	}
}

async function ensure(root: string, maxAge: number, signal?: AbortSignal): Promise<InstalledYtDlp> {
	const describe = (id: string, updated: boolean): InstalledYtDlp => ({ path: programPath(root, id), updated, version: id });
	const within = (timeout: number) => {
		const deadline = AbortSignal.timeout(timeout);
		return signal ? AbortSignal.any([signal, deadline]) : deadline;
	};

	const current = await readState(root);
	const age = Date.now() - (current?.checkedAt ?? 0);
	if (current && age >= 0 && age < maxAge) return describe(current.id, false);
	try {
		const release = await latestRelease(within(CHECK_TIMEOUT));
		const isNew = release.id !== current?.id;
		if (isNew) {
			await mkdir(root, { recursive: true, mode: 0o700 });
			await install(root, release, within(DOWNLOAD_TIMEOUT));
		}

		await writeState(root, { id: release.id, checkedAt: Date.now() });
		if (isNew) await cleanUp(root, release.id);
		return describe(release.id, isNew);
	} catch (cause) {
		signal?.throwIfAborted();
		const error = cause instanceof Error ? cause : new Error(String(cause));
		if (!current) throw error;
		return { ...describe(current.id, false), updateError: error };
	}
}

/**
 * Installs yt-dlp if it is missing, updates it if there is a newer version, and returns where it is.
 * An update that fails leaves the installed version in use.
 */
export function ensureYtDlp(options: YtDlpOptions = {}): Promise<InstalledYtDlp> {
	const { directory = defaultDirectory(), maxAge = DAY, signal } = options;
	const root = join(directory, 'yt-dlp');
	const existing = pending.get(root);
	if (existing) return existing;
	const promise = ensure(root, maxAge, signal).finally(() => pending.delete(root));
	pending.set(root, promise);
	return promise;
}
