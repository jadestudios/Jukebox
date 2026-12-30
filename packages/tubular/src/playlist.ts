import { callInnertube, findAll, textOf, WEB } from './innertube.js';
import { assertPlaylistId } from './links.js';
import { parseVideos } from './parse.js';
import type { Playlist, Video } from './types.js';

export interface PlaylistOptions {
	/** The most videos to return. Pages past the limit are not requested. */
	limit?: number;
	signal?: AbortSignal | undefined;
}

/** YouTube playlists hold at most 5,000 videos, 100 to a page. */
const MAX_PAGES = 50;
const LAYOUTS = ['playlistVideoRenderer', 'lockupViewModel'] as const;

function nextToken(response: unknown): string | undefined {
	const [item] = [...findAll(response, 'continuationItemViewModel'), ...findAll(response, 'continuationItemRenderer')];
	const token = findAll(item, 'token')[0];
	return typeof token === 'string' ? token : undefined;
}

/** Mixes are generated for the viewer and only exist next to a video. */
async function getMix(id: string, limit: number, signal?: AbortSignal): Promise<Playlist> {
	const response = await callInnertube('next', WEB, { playlistId: id }, signal);
	const panel = response.contents?.twoColumnWatchNextResults?.playlist?.playlist;
	return {
		id,
		title: textOf(panel?.title) || panel?.title || 'YouTube Mix',
		author: 'YouTube Mix',
		url: `https://www.youtube.com/playlist?list=${id}`,
		videos: parseVideos(panel, 'playlistPanelVideoRenderer').slice(0, limit),
	};
}

export async function getPlaylist(id: string, options: PlaylistOptions = {}): Promise<Playlist> {
	const { limit = Number.POSITIVE_INFINITY, signal } = options;
	assertPlaylistId(id);
	let playlist: Playlist;
	if (id.startsWith('RD') && !id.startsWith('RDCLAK')) {
		playlist = await getMix(id, limit, signal);
	} else {
		let response = await callInnertube('browse', WEB, { browseId: `VL${id}` }, signal);
		const { header, metadata } = response;
		const byline = findAll(header, 'avatarStackViewModel').map((stack) => textOf(stack.text))[0] ?? '';
		const videos: Video[] = parseVideos(response.contents, ...LAYOUTS);
		const seen = new Set<string>();
		for (let page = 1; page < MAX_PAGES && videos.length < limit; page++) {
			const token = nextToken(page === 1 ? response.contents : response.onResponseReceivedActions);
			if (!token || seen.has(token)) break;
			seen.add(token);
			response = await callInnertube('browse', WEB, { continuation: token }, signal);
			// Only this part holds the new page; the rest repeats the first one
			videos.push(...parseVideos(response.onResponseReceivedActions, ...LAYOUTS));
		}

		playlist = {
			id,
			title: metadata?.playlistMetadataRenderer?.title ?? 'YouTube Playlist',
			author: byline.replace(/^by /, '') || 'YouTube',
			url: `https://www.youtube.com/playlist?list=${id}`,
			videos: videos.slice(0, limit),
		};
	}

	if (playlist.videos.length === 0) throw new Error('The playlist is empty, private or does not exist');
	return playlist;
}
