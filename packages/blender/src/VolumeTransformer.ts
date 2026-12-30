import { Transform, type TransformCallback } from 'node:stream';

export interface VolumeOptions {
	/** The only supported sample format: signed 16-bit little-endian. */
	type?: 's16le';
	/** Linear gain, where 1 leaves the audio unchanged. */
	volume?: number;
}

const LOG_EXPONENT = 1.660964;

/**
 * Changes the volume of a s16le PCM stream while it is playing.
 */
export class VolumeTransformer extends Transform {
	public volume: number;

	/** The first half of a sample that was split across two chunks. */
	private remainder: Buffer | null = null;

	public constructor({ volume = 1 }: VolumeOptions = {}) {
		super();
		this.volume = volume;
	}

	public override _transform(chunk: Buffer, _encoding: BufferEncoding, done: TransformCallback) {
		if (this.volume === 1 && !this.remainder && chunk.length % 2 === 0) {
			done(null, chunk);
			return;
		}

		const carried = this.remainder?.length ?? 0;
		const total = carried + chunk.length;
		const complete = total - (total % 2);
		// A fresh, unpooled buffer starts at offset 0, which Int16Array needs, and leaves the input untouched
		const output = Buffer.allocUnsafeSlow(total);
		if (this.remainder) output.set(this.remainder);
		output.set(chunk, carried);
		this.remainder = complete < total ? Buffer.from(output.subarray(complete)) : null;

		if (this.volume !== 1) {
			const samples = new Int16Array(output.buffer, 0, complete / 2);
			const { volume } = this;
			for (let i = 0; i < samples.length; i++) {
				const value = Math.floor(samples[i]! * volume);
				samples[i] = value > 32_767 ? 32_767 : value < -32_768 ? -32_768 : value;
			}
		}

		done(null, output.subarray(0, complete));
	}

	public setVolume(volume: number) {
		this.volume = volume;
	}

	public setVolumeDecibels(db: number) {
		this.setVolume(10 ** (db / 20));
	}

	/** Sets the volume on a perceptual scale, where 0.5 sounds half as loud. */
	public setVolumeLogarithmic(value: number) {
		this.setVolume(value ** LOG_EXPONENT);
	}

	public get volumeDecibels(): number {
		return Math.log10(this.volume) * 20;
	}

	public get volumeLogarithmic(): number {
		return this.volume ** (1 / LOG_EXPONENT);
	}
}
