import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Readable, type Duplex } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { describe, expect, test } from 'vitest';
import { FFmpeg, opus, VolumeTransformer } from '../src/index.js';
import { element, oggPage, opusHead, webm } from './containers.js';

async function run(input: Iterable<Buffer>, transform: Duplex): Promise<Buffer[]> {
	const output: Buffer[] = [];
	await pipeline(Readable.from(input), transform, async (source) => {
		for await (const chunk of source) output.push(chunk);
	});
	return output;
}

function* slices(data: Buffer, size: number) {
	for (let i = 0; i < data.length; i += size) yield data.subarray(i, i + size);
}

const samples = (...values: number[]) => Buffer.from(new Int16Array(values).buffer);
const packets = [Buffer.from('first'), Buffer.alloc(600, 7), Buffer.from('last')];
const options = { rate: 48_000, channels: 2, frameSize: 960 };

describe('vendored libopus', () => {
	test.each([
		['opusscript_native_wasm.cjs', '176802f6e4a7616d3049c5361e2d448f6b2cadd6d9946f1d434e5ab5789d2fe3'],
		['opusscript_native_wasm.wasm', 'e24b269dbfde9f357de19f5b4f6458010be356d7122b0bb8bfe439504a6d5c33'],
	])('%s is the published file', (file, hash) => {
		const data = readFileSync(new URL(`../vendor/opus/${file}`, import.meta.url));
		expect(createHash('sha256').update(data).digest('hex')).toBe(hash);
	});
});

describe('Opus', () => {
	/** One second of a 440Hz tone. */
	const tone = Buffer.alloc(48_000 * 4);
	for (let i = 0; i < 48_000; i++) {
		const value = Math.round(Math.sin((2 * Math.PI * 440 * i) / 48_000) * 10_000);
		tone.writeInt16LE(value, i * 4);
		tone.writeInt16LE(value, i * 4 + 2);
	}

	const loudness = (pcm: Buffer) => {
		const values = new Int16Array(new Uint8Array(pcm).buffer);
		return Math.sqrt(values.reduce((total, value) => total + value ** 2, 0) / values.length);
	};

	test('keeps a tone intact through encoding and decoding', async () => {
		const encoded = await run(slices(tone, 1_000), new opus.Encoder(options));
		expect(encoded).toHaveLength(50);
		const decoded = Buffer.concat(await run(encoded, new opus.Decoder(options)));
		expect(decoded).toHaveLength(tone.length);
		expect(loudness(decoded) / loudness(tone)).toBeCloseTo(1, 1);
	});

	test('streams do not disturb each other', async () => {
		const alone = await run([tone], new opus.Encoder(options));
		const together = await Promise.all([0, 1, 2].map(async () => run(slices(tone, 3_840), new opus.Encoder(options))));
		for (const result of together) expect(result).toEqual(alone);
	});

	test('skips headers and rejects bad packets', async () => {
		expect(await run([opusHead, Buffer.from('OpusTags')], new opus.Decoder(options))).toEqual([]);
		await expect(run([Buffer.alloc(5_000)], new opus.Decoder(options))).rejects.toThrow('too large');
	});

	test('a deleted codec cannot be used', () => {
		const codec = new opus.WasmOpusCodec(48_000, 2);
		codec.delete();
		codec.delete();
		expect(() => codec.encode(Buffer.alloc(3_840), 960)).toThrow('deleted');
		expect(() => new opus.WasmOpusCodec(44_100, 2)).toThrow(RangeError);
	});
});

describe('VolumeTransformer', () => {
	test('scales and clips samples', async () => {
		const [result] = await run([samples(100, -100, 30_000, -30_000)], new VolumeTransformer({ volume: 2 }));
		expect(result).toEqual(samples(200, -200, 32_767, -32_768));
	});

	test.each([1, 0.5])('handles samples split across chunks at volume %d', async (volume) => {
		const input = samples(1_000, 2_000, 3_000, 4_000);
		const output = Buffer.concat(await run(slices(input, 3), new VolumeTransformer({ volume })));
		expect(output).toEqual(samples(...[1_000, 2_000, 3_000, 4_000].map((value) => value * volume)));
	});

	test('does not change the input buffer', async () => {
		const input = samples(1_000);
		await run([input], new VolumeTransformer({ volume: 0 }));
		expect(input).toEqual(samples(1_000));
	});

	test('converts between scales', () => {
		const transformer = new VolumeTransformer();
		transformer.setVolumeLogarithmic(0.5);
		expect(transformer.volumeLogarithmic).toBeCloseTo(0.5);
		transformer.setVolumeDecibels(6);
		expect(transformer.volumeDecibels).toBeCloseTo(6);
	});
});

describe('OggDemuxer', () => {
	const file = Buffer.concat([oggPage([opusHead], { flags: 2 }), oggPage([Buffer.from('OpusTags')]), oggPage(packets)]);

	test.each([1, 7, 10_000])('extracts packets from chunks of %i bytes', async (size) => {
		const demuxer = new opus.OggDemuxer();
		const heads: Buffer[] = [];
		demuxer.on('head', (head) => heads.push(head));
		expect(await run(slices(file, size), demuxer)).toEqual(packets);
		expect(heads).toEqual([opusHead]);
	});

	test('joins packets that span pages', async () => {
		const packet = Buffer.alloc(255 * 3 + 10, 9);
		const pages = [
			oggPage([opusHead]),
			oggPage([packet.subarray(0, 510)], { unfinished: true }),
			oggPage([packet.subarray(510), packets[0]!], { flags: 1 }),
		];
		expect(await run(pages, new opus.OggDemuxer())).toEqual([packet, packets[0]]);
	});

	test('ignores other streams and rejects other files', async () => {
		const other = oggPage([Buffer.from('noise')], { serial: 2 });
		expect(await run([oggPage([opusHead]), other, oggPage([packets[0]!])], new opus.OggDemuxer())).toEqual([packets[0]]);
		await expect(run([Buffer.alloc(100)], new opus.OggDemuxer())).rejects.toThrow('Not an Ogg stream');
	});
});

describe('WebmDemuxer', () => {
	test.each([1, 7, 10_000])('extracts packets from chunks of %i bytes', async (size) => {
		const demuxer = new opus.WebmDemuxer();
		const heads: Buffer[] = [];
		demuxer.on('head', (head) => heads.push(head));
		expect(await run(slices(webm(packets), size), demuxer)).toEqual(packets);
		expect(heads).toEqual([opusHead]);
	});

	test('rejects other files and codecs', async () => {
		await expect(run([Buffer.alloc(100, 0x80)], new opus.WebmDemuxer())).rejects.toThrow('EBML header');
		await expect(run([webm(packets, Buffer.from('vorbis!!'))], new opus.WebmDemuxer())).rejects.toThrow('not Opus');
	});

	test('refuses to buffer huge elements', async () => {
		const header = element('1a45dfa3', Buffer.alloc(0));
		const huge = Buffer.from('a31fffffff', 'hex');
		await expect(run([header, huge], new opus.WebmDemuxer())).rejects.toThrow('too large');
	});
});

const hasFFmpeg = (() => {
	try {
		return Boolean(FFmpeg.getInfo());
	} catch {
		return false;
	}
})();

describe.runIf(hasFFmpeg)('FFmpeg', () => {
	const raw = ['-loglevel', 'error', '-f', 's16le', '-ar', '48000', '-ac', '2'];

	test('converts what is written to it', async () => {
		const input = samples(...Array.from({ length: 9_600 }, (_, i) => i));
		const output = Buffer.concat(await run(slices(input, 1_000), new FFmpeg({ args: [...raw, '-i', '-', ...raw] })));
		expect(output).toEqual(input);
	});

	test('reports why a conversion failed', async () => {
		await expect(run([Buffer.alloc(1_000)], new FFmpeg({ args: ['-loglevel', 'error', '-f', 's16le'] }))).rejects.toThrow('FFmpeg failed');
	});

	test('stops the process when destroyed', async () => {
		const ffmpeg = new FFmpeg({ args: raw });
		const exited = new Promise((resolve) => ffmpeg.process.once('exit', resolve));
		ffmpeg.destroy();
		await exited;
		expect(ffmpeg.process.killed).toBe(true);
	});
});
