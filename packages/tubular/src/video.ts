import { firstSuccess, getJson, type FallbackOptions, type FallbackResult, type Strategy } from '@jadestudios/fetchquest';
import { callInnertube, PLAYER_CLIENTS, type PlayerClientName } from './innertube.js';
import { assertVideoId, watchUrl } from './links.js';
import type { Video } from './types.js';
import { findYtDlp, getVideoWithYtDlp } from './ytdlp.js';

export async function fetchPlayer(id: string, client: PlayerClientName, signal?: AbortSignal): Promise<any> {
	const response = await callInnertube(
		'player',
		PLAYER_CLIENTS[client],
		{ videoId: assertVideoId(id), contentCheckOk: true, racyCheckOk: true },
		signal,
	);
	const { status, reason } = response.playabilityStatus ?? {};
	if (status !== 'OK') throw new Error(reason ?? `Video is not playable (${status ?? 'no status'})`);
	// Some restricted requests are answered with a different video
	if (response.videoDetails?.videoId !== id) throw new Error('YouTube answered with a different video');
	return response;
}

async function fromPlayer(id: string, client: PlayerClientName, signal?: AbortSignal): Promise<Video> {
	const { videoDetails } = await fetchPlayer(id, client, signal);
	return {
		id,
		title: videoDetails.title,
		author: videoDetails.author ?? 'N/A',
		duration: Number(videoDetails.lengthSeconds) || 0,
		isLive: videoDetails.isLive === true,
		url: watchUrl(id),
		thumbnail: `https://i.ytimg.com/vi/${id}/hqdefault.jpg`,
	};
}

/** Works for nearly every public video, but does not include the duration. */
async function fromOembed(id: string, signal?: AbortSignal): Promise<Video> {
	const url = new URL('https://www.youtube.com/oembed');
	url.search = new URLSearchParams({ format: 'json', url: watchUrl(id) }).toString();
	const data = await getJson<{ author_name: string; thumbnail_url: string; title: string }>(url, {
		allowedHosts: ['www.youtube.com'],
		retries: 1,
		signal,
	});
	return {
		id,
		title: data.title,
		author: data.author_name,
		duration: 0,
		isLive: false,
		url: watchUrl(id),
		thumbnail: data.thumbnail_url,
	};
}

/** Gets the details of a video. */
export async function getVideo(id: string, options: FallbackOptions = {}): Promise<FallbackResult<Video>> {
	assertVideoId(id);
	const strategies: Strategy<Video>[] = (Object.keys(PLAYER_CLIENTS) as PlayerClientName[]).map((name) => ({
		name,
		run: (signal) => fromPlayer(id, name, signal),
	}));
	if (findYtDlp()) strategies.push({ name: 'yt-dlp', run: (signal) => getVideoWithYtDlp(id, signal) });
	strategies.push({ name: 'oembed', run: (signal) => fromOembed(id, signal) });
	return firstSuccess(strategies, options);
}
