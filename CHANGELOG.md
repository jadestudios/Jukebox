# Changelog

## fetchquest 1.0.1

Published from GitHub Actions with provenance. The code is the same as in 1.0.0.

## blender 1.0.1

Published from GitHub Actions with provenance. The code is the same as in 1.0.0.

## tubular 1.0.1

Published from GitHub Actions with provenance. The code is the same as in 1.0.0.

## roadie 1.0.1

Published from GitHub Actions with provenance. The code is the same as in 1.0.0.

## spotter 1.0.1

Published from GitHub Actions with provenance. The code is the same as in 1.0.0.

## applejack 1.0.1

Published from GitHub Actions with provenance. The code is the same as in 1.0.0.

## walkie 1.0.1

### Fixed

- Updated davey, which does the end-to-end encryption, to 0.2.3. Malformed messages could crash or block older versions.
- New encryption keys are used when Discord executes a transition, so audio is no longer interrupted when someone joins or leaves
- Audio is never sent unencrypted in an encrypted channel. Until there is a key, it is skipped.
- A call that starts without end-to-end encryption can be upgraded without an interruption
- Groups with users who are not in the channel are refused

## jukebox 1.1.0

### Added

- Songs can fade into each other, with the `crossfade` option, `Queue#crossfade` and `Queue#setCrossfade()`. The next song is opened early, so there is no gap between them. It is off by default.

### Fixed

- Playing something after `stop()` did not cancel the countdown for leaving, so stopping again could make the bot leave much too early
- The bot could leave while a song was being looked up
- The countdown for an empty channel was not reset when someone came back

## 1.0.0

Hard fork of @jadestudios/discord-music-player 9.1.1-az30, renamed and split into packages.

### Moving from discord-music-player

See [MIGRATING.md](MIGRATING.md) for the steps.

- The package is now `@jadestudios/jukebox`. It needs Node.js 26 and discord.js 14.18. discord.js 13 is no longer supported.
- `DMPError`, `DMPErrors` and `DMPErrorMessages` are now `JukeboxError`, `JukeboxErrors` and `JukeboxErrorMessages`.
- `error` listeners receive the underlying error as a third argument. Without a listener, errors no longer crash the process.
- `songFirst` fires for the first song only. It used to fire for every song.
- `Utils.isSongLink` and `Utils.isListLink` are replaced by `Utils.getSongProvider` and `Utils.getListProvider`.
- The `localAddress` and `ytdlRequestOptions` options are gone. They had no effect.
- `play()` no longer takes `immediate` and `seek`, which were internal.

### Added

- Fallbacks for searching, video details and playing, the `fallback` event, and the `searchBackends`, `streamBackends`, `alternateUploads` and `customSources` options
- yt-dlp is downloaded and updated automatically, with the `installYtDlp` and `ytDlpDirectory` options and the `ytDlpReady` and `ytDlpError` events
- FFmpeg runs as WebAssembly, so it no longer has to be installed
- DAVE end-to-end encryption, which Discord now requires in voice channels
- Types for TypeScript bots that compile to CommonJS

### Fixed

- Seeking used milliseconds as seconds, and did nothing without a filter
- Skipping while paused got stuck
- A song that failed to start caused an unhandled rejection
- Filters piled up each time a song was played again
- Clearing or shuffling an empty queue added an `undefined` song
- `leave()` threw without a connection
- `clientUndeafen` fired for anyone in the channel
- The queue kept the old channel after the bot was moved
- Progress bars crashed on live streams
- Apple Music links did not load, and song links gave the first song of the album
- Long Spotify and Apple Music lists started every search at once

### Security

- 24 known vulnerabilities in dependencies are gone, 3 of them critical. The runtime tree went from 155 packages to two, plus discord.js.
- Requests only go to an allowlist of hosts over HTTPS, redirects included
- FFmpeg and yt-dlp are started without a shell, and never from the working directory
- FFmpeg has no access to the network or to files
- Code from YouTube no longer runs inside the bot. Only yt-dlp may run it, in a restricted process, when a song does not work otherwise.
