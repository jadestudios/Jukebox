import { Readable } from 'node:stream';
import { buffer } from 'node:stream/consumers';
import { describe, expect, test, vi } from 'vitest';
import { Deck, Track } from '../src/Deck.js';

const BYTES_PER_MS = 192;

/** A song in which every sample has the same value, delivered in chunks that do not line up with samples. */
function* tone(value: number, ms: number, chunk = 5_001): Generator<Buffer> {
	const pcm = Buffer.alloc(ms * BYTES_PER_MS);
	for (let i = 0; i < pcm.length; i += 2) pcm.writeInt16LE(value, i);
	for (let i = 0; i < pcm.length; i += chunk) yield pcm.subarray(i, i + chunk);
}

const track = (source: Iterable<Buffer> | Readable, fade = 1_000) =>
	new Track(source instanceof Readable ? source : Readable.from(source), () => fade);

function deck(songs: Track[], fade = 1_000) {
	const [first, ...rest] = songs;
	return new Deck(first!, {
		fade: () => fade,
		onProgress: () => {},
		advance: () => (rest[0]?.isReady ? rest.shift() : undefined),
	});
}

const at = (pcm: Buffer, ms: number) => pcm.readInt16LE(ms * BYTES_PER_MS);

describe('deck', () => {
	test('passes a single song on unchanged', async () => {
		const pcm = await buffer(deck([track(tone(1_234, 3_010))]));
		expect(pcm.equals(Buffer.concat([...tone(1_234, 3_010)]))).toBe(true);
	});

	test('overlaps songs for exactly the length of the fade', async () => {
		const pcm = await buffer(deck([track(tone(10_000, 5_000)), track(tone(-5_000, 4_000)), track(tone(2_000, 3_000))]));
		expect(pcm.length / BYTES_PER_MS).toBe(5_000 + 4_000 + 3_000 - 2 * 1_000);
		expect(at(pcm, 3_990)).toBe(10_000);
		// Both are at 71% halfway
		expect(at(pcm, 4_500)).toBeCloseTo(Math.SQRT1_2 * 5_000, -2);
		expect(at(pcm, 5_010)).toBe(-5_000);
		expect(at(pcm, 9_900)).toBe(2_000);
	});

	test('changes gradually, without steps that could be heard', async () => {
		const pcm = await buffer(deck([track(tone(20_000, 3_000)), track(tone(0, 3_000))]));
		let largest = 0;
		for (let i = 4; i < pcm.length; i += 4) largest = Math.max(largest, Math.abs(pcm.readInt16LE(i) - pcm.readInt16LE(i - 4)));
		expect(largest).toBeLessThanOrEqual(2);
	});

	test('limits loud songs instead of wrapping around', async () => {
		const pcm = await buffer(deck([track(tone(32_767, 3_000)), track(tone(32_767, 3_000))]));
		expect(at(pcm, 2_500)).toBe(32_767);
	});

	test('fades for less when the next song is ready late', async () => {
		const late = new Readable({ read() {} });
		const next = track(late);
		const ready = vi.fn(() => next.isReady);
		const songs = [next];
		const output = new Deck(track(tone(1_000, 3_000)), {
			fade: () => 1_000,
			onProgress: (position) => {
				if (position === 2_600) {
					for (const chunk of tone(500, 2_000)) late.push(chunk);
					late.push(null);
				}
			},
			advance: () => (ready() ? songs.shift() : undefined),
		});
		const pcm = await buffer(output);
		expect(ready.mock.calls.length).toBeGreaterThan(1);
		const length = pcm.length / BYTES_PER_MS;
		expect(length).toBeGreaterThan(4_000);
		expect(length).toBeLessThanOrEqual(5_000);
	});

	test('a song that breaks off is played as far as it goes, then fails', async () => {
		const broken = Readable.from(
			(function* () {
				yield* tone(1_000, 500);
				throw new Error('connection lost');
			})(),
		);
		let length = 0;
		const output = deck([track(broken), track(tone(1, 2_000))]);
		await expect(
			(async () => {
				for await (const chunk of output) length += chunk.length;
			})(),
		).rejects.toThrow('connection lost');
		expect(length / BYTES_PER_MS).toBeGreaterThanOrEqual(480);
	});

	test('does not read a whole song into memory, and closes its sources', async () => {
		const source = Readable.from(tone(1, 60_000));
		const song = track(source);
		await new Promise((resolve) => setTimeout(resolve, 50));
		expect(song.buffered).toBeGreaterThanOrEqual(11_000);
		expect(song.buffered).toBeLessThan(12_000);
		const output = deck([song]);
		output.destroy();
		await vi.waitFor(() => expect(source.destroyed).toBe(true));
	});
});
