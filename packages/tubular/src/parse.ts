import { findAll, parseDuration, textOf } from './innertube.js';
import { watchUrl } from './links.js';
import type { Video } from './types.js';

const thumbnailOf = (id: string) => `https://i.ytimg.com/vi/${id}/hqdefault.jpg`;

function video(id: string, title: string, author: string, duration: number, isLive: boolean): Video {
	return { id, title, author: author || 'N/A', duration, isLive, url: watchUrl(id), thumbnail: thumbnailOf(id) };
}

/** Parses the renderers used by search results, older playlists and mixes. */
function fromRenderer(item: any): Video | null {
	const title = textOf(item?.title);
	if (typeof item?.videoId !== 'string' || !title || item.upcomingEventData) return null;
	const duration = parseDuration(textOf(item.lengthText));
	const isLive = findAll(item.badges, 'style').includes('BADGE_STYLE_TYPE_LIVE_NOW');
	return video(item.videoId, title, textOf(item.ownerText ?? item.shortBylineText ?? item.longBylineText), duration, isLive);
}

function fromLockup(item: any): Video | null {
	const metadata = item?.metadata?.lockupMetadataViewModel;
	const title = textOf(metadata?.title);
	if (item?.contentType !== 'LOCKUP_CONTENT_TYPE_VIDEO' || typeof item.contentId !== 'string' || !title) return null;
	const rows = metadata.metadata?.contentMetadataViewModel?.metadataRows;
	const badges = findAll(item.contentImage, 'thumbnailBadgeViewModel');
	const duration = badges.map((badge) => parseDuration(badge.text ?? '')).find((length) => length > 0) ?? 0;
	const isLive = badges.some((badge) => badge.badgeStyle === 'THUMBNAIL_OVERLAY_BADGE_STYLE_LIVE');
	return video(item.contentId, title, textOf(rows?.[0]?.metadataParts?.[0]?.text), duration, isLive);
}

function fromMusic(item: any): Video | null {
	const id = item?.playlistItemData?.videoId;
	const columns = (item?.flexColumns ?? []).map((column: any) =>
		textOf(column.musicResponsiveListItemFlexColumnRenderer?.text),
	);
	if (typeof id !== 'string' || !columns[0]) return null;
	const details = (columns[1] ?? '').split(' • ');
	return video(id, columns[0], details[0] ?? '', parseDuration(details.at(-1) ?? ''), false);
}

const PARSERS = {
	videoRenderer: fromRenderer,
	playlistVideoRenderer: fromRenderer,
	playlistPanelVideoRenderer: fromRenderer,
	lockupViewModel: fromLockup,
	musicResponsiveListItemRenderer: fromMusic,
} as const;

/** Collects the videos in a response, whichever layout it uses. */
export function parseVideos(response: unknown, ...kinds: (keyof typeof PARSERS)[]): Video[] {
	return kinds
		.flatMap((kind) => findAll(response, kind).map((item) => PARSERS[kind](item)))
		.filter((item): item is Video => item !== null);
}
