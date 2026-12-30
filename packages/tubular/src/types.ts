export interface Video {
	author: string;
	/** Length in seconds, or 0 when it is unknown or the video is live. */
	duration: number;
	id: string;
	isLive: boolean;
	thumbnail: string;
	title: string;
	url: string;
}

export interface Playlist {
	author: string;
	id: string;
	title: string;
	url: string;
	videos: Video[];
}
