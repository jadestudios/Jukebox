import { afterEach, describe, expect, test, vi } from 'vitest';
import { getList, getTrack, parseLink } from '../src/index.js';

const ID = '4cOdK2wGLETKBW3PvgPWqT';
const embed = (entity: unknown) =>
	`<html><script id="__NEXT_DATA__" type="application/json">${JSON.stringify({ props: { pageProps: { state: { data: { entity } } } } })}</script></html>`;
const serve = (pages: Record<string, string>) =>
	vi.stubGlobal('fetch', async (url: URL) => new Response(pages[url.pathname] ?? '', { status: pages[url.pathname] ? 200 : 404 }));

afterEach(() => vi.unstubAllGlobals());

describe('parseLink', () => {
	test.each([
		[`https://open.spotify.com/track/${ID}`, 'track'],
		[`https://open.spotify.com/track/${ID}?si=abc`, 'track'],
		[`https://open.spotify.com/intl-de/album/${ID}`, 'album'],
		[`https://open.spotify.com/embed/playlist/${ID}`, 'playlist'],
		[`spotify:track:${ID}`, 'track'],
	])('reads %s', (link, kind) => expect(parseLink(link)).toEqual({ kind, id: ID }));

	test.each([
		'never gonna give you up',
		`https://evil.test/open.spotify.com/track/${ID}`,
		`https://open.spotify.com.evil.test/track/${ID}`,
		`https://open.spotify.com/artist/${ID}`,
		'https://open.spotify.com/track/../../x',
	])('ignores %s', (link) => expect(parseLink(link)).toBeNull());
});

describe('getTrack', () => {
	const link = { kind: 'track', id: ID } as const;

	test('reads the embedded player', async () => {
		serve({ [`/embed/track/${ID}`]: embed({ title: 'Song', artists: [{ name: 'A' }, { name: 'B' }], duration: 213_560 }) });
		expect(await getTrack(link)).toEqual({ title: 'Song', artist: 'A, B', duration: 213.56 });
	});

	test('falls back to the link preview', async () => {
		serve({
			[`/embed/track/${ID}`]: '<html></html>',
			[`/track/${ID}`]:
				'<meta property="og:title" content="Rock &amp; Roll"/><meta property="og:description" content="Led Zeppelin · IV · Song · 1971"/>',
		});
		const onFailure = vi.fn();
		expect(await getTrack(link, { onFailure })).toEqual({ title: 'Rock & Roll', artist: 'Led Zeppelin', duration: 0 });
		expect(onFailure).toHaveBeenCalledOnce();
	});

	test('fails when nothing works', async () => {
		serve({});
		await expect(getTrack(link)).rejects.toThrow('Every strategy failed');
	});
});

test('getList reads tracks and leaves out podcast episodes', async () => {
	serve({
		[`/embed/playlist/${ID}`]: embed({
			name: 'Mix',
			subtitle: 'Someone',
			trackList: [
				{ title: 'One', subtitle: 'A', duration: 1_000, entityType: 'track' },
				{ title: 'Talk', subtitle: 'B', duration: 1_000, entityType: 'episode' },
			],
		}),
	});
	expect(await getList({ kind: 'playlist', id: ID })).toEqual({
		kind: 'playlist',
		name: 'Mix',
		author: 'Someone',
		tracks: [{ title: 'One', artist: 'A', duration: 1 }],
	});
	await expect(getList({ kind: 'track', id: ID })).rejects.toThrow(TypeError);
});
