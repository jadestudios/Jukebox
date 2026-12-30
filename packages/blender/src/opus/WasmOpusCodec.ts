import { createRequire } from 'node:module';

/**
 * Bindings for the WebAssembly build of libopus in `vendor/opus`.
 */

interface NativeHandler {
	_decode(input: number, length: number, output: number): number;
	_encode(input: number, length: number, output: number, frameSize: number): number;
	_encoder_ctl(ctl: number, arg: number): number;
}

interface NativeModule {
	HEAPU16: Uint16Array;
	HEAPU8: Uint8Array;
	OpusScriptHandler: {
		destroy_handler(handler: NativeHandler): void;
		new (rate: number, channels: number, application: number): NativeHandler;
	};
	_free(pointer: number): void;
	_malloc(bytes: number): number;
}

export enum OpusApplication {
	Voip = 2_048,
	Audio = 2_049,
	RestrictedLowDelay = 2_051,
}

const ERRORS: Record<number, string> = {
	[-1]: 'Bad argument',
	[-2]: 'Buffer too small',
	[-3]: 'Internal error',
	[-4]: 'Invalid packet',
	[-5]: 'Unimplemented',
	[-6]: 'Invalid state',
	[-7]: 'Memory allocation fail',
};

const SAMPLE_RATES = [8_000, 12_000, 16_000, 24_000, 48_000];
const MAX_FRAME_SIZE = (48_000 * 60) / 1_000;
const MAX_PACKET_SIZE = 1_276 * 3;

const require = createRequire(import.meta.url);
let native: NativeModule | undefined;

function check(action: string, result: number): number {
	if (result < 0) throw new Error(`Opus ${action} error: ${ERRORS[result] ?? result}`);
	return result;
}

export class WasmOpusCodec {
	private readonly module: NativeModule;

	private handler: NativeHandler | null;

	private readonly pcmPointer: number;

	private readonly opusPointer: number;

	/** The number of PCM bytes in the largest frame. */
	private readonly pcmBytes: number;

	public constructor(
		rate: number,
		private readonly channels: number,
		application = OpusApplication.Audio,
	) {
		if (!SAMPLE_RATES.includes(rate)) throw new RangeError(`${rate} is an invalid sampling rate.`);
		if (channels !== 1 && channels !== 2) throw new RangeError(`${channels} is an invalid number of channels.`);
		native ??= (require('../../vendor/opus/opusscript_native_wasm.cjs') as () => NativeModule)();
		this.module = native;
		this.handler = new native.OpusScriptHandler(rate, channels, application);
		this.pcmBytes = MAX_FRAME_SIZE * channels * 2;
		// The native side keeps each PCM byte in its own 16-bit cell
		this.pcmPointer = native._malloc(this.pcmBytes * 2);
		this.opusPointer = native._malloc(MAX_PACKET_SIZE);
	}

	// Views are taken per call because growing the WebAssembly memory detaches older ones
	private get pcm(): Uint16Array {
		const start = this.pcmPointer / 2;
		return this.module.HEAPU16.subarray(start, start + this.pcmBytes);
	}

	private get packet(): Uint8Array {
		return this.module.HEAPU8.subarray(this.opusPointer, this.opusPointer + MAX_PACKET_SIZE);
	}

	private get open(): NativeHandler {
		if (!this.handler) throw new Error('The Opus codec has been deleted');
		return this.handler;
	}

	public encode(pcm: Uint8Array, frameSize: number): Buffer {
		if (pcm.length > this.pcmBytes) throw new RangeError('PCM frame is too large');
		this.pcm.set(pcm);
		const length = check('encode', this.open._encode(this.pcmPointer, pcm.length, this.opusPointer, frameSize));
		return Buffer.from(this.packet.subarray(0, length));
	}

	public decode(packet: Uint8Array): Buffer {
		if (packet.length > MAX_PACKET_SIZE) throw new RangeError('Opus packet is too large');
		this.packet.set(packet);
		const samples = check('decode', this.open._decode(this.opusPointer, packet.length, this.pcmPointer));
		return Buffer.from(this.pcm.subarray(0, samples * this.channels * 2));
	}

	public encoderCTL(ctl: number, arg: number) {
		check('encoder CTL', this.open._encoder_ctl(ctl, arg));
	}

	/** Frees the native memory. The codec cannot be used afterwards. */
	public delete() {
		if (!this.handler) return;
		this.module.OpusScriptHandler.destroy_handler(this.handler);
		this.module._free(this.pcmPointer);
		this.module._free(this.opusPointer);
		this.handler = null;
	}
}
