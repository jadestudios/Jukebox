import { firstSuccess, getText, type FallbackOptions, type RequestOptions } from '@jadestudios/fetchquest';

export type SpotifyKind = 'album' | 'playlist' | 'track';

export interface SpotifyLink {
	id: string;
	kind: SpotifyKind;
}

export interface SpotifyTrack {
	artist: string;
	/** Length in seconds, or 0 when unknown. */
	duration: number;
	title: string;
}

export interface SpotifyList {
	author: string;
	kind: 'album' | 'playlist';
	name: string;
	/** Spotify's public page lists at most the first 100 tracks. */
	tracks: SpotifyTrack[];
}

const LINK = /^(?:https?:\/\/(?:open|embed)\.spotify\.com\/(?:intl-[a-z-]{2,7}\/)?(?:embed\/)?|spotify:)(album|playlist|track)[/:]([A-Za-z0-9]{22})(?:[/?#]|$)/;

/** Reads a Spotify link or URI. Returns `null` for anything else. */
export function parseLink(input: string): SpotifyLink | null {
	const match = LINK.exec(input.trim());
	return match ? { kind: match[1] as SpotifyKind, id: match[2]! } : null;
}

const request = (signal?: AbortSignal): RequestOptions => ({
	allowedHosts: ['open.spotify.com'],
	headers: { 'accept-language': 'en' },
	retries: 1,
	signal,
});

/** Reads the data that the embedded player loads itself from. */
async function getEntity({ kind, id }: SpotifyLink, signal?: AbortSignal): Promise<any> {
	const html = await getText(`https://open.spotify.com/embed/${kind}/${id}`, request(signal));
	const json = /<script id="__NEXT_DATA__"[^>]*>([^<]+)<\/script>/.exec(html)?.[1];
	const entity = json ? JSON.parse(json).props?.pageProps?.state?.data?.entity : undefined;
	if (!entity) throw new Error('The Spotify page has no data');
	return entity;
}

const ENTITIES: Record<string, string> = { amp: '&', apos: "'", gt: '>', lt: '<', quot: '"' };

function decodeEntities(text: string): string {
	return text.replace(/&(?:#(\d{1,7})|#x([\da-f]{1,6})|(\w{1,8}));/gi, (whole, dec, hex, name) => {
		if (name) return ENTITIES[name] ?? whole;
		const code = dec ? Number(dec) : Number.parseInt(hex, 16);
		return code <= 0x10ffff ? String.fromCodePoint(code) : whole;
	});
}

/** Reads a track from the page's link preview. */
async function getTrackPreview({ id }: SpotifyLink, signal?: AbortSignal): Promise<SpotifyTrack> {
	const html = await getText(`https://open.spotify.com/track/${id}`, request(signal));
	const read = (property: string) => {
		const content = new RegExp(`<meta property="og:${property}" content="([^"]*)"`).exec(html)?.[1];
		return content === undefined ? undefined : decodeEntities(content);
	};
	const title = read('title');
	const artist = read('description')?.split(' · ')[0];
	if (!title || !artist) throw new Error('The Spotify page has no preview');
	return { title, artist, duration: 0 };
}

export async function getTrack(link: SpotifyLink, options?: FallbackOptions): Promise<SpotifyTrack> {
	if (link.kind !== 'track') throw new TypeError('Not a link to a track');
	const { value } = await firstSuccess<SpotifyTrack>(
		[
			{
				name: 'embed',
				async run(signal) {
					const { title, artists, duration } = await getEntity(link, signal);
					if (!title || !artists?.length) throw new Error('The Spotify track has no details');
					return {
						title,
						artist: artists.map((artist: { name: string }) => artist.name).join(', '),
						duration: (Number(duration) || 0) / 1_000,
					};
				},
			},
			{ name: 'preview', run: (signal) => getTrackPreview(link, signal) },
		],
		options,
	);
	return value;
}

export async function getList(link: SpotifyLink, options: FallbackOptions = {}): Promise<SpotifyList> {
	if (link.kind === 'track') throw new TypeError('Not a link to an album or playlist');
	const entity = await getEntity(link, options.signal);
	const tracks: SpotifyTrack[] = (entity.trackList ?? [])
		.filter((track: any) => track?.title && track.entityType !== 'episode')
		.map((track: any) => ({
			title: track.title,
			artist: track.subtitle ?? '',
			duration: (Number(track.duration) || 0) / 1_000,
		}));
	if (tracks.length === 0) throw new Error('The Spotify list is empty or private');
	return { kind: link.kind, name: entity.name ?? 'Spotify', author: entity.subtitle ?? 'Spotify', tracks };
}
