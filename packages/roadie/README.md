# @jadestudios/roadie

Installs [yt-dlp](https://github.com/yt-dlp/yt-dlp) and keeps it up to date.

```js
import { ensureYtDlp } from '@jadestudios/roadie';

const { path, version, updated, updateError } = await ensureYtDlp();
```

The first call downloads the build for your system from the official GitHub releases. Later calls return at once, and look for an update when the last look was over a day ago (`maxAge`). A download is only used if it matches the checksum published with the release and is able to start. If an update fails, the installed version stays in use and `updateError` says why.

It is kept in `%LOCALAPPDATA%\\roadie`, `~/Library/Caches/roadie` or `~/.cache/roadie`, unless `directory` says otherwise. There are builds for Windows, macOS and Linux on x64 and ARM64.

Requires Node.js 26 or newer.
