import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { Readable, type Duplex } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest';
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

// The same tests for WebAssembly, and for an installed FFmpeg if there is one
const native = (() => {
	const file = process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg';
	return (process.env.PATH ?? '').split(delimiter).map((folder) => join(folder, file)).find((path) => existsSync(path));
})();

describe.each([['wasm', ''], ...(native ? [['native', native]] : [])] as [string, string][])('FFmpeg (%s)', (type, path) => {
	const raw = ['-f', 's16le', '-ar', '48000', '-ac', '2'];
	beforeAll(() => {
		vi.stubEnv('FFMPEG_PATH', path);
		expect(FFmpeg.getInfo(true).type).toBe(type);
	});
	afterAll(() => {
		vi.unstubAllEnvs();
		FFmpeg.getInfo(true);
	});

	test('converts what is written to it, however much that is', async () => {
		// More than fits into the buffers in between, several times over
		const input = Buffer.alloc(9_600_000);
		for (let i = 0; i < input.length; i += 4) input.writeInt32LE((i * 2_654_435_761) | 0, i);
		const output = Buffer.concat(await run(slices(input, 100_003), new FFmpeg({ args: [...raw, '-i', '-', ...raw] })));
		expect(output.equals(input)).toBe(true);
	});

	test('hands out audio before the input is complete, and waits for a slow reader', async () => {
		const ffmpeg = new FFmpeg({ args: [...raw, '-i', '-', ...raw] });
		let written = 0;
		const input = new Readable({
			read() {
				written += 50_000;
				this.push(Buffer.alloc(50_000));
			},
		});
		input.pipe(ffmpeg);
		await once(ffmpeg, 'readable');
		expect(ffmpeg.read(4)).toEqual(Buffer.alloc(4));
		await vi.waitFor(async () => {
			const before = written;
			await new Promise((resolve) => setTimeout(resolve, 50));
			expect(written).toBe(before);
		});
		expect(written).toBeLessThan(10_000_000);
		input.unpipe();
		ffmpeg.destroy();
	});

	test('ignores input it does not need', async () => {
		const ffmpeg = new FFmpeg({ args: [...raw, '-i', '-', '-t', '0.01', ...raw] });
		const output = Buffer.concat(await run(slices(Buffer.alloc(5_000_000), 100_000), ffmpeg));
		expect(output.length).toBe(1_920);
	});

	test('reads a local file', async () => {
		const folder = mkdtempSync(join(tmpdir(), 'blender-'));
		const path = join(folder, 'a file.raw');
		writeFileSync(path, samples(1, 2, 3, 4));
		const ffmpeg = new FFmpeg({ args: [...raw, '-i', path, ...raw] });
		expect(Buffer.concat(await ffmpeg.toArray())).toEqual(samples(1, 2, 3, 4));
		rmSync(folder, { recursive: true });
	});

	test('reports why a conversion failed', async () => {
		const convert = (...args: string[]) => run([Buffer.alloc(1_000)], new FFmpeg({ args }));
		await expect(convert('-f', 's16le')).rejects.toThrow(/FFmpeg failed: .*(Invalid data|invalid data)/);
		await expect(convert(...raw, '-i', '-', '-af', 'nope', ...raw)).rejects.toThrow(/FFmpeg failed: .*nope/);
	});

	test('stops when destroyed, also while it waits', async () => {
		const ffmpeg = new FFmpeg({ args: raw });
		ffmpeg.write(Buffer.alloc(100));
		await new Promise((resolve) => setTimeout(resolve, 100));
		ffmpeg.destroy();
		await once(ffmpeg, 'close');
	});
});

describe('FFmpeg as WebAssembly', () => {
	test('cannot read files through a filter', async () => {
		vi.stubEnv('FFMPEG_PATH', '');
		FFmpeg.getInfo(true);
		const folder = mkdtempSync(join(tmpdir(), 'blender-'));
		const file = join(folder, 'secret.wav');
		const wav = Buffer.concat([Buffer.from('RIFF\0\0\0\0WAVEfmt \x10\0\0\0\x01\0\x02\0', 'latin1'), Buffer.alloc(1_016)]);
		wav.writeUInt32LE(48_000, 24);
		wav.writeUInt32LE(192_000, 28);
		wav.writeUInt16LE(4, 32);
		wav.writeUInt16LE(16, 34);
		wav.write('data', 36);
		wav.writeUInt32LE(1_000, 40);
		writeFileSync(file, wav);
		const output = ['-f', 's16le'];
		expect(await new FFmpeg({ args: ['-i', file, ...output] }).toArray()).not.toEqual([]);

		const path = file.replaceAll('\\', '/').replace(':', '\\:');
		const args = [...output, '-i', '-', '-af', `amovie='${path}'`, ...output];
		await expect(run([Buffer.alloc(1_000)], new FFmpeg({ args }))).rejects.toThrow('avformat_open_input');
		rmSync(folder, { recursive: true });
		vi.unstubAllEnvs();
	});
});
