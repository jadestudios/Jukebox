import * as apple from '@jadestudios/applejack';
import * as spotify from '@jadestudios/spotter';
import { parseLink } from '@jadestudios/tubular';
import { ChannelType, type GuildBasedChannel, type StageChannel, type VoiceChannel } from 'discord.js';
import type { Playlist } from './Playlist.js';
import type { Queue } from './Queue.js';
import { resolveLink, resolvePlaylist, resolveSong, searchSongs, shuffle } from './resolver.js';
import type { Song } from './Song.js';
import { msToTime, timeToMs } from './time.js';
import type { PlaylistOptions, PlayOptions } from './types.js';

export type Provider = 'apple-music' | 'spotify' | 'youtube';

/** Helpers for building commands. */
export const Utils = {
	/** Which service a link to a song belongs to, or `null` if it is not one. */
	getSongProvider(url: string): Provider | null {
		if (parseLink(url)?.videoId) return 'youtube';
		if (spotify.parseLink(url)?.kind === 'track') return 'spotify';
		return apple.parseLink(url)?.kind === 'song' ? 'apple-music' : null;
	},

	/** Which service a link to a playlist or album belongs to, or `null` if it is not one. */
	getListProvider(url: string): Provider | null {
		if (parseLink(url)?.playlistId) return 'youtube';
		const spotifyKind = spotify.parseLink(url)?.kind;
		if (spotifyKind && spotifyKind !== 'track') return 'spotify';
		const appleKind = apple.parseLink(url)?.kind;
		return appleKind && appleKind !== 'song' ? 'apple-music' : null;
	},

	/** Gets the video id from a YouTube link. */
	parseVideo: (url: string): string | null => parseLink(url)?.videoId ?? null,

	/** Gets the start time from a YouTube link, in seconds. */
	parseVideoTimecode: (url: string): number | null => parseLink(url)?.startTime ?? null,

	/** Gets the playlist id from a YouTube link. */
	parsePlaylist: (url: string): string | null => parseLink(url)?.playlistId ?? null,

	/** Searches for songs without adding them to the queue. */
	search: (query: string, options: PlayOptions, queue: Queue, limit?: number): Promise<Song[]> =>
		searchSongs(query, options, queue, limit),

	/** Resolves a link to a song, or `null` if it is not one. */
	link: (url: string, options: PlayOptions, queue: Queue): Promise<Song | null> => resolveLink(url, options, queue),

	/** Finds the best song for a link or search. */
	best: (search: Song | string, options: PlayOptions, queue: Queue): Promise<Song> => resolveSong(search, options, queue),

	/** Resolves a link to a playlist or album. */
	playlist: (search: Playlist | string, options: PlaylistOptions, queue: Queue): Promise<Playlist> =>
		resolvePlaylist(search, options, queue),

	shuffle,
	msToTime,
	timeToMs,

	isVoiceChannel: (channel: GuildBasedChannel): channel is StageChannel | VoiceChannel =>
		channel.type === ChannelType.GuildVoice || channel.type === ChannelType.GuildStageVoice,

	isStageVoiceChannel: (channel: GuildBasedChannel): channel is StageChannel =>
		channel.type === ChannelType.GuildStageVoice,
};
