import type { User } from 'discord.js';
import type { Player } from './Player.js';
import type { Queue } from './Queue.js';
import type { Song } from './Song.js';
import type { RawPlaylist } from './types.js';

export class Playlist {
	public readonly player: Player;

	public name: string;

	public author: string;

	public url: string;

	public songs: Song[];

	public type: RawPlaylist['type'];

	public constructor(
		raw: RawPlaylist,
		public queue: Queue,
		public requestedBy?: User,
	) {
		this.player = queue.player;
		this.name = raw.name;
		this.author = raw.author;
		this.url = raw.url;
		this.songs = raw.songs;
		this.type = raw.type;
	}

	/** Attaches custom data to every song. */
	public setData(data: any): void {
		for (const song of this.songs) song.setData(data);
	}

	public toString(): string {
		return `${this.name} | ${this.author}`;
	}
}
