import * as apple from '@jadestudios/applejack';
import * as spotify from '@jadestudios/spotter';
import {
	getAudioStream,
	getPlaylist,
	getVideo,
	parseLink,
	search as searchYouTube,
	type AudioStream,
	type Video,
} from '@jadestudios/tubular';
import { JukeboxError, JukeboxErrors, toJukeboxError } from './errors.js';
import { Playlist } from './Playlist.js';
import type { Queue } from './Queue.js';
import { Song } from './Song.js';
import { msToTime } from './time.js';
import type { FallbackInfo, PlaylistOptions, PlayOptions } from './types.js';

/** Finds songs, playlists and audio, moving on to the next source whenever one fails. */

const CACHE_SIZE = 500;
const CACHE_LIFETIME = 10 * 60_000;
/** How many tracks of a Spotify or Apple Music list are looked up at once. */
const LOOKUP_CONCURRENCY = 5;
const SEARCH_LIMIT = 5;
const MAX_ALTERNATES = 3;

interface Track {
	artist: string;
	duration: number;
	title: string;
}

const searchCache = new Map<string, { expires: number; videos: Video[] }>();

function reporter(queue: Queue, stage: FallbackInfo['stage']) {
	return ({ name, error }: { error: Error; name: string }) =>
		void queue.player.emit('fallback', queue, { stage, source: name, error });
}

async function searchVideos(query: string, queue: Queue, limit = SEARCH_LIMIT, signal?: AbortSignal): Promise<Video[]> {
	const { searchBackends } = queue.options;
	const key = JSON.stringify([query.trim().toLowerCase(), limit, searchBackends]);
	const cached = searchCache.get(key);
	if (cached && cached.expires > Date.now()) return cached.videos;

	const { value } = await searchYouTube(query, {
		limit,
		...(searchBackends ? { backends: searchBackends } : {}),
		signal,
		onFailure: reporter(queue, 'search'),
	});
	searchCache.delete(key);
	searchCache.set(key, { videos: value, expires: Date.now() + CACHE_LIFETIME });
	if (searchCache.size > CACHE_SIZE) searchCache.delete(searchCache.keys().next().value!);
	return value;
}

export function clearSearchCache(): void {
	searchCache.clear();
}

function toSong(video: Video, queue: Queue, requestedBy: PlayOptions['requestedBy'], seekTime = 0): Song {
	return new Song(
		{
			name: video.title,
			author: video.author,
			url: video.url,
			duration: msToTime(video.duration * 1_000),
			isLive: video.isLive,
			thumbnail: video.thumbnail,
			seekTime,
		},
		queue,
		requestedBy,
	);
}

/** Whether two lengths, in seconds, could belong to the same recording. */
const isSameLength = (a: number, b: number) => Math.abs(a - b) <= 7;

/** Finds the video for a track from another service. The search ranks best, unless its length is clearly off. */
async function matchTrack(track: Track, queue: Queue): Promise<Video> {
	const videos = await searchVideos(`${track.artist} - ${track.title}`, queue);
	return (track.duration > 0 ? videos.find(({ duration }) => isSameLength(duration, track.duration)) : undefined) ?? videos[0]!;
}

async function mapLimited<T, R>(items: readonly T[], limit: number, map: (item: T) => Promise<R>): Promise<R[]> {
	const results = new Array<R>(items.length);
	const pending = items.entries();
	const work = async () => {
		for (const [index, item] of pending) results[index] = await map(item);
	};
	await Promise.all(Array.from({ length: Math.min(limit, items.length) }, work));
	return results;
}

export async function searchSongs(query: string, options: PlayOptions, queue: Queue, limit?: number): Promise<Song[]> {
	try {
		const videos = await searchVideos(query, queue, limit);
		return videos.map((video) => toSong(video, queue, options.requestedBy));
	} catch (error) {
		throw toJukeboxError(error, JukeboxErrors.SEARCH_NULL);
	}
}

/** Resolves a link to one song. Returns `null` when the text is not such a link. */
export async function resolveLink(input: string, options: PlayOptions, queue: Queue): Promise<Song | null> {
	const { requestedBy, timecode = true } = options;

	const youtubeLink = parseLink(input);
	if (youtubeLink?.videoId) {
		try {
			const { value } = await getVideo(youtubeLink.videoId, { onFailure: reporter(queue, 'details') });
			return toSong(value, queue, requestedBy, timecode ? (youtubeLink.startTime ?? 0) * 1_000 : 0);
		} catch (error) {
			throw toJukeboxError(error, JukeboxErrors.SEARCH_NULL);
		}
	}

	const spotifyLink = spotify.parseLink(input);
	if (spotifyLink?.kind === 'track') {
		try {
			const track = await spotify.getTrack(spotifyLink, { onFailure: reporter(queue, 'details') });
			return toSong(await matchTrack(track, queue), queue, requestedBy);
		} catch (error) {
			throw toJukeboxError(error, JukeboxErrors.INVALID_SPOTIFY);
		}
	}

	const appleLink = apple.parseLink(input);
	if (appleLink?.kind === 'song') {
		try {
			const track = await apple.getSong(appleLink, { onFailure: reporter(queue, 'details') });
			return toSong(await matchTrack(track, queue), queue, requestedBy);
		} catch (error) {
			throw toJukeboxError(error, JukeboxErrors.INVALID_APPLE);
		}
	}

	return null;
}

export async function resolveSong(input: Song | string, options: PlayOptions, queue: Queue): Promise<Song> {
	if (input instanceof Song) return input;
	const song = (await resolveLink(input, options, queue)) ?? (await searchSongs(input, options, queue))[0];
	if (!song) throw new JukeboxError(JukeboxErrors.UNKNOWN_SONG);
	return song;
}

export function shuffle<T>(items: readonly T[]): T[] {
	const result = [...items];
	for (let i = result.length - 1; i > 0; i--) {
		const j = Math.floor(Math.random() * (i + 1));
		[result[i], result[j]] = [result[j]!, result[i]!];
	}

	return result;
}

export async function resolvePlaylist(
	input: Playlist | string,
	options: PlaylistOptions,
	queue: Queue,
): Promise<Playlist> {
	if (input instanceof Playlist) return input;
	const { maxSongs = -1, requestedBy, data } = options;
	const limit = maxSongs < 0 ? Number.POSITIVE_INFINITY : maxSongs;

	try {
		let list: { author: string; name: string; type: 'album' | 'playlist'; videos: Video[] };
		const playlistId = parseLink(input)?.playlistId;
		if (playlistId) {
			const { title, author, videos } = await getPlaylist(playlistId, { limit });
			list = { name: title, author, type: 'playlist', videos };
		} else {
			const spotifyLink = spotify.parseLink(input);
			const appleLink = apple.parseLink(input);
			const onFailure = reporter(queue, 'details');
			let source;
			if (spotifyLink && spotifyLink.kind !== 'track') source = await spotify.getList(spotifyLink, { onFailure });
			else if (appleLink && appleLink.kind !== 'song') source = await apple.getList(appleLink, { onFailure });
			else throw new Error('Not a link to a playlist');
			const videos = await mapLimited(source.tracks.slice(0, limit), LOOKUP_CONCURRENCY, async (track) =>
				// One missing track should not cost the rest of the list
				matchTrack(track, queue).catch(() => null),
			);
			list = { ...source, type: source.kind, videos: videos.filter((video) => video !== null) };
		}

		if (list.videos.length === 0) throw new Error('No playable songs were found');
		const songs = list.videos.map((video) => {
			const song = toSong(video, queue, requestedBy);
			if (data !== undefined) song.setData(data);
			return song;
		});
		return new Playlist(
			{ name: list.name, author: list.author, type: list.type, url: input, songs: options.shuffle ? shuffle(songs) : songs },
			queue,
			requestedBy,
		);
	} catch (error) {
		throw toJukeboxError(error, JukeboxErrors.INVALID_PLAYLIST);
	}
}

const wordsOf = (text: string) => new Set(text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []);

/** Whether a video is likely to be another upload of the same song. */
export function isAlternate(song: Song, video: Video): boolean {
	if (video.isLive || video.duration === 0) return false;
	const length = song.milliseconds / 1_000;
	if (length > 0 && !isSameLength(video.duration, length)) return false;
	const wanted = wordsOf(song.name);
	const found = wordsOf(`${video.title} ${video.author}`);
	const shared = [...wanted].filter((word) => found.has(word)).length;
	return wanted.size > 0 && shared / wanted.size >= 0.5;
}

/**
 * Opens the audio of a song: first the requested upload through every backend, then the custom sources, then
 * other uploads of it on YouTube.
 */
export async function openSong(song: Song, queue: Queue, signal: AbortSignal): Promise<AudioStream> {
	const id = parseLink(song.url)?.videoId;
	if (!id) throw new JukeboxError(JukeboxErrors.STREAM_UNAVAILABLE, new Error(`Unsupported address: ${song.url}`));
	const { quality, streamBackends, alternateUploads, customSources } = queue.options;
	const openVideo = async (videoId: string) => {
		const { value } = await getAudioStream(videoId, {
			quality,
			isLive: song.isLive,
			...(streamBackends ? { backends: streamBackends } : {}),
			signal,
			onFailure: reporter(queue, 'stream'),
		});
		return value;
	};

	song.alternateUrl = undefined;
	await queue.player.ytDlp?.whenAvailable(signal);
	try {
		return await openVideo(id);
	} catch (error) {
		signal.throwIfAborted();
		for (const open of customSources) {
			try {
				const source = await open(song, { quality, signal });
				if (source) return { source, format: 'unknown' };
			} catch (cause) {
				signal.throwIfAborted();
				reporter(queue, 'stream')({ name: open.name || 'custom', error: cause instanceof Error ? cause : new Error(String(cause)) });
			}
		}

		if (alternateUploads && !song.isLive) {
			const videos = await searchVideos(`${song.author} - ${song.name}`, queue, 10, signal).catch(() => []);
			signal.throwIfAborted();
			for (const video of videos.filter((item) => item.id !== id && isAlternate(song, item)).slice(0, MAX_ALTERNATES)) {
				try {
					const stream = await openVideo(video.id);
					song.alternateUrl = video.url;
					return stream;
				} catch {
					signal.throwIfAborted();
				}
			}
		}

		throw new JukeboxError(JukeboxErrors.STREAM_UNAVAILABLE, error);
	}
}
