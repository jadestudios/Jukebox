import { Transform, type TransformCallback } from 'node:stream';

const OPUS_HEAD = Buffer.from('OpusHead');
/** No audio element comes close to this; a larger size means a broken or hostile file. */
const MAX_ELEMENT_SIZE = 1 << 20;

const enum Id {
	EBML = 0x1a45dfa3,
	Segment = 0x18538067,
	Cluster = 0x1f43b675,
	Tracks = 0x1654ae6b,
	TrackEntry = 0xae,
	TrackNumber = 0xd7,
	TrackType = 0x83,
	SimpleBlock = 0xa3,
	BlockGroup = 0xa0,
	Block = 0xa1,
	CodecPrivate = 0x63a2,
}

/** Elements that are entered rather than read or skipped. */
const CONTAINERS = new Set<number>([Id.EBML, Id.Segment, Id.Cluster, Id.Tracks, Id.TrackEntry, Id.BlockGroup]);
const VALUES = new Set<number>([Id.TrackNumber, Id.TrackType, Id.SimpleBlock, Id.Block, Id.CodecPrivate]);
const AUDIO_TRACK = 2;

function vintLength(buffer: Buffer, offset: number): number {
	const first = buffer[offset];
	if (first === undefined) return 0;
	const length = Math.clz32(first) - 23;
	if (length > 8) throw new Error('Invalid variable-length integer in WebM');
	return offset + length <= buffer.length ? length : 0;
}

/**
 * Extracts Opus packets from a WebM container. Emits `head` with the OpusHead header.
 */
export class WebmDemuxer extends Transform {
	private remainder: Buffer | null = null;

	/** Bytes left to drop from an element that is not needed. */
	private skip = 0;

	private started = false;

	private entry: { number?: number; type?: number } = {};

	private track: number | undefined;

	public constructor() {
		super({ readableObjectMode: true });
	}

	public override _transform(chunk: Buffer, _encoding: BufferEncoding, done: TransformCallback) {
		let data = this.remainder ? Buffer.concat([this.remainder, chunk]) : chunk;
		this.remainder = null;
		try {
			for (;;) {
				if (this.skip > 0) {
					const dropped = Math.min(this.skip, data.length);
					data = data.subarray(dropped);
					this.skip -= dropped;
					if (this.skip > 0) break;
				}

				const size = this.readElement(data);
				if (size === 0) break;
				data = data.subarray(size);
			}
		} catch (error) {
			done(error as Error);
			return;
		}

		if (data.length > 0) this.remainder = data;
		done();
	}

	/** Reads one element, returning how many bytes were consumed or 0 if more data is needed. */
	private readElement(data: Buffer): number {
		const idLength = vintLength(data, 0);
		if (idLength === 0) return 0;
		if (idLength > 4) throw new Error('Invalid element id in WebM');
		const id = data.readUIntBE(0, idLength);
		if (!this.started) {
			if (id !== Id.EBML) throw new Error('Not a WebM stream: EBML header is missing');
			this.started = true;
		}

		const sizeLength = vintLength(data, idLength);
		if (sizeLength === 0) return 0;
		const start = idLength + sizeLength;
		if (CONTAINERS.has(id)) {
			if (id === Id.TrackEntry) this.entry = {};
			return start;
		}

		let size = data[idLength]! & ((1 << (8 - sizeLength)) - 1);
		for (let i = idLength + 1; i < start; i++) size = size * 256 + data[i]!;
		if (!VALUES.has(id)) {
			this.skip = size;
			return start;
		}

		if (size > MAX_ELEMENT_SIZE) throw new Error('WebM element is too large');
		if (data.length < start + size) return 0;
		this.handleValue(id, data.subarray(start, start + size));
		return start + size;
	}

	private handleValue(id: number, value: Buffer) {
		switch (id) {
			case Id.TrackNumber:
				this.entry.number = value.at(-1);
				break;
			case Id.TrackType:
				this.entry.type = value.at(-1);
				break;
			case Id.CodecPrivate:
				if (!value.subarray(0, 8).equals(OPUS_HEAD)) throw new Error('Audio codec is not Opus');
				this.emit('head', value);
				break;
			default:
				if (this.track === undefined) throw new Error('No audio track in this WebM');
				if ((value[0]! & 0x7f) === this.track) this.push(value.subarray(4));
				return;
		}

		if (this.track === undefined && this.entry.type === AUDIO_TRACK) this.track = this.entry.number;
	}
}
