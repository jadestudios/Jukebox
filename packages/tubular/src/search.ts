import { firstSuccess, getText, type FallbackOptions, type FallbackResult, type Strategy } from '@jadestudios/fetchquest';
import { callInnertube, WEB, WEB_MUSIC } from './innertube.js';
import { parseVideos } from './parse.js';
import type { Video } from './types.js';
import { findYtDlp, searchWithYtDlp } from './ytdlp.js';

/** Search filters, as encoded by YouTube: videos only, and songs only. */
const VIDEOS_ONLY = 'EgIQAQ==';
const SONGS_ONLY = 'EgWKAQIIAWoKEAMQBBAJEAoQBQ==';

export type SearchBackend = 'music' | 'web' | 'web-page' | 'yt-dlp';
export const SEARCH_BACKENDS: readonly SearchBackend[] = ['web', 'web-page', 'music', 'yt-dlp'];

const INITIAL_DATA = 'var ytInitialData = ';

/** Extracts the JSON that a YouTube page embeds for its own scripts. */
export function readInitialData(html: string): unknown {
	const start = html.indexOf(INITIAL_DATA);
	const end = start === -1 ? -1 : html.indexOf(';</script>', start);
	if (end === -1) throw new Error('The YouTube page has no data');
	return JSON.parse(html.slice(start + INITIAL_DATA.length, end));
}

const RUNNERS: Record<SearchBackend, (query: string, limit: number, signal?: AbortSignal) => Promise<Video[]>> = {
	async web(query, _limit, signal) {
		return parseVideos(await callInnertube('search', WEB, { query, params: VIDEOS_ONLY }, signal), 'videoRenderer', 'lockupViewModel');
	},
	async 'web-page'(query, _limit, signal) {
		const url = new URL('https://www.youtube.com/results');
		url.search = new URLSearchParams({ search_query: query, sp: VIDEOS_ONLY, hl: 'en' }).toString();
		const html = await getText(url, { allowedHosts: ['www.youtube.com'], retries: 1, signal });
		return parseVideos(readInitialData(html), 'videoRenderer', 'lockupViewModel');
	},
	async music(query, _limit, signal) {
		const response = await callInnertube('search', WEB_MUSIC, { query, params: SONGS_ONLY }, signal);
		return parseVideos(response, 'musicResponsiveListItemRenderer');
	},
	'yt-dlp': searchWithYtDlp,
};

export interface SearchOptions extends FallbackOptions {
	/** Which backends to use, in order. Defaults to all of them. */
	backends?: readonly SearchBackend[];
	limit?: number;
}

/**
 * Searches YouTube for videos. A backend that fails or finds nothing is followed by the next one.
 */
export async function search(query: string, options: SearchOptions = {}): Promise<FallbackResult<Video[]>> {
	const { backends = SEARCH_BACKENDS, limit = 5, ...fallback } = options;
	const text = query.trim().slice(0, 500);
	if (!text) throw new TypeError('The search query is empty');
	const strategies: Strategy<Video[]>[] = backends
		.filter((name) => name !== 'yt-dlp' || findYtDlp())
		.map((name) => ({
			name,
			async run(signal) {
				const videos = await RUNNERS[name](text, limit, signal);
				if (videos.length === 0) throw new Error('No results');
				return videos.slice(0, limit);
			},
		}));
	return firstSuccess(strategies, fallback);
}
