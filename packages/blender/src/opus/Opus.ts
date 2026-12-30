import { createRequire } from 'node:module';
import { Transform, type TransformCallback } from 'node:stream';
import { WasmOpusCodec } from './WasmOpusCodec.js';

export interface OpusOptions {
	channels: number;
	/** Samples per channel in a frame, e.g. 960 for 20ms at 48kHz. */
	frameSize: number;
	rate: number;
}

interface Codec {
	ctl(ctl: number, arg: number): void;
	decode(packet: Buffer): Buffer;
	delete(): void;
	encode(pcm: Buffer): Buffer;
}

interface NativeOpus {
	OpusEncoder: new (
		rate: number,
		channels: number,
	) => { applyEncoderCTL(ctl: number, arg: number): void; decode(buffer: Buffer): Buffer; encode(buffer: Buffer): Buffer };
}

const enum CTL {
	Bitrate = 4_002,
	FEC = 4_012,
	PLP = 4_014,
}

const OPUS_HEAD = Buffer.from('OpusHead');
const OPUS_TAGS = Buffer.from('OpusTags');

const require = createRequire(import.meta.url);
let native: NativeOpus | null | undefined;

/** The native addon is faster, so it is used when installed. The bundled WebAssembly codec always works. */
function loadNative(): NativeOpus | null {
	if (native === undefined) {
		try {
			native = require('@discordjs/opus') as NativeOpus;
		} catch {
			native = null;
		}
	}

	return native;
}

function createCodec({ rate, channels, frameSize }: OpusOptions): Codec {
	const addon = loadNative();
	if (addon) {
		const encoder = new addon.OpusEncoder(rate, channels);
		return {
			encode: (pcm) => encoder.encode(pcm),
			decode: (packet) => encoder.decode(packet),
			ctl: (ctl, arg) => encoder.applyEncoderCTL(ctl, arg),
			delete() {},
		};
	}

	const codec = new WasmOpusCodec(rate, channels);
	return {
		encode: (pcm) => codec.encode(pcm, frameSize),
		decode: (packet) => codec.decode(packet),
		ctl: (ctl, arg) => codec.encoderCTL(ctl, arg),
		delete: () => codec.delete(),
	};
}

export abstract class OpusStream extends Transform {
	protected readonly codec: Codec;

	public constructor(
		protected readonly options: OpusOptions,
		objectMode: { readableObjectMode?: boolean; writableObjectMode?: boolean },
	) {
		super(objectMode);
		this.codec = createCodec(options);
	}

	/** Which Opus implementation is in use. */
	public static get type(): 'native' | 'wasm' {
		return loadNative() ? 'native' : 'wasm';
	}

	public setBitrate(bitrate: number) {
		this.codec.ctl(CTL.Bitrate, Math.min(128_000, Math.max(16_000, bitrate)));
	}

	/** Enables or disables forward error correction. */
	public setFEC(enabled: boolean) {
		this.codec.ctl(CTL.FEC, enabled ? 1 : 0);
	}

	/** Sets the expected packet loss, between 0 and 1. */
	public setPLP(percentage: number) {
		this.codec.ctl(CTL.PLP, Math.min(100, Math.max(0, percentage * 100)));
	}

	public override _destroy(error: Error | null, done: (error?: Error | null) => void) {
		this.codec.delete();
		done(error);
	}
}

/** Encodes s16le PCM into Opus packets. */
export class Encoder extends OpusStream {
	private pending: Buffer = Buffer.alloc(0);

	private readonly frameBytes: number;

	public constructor(options: OpusOptions) {
		super(options, { readableObjectMode: true });
		this.frameBytes = options.frameSize * options.channels * 2;
	}

	public override _transform(chunk: Buffer, _encoding: BufferEncoding, done: TransformCallback) {
		const data = this.pending.length > 0 ? Buffer.concat([this.pending, chunk]) : chunk;
		let offset = 0;
		try {
			for (; offset + this.frameBytes <= data.length; offset += this.frameBytes) {
				this.push(this.codec.encode(data.subarray(offset, offset + this.frameBytes)));
			}
		} catch (error) {
			done(error as Error);
			return;
		}

		this.pending = data.subarray(offset);
		done();
	}
}

/** Decodes Opus packets into s16le PCM. */
export class Decoder extends OpusStream {
	public constructor(options: OpusOptions) {
		super(options, { writableObjectMode: true });
	}

	public override _transform(packet: Buffer, _encoding: BufferEncoding, done: TransformCallback) {
		const signature = packet.subarray(0, 8);
		if (signature.equals(OPUS_HEAD) || signature.equals(OPUS_TAGS)) {
			done();
			return;
		}

		let pcm: Buffer;
		try {
			pcm = this.codec.decode(packet);
		} catch (error) {
			done(error as Error);
			return;
		}

		done(null, pcm);
	}
}
