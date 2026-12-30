# @jadestudios/tubular

YouTube search, metadata, playlists and audio. Every request falls back to other ways of getting the same thing.

```js
import { getAudioStream, search } from '@jadestudios/tubular';

const { value: videos } = await search('daft punk one more time', { limit: 5 });
const { value: audio, name, failed } = await getAudioStream(videos[0].id);
console.log(`Streaming through ${name}`, failed);
```

| | Tried in this order |
|---|---|
| `search` | `web`, `web-page`, `music`, `yt-dlp` |
| `getVideo` | `android`, `ios`, `android-vr`, `yt-dlp`, `oembed` |
| `getAudioStream` | `android`, `ios`, `android-vr`, `yt-dlp` |

`yt-dlp` is used if it is found through `YTDLP_PATH`, `setYtDlpPath()` or `PATH`. [@jadestudios/roadie](https://www.npmjs.com/package/@jadestudios/roadie) can install it.

**YouTube often refuses direct audio requests**, depending on the network and the video. It then serves the first megabyte and rejects the rest. This package notices that up front and moves on, but it does not try to get around YouTube's bot checks. Use yt-dlp if you depend on this. When its first try fails, it is allowed to solve YouTube's challenges, which means running code from YouTube in a restricted Node.js process. This package itself never runs such code.

Live videos are streamed as they happen.

Requires Node.js 26 or newer.
