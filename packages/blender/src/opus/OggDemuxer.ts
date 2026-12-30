import { Transform, type TransformCallback } from 'node:stream';

const PAGE_HEADER_SIZE = 27;
const OGGS = Buffer.from('OggS');
const OPUS_HEAD = Buffer.from('OpusHead');
const OPUS_TAGS = Buffer.from('OpusTags');

/**
 * Extracts Opus packets from an Ogg container. Emits `head` and `tags` for the Opus headers.
 */
export class OggDemuxer extends Transform {
	private remainder: Buffer | null = null;

	private hasHead = false;

	private bitstream = -1;

	/** The start of a packet that continues on the next page. */
	private partial: Buffer[] = [];

	public constructor() {
		super({ readableObjectMode: true });
	}

	public override _transform(chunk: Buffer, _encoding: BufferEncoding, done: TransformCallback) {
		let data = this.remainder ? Buffer.concat([this.remainder, chunk]) : chunk;
		try {
			for (;;) {
				const size = this.readPage(data);
				if (size === 0) break;
				data = data.subarray(size);
			}
		} catch (error) {
			done(error as Error);
			return;
		}

		this.remainder = data;
		done();
	}

	/** Reads one page, returning its size or 0 if more data is needed. */
	private readPage(data: Buffer): number {
		if (data.length < PAGE_HEADER_SIZE) return 0;
		if (!data.subarray(0, 4).equals(OGGS)) throw new Error('Not an Ogg stream: capture pattern is missing');
		if (data[4] !== 0) throw new Error(`Unsupported Ogg stream structure version ${data[4]}`);

		const segments = data[26]!;
		const table = data.subarray(PAGE_HEADER_SIZE, PAGE_HEADER_SIZE + segments);
		if (table.length < segments) return 0;
		let bodySize = 0;
		for (const lace of table) bodySize += lace;
		let start = PAGE_HEADER_SIZE + segments;
		const pageSize = start + bodySize;
		if (data.length < pageSize) return 0;

		const bitstream = data.readUInt32BE(14);
		const relevant = !this.hasHead || bitstream === this.bitstream;
		const continued = (data[5]! & 0x01) !== 0;
		if (relevant && !continued) this.partial = [];

		let size = 0;
		for (const [index, lace] of table.entries()) {
			size += lace;
			const last = index === table.length - 1;
			if (lace === 255 && !last) continue;
			const segment = data.subarray(start, start + size);
			start += size;
			size = 0;
			if (!relevant) continue;
			if (lace === 255) {
				this.partial.push(segment);
			} else {
				const packet = this.partial.length > 0 ? Buffer.concat([...this.partial, segment]) : segment;
				this.partial = [];
				this.handlePacket(packet, bitstream);
			}
		}

		return pageSize;
	}

	private handlePacket(packet: Buffer, bitstream: number) {
		const signature = packet.subarray(0, 8);
		if (!this.hasHead) {
			if (!signature.equals(OPUS_HEAD)) return;
			this.hasHead = true;
			this.bitstream = bitstream;
			this.emit('head', packet);
		} else if (signature.equals(OPUS_TAGS)) {
			this.emit('tags', packet);
		} else {
			this.push(packet);
		}
	}
}
