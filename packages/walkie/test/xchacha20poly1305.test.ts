import { describe, expect, test } from 'vitest';
import { decrypt, encrypt, hchacha20 } from '../src/util/xchacha20poly1305.js';

const hex = (text: string) => Buffer.from(text, 'hex');
const range = (start: number, length: number) => Buffer.from(Array.from({ length }, (_, i) => start + i));

// Vectors from draft-irtf-cfrg-xchacha-03, sections 2.2.1 and A.3.1
describe('XChaCha20-Poly1305', () => {
	const key = range(0x80, 32);
	const nonce = range(0x40, 24);
	const aad = hex('50515253c0c1c2c3c4c5c6c7');
	const plaintext = Buffer.from(
		"Ladies and Gentlemen of the class of '99: If I could offer you only one tip for the future, sunscreen would be it.",
	);
	const message = hex(
		'bd6d179d3e83d43b9576579493c0e939572a1700252bfaccbed2902c21396cbb' +
			'731c7f1b0b4aa6440bf3a82f4eda7e39ae64c6708c54c216cb96b72e1213b452' +
			'2f8c9ba40db5d945b11b69b982c1bb9e3f3fac2bc369488f76b2383565d3fff9' +
			'21f9664c97637da9768812f615c68b13b52e' +
			'c0875924c1c7987947deafd8780acf49',
	);

	test('derives the subkey', () => {
		expect(hchacha20(range(0, 32), hex('000000090000004a0000000031415927')).toString('hex')).toBe(
			'82413b4227b27bfed30e42508a877d73a0f9e4d58a74a853c12ec41326d3ecdc',
		);
	});

	test('encrypts', () => expect(encrypt(plaintext, aad, nonce, key)).toEqual(message));
	test('decrypts', () => expect(decrypt(message, aad, nonce, key)).toEqual(plaintext));

	test('works when the key and nonce are slices of a larger buffer', () => {
		const buffer = Buffer.concat([Buffer.alloc(3), key, nonce]);
		expect(encrypt(plaintext, aad, buffer.subarray(35), buffer.subarray(3, 35))).toEqual(message);
	});

	test.each([0, 60, 129])('rejects a message with byte %i changed', (index) => {
		const tampered = Buffer.from(message);
		tampered[index]! ^= 1;
		expect(() => decrypt(tampered, aad, nonce, key)).toThrow();
	});

	test('rejects changed additional data and bad sizes', () => {
		expect(() => decrypt(message, Buffer.alloc(12), nonce, key)).toThrow();
		expect(() => decrypt(Buffer.alloc(15), aad, nonce, key)).toThrow(RangeError);
		expect(() => encrypt(plaintext, aad, nonce, key.subarray(1))).toThrow(RangeError);
		expect(() => encrypt(plaintext, aad, nonce.subarray(1), key)).toThrow(RangeError);
	});
});
