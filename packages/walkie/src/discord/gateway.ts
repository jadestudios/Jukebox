/**
 * The few main-gateway types needed to negotiate a voice connection.
 * Derived from discord-api-types 0.38.41 (MIT, Copyright (c) 2020 vladfrangu). See NOTICE.
 */
export type Snowflake = string;

export enum GatewayOpcodes {
	VoiceStateUpdate = 4,
}

export interface GatewayVoiceServerUpdateDispatchData {
	/** `null` while Discord is reallocating the voice server. */
	endpoint: string | null;
	guild_id: Snowflake;
	token: string;
}

export interface GatewayVoiceStateUpdateDispatchData {
	channel_id: Snowflake | null;
	deaf: boolean;
	guild_id?: Snowflake;
	mute: boolean;
	request_to_speak_timestamp: string | null;
	self_deaf: boolean;
	self_mute: boolean;
	self_stream?: boolean;
	self_video: boolean;
	session_id: string;
	suppress: boolean;
	user_id: Snowflake;
}
