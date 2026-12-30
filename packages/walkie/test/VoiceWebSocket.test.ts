import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, test } from 'vitest';
import { WebSocketServer, type WebSocket as ServerSocket } from 'ws';
import { VoiceOpcodes } from '../src/discord/voice.js';
import { VoiceWebSocket } from '../src/networking/VoiceWebSocket.js';

let server: WebSocketServer;
let client: VoiceWebSocket;
let remote: ServerSocket;

beforeEach(async () => {
	server = new WebSocketServer({ port: 0, host: '127.0.0.1' });
	await once(server, 'listening');
	const connection = once(server, 'connection');
	client = new VoiceWebSocket(`ws://127.0.0.1:${(server.address() as AddressInfo).port}`, false);
	await once(client, 'open');
	[remote] = (await connection) as [ServerSocket];
});

afterEach(() => {
	client.on('error', () => {});
	client.destroy();
	for (const socket of server.clients) socket.terminate();
	server.close();
});

describe('VoiceWebSocket', () => {
	test('emits JSON packets and tracks the sequence', async () => {
		const packet = once(client, 'packet');
		remote.send(JSON.stringify({ op: 5, d: { value: 3 }, seq: 7 }));
		expect(await packet).toEqual([{ op: 5, d: { value: 3 }, seq: 7 }]);
		expect(client.sequence).toBe(7);
	});

	test('emits binary messages', async () => {
		const message = once(client, 'binary');
		remote.send(Buffer.from([0x01, 0x02, 25, 9, 8, 7]));
		expect(await message).toEqual([{ op: 25, seq: 258, payload: Buffer.from([9, 8, 7]) }]);
	});

	test('recovers from invalid JSON', async () => {
		const error = new Promise((resolve) => client.once('error', resolve));
		remote.send('asdf');
		expect(await error).toBeInstanceOf(SyntaxError);
		const packet = once(client, 'packet');
		remote.send('{"op":1234}');
		expect(await packet).toEqual([{ op: 1_234 }]);
	});

	test('sends JSON and binary messages', async () => {
		let message = once(remote, 'message');
		client.sendPacket({ op: VoiceOpcodes.DaveTransitionReady, d: { transition_id: 4 } });
		expect(JSON.parse(String((await message)[0]))).toEqual({ op: 23, d: { transition_id: 4 } });
		message = once(remote, 'message');
		client.sendBinaryMessage(VoiceOpcodes.DaveMlsKeyPackage, Buffer.from([1, 2]));
		expect(await message).toEqual([Buffer.from([26, 1, 2]), true]);
	});

	test('passes on the close code', async () => {
		const close = once(client, 'close');
		remote.close(4_017);
		expect((await close)[0].code).toBe(4_017);
	});

	test('measures the ping from heartbeats', async () => {
		remote.on('message', (data) => {
			const { d } = JSON.parse(String(data));
			remote.send(JSON.stringify({ op: VoiceOpcodes.HeartbeatAck, d }));
		});
		client.setHeartbeatInterval(20);
		await once(client, 'packet');
		expect(client.ping).toBeGreaterThanOrEqual(0);
	});

	test('closes when heartbeats are not acknowledged', async () => {
		client.setHeartbeatInterval(20);
		await once(client, 'close');
		expect(client.ping).toBeUndefined();
	});
});
