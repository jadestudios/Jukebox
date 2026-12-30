# Moving from discord-music-player

You need Node.js 26 and discord.js 14.18 or newer. Bots that use `require` or compile to CommonJS work too.

## 1. Swap the packages

Remove `@jadestudios/discord-music-player` (or `discord-music-player`). Also remove `@discordjs/voice`, `@discordjs/opus` and `ffmpeg-static`, with their `overrides`, unless you use them for something else. Then install `@jadestudios/jukebox`.

yt-dlp is downloaded and updated automatically. Turn that off with `installYtDlp: false`.

## 2. Rename

| Before | After |
| --- | --- |
| `DMPError`, `DMPErrors`, `DMPErrorMessages` | `JukeboxError`, `JukeboxErrors`, `JukeboxErrorMessages` |
| `Utils.isSongLink(x)[0]` | `Utils.getSongProvider(x)` |
| `Utils.isListLink(x)[0]` | `Utils.getListProvider(x)` |
| `getVoiceConnection` from `@discordjs/voice` | the same function from `@jadestudios/walkie` |

Remove the `localAddress` and `ytdlRequestOptions` player options, and `immediate` and `seek` from `play()`.

## 3. Announce every song

`songFirst` now fires for the first song only. Use `songChanged` for the rest:

```js
const announce = (queue, song) => queue.data.channel.send(`Now playing: ${song.name}`);

player.on('songFirst', announce);
player.on('songChanged', (queue, song) => {
	if (song.firstTimeInQueue) announce(queue, song); // Not again when it repeats
});
```

## 4. Pass song data to `play()`

A song can start before `play()` returns, so `setData()` afterwards may be too late:

```js
await queue.play(search, { data: { requestedIn: channel.id } });
```

## 5. Use the real error

The third argument is the error itself, with the cause:

```js
player.on('error', (message, queue, error) => console.error(error));
player.on('ytDlpError', (error) => console.error('yt-dlp was not updated:', error));
```

See the [changelog](CHANGELOG.md) for everything else.
