import { afterEach, describe, expect, test, vi } from 'vitest';
import { getList, getSong, parseLink } from '../src/index.js';

const track = (id: string, title: string) => ({
	title,
	artistName: 'Rick Astley',
	duration: 213_573,
	contentDescriptor: { identifiers: { storeAdamID: id } },
});
const data = [
	{
		data: {
			sections: [
				{ id: 'album-detail-header-section - 1', items: [{ title: 'Album', subtitleLinks: [{ title: 'Rick Astley' }] }] },
				{ id: 'track-list - 1', items: [track('10', 'One'), track('20', 'Two')] },
				{ id: 'track-list-section - 1', items: [{ title: 'Footer' }] },
			],
		},
	},
];
const page = (content: unknown) =>
	`<script type="application/json" id="serialized-server-data">${JSON.stringify(content)}</script>`;
const lookup = JSON.stringify({
	results: [
		{ wrapperType: 'collection', collectionName: 'Album', artistName: 'Rick Astley' },
		{ wrapperType: 'track', kind: 'song', trackId: 20, trackName: 'Two', artistName: 'Rick Astley', trackTimeMillis: 1_000 },
	],
});
const serve = (hosts: Record<string, string>) =>
	vi.stubGlobal('fetch', async (url: URL) => new Response(hosts[url.hostname] ?? '', { status: hosts[url.hostname] ? 200 : 404 }));

afterEach(() => vi.unstubAllGlobals());

describe('parseLink', () => {
	test.each([
		['https://music.apple.com/us/album/name/1?i=20', { country: 'us', kind: 'song', listId: '1', songId: '20' }],
		['https://music.apple.com/us/album/name/1', { country: 'us', kind: 'album', listId: '1' }],
		['https://music.apple.com/us/album/1', { country: 'us', kind: 'album', listId: '1' }],
		['https://music.apple.com/de/song/name/20', { country: 'de', kind: 'song', songId: '20' }],
		['https://music.apple.com/us/playlist/hits/pl.f4d1', { country: 'us', kind: 'playlist', listId: 'pl.f4d1' }],
	])('reads %s', (link, expected) => expect(parseLink(link)).toEqual(expected));

	test.each([
		'some words',
		'https://music.apple.com.evil.test/us/album/name/1',
		'https://music.apple.com/us/artist/name/1',
		'https://music.apple.com/us/playlist/hits/1',
	])('ignores %s', (link) => expect(parseLink(link)).toBeNull());
});

const album = { country: 'us', kind: 'album', listId: '1' } as const;
const song = { country: 'us', kind: 'song', listId: '1', songId: '20' } as const;

describe('getList', () => {
	test.each([
		['wrapped', { data }],
		['bare', data],
	])('reads %s page data', async (_name, content) => {
		serve({ 'music.apple.com': page(content) });
		const list = await getList(album);
		expect(list).toMatchObject({ name: 'Album', author: 'Rick Astley', kind: 'album' });
		expect(list.tracks.map(({ title }) => title)).toEqual(['One', 'Two']);
	});

	test('falls back to the catalogue for albums', async () => {
		serve({ 'itunes.apple.com': lookup });
		expect((await getList(album)).tracks).toEqual([{ id: '20', title: 'Two', artist: 'Rick Astley', duration: 1 }]);
	});
});

describe('getSong', () => {
	test('picks the linked song, not the first of the album', async () => {
		serve({ 'music.apple.com': page({ data }) });
		expect((await getSong(song)).title).toBe('Two');
	});

	test('uses the catalogue first', async () => {
		serve({ 'itunes.apple.com': lookup });
		expect((await getSong(song)).duration).toBe(1);
	});

	test('fails when the song is not on the album', async () => {
		serve({ 'music.apple.com': page({ data }) });
		await expect(getSong({ ...song, songId: '99' })).rejects.toThrow('not found');
	});
});
