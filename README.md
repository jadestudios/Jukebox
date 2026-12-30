# jukebox

Music for [discord.js](https://discord.js.org) v14 bots: queues, playlists, filters and seeking, from YouTube, Spotify and Apple Music links or plain searches.

A hard fork of [@jadestudios/discord-music-player](https://github.com/jadestudios/discord-music-player), itself a fork of [Discord Music Player](https://github.com/SushiBtw/discord-music-player) by SushiBtw and Androz. Coming from either one? See [MIGRATING.md](MIGRATING.md).

> **Alpha.** Nothing is published to npm yet, and voice has not been tested against a live Discord server.

## Requirements

- Node.js 26 or newer
- discord.js 14.18 or newer, with the `Guilds` and `GuildVoiceStates` intents

Nothing else needs to be installed. jukebox downloads [yt-dlp](https://github.com/yt-dlp/yt-dlp) when the player is created and updates it every day, and runs [FFmpeg as WebAssembly](https://github.com/ffmpegwasm/ffmpeg.wasm).

## Getting started

```sh
npm install @jadestudios/jukebox discord.js
```

```js
import { Client, GatewayIntentBits } from 'discord.js';
import { Player } from '@jadestudios/jukebox';

const client = new Client({
	intents: [
		GatewayIntentBits.Guilds,
		GatewayIntentBits.GuildVoiceStates,
		GatewayIntentBits.GuildMessages,
		GatewayIntentBits.MessageContent,
	],
});
const player = new Player(client, { leaveOnEmpty: true });

player
	.on('songFirst', (queue, song) => console.log(`Playing ${song}`))
	.on('songChanged', (queue, song) => console.log(`Playing ${song}`))
	.on('error', (message, queue, cause) => console.error(queue.guild.name, message, cause));

client.on('messageCreate', async (message) => {
	if (!message.inGuild() || message.author.bot || !message.content.startsWith('!')) return;
	const [command, ...args] = message.content.slice(1).trim().split(/ +/);

	if (command === 'play') {
		const channel = message.member.voice.channel;
		if (!channel) return void message.reply('Join a voice channel first.');
		try {
			const queue = player.createQueue(message.guild.id);
			await queue.join(channel);
			const song = await queue.play(args.join(' '), { requestedBy: message.author });
			await message.reply(`Added ${song}`);
		} catch (error) {
			await message.reply(error.message);
		}
		return;
	}

	const queue = player.getQueue(message.guild.id);
	if (!queue?.isPlaying) return;
	if (command === 'skip') queue.skip();
	if (command === 'stop') queue.stop();
	if (command === 'pause') queue.setPaused(true);
	if (command === 'resume') queue.setPaused(false);
	if (command === 'seek') await queue.seek(Number(args[0]) * 1000);
	if (command === 'volume') queue.setVolume(Number(args[0]));
	if (command === 'np') await message.reply(`${queue.nowPlaying}\n${queue.createProgressBar()}`);
});

client.login(process.env.DISCORD_TOKEN);
```

CommonJS bots can use `require('@jadestudios/jukebox')` as well.

## Queue

| | |
|---|---|
| `join(channel)`, `leave()` | Connect and disconnect |
| `play(search, options)` | Add a link or search. `options`: `index`, `requestedBy`, `data`, `filters`, `timecode` |
| `playlist(link, options)` | Add a playlist or album. `options`: `maxSongs`, `shuffle`, `index`, `requestedBy`, `data` |
| `skip()`, `stop()`, `seek(ms)`, `setPaused(state)` | Control the current song |
| `shuffle()`, `remove(index)`, `clearQueue()` | Change what comes next |
| `setVolume(0–200)`, `setRepeatMode(mode)` | `RepeatMode.DISABLED`, `SONG` or `QUEUE` |
| `nowPlaying`, `songs`, `volume`, `paused`, `data` | State |

`Player` options, which `createQueue` also accepts for one queue, are documented in [types.ts](packages/jukebox/src/types.ts), together with every event.

**Never pass text from your users to `filters`.** An installed FFmpeg lets filters read files. Let users choose from `StreamFilters` by name instead.

## Fallbacks

Each step is only tried when the ones before it fail. The `fallback` event reports every step that was skipped.

- **Search:** YouTube's API, the YouTube results page, YouTube Music, yt-dlp
- **Play:** the Android, iOS and Android VR clients, yt-dlp, your own `customSources`, then another upload of the same song

A source that keeps failing moves to the end of the list for ten minutes, so it does not slow every song down. Change the order with `searchBackends` and `streamBackends`, or turn other uploads off with `alternateUploads: false`.

`customSources` lets you play from somewhere other than YouTube:

```js
const player = new Player(client, {
	customSources: [async (song, { signal }) => findInMyLibrary(song.name, song.author, signal)], // a stream, or null
});
```

## yt-dlp and FFmpeg

YouTube currently refuses direct audio requests for most songs, and yt-dlp is what gets those. It comes from its official GitHub releases, is only used if it matches the published checksum and starts, and is kept in the user's cache folder. The `ytDlpReady` and `ytDlpError` events report how that went.

| To | Do this |
|---|---|
| Use your own yt-dlp | Set `YTDLP_PATH` |
| Turn the download off | `installYtDlp: false`. yt-dlp is then only used if it is on `PATH` |
| Keep it somewhere else | `ytDlpDirectory: '/some/folder'` |
| Use an installed FFmpeg | Set `FFMPEG_PATH` |

If a song does not work the simple way, yt-dlp solves YouTube's challenges with the Node.js your bot runs on, so Deno is not needed.

Each song that goes through FFmpeg uses about 50 MB of memory while it plays. An installed FFmpeg uses less.

## Packages

Each one builds, installs and works without the others, apart from the dependencies listed.

| Package | What it does | Depends on |
|---|---|---|
| [jukebox](packages/jukebox) | The player | everything below, `@ffmpeg/core`, `discord.js` |
| [walkie](packages/walkie) | Discord voice with end-to-end encryption | blender, `@snazzah/davey` |
| [blender](packages/blender) | FFmpeg, Opus, Ogg, WebM and volume | `@ffmpeg/core` (optional) |
| [tubular](packages/tubular) | YouTube | fetchquest |
| [roadie](packages/roadie) | Installs and updates yt-dlp | fetchquest |
| [spotter](packages/spotter) | Spotify links | fetchquest |
| [applejack](packages/applejack) | Apple Music links | fetchquest |
| [fetchquest](packages/fetchquest) | HTTP requests and fallbacks | |

## Development

```sh
npm ci
npm run typecheck   # builds every package, then checks the tests
npm test            # offline
npm run test:live   # against the real YouTube, Spotify and Apple Music
```

## Licence

MIT, except for `blender` and `walkie`, which are Apache-2.0 because they derive from prism-media and @discordjs/voice. Their NOTICE files list what was changed.

`@ffmpeg/core`, which jukebox installs, is GPL-2.0-or-later. That matters if you distribute your bot together with its dependencies. To avoid it, leave that package out and use an installed FFmpeg.
