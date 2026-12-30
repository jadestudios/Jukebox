const VIDEO_ID = /^[\w-]{11}$/;
const PLAYLIST_ID = /^[\w-]{2,64}$/;
const HOSTS = new Set(['youtube.com', 'www.youtube.com', 'm.youtube.com', 'music.youtube.com', 'www.youtube-nocookie.com']);
const PATH_PREFIXES = new Set(['embed', 'live', 'shorts', 'v']);

export interface YouTubeLink {
	playlistId?: string;
	/** Start time from the `t` or `start` parameter, in seconds. */
	startTime?: number;
	videoId?: string;
}

function parseStartTime(value: string | null): number | undefined {
	const match = value ? /^(?:(\d{1,3})h)?(?:(\d{1,5})m)?(?:(\d{1,7})s?)?$/.exec(value) : null;
	if (!match) return undefined;
	const [, hours = 0, minutes = 0, seconds = 0] = match;
	return Number(hours) * 3_600 + Number(minutes) * 60 + Number(seconds);
}

/**
 * Reads the video and playlist from a YouTube link. Returns `null` for anything else, including plain text.
 */
export function parseLink(input: string): YouTubeLink | null {
	const text = input.trim();
	const candidate = /^(?:(?:www|m|music)\.)?(?:youtube\.com|youtu\.be)\//i.test(text) ? `https://${text}` : text;
	if (!/^https?:\/\//i.test(candidate) || !URL.canParse(candidate)) return null;
	const { hostname, pathname, searchParams } = new URL(candidate);

	const [first = '', second = ''] = pathname.split('/').slice(1);
	let videoId: string | null = null;
	if (hostname === 'youtu.be') videoId = first;
	else if (!HOSTS.has(hostname)) return null;
	else if (first === 'watch') videoId = searchParams.get('v');
	else if (PATH_PREFIXES.has(first)) videoId = second;

	const link: YouTubeLink = {};
	if (videoId && VIDEO_ID.test(videoId)) link.videoId = videoId;
	const playlistId = searchParams.get('list');
	if (playlistId && PLAYLIST_ID.test(playlistId)) link.playlistId = playlistId;
	const startTime = parseStartTime(searchParams.get('t') ?? searchParams.get('start'));
	if (startTime !== undefined) link.startTime = startTime;
	return link.videoId || link.playlistId ? link : null;
}

export function assertVideoId(id: string): string {
	if (!VIDEO_ID.test(id)) throw new TypeError('Invalid YouTube video id');
	return id;
}

export function assertPlaylistId(id: string): string {
	if (!PLAYLIST_ID.test(id)) throw new TypeError('Invalid YouTube playlist id');
	return id;
}

export const watchUrl = (id: string) => `https://www.youtube.com/watch?v=${id}`;
