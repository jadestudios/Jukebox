import { Readable } from 'node:stream';

/** s16le stereo at 48kHz. */
const BYTES_PER_MS = 192;
/** 20ms, which is also one Opus packet. */
const FRAME = 20 * BYTES_PER_MS;
/** One sample of both channels. */
const SAMPLE = 4;
/** How much of a song is kept ready besides the part that fades, which also gives the next song time to load. */
const LOOKAHEAD = 10_000;
/** How much of a song has to be ready before it can fade in. */
const HEAD_START = 1_000;

const NOTHING = Buffer.alloc(0);

/**
 * Reads the PCM audio of one song ahead of time, so that its end is known before it is heard.
 */
export class Track {
	/** Whether everything has been read. Some of it may still be waiting in here. */
	public ended = false;

	public error: Error | undefined;

	/** Called when there is more audio, or no more to come. */
	public onProgress: () => void = () => {};

	private chunks: Buffer[] = [];

	private length = 0;

	/**
	 * @param fade - How long the song is going to fade out, in milliseconds
	 */
	public constructor(
		private readonly stream: Readable,
		private readonly fade: () => number,
	) {
		stream.on('data', (chunk: Buffer) => {
			this.chunks.push(chunk);
			this.length += chunk.length;
			if (this.length >= this.limit) stream.pause();
			this.onProgress();
		});
		stream.on('error', (error) => {
			this.error ??= error;
			this.finish();
		});
		stream.on('end', () => this.finish());
		stream.on('close', () => this.finish());
	}

	/** How much is waiting to be taken, in milliseconds. */
	public get buffered(): number {
		return this.length / BYTES_PER_MS;
	}

	/** Whether there is enough to start without running dry at once. */
	public get isReady(): boolean {
		return !this.error && this.length > 0 && (this.ended || this.buffered >= HEAD_START);
	}

	private get limit(): number {
		return (this.fade() + LOOKAHEAD) * BYTES_PER_MS;
	}

	/** Takes one frame. The last one can be shorter, and is empty after the end. Returns `null` while waiting for more. */
	public take(): Buffer | null {
		if (this.length < FRAME && !this.ended) return null;

		let size = Math.min(FRAME, this.length);
		size -= size % SAMPLE;
		if (size === 0) return NOTHING;

		const parts: Buffer[] = [];
		let missing = size;
		while (missing > 0) {
			const chunk = this.chunks[0]!;
			if (chunk.length <= missing) {
				parts.push(chunk);
				this.chunks.shift();
				missing -= chunk.length;
			} else {
				parts.push(chunk.subarray(0, missing));
				this.chunks[0] = chunk.subarray(missing);
				missing = 0;
			}
		}

		this.length -= size;
		if (!this.ended && this.length < this.limit) this.stream.resume();
		return parts.length === 1 ? parts[0]! : Buffer.concat(parts, size);
	}

	public destroy(): void {
		this.onProgress = () => {};
		this.chunks = [];
		this.length = 0;
		this.stream.destroy();
	}

	private finish(): void {
		if (this.ended) return;
		this.ended = true;
		this.onProgress();
	}
}

export interface DeckOptions {
	/** Returns the next song if it is time for it and it is ready. From then on, it is the current one. */
	advance(): Track | undefined;
	/** How long the current song fades into the next one, in milliseconds. 0 turns fading off. */
	fade(): number;
	/** Called for every frame, with the position in the current song and whether its end is in sight. */
	onProgress(position: number, isEnding: boolean): void;
}

/**
 * One continuous stream of PCM audio, in which songs fade into each other.
 */
export class Deck extends Readable {
	/** The song that is fading out. */
	private tail: Track | undefined;

	private position = 0;

	private fadeLength = 0;

	private wanted = false;

	public constructor(
		private current: Track,
		private readonly options: DeckOptions,
	) {
		// What waits in here is heard later than the queue thinks, so it should not be much
		super({ highWaterMark: 2 * FRAME });
		current.onProgress = () => this.pump();
	}

	public override _read(): void {
		this.wanted = true;
		this.pump();
	}

	public override _destroy(error: Error | null, done: (error?: Error | null) => void): void {
		this.current.destroy();
		this.tail?.destroy();
		done(error);
	}

	private pump(): void {
		if (!this.wanted || this.destroyed) return;

		const frame = this.nextFrame();
		if (!frame) return;
		if (frame.length === 0 && this.current.error) {
			this.destroy(this.current.error);
			return;
		}

		this.wanted = false;
		this.push(frame.length > 0 ? frame : null);
	}

	private nextFrame(): Buffer | null {
		if (!this.tail) this.startFade();
		const { current, tail } = this;

		let frame = current.take();
		if (tail && frame?.length !== 0) {
			// Without audio from one of them, the other goes on alone
			const fading = tail.take() ?? NOTHING;
			if (frame || fading.length > 0) frame = mix(fading, frame ?? NOTHING, this.position / this.fadeLength, (this.position + 20) / this.fadeLength);
		}

		if (!frame) return null;
		this.position += frame.length / BYTES_PER_MS;
		if (tail && this.position >= this.fadeLength) {
			tail.destroy();
			this.tail = undefined;
		}

		return frame;
	}

	private startFade(): void {
		const { current } = this;
		this.options.onProgress(this.position, current.ended);
		const { buffered } = current;
		// A song that broke off ends with its error instead
		if (!current.ended || current.error || buffered === 0 || buffered > this.options.fade()) return;

		const next = this.options.advance();
		if (!next) return;
		current.onProgress = () => {};
		next.onProgress = () => this.pump();
		this.tail = current;
		this.current = next;
		this.fadeLength = buffered;
		this.position = 0;
	}
}

/**
 * Mixes two frames at constant loudness. The gains change with every sample, since steps would be heard as noise.
 *
 * @param from - Progress of the fade at the start of the frame, between 0 and 1
 * @param to - Progress of the fade at the end of the frame
 */
function mix(fadingOut: Buffer, fadingIn: Buffer, from: number, to: number): Buffer {
	const length = Math.max(fadingOut.length, fadingIn.length);
	const output = Buffer.allocUnsafe(length);
	const angle = (progress: number) => (Math.min(1, progress) * Math.PI) / 2;
	const start = angle(from);
	const end = angle(to);
	const samples = length / SAMPLE;
	const outStep = (Math.cos(end) - Math.cos(start)) / samples;
	const inStep = (Math.sin(end) - Math.sin(start)) / samples;
	let outGain = Math.cos(start);
	let inGain = Math.sin(start);

	for (let offset = 0; offset < length; offset += SAMPLE) {
		for (let i = offset; i < offset + SAMPLE; i += 2) {
			const out = i < fadingOut.length ? fadingOut.readInt16LE(i) * outGain : 0;
			const sum = Math.round(out + (i < fadingIn.length ? fadingIn.readInt16LE(i) * inGain : 0));
			output.writeInt16LE(Math.max(-32_768, Math.min(32_767, sum)), i);
		}

		outGain += outStep;
		inGain += inStep;
	}

	return output;
}
