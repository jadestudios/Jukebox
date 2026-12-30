import { Buffer } from 'node:buffer';
import { createCipheriv, createDecipheriv } from 'node:crypto';

/**
 * XChaCha20-Poly1305 (draft-irtf-cfrg-xchacha-03) on top of the ChaCha20-Poly1305 that ships with Node.
 *
 * Only the HChaCha20 subkey derivation is implemented here; encryption and authentication stay in OpenSSL.
 */

const KEY_LENGTH = 32;
const NONCE_LENGTH = 24;
export const TAG_LENGTH = 16;

const rotl = (value: number, bits: number) => (value << bits) | (value >>> (32 - bits));

function quarterRound(state: Int32Array, a: number, b: number, c: number, d: number) {
	state[a] = state[a]! + state[b]!;
	state[d] = rotl(state[d]! ^ state[a]!, 16);
	state[c] = state[c]! + state[d]!;
	state[b] = rotl(state[b]! ^ state[c]!, 12);
	state[a] = state[a]! + state[b]!;
	state[d] = rotl(state[d]! ^ state[a]!, 8);
	state[c] = state[c]! + state[d]!;
	state[b] = rotl(state[b]! ^ state[c]!, 7);
}

/**
 * Derives a 32-byte subkey from a key and the first 16 bytes of an extended nonce.
 */
export function hchacha20(key: Uint8Array, nonce: Uint8Array): Buffer {
	const keyView = new DataView(key.buffer, key.byteOffset, key.byteLength);
	const nonceView = new DataView(nonce.buffer, nonce.byteOffset, nonce.byteLength);

	const state = new Int32Array(16);
	state.set([0x61707865, 0x3320646e, 0x79622d32, 0x6b206574]);
	for (let i = 0; i < 8; i++) state[4 + i] = keyView.getInt32(i * 4, true);
	for (let i = 0; i < 4; i++) state[12 + i] = nonceView.getInt32(i * 4, true);

	for (let round = 0; round < 10; round++) {
		quarterRound(state, 0, 4, 8, 12);
		quarterRound(state, 1, 5, 9, 13);
		quarterRound(state, 2, 6, 10, 14);
		quarterRound(state, 3, 7, 11, 15);
		quarterRound(state, 0, 5, 10, 15);
		quarterRound(state, 1, 6, 11, 12);
		quarterRound(state, 2, 7, 8, 13);
		quarterRound(state, 3, 4, 9, 14);
	}

	const subkey = Buffer.alloc(KEY_LENGTH);
	for (let i = 0; i < 4; i++) {
		subkey.writeInt32LE(state[i]!, i * 4);
		subkey.writeInt32LE(state[12 + i]!, 16 + i * 4);
	}

	return subkey;
}

function deriveParameters(key: Uint8Array, nonce: Uint8Array) {
	if (key.length !== KEY_LENGTH) throw new RangeError(`Key must be ${KEY_LENGTH} bytes`);
	if (nonce.length !== NONCE_LENGTH) throw new RangeError(`Nonce must be ${NONCE_LENGTH} bytes`);
	const iv = Buffer.alloc(12);
	iv.set(nonce.subarray(16), 4);
	return { subkey: hchacha20(key, nonce), iv };
}

/**
 * Encrypts a message, returning the ciphertext followed by the authentication tag.
 */
export function encrypt(plaintext: Uint8Array, aad: Uint8Array, nonce: Uint8Array, key: Uint8Array): Buffer {
	const { subkey, iv } = deriveParameters(key, nonce);
	const cipher = createCipheriv('chacha20-poly1305', subkey, iv, { authTagLength: TAG_LENGTH });
	cipher.setAAD(aad, { plaintextLength: plaintext.length });
	return Buffer.concat([cipher.update(plaintext), cipher.final(), cipher.getAuthTag()]);
}

/**
 * Decrypts a message produced by {@link encrypt}. Throws if authentication fails.
 */
export function decrypt(message: Uint8Array, aad: Uint8Array, nonce: Uint8Array, key: Uint8Array): Buffer {
	if (message.length < TAG_LENGTH) throw new RangeError('Message is too short to be authenticated');
	const { subkey, iv } = deriveParameters(key, nonce);
	const ciphertext = message.subarray(0, message.length - TAG_LENGTH);
	const decipher = createDecipheriv('chacha20-poly1305', subkey, iv, { authTagLength: TAG_LENGTH });
	decipher.setAAD(aad, { plaintextLength: ciphertext.length });
	decipher.setAuthTag(message.subarray(message.length - TAG_LENGTH));
	return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
}
