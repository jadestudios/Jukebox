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

`yt-dlp` is only used if it is already installed, from `YTDLP_PATH` or `PATH`.

**YouTube often refuses direct audio requests**, depending on the network and the video. It then serves the first megabyte and rejects the rest. This package notices that up front and moves on, but it does not try to get around YouTube's bot checks. Install [yt-dlp](https://github.com/yt-dlp/yt-dlp) if you depend on this, along with the JavaScript runtime its documentation asks for. This package itself never runs code received from YouTube.

Requires Node.js 26 or newer.
