import { EventEmitter } from 'node:events';
import { Collection, type Client, type Snowflake, type VoiceState } from 'discord.js';
import { JukeboxError, JukeboxErrors } from './errors.js';
import { Queue } from './Queue.js';
import { YtDlpManager } from './tools.js';
import { DefaultPlayerOptions, type PlayerEvents, type PlayerOptions } from './types.js';

/**
 * Manages one queue for each guild.
 */
export class Player extends EventEmitter<PlayerEvents> {
	public readonly queues = new Collection<Snowflake, Queue>();

	public readonly options: PlayerOptions;

	/** Keeps yt-dlp up to date, unless `installYtDlp` is off or `YTDLP_PATH` is set. */
	public readonly ytDlp: YtDlpManager | undefined;

	/** Queues that are about to leave because nobody else is in the channel. */
	private readonly emptyCountdowns = new WeakMap<Queue, NodeJS.Timeout>();

	public constructor(
		public readonly client: Client,
		options: PlayerOptions = {},
	) {
		super();
		this.options = { ...DefaultPlayerOptions, ...options };
		if (this.options.installYtDlp && !process.env.YTDLP_PATH) {
			this.ytDlp = new YtDlpManager({
				directory: this.options.ytDlpDirectory,
				onReady: (tool) => this.emit('ytDlpReady', tool),
				onFailure: (error) => this.emit('ytDlpError', error),
			});
		}

		client.on('voiceStateUpdate', (oldState, newState) => this.handleVoiceState(oldState, newState));
	}

	/**
	 * Gets the queue of a guild, creating it if needed.
	 *
	 * @param options - Options for this queue, on top of those of the player
	 */
	public createQueue<T = any>(guildId: Snowflake, options: PlayerOptions & { data?: T } = {}): Queue<T> {
		const guild = this.client.guilds.resolve(guildId);
		if (!guild) throw new JukeboxError(JukeboxErrors.INVALID_GUILD);
		const existing = this.getQueue(guildId);
		if (existing && !existing.destroyed) return existing;

		const { data, ...rest } = options;
		const queue = new Queue<T>(this, guild, { ...this.options, ...rest });
		if (data !== undefined) queue.data = data;
		this.setQueue(guildId, queue);
		return queue;
	}

	public hasQueue(guildId: Snowflake): boolean {
		return this.queues.has(guildId);
	}

	public getQueue(guildId: Snowflake): Queue | undefined {
		return this.queues.get(guildId);
	}

	public setQueue(guildId: Snowflake, queue: Queue): void {
		this.queues.set(guildId, queue);
	}

	/** Forgets a queue without leaving the voice channel. Use `Queue#leave()` to do both. */
	public deleteQueue(guildId: Snowflake): void {
		this.queues.delete(guildId);
	}

	private handleVoiceState(oldState: VoiceState, newState: VoiceState): void {
		const queue = this.queues.get(newState.guild.id);
		if (!queue?.connection) return;
		const { deafenOnJoin, leaveOnEmpty, timeout } = queue.options;

		if (newState.id === this.client.user?.id) {
			if (!newState.channelId) {
				queue.leave();
				this.emit('clientDisconnect', queue);
				return;
			}

			if (deafenOnJoin && oldState.serverDeaf && !newState.serverDeaf) this.emit('clientUndeafen', queue);
			// The bot may have been moved
			if (newState.channel) queue.connection.channel = newState.channel;
		}

		if (!leaveOnEmpty || oldState.channelId === newState.channelId) return;
		const isEmpty = () => (queue.connection?.channel.members.size ?? 0) <= 1;
		const countdown = this.emptyCountdowns.get(queue);
		if (!isEmpty()) {
			clearTimeout(countdown);
			this.emptyCountdowns.delete(queue);
			return;
		}

		if (countdown) return;
		this.emptyCountdowns.set(
			queue,
			setTimeout(() => {
				this.emptyCountdowns.delete(queue);
				if (queue.destroyed || !isEmpty()) return;
				queue.leave();
				this.emit('channelEmpty', queue);
			}, timeout),
		);
	}
}
