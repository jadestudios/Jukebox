/** Short codes for everything that can go wrong. Available as `error.name`. */
export enum JukeboxErrors {
	UNKNOWN = 'Unknown',
	QUEUE_DESTROYED = 'QueueDestroyed',
	NOTHING_PLAYING = 'NothingPlaying',
	UNKNOWN_VOICE = 'UnknownVoice',
	CHANNEL_TYPE_INVALID = 'ChannelTypeInvalid',
	VOICE_CONNECTION_ERROR = 'VoiceConnectionError',
	NO_VOICE_CONNECTION = 'NoVoiceConnection',
	UNKNOWN_REPEAT_MODE = 'UnknownRepeatMode',
	RESOURCE_NOT_READY = 'ResourceNotReady',
	INVALID_GUILD = 'InvalidGuild',
	SEARCH_NULL = 'SearchIsNull',
	INVALID_PLAYLIST = 'InvalidPlaylist',
	INVALID_SPOTIFY = 'InvalidSpotify',
	INVALID_APPLE = 'InvalidApple',
	UNKNOWN_SONG = 'UnknownSong',
	STREAM_UNAVAILABLE = 'StreamUnavailable',
}

export const JukeboxErrorMessages: Record<JukeboxErrors, string> = {
	Unknown: 'There was an unknown error.',
	QueueDestroyed: 'The queue was destroyed.',
	NothingPlaying: 'There is currently no song playing in the voice channel.',
	UnknownVoice: 'The provided voice channel was not found.',
	ChannelTypeInvalid: 'The provided channel is not a voice channel.',
	VoiceConnectionError: 'There was an error while connecting to the voice channel.',
	NoVoiceConnection: 'There is no voice connection. Use Queue#join() first.',
	UnknownRepeatMode: 'The provided repeat mode is not valid.',
	ResourceNotReady: 'The audio resource was not ready.',
	InvalidGuild: 'The provided guild is invalid.',
	SearchIsNull: 'No song was found for that query.',
	InvalidPlaylist: 'No playlist was found with that link.',
	InvalidSpotify: 'No Spotify song was found with that link.',
	InvalidApple: 'No Apple Music song was found with that link.',
	UnknownSong: 'No song was found.',
	StreamUnavailable: 'The song could not be played from any source.',
};

export class JukeboxError extends Error {
	/** `cause` holds the underlying failure, such as the list of sources that were tried. */
	public constructor(code: JukeboxErrors = JukeboxErrors.UNKNOWN, cause?: unknown) {
		super(JukeboxErrorMessages[code] ?? JukeboxErrorMessages.Unknown, cause === undefined ? undefined : { cause });
		this.name = code;
	}

	public toJSON(): { code: string; message: string } {
		return { message: this.message, code: this.name };
	}

	public override toString(): string {
		return this.message;
	}
}

/** Keeps a specific error as it is and wraps anything else. */
export function toJukeboxError(error: unknown, code: JukeboxErrors): JukeboxError {
	return error instanceof JukeboxError ? error : new JukeboxError(code, error);
}
