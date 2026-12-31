import { Buffer } from 'node:buffer';
import crypto from 'node:crypto';

export const CHANNEL_ID = '927310423890473011';

/** A vector with a variable length, as MLS (RFC 9420) encodes it. */
function vector(...parts: Buffer[]): Buffer {
	const data = Buffer.concat(parts);
	const { length } = data;
	return Buffer.concat([length < 64 ? Buffer.from([length]) : Buffer.from([0x40 | (length >> 8), length & 0xff]), data]);
}

function uint64(value: bigint | string): Buffer {
	const buffer = Buffer.alloc(8);
	buffer.writeBigUInt64BE(BigInt(value));
	return buffer;
}

function transition(id: number, message: Buffer): Buffer {
	const buffer = Buffer.alloc(2);
	buffer.writeUInt16BE(id);
	return Buffer.concat([buffer, message]);
}

/**
 * The part of Discord's voice server that decides who is in the encrypted group.
 */
export class VoiceServer {
	private readonly keys = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });

	/** The payload of `DaveMlsExternalSender`. */
	public get externalSender(): Buffer {
		// The last 65 bytes are the uncompressed point
		const point = this.keys.publicKey.export({ type: 'spki', format: 'der' }).subarray(-65);
		return Buffer.concat([vector(point), Buffer.from([0, 1]), vector(Buffer.from([0]))]);
	}

	/** The payload of `DaveMlsProposals`, which adds the owners of key packages to the group. */
	public add(epoch: bigint, ...keyPackages: Buffer[]): Buffer {
		return Buffer.concat([Buffer.from([0]), vector(...keyPackages.map((keyPackage) => this.proposal(epoch, keyPackage)))]);
	}

	public static announce(transitionId: number, message: Buffer): Buffer {
		return transition(transitionId, message);
	}

	private proposal(epoch: bigint, keyPackage: Buffer): Buffer {
		const content = Buffer.concat([
			Buffer.from([0, 1, 0, 1]), // MLS 1.0, public message
			vector(uint64(CHANNEL_ID)),
			uint64(epoch),
			Buffer.from([2, 0, 0, 0, 0]), // From the first external sender
			vector(),
			Buffer.from([2, 0, 1]), // A proposal to add someone
			keyPackage,
		]);
		const signed = Buffer.concat([vector(Buffer.from('MLS 1.0 FramedContentTBS')), vector(content)]);
		return Buffer.concat([content, vector(crypto.sign('sha256', signed, this.keys.privateKey))]);
	}
}
