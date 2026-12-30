# Security

Please report vulnerabilities privately through the repository's Security tab, not in a public issue.

## For bot authors

- Never pass text from users to `filters`. FFmpeg filters can read local files.
- Links and searches from users are safe to pass to `play()` and `playlist()`. Only YouTube, Spotify and Apple Music are contacted, and anything else is treated as a search.
- `FFMPEG_PATH` and `YTDLP_PATH` decide which programs run, so only set them to files you trust.
- FFmpeg and yt-dlp process untrusted media. Keep both up to date.
