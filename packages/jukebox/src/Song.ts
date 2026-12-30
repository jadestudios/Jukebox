import type { User } from 'discord.js';
import type { Player } from './Player.js';
import type { Queue } from './Queue.js';
import type { Filter, RawSong } from './types.js';
import { timeToMs } from './time.js';

export class Song {
	public readonly player: Player;

	public name: string;

	public author: string;

	public url: string;

	public thumbnail: string;

	/** `MM:SS` or `HH:MM:SS`. */
	public duration: string;

	public isLive: boolean;

	/** Whether this was the first song of the queue. */
	public isFirst = false;

	/** Whether the song has not started playing yet. */
	public firstTimeInQueue = true;

	/** Where playback started, in milliseconds. */
	public seekTime: number;

	public data: any = null;

	public filters: readonly Filter[] | undefined;

	/** The upload that is really playing, when it is not the requested one. */
	public alternateUrl: string | undefined;

	public constructor(
		raw: RawSong,
		public queue: Queue,
		public requestedBy?: User,
	) {
		this.player = queue.player;
		this.name = raw.name;
		this.author = raw.author;
		this.url = raw.url;
		this.thumbnail = raw.thumbnail;
		this.duration = raw.duration;
		this.isLive = raw.isLive;
		this.seekTime = raw.seekTime ?? 0;
	}

	/** The duration in milliseconds. */
	public get milliseconds(): number {
		return timeToMs(this.duration);
	}

	public setData(data: any): void {
		this.data = data;
	}

	public toString(): string {
		return `${this.name} | ${this.author}`;
	}
}
