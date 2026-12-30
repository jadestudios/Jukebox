# @jadestudios/jukebox

> **Moving from discord-music-player?** Follow the [migration guide](https://github.com/jadestudios/Jukebox/blob/main/MIGRATING.md).

Music for discord.js v14 bots: queues, playlists, filters and seeking, from YouTube, Spotify and Apple Music links or plain searches.

```js
import { Player } from '@jadestudios/jukebox';

const player = new Player(client);
player.on('error', (message, queue, cause) => console.error(message, cause));

const queue = player.createQueue(guild.id);
await queue.join(voiceChannel);
await queue.play('daft punk one more time');
```

Songs can fade into each other. The length is in milliseconds, and can be changed later with `queue.setCrossfade()`:

```js
const player = new Player(client, { crossfade: 6_000 });
```

Requires Node.js 26 or newer and discord.js 14.18 or newer with the `Guilds` and `GuildVoiceStates` intents. yt-dlp is downloaded and kept up to date automatically, and FFmpeg is included as WebAssembly.

Never pass text from your users to the `filters` option, because filters can read files when an installed FFmpeg is used.
