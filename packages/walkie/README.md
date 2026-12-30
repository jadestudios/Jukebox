# @jadestudios/walkie

Discord voice connections with DAVE, the end-to-end encryption that Discord requires for voice channels.

The API is that of `@discordjs/voice` 0.19, which this package is derived from, without the need to install an encryption or Opus package. See [NOTICE](NOTICE) for the differences.

```js
import { createAudioPlayer, createAudioResource, joinVoiceChannel } from '@jadestudios/walkie';

const connection = joinVoiceChannel({
	channelId: channel.id,
	guildId: channel.guild.id,
	adapterCreator: channel.guild.voiceAdapterCreator,
});
const player = createAudioPlayer();
connection.subscribe(player);
player.play(createAudioResource('/path/to/song.mp3'));
```

Playing anything other than Opus needs FFmpeg: install `@ffmpeg/core`, or FFmpeg itself.

The DAVE protocol itself comes from `@snazzah/davey`, the only external dependency.

Requires Node.js 26 or newer.
