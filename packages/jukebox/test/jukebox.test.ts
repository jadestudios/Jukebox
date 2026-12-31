import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import { opus } from '@jadestudios/blender';
import { ensureYtDlp } from '@jadestudios/roadie';
import * as tubular from '@jadestudios/tubular';
import { AudioPlayerStatus, VoiceConnectionStatus } from '@jadestudios/walkie';
import { ChannelType, Collection } from 'discord.js';
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { transcodeArguments } from '../src/Filters.js';
import {
	JukeboxError,
	Player,
	RepeatMode,
	Song,
	StreamFilters,
	Utils,
	type PlayerEvents,
	type PlayerOptions,
	type Queue,
} from '../src/index.js';
import { clearSearchCache, isAlternate, openSong } from '../src/resolver.js';
import { webm } from './containers.js';

/** Stands in for a ready voice connection. The audio player, demuxer and codec are the real ones. */
class FakeConnection extends EventEmitter {
	public state: { status: string } = { status: VoiceConnectionStatus.Ready };
	public rejoinAttempts = 0;
	public frames = 0;
	public subscribe(player: any) {
		return player.subscribe(this);
	}
	public onSubscriptionRemoved() {}
	public setSpeaking() {}
	public prepareAudioPacket() {}
	public dispatchAudio() {
		this.frames++;
	}
	public destroy() {
		if (this.state.status === VoiceConnectionStatus.Destroyed) throw new Error('Already destroyed');
		const old = this.state;
		this.state = { status: VoiceConnectionStatus.Destroyed };
		this.emit('stateChange', old, this.state);
	}
}

let connection: FakeConnection;
vi.mock('@jadestudios/walkie', async (original) => ({
	...(await original<typeof import('@jadestudios/walkie')>()),
	joinVoiceChannel: () => connection,
}));
// Creating a player must not download anything here
vi.mock('@jadestudios/roadie', () => ({ ensureYtDlp: vi.fn() }));
vi.mock('@jadestudios/tubular', async (original) => ({
	...(await original<typeof import('@jadestudios/tubular')>()),
	search: vi.fn(),
	getVideo: vi.fn(),
	getPlaylist: vi.fn(),
	getAudioStream: vi.fn(),
}));
const youtube = vi.mocked(tubular);

const encoder = new opus.WasmOpusCodec(48_000, 2);
const silence = encoder.encode(Buffer.alloc(3_840), 960);
/** Frames last 20ms. */
const audio = (frames: number) => webm(Array.from({ length: frames }, () => silence));

/** Ids are the title padded to 11 characters. */
const video = (title: string, extra: Partial<tubular.Video> = {}): tubular.Video => ({
	id: title.padEnd(11, '_'),
	title,
	author: 'Author',
	duration: 60,
	isLive: false,
	thumbnail: '',
	url: `https://www.youtube.com/watch?v=${title.padEnd(11, '_')}`,
	...extra,
});
const found = <T>(value: T) => ({ name: 'web', value, failed: [] });

let player: Player;
let events: string[];
let errors: Error[];
const client = new EventEmitter() as any;
const members = new Collection<string, object>();
const channel: any = { id: 'voice', type: ChannelType.GuildVoice, isVoiceBased: () => true, members };
const guild: any = { id: 'guild', channels: { resolve: (id: unknown) => (id === 'voice' ? channel : null) }, members: {} };
channel.guild = guild;

async function join(options: PlayerOptions = {}): Promise<Queue> {
	player = new Player(client, { leaveOnEnd: false, leaveOnStop: false, ...options });
	events = [];
	errors = [];
	const names: (keyof PlayerEvents)[] = ['songAdd', 'songFirst', 'songChanged', 'queueEnd', 'queueDestroyed', 'playlistAdd', 'clientDisconnect', 'channelEmpty'];
	for (const name of names) {
		(player as EventEmitter).on(name, (_queue: Queue, item?: unknown) => void events.push(item instanceof Song ? `${name}:${item.name}` : name));
	}
	player.on('error', (_message, _queue, cause) => void errors.push(cause));
	return player.createQueue('guild').join('voice');
}

const event = (name: keyof PlayerEvents) => new Promise((resolve) => player.once(name, resolve as () => void));
const playing = (queue: Queue, name: string) =>
	vi.waitFor(() => expect(queue.isPlaying && queue.nowPlaying?.name).toBe(name), { timeout: 3_000, interval: 5 });

beforeEach(() => {
	clearSearchCache();
	connection = new FakeConnection();
	client.removeAllListeners();
	client.user = { id: 'bot' };
	client.guilds = { resolve: (id: string) => (id === 'guild' ? guild : null) };
	members.clear();
	members.set('bot', {}).set('user', {});
	youtube.search.mockImplementation(async (query) => found([video(query)]));
	youtube.getAudioStream.mockImplementation(async () => found({ source: Readable.from([audio(500)]), format: 'webm/opus' as const }));
});
afterEach(() => {
	for (const queue of player?.queues.values() ?? []) queue.leave();
	vi.resetAllMocks();
});

describe('playback', () => {
	test('plays songs in order until the queue ends', async () => {
		youtube.getAudioStream.mockImplementation(async () => found({ source: Readable.from([audio(5)]), format: 'webm/opus' as const }));
		const queue = await join();
		const ended = event('queueEnd');
		await queue.play('one', { data: { by: 'me' } });
		expect(queue.nowPlaying?.data).toEqual({ by: 'me' });
		await queue.play('two');
		await ended;
		expect(events).toEqual(['songAdd:one', 'songAdd:two', 'songFirst:one', 'songChanged:two', 'queueEnd']);
		expect(connection.frames).toBeGreaterThan(10);
		expect(errors).toEqual([]);
		expect(queue.destroyed).toBe(false);
	});

	test('skips a song that no source can play', async () => {
		youtube.getAudioStream.mockRejectedValueOnce(new Error('blocked'));
		const queue = await join({ alternateUploads: false });
		const first = queue.play('one');
		await queue.play('two');
		await expect(first).rejects.toMatchObject({ name: 'StreamUnavailable', cause: { message: 'blocked' } });
		await playing(queue, 'two');
		expect(queue.songs).toHaveLength(1);
		expect(errors).toHaveLength(1);
	});

	test('does not crash when an error has no listener', async () => {
		youtube.getAudioStream.mockRejectedValue(new Error('blocked'));
		const queue = await join();
		player.removeAllListeners('error');
		await expect(queue.play('one')).rejects.toBeInstanceOf(JukeboxError);
		await expect(queue.play('')).rejects.toBeInstanceOf(JukeboxError);
	});

	test('a repeating song that cannot play is not restarted forever', async () => {
		youtube.getAudioStream.mockImplementation(async () => found({ source: Readable.from([Buffer.from('broken')]), format: 'webm/opus' as const }));
		const queue = await join();
		queue.setRepeatMode(RepeatMode.SONG);
		const ended = event('queueEnd');
		await queue.play('one');
		await ended;
		expect(youtube.getAudioStream).toHaveBeenCalledOnce();
		expect(errors.length).toBeGreaterThan(0);
	});

	test.each([
		[RepeatMode.SONG, ['one', 'one']],
		[RepeatMode.QUEUE, ['two', 'one']],
	])('repeat mode %i', async (mode, expected) => {
		youtube.getAudioStream.mockImplementation(async () => found({ source: Readable.from([audio(4)]), format: 'webm/opus' as const }));
		const queue = await join();
		queue.setRepeatMode(mode);
		await queue.play('one');
		await queue.play('two');
		await vi.waitFor(() => expect(events.filter((name) => name.startsWith('songChanged')).length).toBeGreaterThanOrEqual(2), 3_000);
		expect(events.filter((name) => name.startsWith('songChanged')).slice(0, 2)).toEqual(expected.map((name) => `songChanged:${name}`));
		expect(events.filter((name) => name.startsWith('songFirst'))).toEqual(['songFirst:one']);
	});
});

describe('controls', () => {
	test('skips, also while paused', async () => {
		const queue = await join();
		for (const name of ['one', 'two', 'three']) await queue.play(name);
		await playing(queue, 'one');
		expect(queue.skip()?.name).toBe('one');
		await playing(queue, 'two');
		expect(queue.setPaused(true)).toBe(true);
		expect(queue.paused).toBe(true);
		queue.skip();
		await playing(queue, 'three');
		expect(queue.paused).toBe(false);
	});

	test('skips a song that is still loading', async () => {
		let signal: AbortSignal | undefined;
		youtube.getAudioStream.mockImplementationOnce((_id, options) => {
			signal = options?.signal;
			return new Promise((_resolve, reject) => signal!.addEventListener('abort', () => reject(signal!.reason)));
		});
		const queue = await join();
		const first = queue.play('one');
		await queue.play('two');
		await vi.waitFor(() => expect(signal).toBeDefined());
		queue.skip();
		expect((await first).name).toBe('one');
		expect(signal!.aborted).toBe(true);
		await playing(queue, 'two');
		expect(errors).toEqual([]);
	});

	test('stops and can be used again', async () => {
		const queue = await join();
		await queue.play('one');
		await queue.play('two');
		await playing(queue, 'one');
		const ended = event('queueEnd');
		queue.stop();
		await ended;
		expect(queue.songs).toEqual([]);
		queue.stop();
		await queue.play('three');
		await playing(queue, 'three');
	});

	test('stop leaves when asked to, and leaving happens once', async () => {
		const queue = await join({ leaveOnStop: true });
		await queue.play('one');
		await playing(queue, 'one');
		const destroyed = event('queueDestroyed');
		queue.stop();
		await destroyed;
		queue.leave();
		expect(connection.state.status).toBe(VoiceConnectionStatus.Destroyed);
		expect(player.hasQueue('guild')).toBe(false);
		expect(events.filter((name) => name === 'queueDestroyed')).toHaveLength(1);
		expect(() => queue.shuffle()).toThrow(JukeboxError);
	});

	test('inserts, removes, clears and shuffles without touching the current song', async () => {
		const queue = await join();
		for (const name of ['one', 'two', 'three']) await queue.play(name);
		await queue.play('next', { index: 0 });
		const names = () => queue.songs.map(({ name }) => name);
		expect(names()).toEqual(['one', 'next', 'two', 'three']);
		expect(queue.remove(1)?.name).toBe('next');
		expect(queue.shuffle()[0]?.name).toBe('one');
		expect(names().sort()).toEqual(['one', 'three', 'two']);
		queue.clearQueue();
		expect(names()).toEqual(['one']);
	});

	test('an empty queue stays empty', async () => {
		const queue = await join();
		queue.clearQueue();
		queue.shuffle();
		expect(queue.songs).toEqual([]);
		expect(queue.skip()).toBeUndefined();
	});

	test('keeps the volume for following songs and rejects bad values', async () => {
		const queue = await join();
		await queue.play('one');
		expect(queue.setVolume(200)).toBe(true);
		expect(queue.setVolume(Number.NaN)).toBe(false);
		expect(queue.setVolume(-1)).toBe(false);
		expect(queue.volume).toBe(200);
		expect(queue.connection!.resource!.volume!.volume).toBeCloseTo(1);
		await queue.play('two');
		await playing(queue, 'one');
		queue.skip();
		await playing(queue, 'two');
		expect(queue.connection!.resource!.volume!.volume).toBeCloseTo(1);
	});

	test('seeking past the end skips, and progress is shown', async () => {
		const queue = await join();
		await queue.play('one');
		await queue.play('two');
		await playing(queue, 'one');
		expect(String(queue.createProgressBar({ size: 10 }))).toBe('[>          ][00:00/01:00]');
		expect(await queue.seek(60_000)).toBe(true);
		await playing(queue, 'two');
		expect(await queue.seek(Number.NaN)).toBe(false);
	});

	test('controls need something that is playing', async () => {
		const queue = await join();
		await expect(queue.seek(0)).rejects.toMatchObject({ name: 'NothingPlaying' });
		expect(() => queue.setPaused()).toThrow(JukeboxError);
		expect(() => queue.setRepeatMode(9 as RepeatMode)).toThrow(JukeboxError);
		await expect(new Player(client).createQueue('guild').play('one')).rejects.toMatchObject({ name: 'NoVoiceConnection' });
	});
});

describe('leaving after a while', () => {
	const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
	const stopped = async (queue: Queue) => {
		const ended = event('queueEnd');
		queue.stop();
		await ended;
	};

	test('playing cancels the countdown, and every stop starts a new one', async () => {
		const queue = await join({ leaveOnStop: true, timeout: 600 });
		await queue.play('one');
		await playing(queue, 'one');
		await stopped(queue);
		await wait(300);
		await queue.play('two');
		await playing(queue, 'two');
		await stopped(queue);
		await wait(400); // The first countdown would be over by now
		expect(queue.destroyed).toBe(false);
		await wait(400);
		expect(queue.destroyed).toBe(true);
	});

	test('does not leave while a song is being looked up', async () => {
		const queue = await join({ leaveOnStop: true, timeout: 200 });
		await queue.play('one');
		await playing(queue, 'one');
		await stopped(queue);
		youtube.search.mockImplementationOnce(async (query) => {
			await wait(400);
			return found([video(query)]);
		});
		await queue.play('two');
		await playing(queue, 'two');
	});

	test('still leaves when the song that was looked up does not exist', async () => {
		const queue = await join({ leaveOnStop: true, timeout: 200 });
		await queue.play('one');
		await playing(queue, 'one');
		await stopped(queue);
		youtube.search.mockRejectedValueOnce(new Error('nothing'));
		await expect(queue.play('two')).rejects.toBeInstanceOf(JukeboxError);
		await event('queueDestroyed');
	});

	test('someone coming back resets the countdown of an empty channel', async () => {
		const queue = await join({ timeout: 400 });
		const move = (from: string | null, to: string | null) =>
			client.emit('voiceStateUpdate', { id: 'user', channelId: from, guild }, { id: 'user', channelId: to, guild });
		const leave = () => (members.delete('user'), move('voice', null));
		leave();
		await wait(200);
		members.set('user', {});
		move(null, 'voice');
		leave();
		await wait(300); // The first countdown would be over by now
		expect(queue.destroyed).toBe(false);
		await wait(200);
		expect(queue.destroyed).toBe(true);
	});
});

describe('crossfade', () => {
	/** Songs of 2 seconds, which fade for half of one. */
	const crossfading = async (options: PlayerOptions = {}) => {
		youtube.search.mockImplementation(async (query) => found([video(query, { duration: 2 })]));
		youtube.getAudioStream.mockImplementation(async () => found({ source: Readable.from([audio(100)]), format: 'webm/opus' as const }));
		return join({ crossfade: 500, ...options });
	};

	const changes = () => events.filter((name) => name.startsWith('songChanged'));

	test('moves on without a gap, before the song ends', async () => {
		const queue = await crossfading();
		const ended = event('queueEnd');
		await queue.play('one');
		await queue.play('two');
		await playing(queue, 'one');
		const { resource } = queue.connection!;
		await event('songChanged');
		expect(queue.nowPlaying?.name).toBe('two');
		expect(queue.connection!.resource).toBe(resource);
		expect(queue.connection!.time).toBeLessThan(500);
		expect(queue.isPlaying).toBe(true);
		await ended;
		expect(events).toEqual(['songAdd:one', 'songAdd:two', 'songFirst:one', 'songChanged:two', 'queueEnd']);
		// 3.5 seconds instead of 4, and the silence at the end
		expect(connection.frames).toBeGreaterThan(170);
		expect(connection.frames).toBeLessThan(187);
		expect(errors).toEqual([]);
	}, 10_000);

	test('opens the next song once, also when it starts without a fade', async () => {
		const queue = await crossfading();
		await queue.play('one');
		await queue.play('two');
		await playing(queue, 'one');
		await vi.waitFor(() => expect(youtube.getAudioStream).toHaveBeenCalledTimes(2));
		queue.skip();
		await playing(queue, 'two');
		expect(youtube.getAudioStream).toHaveBeenCalledTimes(2);
		expect(changes()).toEqual(['songChanged:two']);
	});

	test('follows changes of the queue', async () => {
		const opened: Readable[] = [];
		const queue = await crossfading();
		youtube.getAudioStream.mockImplementation(async () => {
			opened.push(Readable.from([audio(100)]));
			return found({ source: opened.at(-1)!, format: 'webm/opus' as const });
		});
		await queue.play('one');
		await queue.play('two');
		await playing(queue, 'one');
		await vi.waitFor(() => expect(opened).toHaveLength(2));
		await queue.play('three', { index: 0 });
		await event('songChanged');
		expect(queue.nowPlaying?.name).toBe('three');
		expect(opened[1]!.destroyed).toBe(true);
		queue.clearQueue();
		queue.leave();
		await vi.waitFor(() => expect(opened.every((source) => source.destroyed)).toBe(true));
	}, 10_000);

	test('a song that cannot be opened is reported once, when it is its turn', async () => {
		const queue = await crossfading({ alternateUploads: false });
		await queue.play('one');
		await queue.play('two');
		await queue.play('three');
		youtube.getAudioStream.mockImplementation(async (id) => {
			if (id.startsWith('two')) throw new Error('blocked');
			return found({ source: Readable.from([audio(100)]), format: 'webm/opus' as const });
		});
		await playing(queue, 'one');
		await vi.waitFor(() => expect(queue.nowPlaying?.name).toBe('three'), 6_000);
		expect(errors).toHaveLength(1);
	}, 10_000);

	test('repeats the queue with fades, and one song without', async () => {
		const queue = await crossfading();
		queue.setRepeatMode(RepeatMode.QUEUE);
		await queue.play('one');
		await queue.play('two');
		await event('songChanged');
		await event('songChanged');
		expect(changes()).toEqual(['songChanged:two', 'songChanged:one']);
		expect(queue.songs.map(({ name }) => name)).toEqual(['one', 'two']);
		queue.setRepeatMode(RepeatMode.SONG);
		await event('songChanged');
		expect(changes().at(-1)).toBe('songChanged:one');
		expect(queue.songs).toHaveLength(2);
		expect(errors).toEqual([]);
	}, 15_000);

	test('skips, stops and seeks while fading', async () => {
		const queue = await crossfading();
		for (const name of ['one', 'two', 'three']) await queue.play(name);
		await event('songChanged');
		expect(await queue.seek(500)).toBe(true);
		await playing(queue, 'two');
		queue.skip();
		await playing(queue, 'three');
		expect(changes()).toEqual(['songChanged:two', 'songChanged:three']);
		const ended = event('queueEnd');
		queue.stop();
		await ended;
		expect(queue.songs).toEqual([]);
		expect(errors).toEqual([]);
	}, 10_000);

	test('listeners can stop the queue when the song changes', async () => {
		const queue = await crossfading();
		await queue.play('one');
		await queue.play('two');
		player.once('songChanged', () => queue.stop());
		await event('queueEnd');
		expect(queue.songs).toEqual([]);
	}, 10_000);

	test('can be changed at any time, within limits', async () => {
		const queue = await crossfading({ crossfade: 0 });
		expect(queue.crossfade).toBe(0);
		expect(queue.setCrossfade(5_000)).toBe(true);
		expect(queue.crossfade).toBe(5_000);
		for (const bad of [-1, Number.NaN, 60_000]) expect(queue.setCrossfade(bad)).toBe(false);
	});

	test('turned off, nothing is opened early', async () => {
		const queue = await crossfading({ crossfade: 0 });
		await queue.play('one');
		await queue.play('two');
		await playing(queue, 'one');
		await vi.waitFor(() => expect(connection.frames).toBeGreaterThan(50), 3_000);
		expect(youtube.getAudioStream).toHaveBeenCalledOnce();
	});
});

describe('fallbacks', () => {
	test('plays another upload when the requested one is unavailable', async () => {
		const wanted = video('Artist Song', { id: 'wanted_____', url: 'https://www.youtube.com/watch?v=wanted_____' });
		youtube.search.mockImplementation(async () =>
			found([
				wanted,
				video('Artist Song live', { id: 'too_long___', duration: 300 }),
				video('Something else', { id: 'other______' }),
				video('Song (Lyrics)', { id: 'match______', author: 'Artist', url: 'https://www.youtube.com/watch?v=match______' }),
			]),
		);
		youtube.getAudioStream.mockImplementation(async (id) => {
			if (id !== 'match______') throw new Error('blocked');
			return found({ source: Readable.from([audio(50)]), format: 'webm/opus' as const });
		});
		const queue = await join();
		const song = await queue.play('artist song');
		expect(song.url).toBe(wanted.url);
		expect(song.alternateUrl).toBe('https://www.youtube.com/watch?v=match______');
		expect(youtube.getAudioStream.mock.calls.map(([id]) => id)).toEqual(['wanted_____', 'match______']);
	});

	test('uses custom sources before other uploads', async () => {
		youtube.getAudioStream.mockRejectedValue(new Error('blocked'));
		const library = Readable.from([Buffer.from('mine')]);
		const broken = vi.fn(async () => Promise.reject(new Error('offline')));
		const queue = await join({ customSources: [broken, async () => null, async () => library] });
		const fallback = vi.fn();
		player.on('fallback', fallback);
		const [song] = await Utils.search('one', {}, queue);
		const { source, format } = await openSong(song!, queue, new AbortController().signal);
		expect(source).toBe(library);
		expect(format).toBe('unknown');
		expect(fallback).toHaveBeenCalledWith(queue, expect.objectContaining({ stage: 'stream', error: new Error('offline') }));
		expect(youtube.getAudioStream).toHaveBeenCalledOnce();
	});

	test('reports skipped sources and passes on the chosen order', async () => {
		youtube.search.mockImplementation(async (query, options) => {
			options!.onFailure!({ name: 'web', error: new Error('down') });
			return found([video(query)]);
		});
		const queue = await join({ searchBackends: ['web', 'music'], streamBackends: ['ios'] });
		const fallback = vi.fn();
		player.on('fallback', fallback);
		await queue.play('one');
		expect(fallback).toHaveBeenCalledWith(queue, { stage: 'search', source: 'web', error: expect.any(Error) });
		expect(youtube.search.mock.calls[0]![1]).toMatchObject({ backends: ['web', 'music'] });
		expect(youtube.getAudioStream.mock.calls[0]![1]).toMatchObject({ backends: ['ios'] });
	});

	test('compares uploads by length and name', async () => {
		const queue = await join();
		const song = new Song({ name: 'Artist - Song', author: 'A', url: '', duration: '01:00', isLive: false, thumbnail: '' }, queue);
		expect(isAlternate(song, video('artist song HD', { duration: 64 }))).toBe(true);
		expect(isAlternate(song, video('artist song', { duration: 90 }))).toBe(false);
		expect(isAlternate(song, video('unrelated'))).toBe(false);
		expect(isAlternate(song, video('artist song', { isLive: true }))).toBe(false);
	});

	test('answers repeated searches from the cache', async () => {
		const queue = await join();
		await queue.play('one');
		await queue.play('ONE ');
		expect(youtube.search).toHaveBeenCalledOnce();
	});
});

describe('playlists', () => {
	test('adds every song and starts the first', async () => {
		youtube.getPlaylist.mockResolvedValue({ id: 'PL1', title: 'List', author: 'Me', url: '', videos: ['a', 'b', 'c'].map((name) => video(name)) });
		const queue = await join();
		const playlist = await queue.playlist('https://www.youtube.com/playlist?list=PL1', { data: 1, maxSongs: 3 });
		expect(String(playlist)).toBe('List | Me');
		expect(queue.songs.map(({ name, data }) => [name, data])).toEqual([['a', 1], ['b', 1], ['c', 1]]);
		expect(youtube.getPlaylist).toHaveBeenCalledWith('PL1', { limit: 3 });
		await playing(queue, 'a');
	});

	test('rejects things that are not playlists', async () => {
		const queue = await join();
		await expect(queue.playlist('some words')).rejects.toMatchObject({ name: 'InvalidPlaylist' });
	});
});

describe('yt-dlp', () => {
	const tool = { path: '/tools/yt-dlp', updated: true, version: '1' };
	beforeEach(() => {
		vi.stubEnv('PATH', '');
		vi.stubEnv('YTDLP_PATH', '');
		tubular.setYtDlpPath(undefined);
	});
	afterEach(() => void vi.unstubAllEnvs());

	test('is installed, and a song waits for it only while there is none', async () => {
		let finish!: (value: typeof tool) => void;
		vi.mocked(ensureYtDlp).mockImplementation(() => new Promise((resolve) => (finish = resolve)));
		const queue = await join({ ytDlpDirectory: '/tools' });
		const ready = vi.fn();
		player.on('ytDlpReady', ready);
		const first = queue.play('one');
		await vi.waitFor(() => expect(finish).toBeDefined());
		expect(youtube.getAudioStream).not.toHaveBeenCalled();
		finish(tool);
		await first;
		await playing(queue, 'one');
		expect(ready).toHaveBeenCalledWith(tool);
		expect(ensureYtDlp).toHaveBeenCalledWith({ directory: '/tools' });
	});

	test('skipping does not wait for the installation', async () => {
		vi.mocked(ensureYtDlp).mockReturnValue(new Promise(() => {}));
		const queue = await join();
		const first = queue.play('one');
		await vi.waitFor(() => expect(queue.songs).toHaveLength(1));
		await new Promise((resolve) => setTimeout(resolve, 5));
		queue.skip();
		expect((await first).name).toBe('one');
		expect(errors).toEqual([]);
	});

	test('keeps playing and says so when the installation fails', async () => {
		vi.mocked(ensureYtDlp).mockRejectedValue(new Error('offline'));
		const queue = await join();
		const failed = vi.fn();
		player.on('ytDlpError', failed);
		await queue.play('one');
		await playing(queue, 'one');
		expect(failed).toHaveBeenCalledWith(new Error('offline'));
	});

	test('is not installed over a chosen one, or when turned off', async () => {
		vi.stubEnv('YTDLP_PATH', '/mine/yt-dlp');
		await join();
		vi.stubEnv('YTDLP_PATH', '');
		await join({ installYtDlp: false });
		await new Promise((resolve) => setTimeout(resolve, 5));
		expect(ensureYtDlp).not.toHaveBeenCalled();
	});
});

describe('voice state', () => {
	const state = (id: string, channelId: string | null, extra = {}) => ({ id, channelId, channel: channelId ? channel : null, guild, ...extra });

	test('cleans up when the bot is disconnected', async () => {
		const queue = await join();
		client.emit('voiceStateUpdate', state('bot', 'voice'), state('bot', null));
		expect(queue.destroyed).toBe(true);
		expect(events).toEqual(['queueDestroyed', 'clientDisconnect']);
	});

	test('leaves an empty channel, but not one that still has people', async () => {
		const queue = await join();
		client.emit('voiceStateUpdate', state('other', 'voice'), state('other', null));
		await new Promise((resolve) => setTimeout(resolve, 5));
		expect(queue.destroyed).toBe(false);
		members.delete('user');
		const empty = event('channelEmpty');
		client.emit('voiceStateUpdate', state('user', 'voice'), state('user', null));
		await empty;
		expect(queue.destroyed).toBe(true);
	});

	test('only reports the bot itself being undeafened', async () => {
		await join({ deafenOnJoin: true });
		const undeafened = vi.fn();
		player.on('clientUndeafen', undeafened);
		client.emit('voiceStateUpdate', state('user', 'voice', { serverDeaf: true }), state('user', 'voice', { serverDeaf: false }));
		expect(undeafened).not.toHaveBeenCalled();
		client.emit('voiceStateUpdate', state('bot', 'voice', { serverDeaf: true }), state('bot', 'voice', { serverDeaf: false }));
		expect(undeafened).toHaveBeenCalledOnce();
	});

	test('destroys the queue when the voice connection is lost', async () => {
		const queue = await join();
		connection.destroy();
		await vi.waitFor(() => expect(queue.destroyed).toBe(true));
		expect(queue.connection!.player.state.status).toBe(AudioPlayerStatus.Idle);
	});

	test('rejects unknown guilds and channels', async () => {
		await join();
		expect(() => player.createQueue('nope')).toThrow(JukeboxError);
		await expect(new Player(client).createQueue('guild').join('nope')).rejects.toMatchObject({ name: 'UnknownVoice' });
	});
});

describe('helpers', () => {
	test('FFmpeg arguments use seconds and join filters', () => {
		const args = transcodeArguments({ seek: 30_500, filters: [StreamFilters.nightcore, 'treble=g=5'] });
		expect(args.slice(args.indexOf('-ss'), args.indexOf('-ss') + 4)).toEqual(['-ss', '30.500', '-af', `${StreamFilters.nightcore},treble=g=5`]);
	});

	test('recognises links', () => {
		expect(Utils.getSongProvider('https://youtu.be/OE0hyVe3QpE')).toBe('youtube');
		expect(Utils.getSongProvider('https://open.spotify.com/track/4cOdK2wGLETKBW3PvgPWqT')).toBe('spotify');
		expect(Utils.getSongProvider('https://music.apple.com/us/album/x/1?i=2')).toBe('apple-music');
		expect(Utils.getSongProvider('words')).toBeNull();
		expect(Utils.getListProvider('https://www.youtube.com/playlist?list=PL1')).toBe('youtube');
		expect(Utils.getListProvider('https://music.apple.com/us/album/x/1')).toBe('apple-music');
		expect(Utils.parseVideo('https://youtu.be/OE0hyVe3QpE')).toBe('OE0hyVe3QpE');
		expect(Utils.parseVideoTimecode('https://youtu.be/OE0hyVe3QpE?t=20')).toBe(20);
	});

	test('converts times both ways', () => {
		expect(Utils.msToTime(65_000)).toBe('01:05');
		expect(Utils.msToTime(3_661_000)).toBe('01:01:01');
		expect(Utils.timeToMs('01:01:01')).toBe(3_661_000);
		expect(Utils.timeToMs('')).toBe(0);
	});

	test('shuffle keeps every item', () => {
		const items = Array.from({ length: 50 }, (_, i) => i);
		expect(Utils.shuffle(items).sort((a, b) => a - b)).toEqual(items);
	});
});
