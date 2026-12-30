import type { AudioPlayerError, AudioResource } from '@jadestudios/walkie';
import type { InstalledYtDlp } from '@jadestudios/roadie';
import type { SearchBackend, StreamBackend } from '@jadestudios/tubular';
import type { User } from 'discord.js';
import type { Readable } from 'node:stream';
import type { Playlist } from './Playlist.js';
import type { Queue } from './Queue.js';
import type { Song } from './Song.js';

/**
 * Opens a song somewhere other than YouTube, such as your own library. Return `null` if it is not there.
 * Any format FFmpeg understands works.
 */
export type CustomSource = (song: Song, options: { quality: 'high' | 'low'; signal: AbortSignal }) => Promise<Readable | null>;

export interface PlayerOptions {
	/** Play another upload of the same song when the requested one is unavailable. Defaults to `true`. */
	alternateUploads?: boolean;
	/**
	 * How long songs fade into each other, in milliseconds. Defaults to 0, which turns it off. Live streams and
	 * repeating a single song do not fade, and short songs fade for less.
	 */
	crossfade?: number;
	/** Extra places to get audio from, tried in order when YouTube does not work. */
	customSources?: readonly CustomSource[];
	/** Deafen the bot when it joins. Defaults to `false`. */
	deafenOnJoin?: boolean;
	/** Download yt-dlp and update it every day, unless `YTDLP_PATH` is set. Defaults to `true`. */
	installYtDlp?: boolean;
	/** Leave when everyone else has left the channel. Defaults to `true`. */
	leaveOnEmpty?: boolean;
	/** Leave when the last song ends. Defaults to `true`. */
	leaveOnEnd?: boolean;
	/** Leave when the queue is stopped. Defaults to `true`. */
	leaveOnStop?: boolean;
	/** Audio quality. Defaults to `high`. */
	quality?: 'high' | 'low';
	/** Where to search, in order. Defaults to every backend. */
	searchBackends?: readonly SearchBackend[];
	/** Where to get audio from, in order. Defaults to every backend. */
	streamBackends?: readonly StreamBackend[];
	/** Where to keep yt-dlp. Defaults to a folder named `roadie` in the user's cache folder. */
	ytDlpDirectory?: string;
	/** How long to wait before leaving, in milliseconds. Defaults to 0. */
	timeout?: number;
	/** Volume, where 200 is the original loudness. Defaults to 100. */
	volume?: number;
}

/** Player options after the defaults have been filled in. */
export type ResolvedPlayerOptions = Pick<PlayerOptions, 'searchBackends' | 'streamBackends' | 'ytDlpDirectory'> &
	Required<Omit<PlayerOptions, 'searchBackends' | 'streamBackends' | 'ytDlpDirectory'>>;

export const DefaultPlayerOptions: ResolvedPlayerOptions = {
	alternateUploads: true,
	crossfade: 0,
	customSources: [],
	deafenOnJoin: false,
	installYtDlp: true,
	leaveOnEmpty: true,
	leaveOnEnd: true,
	leaveOnStop: true,
	quality: 'high',
	timeout: 0,
	volume: 100,
};

export interface PlayOptions<T = any> {
	/** Custom data to attach to the song. */
	data?: T;
	/** FFmpeg audio filters to apply. Never pass text from your users here. */
	filters?: readonly Filter[];
	/** Insert the song after this position instead of at the end. */
	index?: number;
	requestedBy?: User;
	/** Start at the time given in the link (`?t=`). Defaults to `true`. */
	timecode?: boolean;
}

export interface PlaylistOptions<T = any> {
	/** Custom data to attach to every song. */
	data?: T;
	/** Insert the songs after this position instead of at the end. */
	index?: number;
	/** The most songs to add. Defaults to -1, which means no limit. */
	maxSongs?: number;
	requestedBy?: User;
	shuffle?: boolean;
}

export interface ProgressBarOptions {
	arrow?: string;
	block?: string;
	size?: number;
	/** Show the current time and duration. */
	time?: boolean;
}

export const DefaultProgressBarOptions: Required<ProgressBarOptions> = { time: true, size: 20, block: '=', arrow: '>' };

export interface RawSong {
	author: string;
	/** `MM:SS` or `HH:MM:SS`. */
	duration: string;
	isLive: boolean;
	name: string;
	/** Where to start, in milliseconds. */
	seekTime?: number;
	thumbnail: string;
	url: string;
}

export interface RawPlaylist {
	author: string;
	name: string;
	songs: Song[];
	type: 'album' | 'playlist';
	url: string;
}

export enum RepeatMode {
	DISABLED,
	SONG,
	QUEUE,
}

/** Describes a source that failed and was skipped in favour of the next one. */
export interface FallbackInfo {
	error: Error;
	/** The source that failed. */
	source: string;
	stage: 'details' | 'search' | 'stream';
}

export interface PlayerEvents {
	/** Everyone left the voice channel, so the bot left too. */
	channelEmpty: [queue: Queue];
	/** The bot was disconnected from the voice channel by someone. */
	clientDisconnect: [queue: Queue];
	/** The bot was undeafened while `deafenOnJoin` is on. */
	clientUndeafen: [queue: Queue];
	error: [error: string, queue: Queue, cause: Error];
	/** A source failed and the next one is being tried. */
	fallback: [queue: Queue, info: FallbackInfo];
	playlistAdd: [queue: Queue, playlist: Playlist];
	/** The queue was destroyed and can no longer be used. */
	queueDestroyed: [queue: Queue];
	/** There are no more songs to play. */
	queueEnd: [queue: Queue];
	songAdd: [queue: Queue, song: Song];
	songChanged: [queue: Queue, newSong: Song, oldSong: Song];
	/** The first song of the queue started playing. */
	songFirst: [queue: Queue, song: Song];
	/** yt-dlp could not be installed or updated. An older copy stays in use if there is one. */
	ytDlpError: [error: Error];
	/** yt-dlp is installed and up to date. */
	ytDlpReady: [tool: InstalledYtDlp];
}

export interface StreamConnectionEvents {
	/** The voice connection was closed for good. */
	destroyed: [];
	end: [resource: AudioResource<Song> | undefined];
	error: [error: AudioPlayerError];
	start: [resource: AudioResource<Song> | undefined];
}

/** An FFmpeg audio filter, such as `bass=g=15`. */
export type Filter = string;
