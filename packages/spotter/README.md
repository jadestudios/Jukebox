# @jadestudios/spotter

Reads tracks, albums and playlists from public Spotify links. No API key needed. It returns names, artists and durations, not audio.

```js
import { getList, parseLink } from '@jadestudios/spotter';

const link = parseLink('https://open.spotify.com/album/2noRn2Aes5aoNVsU6iWThc');
const { name, tracks } = await getList(link);
```

Spotify's public pages list at most the first 100 tracks.

Requires Node.js 26 or newer.
