# Security

Please report vulnerabilities privately through the repository's Security tab, not in a public issue.

## For bot authors

- Never pass text from users to `filters`. When an installed FFmpeg is used, filters can read local files.
- Links and searches from users are safe to pass to `play()` and `playlist()`. Only YouTube, Spotify and Apple Music are contacted, and anything else is treated as a search.
- `FFMPEG_PATH` and `YTDLP_PATH` decide which programs run, so only set them to files you trust.
- yt-dlp is downloaded from its GitHub releases and updated daily without asking. Its checksum comes from the same place, so it protects against damaged downloads, not against a compromised release. Set `installYtDlp: false` or `YTDLP_PATH` to control the version yourself.
- FFmpeg runs as WebAssembly without access to the network or to files. An installed FFmpeg does not have those limits, so keep it up to date.
