import { firstSuccess, getJson, getText, type FallbackOptions } from '@jadestudios/fetchquest';

export interface AppleMusicLink {
	country: string;
	/** The album or playlist id. Missing for links straight to a song. */
	listId?: string;
	kind: 'album' | 'playlist' | 'song';
	/** Only set when the link points at one song. */
	songId?: string;
}

export interface AppleMusicTrack {
	artist: string;
	/** Length in seconds, or 0 when unknown. */
	duration: number;
	id: string;
	title: string;
}

export interface AppleMusicList {
	author: string;
	kind: 'album' | 'playlist';
	name: string;
	tracks: AppleMusicTrack[];
}

/** Reads an Apple Music link. An album link with `?i=` points at a song. Returns `null` for anything else. */
export function parseLink(input: string): AppleMusicLink | null {
	const text = input.trim();
	if (!URL.canParse(text)) return null;
	const { protocol, hostname, pathname, searchParams } = new URL(text);
	if (!/^https?:$/.test(protocol) || hostname !== 'music.apple.com') return null;
	const match = /^\/([a-z]{2})\/(album|playlist|song)\/(?:[^/]+\/)?(\d{1,20}|pl\.[\w.-]{1,80})\/?$/.exec(pathname);
	if (!match) return null;
	const country = match[1]!;
	const id = match[3]!;
	const numeric = /^\d+$/.test(id);
	if (match[2] === 'song') return numeric ? { country, kind: 'song', songId: id } : null;
	if (match[2] === 'playlist') return numeric ? null : { country, kind: 'playlist', listId: id };
	if (!numeric) return null;
	const songId = searchParams.get('i');
	return songId && /^\d{1,20}$/.test(songId)
		? { country, kind: 'song', listId: id, songId }
		: { country, kind: 'album', listId: id };
}

async function readPage(link: AppleMusicLink, signal?: AbortSignal): Promise<AppleMusicList> {
	const kind = link.kind === 'playlist' ? 'playlist' : 'album';
	const html = await getText(`https://music.apple.com/${link.country}/${kind}/_/${link.listId}`, {
		allowedHosts: ['music.apple.com'],
		headers: { 'accept-language': 'en' },
		retries: 1,
		signal,
	});
	const json = /<script[^>]*id="?serialized-server-data"?[^>]*>([^<]+)<\/script>/.exec(html)?.[1];
	if (!json) throw new Error('The Apple Music page has no data');
	const parsed = JSON.parse(json);
	// The data used to be a bare array and is now wrapped in an object
	const sections: any[] = (Array.isArray(parsed) ? parsed : parsed.data)?.[0]?.data?.sections ?? [];
	const header = sections.find((section) => section.id?.includes('detail-header'))?.items?.[0];
	const items: any[] = sections.filter((section) => section.id?.startsWith('track-list - ')).flatMap((section) => section.items ?? []);
	return {
		kind,
		name: header?.title ?? 'Apple Music',
		author: header?.subtitleLinks?.[0]?.title ?? 'Apple Music',
		tracks: items
			.filter((item) => item.title && item.artistName)
			.map((item) => ({
				id: String(item.contentDescriptor?.identifiers?.storeAdamID ?? ''),
				title: item.title,
				artist: item.artistName,
				duration: (Number(item.duration) || 0) / 1_000,
			})),
	};
}

/** Apple's public catalogue API. It knows albums and songs, but not playlists. */
async function lookup(id: string, country: string, signal?: AbortSignal): Promise<AppleMusicList> {
	const url = new URL('https://itunes.apple.com/lookup');
	url.search = new URLSearchParams({ id, country, entity: 'song', limit: '200' }).toString();
	const { results } = await getJson<{ results: any[] }>(url, { allowedHosts: ['itunes.apple.com'], retries: 1, signal });
	const album = results.find((result) => result.wrapperType === 'collection');
	return {
		kind: 'album',
		name: album?.collectionName ?? 'Apple Music',
		author: album?.artistName ?? 'Apple Music',
		tracks: results
			.filter((result) => result.wrapperType === 'track' && result.kind === 'song')
			.map((result) => ({
				id: String(result.trackId),
				title: result.trackName,
				artist: result.artistName,
				duration: (Number(result.trackTimeMillis) || 0) / 1_000,
			})),
	};
}

export async function getSong(link: AppleMusicLink, options?: FallbackOptions): Promise<AppleMusicTrack> {
	const { songId, listId, country } = link;
	if (!songId) throw new TypeError('Not a link to a song');
	const pick = ({ tracks }: AppleMusicList) => {
		const track = tracks.find(({ id }) => id === songId);
		if (!track) throw new Error('The song was not found');
		return track;
	};
	const { value } = await firstSuccess(
		[
			{ name: 'lookup', run: async (signal) => pick(await lookup(songId, country, signal)) },
			...(listId ? [{ name: 'page', run: async (signal?: AbortSignal) => pick(await readPage(link, signal)) }] : []),
		],
		options,
	);
	return value;
}

export async function getList(link: AppleMusicLink, options?: FallbackOptions): Promise<AppleMusicList> {
	const { listId, country, kind } = link;
	if (!listId || kind === 'song') throw new TypeError('Not a link to an album or playlist');
	const requireTracks = (list: AppleMusicList) => {
		if (list.tracks.length === 0) throw new Error('The Apple Music list is empty or private');
		return list;
	};
	const { value } = await firstSuccess(
		[
			{ name: 'page', run: async (signal) => requireTracks(await readPage(link, signal)) },
			...(kind === 'album' ? [{ name: 'lookup', run: async (signal?: AbortSignal) => requireTracks(await lookup(listId, country, signal)) }] : []),
		],
		options,
	);
	return value;
}
