import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ChildProcess } from 'node:child_process';
import type { Readable } from 'node:stream';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { findYtDlp, getAudioStream, getPlaylist, getVideo, parseLink, resetBackendHealth, search } from '../src/index.js';
import { chooseFormat } from '../src/stream.js';

// Runs the stand-in for yt-dlp with Node, because Windows cannot start scripts directly
const children: ChildProcess[] = [];
vi.mock('node:child_process', async (original) => {
	const actual = await original<typeof import('node:child_process')>();
	return {
		...actual,
		spawn: (script: string, args: string[], options: object) => {
			const child = actual.spawn(process.execPath, [script, ...args], options);
			children.push(child);
			return child;
		},
	};
});

const ID = 'dQw4w9WgXcQ';
const FILE = Buffer.from(Array.from({ length: 2.5 * 1024 * 1024 }, (_, i) => i % 251));

type Handler = (url: URL, init: RequestInit & { client?: string; json?: any }) => Response | Promise<Response>;

/** Routes requests by path, or by `player:<client>` for the player endpoint. */
function serve(routes: Record<string, Handler>) {
	const requests: string[] = [];
	vi.stubGlobal('fetch', async (url: URL, init: RequestInit) => {
		const json = init.body ? JSON.parse(String(init.body)) : undefined;
		const client: string | undefined = json?.context.client.clientName;
		const path = url.hostname.endsWith('googlevideo.com') ? `media:${url.pathname}` : url.pathname.replace('/youtubei/v1/', '');
		const key = client && routes[`${path}:${client}`] ? `${path}:${client}` : path;
		requests.push(client ? `${path}:${client}` : path);
		return routes[key]?.(url, { ...init, json }) ?? new Response('', { status: 404 });
	});
	return requests;
}

const json = (body: unknown) => () => Response.json(body);
const player = (name: string, overrides: object = {}) =>
	json({
		playabilityStatus: { status: 'OK' },
		videoDetails: { videoId: ID, title: 'Title', author: 'Author', lengthSeconds: '213', isLive: false },
		streamingData: {
			adaptiveFormats: [
				{
					itag: 251,
					url: `https://rr1.googlevideo.com/${name}`,
					mimeType: 'audio/webm; codecs="opus"',
					bitrate: 136_544,
					contentLength: String(FILE.length),
					audioSampleRate: '48000',
					audioChannels: 2,
				},
			],
		},
		...overrides,
	});
const refused = json({ playabilityStatus: { status: 'LOGIN_REQUIRED', reason: 'Sign in' } });
const rangeOf = (init: RequestInit) =>
	/bytes=(\d+)-(\d+)/.exec((init.headers as Record<string, string>).range!)!.slice(1).map(Number) as [number, number];
const media: Handler = (_url, init) => {
	const [start, end] = rangeOf(init);
	return new Response(FILE.subarray(start, end + 1), { status: 206 });
};
/** Serves the first megabyte and refuses the rest, like YouTube does for some videos. */
const truncated: Handler = (url, init) => (rangeOf(init)[1] < 1024 * 1024 ? media(url, init) : new Response('', { status: 403 }));

const renderer = (videoId: string, title: string, extra: object = {}) => ({
	videoRenderer: { videoId, title: { runs: [{ text: title }] }, ownerText: { runs: [{ text: 'Author' }] }, lengthText: { simpleText: '1:05:22' }, ...extra },
});
const lockup = (contentId: string, title: string) => ({
	lockupViewModel: {
		contentId,
		contentType: 'LOCKUP_CONTENT_TYPE_VIDEO',
		contentImage: { x: [{ thumbnailBadgeViewModel: { text: '3:55', badgeStyle: 'THUMBNAIL_OVERLAY_BADGE_STYLE_DEFAULT' } }] },
		metadata: {
			lockupMetadataViewModel: {
				title: { content: title },
				metadata: { contentMetadataViewModel: { metadataRows: [{ metadataParts: [{ text: { content: 'Author' } }] }] } },
			},
		},
	},
});

async function collect(stream: Readable | string): Promise<Buffer> {
	const chunks: Buffer[] = [];
	for await (const chunk of stream as Readable) chunks.push(chunk);
	return Buffer.concat(chunks);
}

beforeEach(() => {
	vi.stubEnv('PATH', '');
	vi.stubEnv('YTDLP_PATH', '');
	findYtDlp(true);
	resetBackendHealth();
});
afterEach(() => {
	vi.unstubAllGlobals();
	vi.unstubAllEnvs();
});

describe('parseLink', () => {
	test.each([
		[`https://www.youtube.com/watch?v=${ID}`, { videoId: ID }],
		[`https://youtu.be/${ID}?t=20`, { videoId: ID, startTime: 20 }],
		[`https://youtu.be/${ID}?t=1m30s`, { videoId: ID, startTime: 90 }],
		[`youtube.com/watch?v=${ID}&list=PL123`, { videoId: ID, playlistId: 'PL123' }],
		[`https://m.youtube.com/shorts/${ID}`, { videoId: ID }],
		[`https://music.youtube.com/watch?v=${ID}`, { videoId: ID }],
		['https://www.youtube.com/playlist?list=PL123', { playlistId: 'PL123' }],
	])('reads %s', (link, expected) => expect(parseLink(link)).toEqual(expected));

	test.each([
		'abcdefghijk',
		'daft punk one more time',
		`https://youtube.com.evil.test/watch?v=${ID}`,
		`https://evil.test/?u=https://youtube.com/watch?v=${ID}`,
		'https://www.youtube.com/watch?v=--exec=evil',
		'https://www.youtube.com/@channel',
		`javascript:youtube.com/watch?v=${ID}`,
	])('ignores %s', (link) => expect(parseLink(link)).toBeNull());
});

describe('search', () => {
	const web = json({ contents: [renderer('aaaaaaaaaaa', 'One'), { adSlot: 1 }, renderer('bbbbbbbbbbb', 'Two')] });

	test('reads results in order', async () => {
		serve({ search: web });
		const { name, value } = await search('query');
		expect(name).toBe('web');
		expect(value.map(({ id }) => id)).toEqual(['aaaaaaaaaaa', 'bbbbbbbbbbb']);
		expect(value[0]).toMatchObject({ title: 'One', author: 'Author', duration: 3_922, isLive: false });
	});

	test('recognises live videos and leaves out upcoming ones', async () => {
		const live = { lengthText: undefined, badges: [{ metadataBadgeRenderer: { style: 'BADGE_STYLE_TYPE_LIVE_NOW' } }] };
		serve({ search: json([renderer('aaaaaaaaaaa', 'Live', live), renderer('bbbbbbbbbbb', 'Soon', { upcomingEventData: {} })]) });
		expect((await search('query')).value).toEqual([expect.objectContaining({ isLive: true, duration: 0 })]);
	});

	test('falls back to the results page', async () => {
		const html = `<script>var ytInitialData = ${JSON.stringify([lockup('ccccccccccc', 'Three')])};</script>`;
		serve({ '/results': () => new Response(html) });
		const { name, value, failed } = await search('query');
		expect(name).toBe('web-page');
		expect(value[0]).toMatchObject({ id: 'ccccccccccc', title: 'Three', author: 'Author', duration: 235 });
		expect(failed.map((attempt) => attempt.name)).toEqual(['web']);
	});

	test('falls back to YouTube Music when nothing is found', async () => {
		const text = (value: string) => ({ musicResponsiveListItemFlexColumnRenderer: { text: { runs: [{ text: value }] } } });
		const song = { playlistItemData: { videoId: 'ddddddddddd' }, flexColumns: [text('Song'), text('Artist • Album • 5:21')] };
		serve({ 'search:WEB': json({}), 'search:WEB_REMIX': json({ musicResponsiveListItemRenderer: song }) });
		const { name, value } = await search('query');
		expect(name).toBe('music');
		expect(value[0]).toMatchObject({ title: 'Song', author: 'Artist', duration: 321 });
	});

	test('says what went wrong when everything fails', async () => {
		serve({});
		await expect(search('query')).rejects.toThrow(/web \(.*404\); web-page \(.*404\); music \(.*404\)/);
		await expect(search('  ')).rejects.toThrow(TypeError);
	});
});

describe('getVideo', () => {
	test('tries every client, then oEmbed', async () => {
		const requests = serve({
			player: refused,
			'/oembed': json({ title: 'Title', author_name: 'Author', thumbnail_url: 'https://i.ytimg.com/x.jpg' }),
		});
		expect(await getVideo(ID)).toMatchObject({ name: 'oembed', value: { title: 'Title', duration: 0 } });
		expect(requests).toEqual(['player:ANDROID', 'player:IOS', 'player:ANDROID_VR', '/oembed']);
	});

	test('refuses an answer about a different video', async () => {
		serve({ player: player('a', { videoDetails: { videoId: 'aaaaaaaaaaa' } }) });
		await expect(getVideo(ID)).rejects.toThrow('different video');
		await expect(getVideo('--exec=evil')).rejects.toThrow('Invalid YouTube video id');
	});
});

describe('getPlaylist', () => {
	const token = (value: string) => ({ continuationItemViewModel: { continuationCommand: { token: value } } });
	const first = {
		metadata: { playlistMetadataRenderer: { title: 'List' } },
		header: { avatarStackViewModel: { text: { content: 'by Someone' } } },
		contents: [lockup('aaaaaaaaaaa', 'One'), token('next')],
	};
	const second = { contents: first.contents, onResponseReceivedActions: [lockup('bbbbbbbbbbb', 'Two')] };
	const browse: Handler = (_url, { json: body }) => Response.json(body.continuation ? second : first);

	test('follows pages without repeating the first', async () => {
		serve({ browse });
		const playlist = await getPlaylist('PL123');
		expect(playlist).toMatchObject({ title: 'List', author: 'Someone' });
		expect(playlist.videos.map(({ title }) => title)).toEqual(['One', 'Two']);
	});

	test('does not request pages past the limit', async () => {
		const requests = serve({ browse });
		expect((await getPlaylist('PL123', { limit: 1 })).videos).toHaveLength(1);
		expect(requests).toHaveLength(1);
	});

	test('stops when a page points at itself', async () => {
		const loop = { onResponseReceivedActions: [lockup('bbbbbbbbbbb', 'Two'), token('next')] };
		const requests = serve({ browse: (_url, { json: body }) => Response.json(body.continuation ? loop : first) });
		await getPlaylist('PL123');
		expect(requests).toHaveLength(2);
	});

	test('rejects empty lists', async () => {
		serve({ browse: json({}) });
		await expect(getPlaylist('PL123')).rejects.toThrow('empty, private');
	});
});

describe('getAudioStream', () => {
	test('downloads the whole file in order', async () => {
		serve({ player: player('ok'), 'media:/ok': media });
		const { name, value } = await getAudioStream(ID);
		expect(name).toBe('android');
		expect(value.format).toBe('webm/opus');
		expect((await collect(value.source)).equals(FILE)).toBe(true);
	});

	test('skips a client whose file is cut off after the first part', async () => {
		serve({
			'player:ANDROID': player('cut'),
			'player:IOS': player('ok'),
			'media:/cut': truncated,
			'media:/ok': media,
		});
		const { name, value, failed } = await getAudioStream(ID);
		expect(name).toBe('ios');
		expect(failed).toEqual([{ name: 'android', error: expect.objectContaining({ status: 403 }) }]);
		(value.source as Readable).destroy();
	});

	test('stops trying a backend first when it keeps failing', async () => {
		const requests = serve({ 'player:ANDROID': refused, 'player:IOS': player('ok'), 'media:/ok': media });
		for (let i = 0; i < 4; i++) ((await getAudioStream(ID)).value.source as Readable).destroy();
		expect(requests.filter((request) => request === 'player:ANDROID')).toHaveLength(3);
	});

	test('continues after a dropped connection and an expired address', async () => {
		let players = 0;
		let drops = 0;
		serve({
			player: (url, init) => player(players++ === 0 ? 'old' : 'new')(),
			'media:/old': (url, init) => {
				const [start, end] = rangeOf(init);
				if (start === end) return media(url, init);
				if (start === 0 && drops++ === 0) throw new TypeError('terminated');
				return start === 0 ? media(url, init) : new Response('', { status: 403 });
			},
			'media:/new': media,
		});
		const { value } = await getAudioStream(ID);
		expect((await collect(value.source)).equals(FILE)).toBe(true);
		expect(players).toBe(2);
	});

	test('stops downloading when the stream is destroyed', async () => {
		let signal: AbortSignal | null | undefined;
		serve({
			player: player('slow'),
			'media:/slow': (url, init) => {
				const [start, end] = rangeOf(init);
				if (start === end) return media(url, init);
				signal = init.signal;
				return new Promise(() => {});
			},
		});
		const source = (await getAudioStream(ID)).value.source as Readable;
		source.read();
		await vi.waitFor(() => expect(signal).toBeDefined());
		source.destroy();
		await vi.waitFor(() => expect(signal!.aborted).toBe(true));
	});

	test('only contacts media hosts', async () => {
		const formats = [{ itag: 251, url: 'https://evil.test/x', mimeType: 'audio/webm', bitrate: 1, contentLength: '10' }];
		const requests = serve({ player: player('x', { streamingData: { adaptiveFormats: formats } }) });
		await expect(getAudioStream(ID)).rejects.toThrow('Refusing to contact evil.test');
		expect(requests.every((request) => request.startsWith('player'))).toBe(true);
	});

	test('returns the manifest of a live video only from a known host', async () => {
		const live = (hlsManifestUrl: string) =>
			player('x', { videoDetails: { videoId: ID, isLive: true }, streamingData: { hlsManifestUrl } });
		serve({ player: live('https://manifest.googlevideo.com/a.m3u8') });
		expect((await getAudioStream(ID)).value.source).toBe('https://manifest.googlevideo.com/a.m3u8');
		serve({ player: live('https://evil.test/a.m3u8') });
		await expect(getAudioStream(ID)).rejects.toThrow('unexpected address');
	});

	test('chooses formats by compatibility, then quality', () => {
		const format = (itag: number, bitrate: number, mimeType = 'audio/webm; codecs="opus"') => ({
			itag,
			bitrate,
			mimeType,
			url: 'x',
			contentLength: '1',
			audioSampleRate: '48000',
			audioChannels: 2,
		});
		const formats = [format(249, 50), format(140, 200, 'audio/mp4'), format(251, 130), format(137, 900, 'video/mp4')];
		expect(chooseFormat(formats, 'high')?.itag).toBe(251);
		expect(chooseFormat(formats, 'low')?.itag).toBe(249);
		expect(chooseFormat([format(140, 200, 'audio/mp4')], 'high')?.itag).toBe(140);
		expect(chooseFormat([], 'high')).toBeUndefined();
	});
});

describe('yt-dlp', () => {
	let directory: string;
	const install = (script: string) => {
		const path = join(directory, 'yt-dlp');
		writeFileSync(path, script, { mode: 0o755 });
		vi.stubEnv('YTDLP_PATH', path);
		findYtDlp(true);
	};
	beforeEach(() => void (directory = mkdtempSync(join(tmpdir(), 'tubular-'))));
	afterEach(() => rmSync(directory, { recursive: true }));

	test('is the last resort for searches, and gets the query as data', async () => {
		serve({});
		install(`console.log(JSON.stringify({ entries: [{ id: '${ID}', title: process.argv.at(-1), channel: 'C', duration: 5 }] }))`);
		const { name, value } = await search('--exec "rm -rf"; $(x)', { limit: 3 });
		expect(name).toBe('yt-dlp');
		expect(value[0]!.title).toBe('ytsearch3:--exec "rm -rf"; $(x)');
	});

	test('is the last resort for audio', async () => {
		serve({ player: refused });
		install("process.stdout.write('audio')");
		const { name, value } = await getAudioStream(ID);
		expect(name).toBe('yt-dlp');
		expect(String(await collect(value.source))).toBe('audio');
	});

	test('is stopped when it is no longer needed', async () => {
		serve({ player: refused });
		install('setInterval(() => {}, 1000)');
		const controller = new AbortController();
		const pending = getAudioStream(ID, { backends: ['yt-dlp'], signal: controller.signal });
		const starting = children.at(-1)!;
		controller.abort(new Error('skipped'));
		await expect(pending).rejects.toThrow('skipped');
		await vi.waitFor(() => expect(starting.signalCode).toBe('SIGKILL'));

		install("setInterval(() => process.stdout.write('audio'), 10)");
		const { value } = await getAudioStream(ID, { backends: ['yt-dlp'] });
		(value.source as Readable).destroy();
		await vi.waitFor(() => expect(children.at(-1)!.signalCode).toBe('SIGKILL'));
	});

	test('tries again after a temporary refusal only', async () => {
		serve({});
		const marker = JSON.stringify(join(directory, 'tried'));
		install(`const fs = require('node:fs');
			if (fs.existsSync(${marker})) process.stdout.write('audio');
			else { fs.writeFileSync(${marker}, ''); console.error('ERROR: HTTP Error 403: Forbidden'); process.exitCode = 1; }`);
		const { value } = await getAudioStream(ID, { backends: ['yt-dlp'] });
		expect(String(await collect(value.source))).toBe('audio');

		const before = children.length;
		install("console.error('ERROR: Private video'); process.exitCode = 1");
		await expect(getAudioStream(ID, { backends: ['yt-dlp'] })).rejects.toThrow('Private video');
		expect(children.length).toBe(before + 1);
	});

	test('reports a download that dies halfway', async () => {
		serve({});
		install("process.stdout.write('audio', () => setTimeout(() => { console.error('ERROR: lost'); process.exit(1); }, 50))");
		const { value } = await getAudioStream(ID, { backends: ['yt-dlp'] });
		await expect(collect(value.source)).rejects.toThrow('ERROR: lost');
	});

	test('reports why it failed', async () => {
		serve({ player: refused });
		install("console.error('ERROR: gone'); process.exit(1)");
		await expect(getAudioStream(ID)).rejects.toThrow('yt-dlp (ERROR: gone)');
	});
});
