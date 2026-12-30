# @jadestudios/jukebox

Music for discord.js v14 bots: queues, playlists, filters and seeking, from YouTube, Spotify and Apple Music links or plain searches.

```js
import { Player } from '@jadestudios/jukebox';

const player = new Player(client);
player.on('error', (message, queue, cause) => console.error(message, cause));

const queue = player.createQueue(guild.id);
await queue.join(voiceChannel);
await queue.play('daft punk one more time');
```

Requires Node.js 26 or newer and discord.js 14.18 or newer with the `Guilds` and `GuildVoiceStates` intents. Install [yt-dlp](https://github.com/yt-dlp/yt-dlp) and [FFmpeg](https://www.ffmpeg.org/download.html) too: YouTube currently refuses direct audio requests for most songs, and yt-dlp is the fallback for those.

Never pass text from your users to the `filters` option, because FFmpeg filters can read files.
