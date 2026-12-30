# @jadestudios/applejack

Reads songs, albums and playlists from public Apple Music links. No API key needed. It returns names, artists and durations, not audio.

```js
import { getSong, parseLink } from '@jadestudios/applejack';

const link = parseLink('https://music.apple.com/us/album/never-gonna-give-you-up/1559885420?i=1559885421');
const { title, artist } = await getSong(link);
```

Requires Node.js 26 or newer.
