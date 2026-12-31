import { EventEmitter } from 'node:events';
import type { Readable } from 'node:stream';
import { setTimeout as sleep } from 'node:timers/promises';
import {
	AudioPlayerStatus,
	createAudioPlayer,
	createAudioResource,
	entersState,
	VoiceConnectionDisconnectReason,
	VoiceConnectionStatus,
	type AudioPlayer,
	type AudioResource,
	type StreamType,
	type VoiceConnection,
	type VoiceConnectionState,
} from '@jadestudios/walkie';
import type { StageChannel, VoiceChannel } from 'discord.js';
import { JukeboxError, JukeboxErrors } from './errors.js';
import type { Song } from './Song.js';
import type { StreamConnectionEvents } from './types.js';

const MAX_REJOINS = 5;
/** Close code for being moved or disconnected. */
const DISCONNECTED = 4_014;

/**
 * A voice connection together with the audio player that feeds it.
 */
export class StreamConnection extends EventEmitter<StreamConnectionEvents> {
	public readonly player: AudioPlayer = createAudioPlayer();

	/** The resource that is playing. */
	public resource: AudioResource<Song> | undefined;

	public paused = false;

	private readyLock = false;

	/** The last resource that `start` was emitted for. */
	private started: AudioResource | undefined;

	public constructor(
		public connection: VoiceConnection | undefined,
		public channel: StageChannel | VoiceChannel,
	) {
		super();
		connection!.on('stateChange', (_oldState, newState) => {
			this.handleConnection(newState).catch(() => this.leave());
		});
		connection!.on('error', () => {
			// Followed by a state change, which decides what happens next
		});

		this.player.on('stateChange', (oldState, newState) => {
			if (newState.status === AudioPlayerStatus.Idle && oldState.status !== AudioPlayerStatus.Idle) {
				const { resource } = this;
				this.resource = undefined;
				this.paused = false;
				this.emit('end', resource);
			} else if (newState.status === AudioPlayerStatus.Playing && newState.resource !== this.started) {
				// Resuming from a pause plays the same resource again, which is not a start
				this.started = newState.resource;
				this.emit('start', this.resource);
			}
		});
		this.player.on('error', (error) => this.emit('error', error));
		connection!.subscribe(this.player);
	}

	private async handleConnection(newState: VoiceConnectionState): Promise<void> {
		const { connection } = this;
		if (!connection) return;
		switch (newState.status) {
			case VoiceConnectionStatus.Destroyed:
				this.connection = undefined;
				this.player.stop(true);
				this.emit('destroyed');
				break;

			case VoiceConnectionStatus.Disconnected:
				if (newState.reason === VoiceConnectionDisconnectReason.WebSocketClose && newState.closeCode === DISCONNECTED) {
					// Moving to another channel reconnects by itself. Otherwise the bot was disconnected.
					await entersState(connection, VoiceConnectionStatus.Connecting, 5_000);
				} else if (connection.rejoinAttempts < MAX_REJOINS) {
					await sleep((connection.rejoinAttempts + 1) * 5_000, undefined, { ref: false });
					if (connection.state.status === VoiceConnectionStatus.Disconnected) connection.rejoin();
				} else {
					this.leave();
				}

				break;

			case VoiceConnectionStatus.Connecting:
			case VoiceConnectionStatus.Signalling:
				if (this.readyLock) return;
				this.readyLock = true;
				try {
					await entersState(connection, VoiceConnectionStatus.Ready, 20_000);
				} finally {
					this.readyLock = false;
				}

				break;

			default:
		}
	}

	public createAudioStream(stream: Readable, inputType: StreamType, song: Song, volume: number): AudioResource<Song> {
		const resource = createAudioResource(stream, { inputType, inlineVolume: true, metadata: song }) as AudioResource<Song>;
		resource.volume?.setVolumeLogarithmic(volume / 200);
		return resource;
	}

	public async playAudioStream(resource: AudioResource<Song>, signal?: AbortSignal): Promise<this> {
		if (!this.connection) throw new JukeboxError(JukeboxErrors.NO_VOICE_CONNECTION);
		if (this.connection.state.status !== VoiceConnectionStatus.Ready) {
			await entersState(this.connection, VoiceConnectionStatus.Ready, 20_000);
		}

		signal?.throwIfAborted();
		this.resource = resource;
		this.paused = false;
		this.player.play(resource);
		return this;
	}

	/** Whether the current resource is playing normally, and not about to stop. */
	public get isSteady(): boolean {
		return this.resource !== undefined && this.player.state.status !== AudioPlayerStatus.Idle && this.resource.silenceRemaining === -1;
	}

	/** The current resource goes on with another song. */
	public changeSong(song: Song): void {
		if (!this.resource) return;
		this.resource.metadata = song;
		this.resource.playbackDuration = 0;
	}

	/** Pauses or resumes, returning the new state. */
	public setPauseState(state: boolean): boolean {
		if (state) this.player.pause(true);
		else this.player.unpause();
		this.paused = state;
		return state;
	}

	/** Stops the current resource. Returns whether there was one. */
	public stop(): boolean {
		// Only a playing resource can fade out with silence. In any other state it would never finish.
		return this.player.stop(this.player.state.status !== AudioPlayerStatus.Playing);
	}

	/** Disconnects from the voice channel. */
	public leave(): void {
		this.player.stop(true);
		if (this.connection && this.connection.state.status !== VoiceConnectionStatus.Destroyed) this.connection.destroy();
	}

	/** How long the current resource has been playing, in milliseconds. */
	public get time(): number {
		return this.resource?.playbackDuration ?? 0;
	}

	public setVolume(volume: number): boolean {
		if (!this.resource?.volume || !isValidVolume(volume)) return false;
		this.resource.volume.setVolumeLogarithmic(volume / 200);
		return true;
	}
}

export function isValidVolume(volume: number): boolean {
	return Number.isFinite(volume) && volume >= 0;
}
