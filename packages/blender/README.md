# @jadestudios/blender

Audio streams for Node.js: FFmpeg, Ogg and WebM demuxing, Opus encoding and decoding, and live volume.

Opus works out of the box through a bundled WebAssembly build of libopus. If `@discordjs/opus` is installed, it is used instead because it is faster. For FFmpeg, install `@ffmpeg/core` next to this package. It runs as WebAssembly on its own thread, streams like the real thing, and has no access to the network or to files other than the folder of a local input. Without it, or to read from an address, FFmpeg is looked up on `PATH` and in the `ffmpeg-static` package. `FFMPEG_PATH` overrides all of that.

```js
import { createReadStream } from 'node:fs';
import { FFmpeg, opus, VolumeTransformer } from '@jadestudios/blender';

const pcm = createReadStream('song.mp3').pipe(new FFmpeg({ args: ['-f', 's16le', '-ar', '48000', '-ac', '2'] }));
const packets = pcm
	.pipe(new VolumeTransformer({ volume: 0.5 }))
	.pipe(new opus.Encoder({ rate: 48_000, channels: 2, frameSize: 960 }));
```

Derived from prism-media. See [NOTICE](NOTICE).

Requires Node.js 26 or newer.
