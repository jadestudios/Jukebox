/** Minimal container writers, so the demuxers can be tested without binary fixtures. */

export const opusHead = Buffer.concat([
	Buffer.from('OpusHead'),
	Buffer.from([1, 2, 0x38, 1, 0x80, 0xbb, 0, 0, 0, 0, 0]),
]);

export function oggPage(segments: Buffer[], { flags = 0, serial = 1, unfinished = false } = {}): Buffer {
	const lacing: number[] = [];
	for (const [index, { length }] of segments.entries()) {
		for (let left = length; left >= 255; left -= 255) lacing.push(255);
		if (!(unfinished && index === segments.length - 1)) lacing.push(length % 255);
	}

	const header = Buffer.alloc(27);
	header.write('OggS');
	header[5] = flags;
	header.writeUInt32BE(serial, 14);
	header[26] = lacing.length;
	return Buffer.concat([header, Buffer.from(lacing), ...segments]);
}

export function element(id: string, body: Buffer): Buffer {
	const size = Buffer.alloc(4);
	size.writeUInt32BE((0x10000000 | body.length) >>> 0);
	return Buffer.concat([Buffer.from(id, 'hex'), size, body]);
}

export const block = (track: number, packet: Buffer) =>
	element('a3', Buffer.concat([Buffer.from([0x80 | track, 0, 0, 0x80]), packet]));

export function webm(packets: Buffer[], head = opusHead): Buffer {
	const entry = Buffer.concat([
		element('d7', Buffer.from([3])),
		element('83', Buffer.from([2])),
		element('86', Buffer.from('A_OPUS')),
		element('63a2', head),
	]);
	return Buffer.concat([
		element('1a45dfa3', element('4282', Buffer.from('webm'))),
		// A segment of unknown size, as used for streaming
		Buffer.from('1853806701ffffffffffffff', 'hex'),
		element('1549a966', Buffer.alloc(300)),
		element('1654ae6b', element('ae', entry)),
		element('1f43b675', Buffer.concat([element('e7', Buffer.from([0])), ...packets.map((packet) => block(3, packet)), block(4, Buffer.from('video'))])),
	]);
}
