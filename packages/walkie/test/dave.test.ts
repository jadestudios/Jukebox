import { Buffer } from 'node:buffer';
import { EventEmitter } from 'node:events';
import Davey from '@snazzah/davey';
import { afterEach, beforeEach, describe, expect, test, vitest } from 'vitest';
import { SILENCE_FRAME } from '../src/audio/AudioPlayer.js';
import { VoiceOpcodes } from '../src/discord/voice.js';
import type { DAVESession } from '../src/networking/DAVESession.js';
import { Networking, NetworkingStatusCode } from '../src/networking/Networking.js';
import { VoiceReceiver } from '../src/receive/VoiceReceiver.js';
import { CHANNEL_ID, VoiceServer } from './__mocks__/VoiceServer.js';

vitest.mock('../src/networking/VoiceWebSocket.js', async () => {
	const { EventEmitter: Emitter } = await import('node:events');
	return {
		VoiceWebSocket: class extends Emitter {
			public sendPacket() {}
			public sendBinaryMessage() {}
			public destroy() {}
		},
	};
});

const IDS = { ann: '158049329150427136', bob: '158533742254751744', cat: '158533742254751745' };
const EVERYONE = Object.values(IDS);
const SPEECH = Buffer.from('some audio that nobody else should be able to read');
const SECRET_KEY = Array.from({ length: 32 }, (_, i) => i);

let server: VoiceServer;
let clients: Client[];

/** A bot that is connected to the stand-in server. */
class Client {
	public readonly networking: Networking;

	public readonly sent: { d: any; op: VoiceOpcodes }[] = [];

	public readonly binary: { op: VoiceOpcodes; payload: Buffer }[] = [];

	public constructor(
		public readonly id: string,
		version = 1,
		others = EVERYONE.filter((user) => user !== id),
	) {
		this.networking = new Networking(
			{ endpoint: 'localhost', serverId: '1', userId: id, sessionId: 's', token: 't', channelId: CHANNEL_ID } as any,
			{},
		);
		const ws = Object.assign(new EventEmitter(), {
			sendPacket: (packet: any) => this.sent.push(packet),
			sendBinaryMessage: (op: VoiceOpcodes, payload: Buffer) => this.binary.push({ op, payload }),
			destroy: () => {},
		});
		const udp = Object.assign(new EventEmitter(), { send: () => {}, destroy: () => {} });
		this.networking.on('error', (error) => {
			throw error;
		});
		this.networking.state = {
			...this.networking.state,
			code: NetworkingStatusCode.SelectingProtocol,
			ws,
			udp,
			connectionData: { ssrc: 1, connectedClients: new Set(others) },
		} as any;
		this.packet(VoiceOpcodes.SessionDescription, {
			mode: 'aead_aes256_gcm_rtpsize',
			secret_key: SECRET_KEY,
			dave_protocol_version: version,
		});
		if (version > 0) this.message(VoiceOpcodes.DaveMlsExternalSender, server.externalSender);
		clients.push(this);
	}

	public get dave(): DAVESession {
		return (this.networking.state as any).dave;
	}

	public get keyPackage(): Buffer {
		return this.binary.findLast(({ op }) => op === VoiceOpcodes.DaveMlsKeyPackage)!.payload;
	}

	/** Which transitions the server was told to go ahead with. */
	public get ready(): number[] {
		return this.sent.filter(({ op }) => op === VoiceOpcodes.DaveTransitionReady).map(({ d }) => d.transition_id);
	}

	public get invalidated(): number[] {
		return this.sent.filter(({ op }) => op === VoiceOpcodes.DaveMlsInvalidCommitWelcome).map(({ d }) => d.transition_id);
	}

	public packet(op: VoiceOpcodes, d: object) {
		this.networking['onWsPacket']({ op, d } as any);
	}

	public message(op: VoiceOpcodes, payload: Buffer) {
		this.networking['onWsBinary']({ op, payload, seq: 0 } as any);
	}

	/** Answers proposals, keeping the parts apart that are sent as one message. */
	public propose(proposals: Buffer): { commit: Buffer; welcome: Buffer } {
		const spy = vitest.spyOn(this.dave.session!, 'processProposals');
		this.message(VoiceOpcodes.DaveMlsProposals, proposals);
		const { commit, welcome } = spy.mock.results[0]!.value;
		spy.mockRestore();
		expect(this.binary.at(-1)).toEqual({ op: VoiceOpcodes.DaveMlsCommitWelcome, payload: Buffer.concat([commit, welcome]) });
		return { commit, welcome };
	}

	public execute(transitionId: number) {
		this.packet(VoiceOpcodes.DaveExecuteTransition, { transition_id: transitionId });
	}

	/** What reaches the network, without the encryption between client and server. */
	public say(audio = SPEECH): Buffer | undefined {
		const packet = this.networking.prepareAudioPacket(audio);
		if (!packet) return undefined;
		const receiver = Object.create(VoiceReceiver.prototype) as VoiceReceiver;
		return receiver['decrypt'](packet, 'aead_aes256_gcm_rtpsize', Buffer.alloc(12), new Uint8Array(SECRET_KEY));
	}

	public hear(from: Client, audio: Buffer | undefined) {
		return this.dave.decrypt(audio!, from.id);
	}
}

/** Whether every one of them understands the others, without the audio being readable on the way. */
function expectEncryptedCall(...members: Client[]) {
	for (const speaker of members) {
		const audio = speaker.say();
		expect(audio).toBeDefined();
		expect(audio!.includes(SPEECH.subarray(0, 8))).toBe(false);
		for (const listener of members) if (listener !== speaker) expect(listener.hear(speaker, audio)).toEqual(SPEECH);
	}
}

/** Two clients who have been told about their group, which the transition switches to. */
function meet(transitionId: number, ann = new Client(IDS.ann), bob = new Client(IDS.bob)) {
	const { commit, welcome } = ann.propose(server.add(0n, bob.keyPackage));
	ann.message(VoiceOpcodes.DaveMlsAnnounceCommitTransition, VoiceServer.announce(transitionId, commit));
	bob.message(VoiceOpcodes.DaveMlsWelcome, VoiceServer.announce(transitionId, welcome));
	return { ann, bob };
}

beforeEach(() => {
	server = new VoiceServer();
	clients = [];
});

afterEach(() => {
	for (const { networking } of clients) networking.destroy();
});

describe('end-to-end encryption', () => {
	test('clients who join together understand each other', () => {
		const { ann, bob } = meet(0);
		expectEncryptedCall(ann, bob);
		expect(ann.dave.voicePrivacyCode).toMatch(/^\d{30}$/);
		expect(bob.dave.voicePrivacyCode).toBe(ann.dave.voicePrivacyCode);
		// Nobody has to wait for the first transition
		expect([...ann.ready, ...bob.ready]).toEqual([]);
	});

	test('sends nothing but silence until there is a key', () => {
		const ann = new Client(IDS.ann);
		expect(ann.say()).toBeUndefined();
		expect(ann.networking.dispatchAudio()).toBe(false);
		expect(ann.say(SILENCE_FRAME)).toEqual(SILENCE_FRAME);

		// Alone in the channel, there is no group and so no key
		ann.packet(VoiceOpcodes.DavePrepareTransition, { transition_id: 0, protocol_version: 1 });
		expect(ann.say()).toBeUndefined();
	});

	test('a packet that was prepared earlier is not sent in place of a skipped one', () => {
		const ann = new Client(IDS.ann);
		ann.networking.prepareAudioPacket(SILENCE_FRAME);
		ann.networking.prepareAudioPacket(SPEECH);
		expect(ann.networking.dispatchAudio()).toBe(false);
	});

	test('new keys are used when the transition is executed, not before', () => {
		const { ann, bob } = meet(7);
		expect([ann.ready, bob.ready]).toEqual([[7], [7]]);
		expect(ann.say()).toBeUndefined();
		for (const client of [ann, bob]) client.execute(7);
		expectEncryptedCall(ann, bob);
	});

	test('someone else joining changes the keys without an interruption', () => {
		const { ann, bob } = meet(0);
		const cat = new Client(IDS.cat);
		const proposals = server.add(1n, cat.keyPackage);
		const { commit, welcome } = ann.propose(proposals);
		bob.propose(proposals);
		for (const client of [ann, bob]) client.message(VoiceOpcodes.DaveMlsAnnounceCommitTransition, VoiceServer.announce(8, commit));
		cat.message(VoiceOpcodes.DaveMlsWelcome, VoiceServer.announce(8, welcome));

		expectEncryptedCall(ann, bob);
		expect(cat.say()).toBeUndefined();

		// The server does not reach everyone at the same time
		ann.execute(8);
		expect(bob.hear(ann, ann.say())).toEqual(SPEECH);
		expect(ann.hear(bob, bob.say())).toEqual(SPEECH);
		expect(cat.hear(ann, ann.say())).toEqual(SPEECH);

		for (const client of [bob, cat]) client.execute(8);
		expectEncryptedCall(ann, bob, cat);
	});

	test('refuses a group with someone who is not in the channel', () => {
		const ann = new Client(IDS.ann);
		const bob = new Client(IDS.bob, 1, []);
		const { welcome } = ann.propose(server.add(0n, bob.keyPackage));
		const before = bob.keyPackage;
		bob.message(VoiceOpcodes.DaveMlsWelcome, VoiceServer.announce(9, welcome));
		expect(bob.invalidated).toEqual([9]);
		expect(bob.ready).toEqual([]);
		// It asks to be added again
		expect(bob.keyPackage).not.toEqual(before);
	});

	test('ignores a commit it has no use for', () => {
		const ann = new Client(IDS.ann);
		ann.message(VoiceOpcodes.DaveMlsAnnounceCommitTransition, VoiceServer.announce(9, Buffer.alloc(0)));
		expect(ann.ready).toEqual([]);
		expect(ann.invalidated).toEqual([]);
	});

	test('recovers from a broken commit, and can join again', () => {
		const ann = new Client(IDS.ann);
		const bob = new Client(IDS.bob);
		ann.propose(server.add(0n, bob.keyPackage));
		ann.message(VoiceOpcodes.DaveMlsAnnounceCommitTransition, VoiceServer.announce(9, Buffer.from('broken')));
		expect(ann.invalidated).toEqual([9]);
		ann.message(VoiceOpcodes.DaveMlsExternalSender, server.externalSender);
		meet(0, ann, bob);
		expectEncryptedCall(ann, bob);
	});

	test('downgrades and upgrades when executed', () => {
		const { ann, bob } = meet(0);
		for (const client of [ann, bob]) client.packet(VoiceOpcodes.DavePrepareTransition, { transition_id: 10, protocol_version: 0 });
		expect(ann.ready).toEqual([10]);
		expectEncryptedCall(ann, bob);

		ann.execute(10);
		expect(ann.say()).toEqual(SPEECH);
		expect(bob.hear(ann, ann.say())).toEqual(SPEECH);
		bob.execute(10);
		expect(bob.say()).toEqual(SPEECH);

		for (const client of [ann, bob]) {
			client.packet(VoiceOpcodes.DavePrepareEpoch, { epoch: 1, protocol_version: 1 });
			client.message(VoiceOpcodes.DaveMlsExternalSender, server.externalSender);
		}

		meet(11, ann, bob);
		expect(ann.say()).toEqual(SPEECH);
		expect(bob.hear(ann, ann.say())).toEqual(SPEECH);
		for (const client of [ann, bob]) client.execute(11);
		expectEncryptedCall(ann, bob);
	});

	test('a call that starts without encryption can be upgraded', () => {
		const [ann, bob] = [new Client(IDS.ann, 0), new Client(IDS.bob, 0)];
		expect(ann.say()).toEqual(SPEECH);
		for (const client of [ann, bob]) {
			client.packet(VoiceOpcodes.DavePrepareEpoch, { epoch: 1, protocol_version: 1 });
			client.message(VoiceOpcodes.DaveMlsExternalSender, server.externalSender);
		}

		meet(12, ann, bob);
		expect(ann.say()).toEqual(SPEECH);
		for (const client of [ann, bob]) client.execute(12);
		expectEncryptedCall(ann, bob);
	});

	test('announces the version that davey supports', () => {
		expect(Davey.DAVE_PROTOCOL_VERSION).toBe(1);
	});
});
