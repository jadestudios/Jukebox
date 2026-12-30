import { JukeboxError, JukeboxErrors } from './errors.js';
import type { Queue } from './Queue.js';
import { msToTime } from './time.js';
import { DefaultProgressBarOptions, type ProgressBarOptions } from './types.js';

export class ProgressBar {
	public readonly options: Required<ProgressBarOptions>;

	/** The bar without times. */
	public readonly bar: string;

	/** The current time and duration. */
	public readonly times: string;

	public constructor(queue: Queue, options: ProgressBarOptions = {}) {
		if (queue.destroyed) throw new JukeboxError(JukeboxErrors.QUEUE_DESTROYED);
		if (!queue.connection) throw new JukeboxError(JukeboxErrors.NO_VOICE_CONNECTION);
		const song = queue.nowPlaying;
		if (!queue.isPlaying || !song) throw new JukeboxError(JukeboxErrors.NOTHING_PLAYING);

		this.options = { ...DefaultProgressBarOptions, ...options };
		const { size, arrow, block } = this.options;
		const currentTime = song.seekTime + queue.connection.time;
		// Live streams have no duration
		const fraction = song.milliseconds > 0 ? Math.min(1, currentTime / song.milliseconds) : 0;
		const progress = Math.round(size * fraction);
		this.bar = block.repeat(progress) + arrow + ' '.repeat(size - progress);
		this.times = `${msToTime(currentTime)}/${song.duration}`;
	}

	public get prettier(): string {
		return `[${this.bar}][${this.times}]`;
	}

	public toString(): string {
		return this.options.time ? this.prettier : `[${this.bar}]`;
	}
}
