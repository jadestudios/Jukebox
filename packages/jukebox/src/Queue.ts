import {
	entersState,
	joinVoiceChannel,
	StreamType,
	VoiceConnectionStatus,
	type AudioResource,
	type DiscordGatewayAdapterCreator,
} from '@jadestudios/walkie';
import { ChannelType, type Guild, type GuildChannelResolvable } from 'discord.js';
import { Deck, Track } from './Deck.js';
import { JukeboxError, JukeboxErrors, toJukeboxError } from './errors.js';
import { decodeWebm, transcode } from './Filters.js';
import type { Player } from './Player.js';
import type { Playlist } from './Playlist.js';
import { ProgressBar } from './ProgressBar.js';
import { openSong, resolvePlaylist, resolveSong, shuffle } from './resolver.js';
import type { Song } from './Song.js';
import { isValidVolume, StreamConnection } from './StreamConnection.js';
import {
	DefaultPlayerOptions,
	RepeatMode,
	type PlayerOptions,
	type PlaylistOptions,
	type PlayOptions,
	type ResolvedPlayerOptions,
	type ProgressBarOptions,
} from './types.js';

/** The longest crossfade, in milliseconds. */
const MAX_CROSSFADE = 30_000;
/** How long before the crossfade the next song is opened, in milliseconds. */
const PREPARE_TIME = 20_000;

/** The song after the current one, opened early so that it can fade in. */
interface Prepared {
	abort: AbortController;
	song: Song;
	/** The audio once it is open, or `undefined` if that failed. */
	track: Promise<Track | undefined>;
	/** Set as soon as `track` is resolved. */
	opened?: Track;
}

/**
 * The songs of one guild. The first song is the one that is playing.
 */
export class Queue<T = any> {
	public connection: StreamConnection | undefined;

	public songs: Song[] = [];

	public isPlaying = false;

	public data?: T;

	public options: ResolvedPlayerOptions;

	public repeatMode: RepeatMode = RepeatMode.DISABLED;

	public destroyed = false;

	private joining: Promise<this> | undefined;

	/** Set while a song is being opened. Aborting it abandons that song. */
	private loading: AbortController | undefined;

	private prepared: Prepared | undefined;

	/** The countdown for leaving after `stop()` or the last song. */
	private leaving: NodeJS.Timeout | undefined;

	/** Whether the queue ended because of `stop()`. */
	private stopped = false;

	public constructor(
		public readonly player: Player,
		public readonly guild: Guild,
		options: PlayerOptions = {},
	) {
		this.options = { ...DefaultPlayerOptions, ...options };
	}

	/** Joins a voice channel. Does nothing if the queue is already in one. */
	public async join(channel: GuildChannelResolvable): Promise<this> {
		this.assertUsable();
		if (this.connection) return this;
		this.joining ??= this.connect(channel).finally(() => {
			this.joining = undefined;
		});
		return this.joining;
	}

	private async connect(resolvable: GuildChannelResolvable): Promise<this> {
		const channel = this.guild.channels.resolve(resolvable);
		if (!channel) throw this.fail(JukeboxErrors.UNKNOWN_VOICE);
		if (!channel.isVoiceBased()) throw this.fail(JukeboxErrors.CHANNEL_TYPE_INVALID);

		const voice = joinVoiceChannel({
			guildId: channel.guild.id,
			channelId: channel.id,
			adapterCreator: channel.guild.voiceAdapterCreator as unknown as DiscordGatewayAdapterCreator,
			selfDeaf: this.options.deafenOnJoin,
		});
		// An error without a listener would crash the process
		const ignore = () => {};
		voice.on('error', ignore);
		try {
			await entersState(voice, VoiceConnectionStatus.Ready, 15_000);
			if (this.destroyed) throw new JukeboxError(JukeboxErrors.QUEUE_DESTROYED);
		} catch (error) {
			if (voice.state.status !== VoiceConnectionStatus.Destroyed) voice.destroy();
			throw this.fail(JukeboxErrors.VOICE_CONNECTION_ERROR, error);
		}

		this.attach(new StreamConnection(voice, channel));
		voice.off('error', ignore);

		if (channel.type === ChannelType.GuildStageVoice) {
			const voiceState = this.guild.members.me?.voice;
			await voiceState?.setSuppressed(false).catch(() => voiceState.setRequestToSpeak(true).catch(() => null));
		}

		return this;
	}

	private attach(connection: StreamConnection): void {
		this.connection = connection;
		connection
			.on('start', (resource) => {
				this.isPlaying = true;
				const song = resource?.metadata;
				if (!song?.firstTimeInQueue) return;
				song.firstTimeInQueue = false;
				if (song.isFirst) this.player.emit('songFirst', this, song);
			})
			.on('end', (resource) => {
				this.isPlaying = false;
				// While loading, the next song has already been decided. A song that never made a sound is
				// treated as failed, since repeating it would restart it endlessly.
				if (!this.destroyed && !this.loading) void this.next(!resource?.playbackDuration);
			})
			.on('error', (error) => this.report(error.message, error))
			.on('destroyed', () => this.leave());
	}

	/**
	 * Plays a song, or adds it to the queue if something is already playing.
	 *
	 * @param search - A link, something to search for, or a song
	 */
	public async play(search: Song | string, options: PlayOptions = {}): Promise<Song> {
		this.assertConnected();
		const song = await this.lookUp(resolveSong(search, options, this), JukeboxErrors.UNKNOWN_SONG);
		this.assertConnected();

		if (options.data !== undefined) song.data = options.data;
		if (options.filters) song.filters = options.filters;
		const isFirst = this.insert([song], options.index);
		this.player.emit('songAdd', this, song);
		if (isFirst) {
			const error = await this.start(song);
			if (error) throw error;
		}

		return song;
	}

	/**
	 * Adds a playlist or album to the queue, and starts it if nothing is playing.
	 */
	public async playlist(search: Playlist | string, options: PlaylistOptions = {}): Promise<Playlist> {
		this.assertConnected();
		const playlist = await this.lookUp(resolvePlaylist(search, options, this), JukeboxErrors.INVALID_PLAYLIST);
		this.assertConnected();

		const isFirst = this.insert(playlist.songs, options.index);
		this.player.emit('playlistAdd', this, playlist);
		// A song that fails is skipped, so it does not fail the playlist
		if (isFirst) await this.start(playlist.songs[0]!);
		return playlist;
	}

	/** Adds songs, returning whether the first of them should start now. */
	private insert(songs: readonly Song[], index = -1): boolean {
		const wasEmpty = this.songs.length === 0;
		if (index >= 0 && index + 1 <= this.songs.length) this.songs.splice(index + 1, 0, ...songs);
		else this.songs.push(...songs);
		if (wasEmpty && songs[0]) songs[0].isFirst = true;
		return wasEmpty && songs.length > 0;
	}

	/**
	 * Starts a song that is already first in the queue. If no source works, the song is removed, the queue
	 * moves on, and the error is returned.
	 */
	private async start(song: Song, seek = song.seekTime): Promise<JukeboxError | null> {
		this.cancelLeaving();
		this.loading?.abort();
		if (this.prepared?.song !== song) this.dropPrepared();
		const loading = new AbortController();
		this.loading = loading;
		this.stopped = false;
		const { signal } = loading;
		let resource: AudioResource<Song> | undefined;
		try {
			resource = await this.open(song, seek, signal);
			signal.throwIfAborted();
			if (!this.connection) throw new JukeboxError(JukeboxErrors.NO_VOICE_CONNECTION);
			await this.connection.playAudioStream(resource, signal);
			song.seekTime = seek;
			return null;
		} catch (cause) {
			resource?.playStream.destroy();
			// Replaced by another song or a seek, or the queue is gone
			if (signal.aborted) return null;
			this.loading = undefined;
			const error = this.fail(JukeboxErrors.STREAM_UNAVAILABLE, cause);
			if (this.isPlaying) this.connection?.stop();
			else void this.next(true);
			return error;
		} finally {
			if (this.loading === loading) this.loading = undefined;
		}
	}

	private async open(song: Song, seek: number, signal: AbortSignal): Promise<AudioResource<Song>> {
		if (this.options.crossfade > 0) return this.openDeck(song, seek, signal);
		this.dropPrepared();

		const { source, format } = await openSong(song, this, signal);
		const { filters } = song;
		const connection = this.connection!;
		// Ready-made Opus only needs unpacking. Everything else goes through FFmpeg.
		if (format === 'webm/opus' && !filters?.length && seek <= 0) {
			return connection.createAudioStream(source, StreamType.WebmOpus, song, this.options.volume);
		}

		try {
			const pcm = transcode(source, { filters, seek: song.isLive ? 0 : seek });
			return connection.createAudioStream(pcm, StreamType.Raw, song, this.options.volume);
		} catch (error) {
			source.destroy();
			throw error;
		}
	}

	private async openTrack(song: Song, seek: number, signal: AbortSignal): Promise<Track> {
		const { source, format } = await openSong(song, this, signal);
		const { filters } = song;
		try {
			const pcm =
				format === 'webm/opus' && !filters?.length && seek <= 0
					? decodeWebm(source)
					: transcode(source, { filters, seek: song.isLive ? 0 : seek });
			return new Track(pcm, () => this.fadeAfter(song));
		} catch (error) {
			source.destroy();
			throw error;
		}
	}

	/** Opens a song so that the following ones can fade in without starting another resource. */
	private async openDeck(song: Song, seek: number, signal: AbortSignal): Promise<AudioResource<Song>> {
		const track = (await this.takePrepared(song, seek, signal)) ?? (await this.openTrack(song, seek, signal));
		if (signal.aborted || !this.connection) {
			track.destroy();
			signal.throwIfAborted();
			throw new JukeboxError(JukeboxErrors.NO_VOICE_CONNECTION);
		}

		const isCurrent = () => !this.destroyed && !this.loading && this.connection?.resource === resource && this.connection.isSteady;
		const deck = new Deck(track, {
			fade: () => this.fadeAfter(this.songs[0]),
			onProgress: (position, isEnding) => {
				if (isCurrent()) this.prepareNext(position, isEnding);
			},
			advance: () => (isCurrent() ? this.crossOver() : undefined),
		});
		const resource = this.connection.createAudioStream(deck, StreamType.Raw, song, this.options.volume);
		return resource;
	}

	/** The song that is going to fade in after the current one, if any. */
	private get upcoming(): Song | undefined {
		const [current, next] = this.songs;
		if (!current || !next || next === current || this.repeatMode === RepeatMode.SONG) return undefined;
		return current.isLive || next.isLive ? undefined : next;
	}

	/** How long a song fades into the next one, in milliseconds. */
	private fadeAfter(song: Song | undefined): number {
		// Neither song should do nothing but fade. An unknown length is 0.
		const halves = [song, this.upcoming].map((item) => (item?.milliseconds ?? 0) / 2).filter((half) => half > 0);
		return Math.min(this.options.crossfade, ...halves);
	}

	private prepareNext(position: number, isEnding: boolean): void {
		const { upcoming } = this;
		const song = this.songs[0]!;
		if (this.prepared && this.prepared.song !== upcoming) this.dropPrepared();
		if (this.prepared || !upcoming || this.options.crossfade <= 0) return;

		// The stated length can be wrong, for example because of a filter, so the real end counts too
		const remaining = song.milliseconds - song.seekTime - position;
		if (!isEnding && (song.milliseconds === 0 || remaining > this.options.crossfade + PREPARE_TIME)) return;

		const abort = new AbortController();
		const prepared: Prepared = {
			abort,
			song: upcoming,
			track: this.openTrack(upcoming, upcoming.seekTime, abort.signal).then(
				(track) => {
					if (abort.signal.aborted) {
						track.destroy();
						return undefined;
					}

					prepared.opened = track;
					return track;
				},
				// Its turn comes again when the current song has ended, and then the error is reported
				() => undefined,
			),
		};
		this.prepared = prepared;
	}

	private dropPrepared(): void {
		this.prepared?.abort.abort();
		this.prepared?.opened?.destroy();
		this.prepared = undefined;
	}

	/** Uses the prepared song when it has to start without a fade, waiting for it if necessary. */
	private async takePrepared(song: Song, seek: number, signal: AbortSignal): Promise<Track | undefined> {
		const { prepared } = this;
		if (prepared?.song !== song) return undefined;
		if (seek !== song.seekTime) {
			this.dropPrepared();
			return undefined;
		}

		this.prepared = undefined;
		const cancel = () => prepared.abort.abort(signal.reason);
		signal.addEventListener('abort', cancel, { once: true });
		const track = await prepared.track;
		signal.removeEventListener('abort', cancel);
		if (!track?.error) return track;
		track.destroy();
		return undefined;
	}

	/** Moves on to the prepared song while the current one is still fading out. */
	private crossOver(): Track | undefined {
		const { prepared, upcoming } = this;
		if (!prepared?.opened?.isReady || prepared.song !== upcoming) return undefined;

		this.prepared = undefined;
		const oldSong = this.songs.shift()!;
		oldSong.isFirst = false;
		oldSong.seekTime = 0;
		if (this.repeatMode === RepeatMode.QUEUE) this.songs.push(oldSong);

		const connection = this.connection!;
		const { resource } = connection;
		connection.changeSong(upcoming);
		// Listeners may stop or skip, which must not happen while the audio is being mixed
		queueMicrotask(() => {
			if (this.destroyed) return;
			this.player.emit('songChanged', this, upcoming, oldSong);
			if (connection.resource === resource) connection.emit('start', resource);
		});
		return prepared.opened;
	}

	/** Moves on from the current song, following the repeat mode. */
	private async next(failed = false): Promise<void> {
		const oldSong = this.songs.shift();
		if (oldSong && !failed) {
			oldSong.isFirst = false;
			oldSong.seekTime = 0;
			if (this.repeatMode === RepeatMode.SONG) this.songs.unshift(oldSong);
			else if (this.repeatMode === RepeatMode.QUEUE) this.songs.push(oldSong);
		}

		const [newSong] = this.songs;
		if (!newSong) {
			this.player.emit('queueEnd', this);
			if (this.stopped ? this.options.leaveOnStop : this.options.leaveOnEnd) this.leaveWhenIdle();
			return;
		}

		if (oldSong) this.player.emit('songChanged', this, newSong, oldSong);
		// A listener may have stopped the queue or started something else
		if (!this.destroyed && !this.loading && this.songs[0] === newSong) await this.start(newSong);
	}

	private leaveWhenIdle(): void {
		this.cancelLeaving();
		this.leaving = setTimeout(() => {
			this.leaving = undefined;
			if (!this.isPlaying && this.songs.length === 0) this.leave();
		}, this.options.timeout);
	}

	/** Stops the countdown, returning whether there was one. */
	private cancelLeaving(): boolean {
		const wasLeaving = this.leaving !== undefined;
		clearTimeout(this.leaving);
		this.leaving = undefined;
		return wasLeaving;
	}

	/** Holds the countdown while songs are looked up, and starts it again if there are none. */
	private async lookUp<T>(resolve: Promise<T>, code: JukeboxErrors): Promise<T> {
		const wasLeaving = this.cancelLeaving();
		try {
			return await resolve;
		} catch (error) {
			if (wasLeaving && !this.destroyed && this.songs.length === 0) this.leaveWhenIdle();
			throw this.fail(code, error);
		}
	}

	/**
	 * Moves to a point in the current song.
	 *
	 * @param time - Position in milliseconds. Past the end, the song is skipped.
	 */
	public async seek(time: number): Promise<boolean> {
		const song = this.assertPlaying();
		if (Number.isNaN(time)) return false;
		if (song.milliseconds > 0 && time >= song.milliseconds) {
			this.skip();
			return true;
		}

		const error = await this.start(song, Math.max(0, time));
		if (error) throw error;
		return true;
	}

	/**
	 * Skips the current song and returns it.
	 *
	 * @param index - How many of the songs after it to skip as well
	 */
	public skip(index = 0): Song | undefined {
		this.assertConnected();
		this.songs.splice(1, index);
		const [skipped] = this.songs;
		const wasLoading = this.loading !== undefined;
		this.loading?.abort();
		this.loading = undefined;
		// Stopping leads to the next song by itself. With nothing to stop, move on here.
		if (!this.connection!.stop() && wasLoading) void this.next();
		return skipped;
	}

	/** Stops playing and clears the queue. */
	public stop(): void {
		this.assertUsable();
		this.repeatMode = RepeatMode.DISABLED;
		this.dropPrepared();
		this.clearQueue();
		this.stopped = true;
		if (this.connection && this.songs.length > 0) this.skip();
		else if (this.options.leaveOnStop) this.leaveWhenIdle();
		this.isPlaying = false;
	}

	/** Shuffles every song except the current one. */
	public shuffle(): Song[] {
		this.assertUsable();
		this.songs = [...this.songs.slice(0, 1), ...shuffle(this.songs.slice(1))];
		return this.songs;
	}

	/** Pauses or resumes the current song, returning the new state. */
	public setPaused(state = true): boolean {
		this.assertPlaying();
		return this.connection!.setPauseState(state);
	}

	/** Removes a song from the queue. Removing the current song (index 0) skips it. */
	public remove(index: number): Song | undefined {
		this.assertUsable();
		if (index === 0 && this.connection && (this.isPlaying || this.loading)) return this.skip();
		return this.songs.splice(index, 1)[0];
	}

	public get volume(): number {
		return this.options.volume;
	}

	/** Changes the volume of this and every following song. Returns `false` if the volume is not valid. */
	public setVolume(volume: number): boolean {
		this.assertConnected();
		if (!isValidVolume(volume)) return false;
		this.options.volume = volume;
		this.connection!.setVolume(volume);
		return true;
	}

	/**
	 * Changes how long songs fade into each other, in milliseconds, where 0 turns it off. If it was off, it starts
	 * with the next song that is played. Returns `false` if the length is not valid.
	 */
	public setCrossfade(crossfade: number): boolean {
		this.assertUsable();
		if (!Number.isFinite(crossfade) || crossfade < 0 || crossfade > MAX_CROSSFADE) return false;
		this.options.crossfade = crossfade;
		return true;
	}

	public get crossfade(): number {
		return this.options.crossfade;
	}

	public get paused(): boolean {
		this.assertPlaying();
		return this.connection!.paused;
	}

	public get nowPlaying(): Song | undefined {
		return this.connection?.resource?.metadata ?? this.songs[0];
	}

	/** Removes every song except the current one. */
	public clearQueue(): void {
		this.assertUsable();
		this.songs = this.songs.slice(0, 1);
	}

	/** Changes the repeat mode, returning whether it is different from before. */
	public setRepeatMode(repeatMode: RepeatMode): boolean {
		this.assertUsable();
		if (![RepeatMode.DISABLED, RepeatMode.QUEUE, RepeatMode.SONG].includes(repeatMode)) {
			throw this.fail(JukeboxErrors.UNKNOWN_REPEAT_MODE);
		}

		if (repeatMode === this.repeatMode) return false;
		this.repeatMode = repeatMode;
		return true;
	}

	public createProgressBar(options?: ProgressBarOptions): ProgressBar {
		this.assertPlaying();
		return new ProgressBar(this, options);
	}

	public setData(data: T): void {
		this.assertUsable();
		this.data = data;
	}

	/** Leaves the voice channel and destroys the queue. */
	public leave(): void {
		if (this.destroyed) return;
		this.destroyed = true;
		this.isPlaying = false;
		this.cancelLeaving();
		this.dropPrepared();
		this.loading?.abort();
		this.connection?.leave();
		if (this.player.getQueue(this.guild.id) === this) this.player.deleteQueue(this.guild.id);
		this.player.emit('queueDestroyed', this);
	}

	/** Emits an error, unless nobody listens: Node would throw it instead. */
	private report(message: string, cause: Error): void {
		if (this.player.listenerCount('error') > 0) this.player.emit('error', message, this, cause);
	}

	/** Reports an error and returns it, ready to be thrown. */
	private fail(code: JukeboxErrors, cause?: unknown): JukeboxError {
		const error = cause === undefined ? new JukeboxError(code) : toJukeboxError(cause, code);
		this.report(error.message, error);
		return error;
	}

	private assertUsable(): void {
		if (this.destroyed) throw this.fail(JukeboxErrors.QUEUE_DESTROYED);
	}

	private assertConnected(): void {
		this.assertUsable();
		if (!this.connection) throw this.fail(JukeboxErrors.NO_VOICE_CONNECTION);
	}

	private assertPlaying(): Song {
		this.assertConnected();
		const song = this.nowPlaying;
		if (!this.isPlaying || !song) throw this.fail(JukeboxErrors.NOTHING_PLAYING);
		return song;
	}
}
