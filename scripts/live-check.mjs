// Checks every source against the real services. Run `npm run build` first.
// Not part of `npm test`, because it needs the network and depends on what the services answer today.
import { getList as appleList, getSong, parseLink as parseApple } from '@jadestudios/applejack';
import { opus } from '@jadestudios/blender';
import { ensureYtDlp } from '@jadestudios/roadie';
import { getList as spotifyList, getTrack, parseLink as parseSpotify } from '@jadestudios/spotter';
import { getAudioStream, getPlaylist, getVideo, search, SEARCH_BACKENDS, setYtDlpPath, STREAM_BACKENDS } from '@jadestudios/tubular';

if (!process.env.YTDLP_PATH) setYtDlpPath((await ensureYtDlp()).path);
const signal = AbortSignal.timeout(50_000);
// Ordinary songs. Clips under a megabyte and a few famous videos play even when YouTube refuses everything else.
const SONGS = ['FGBhQbmPwH8', 'fJ9rUzIMcZQ', '4NRXx6U8ABQ'];
const VIDEO = 'dQw4w9WgXcQ';

/** Downloads and unpacks a whole song, returning its length in seconds. */
async function play(id, backend) {
	const { value } = await getAudioStream(id, { backends: [backend], signal });
	let bytes = 0;
	if (value.format !== 'webm/opus') {
		for await (const chunk of value.source) bytes += chunk.length;
		return `${bytes} bytes`;
	}

	let packets = 0;
	const demuxer = value.source.pipe(new opus.WebmDemuxer());
	value.source.on('error', (error) => demuxer.destroy(error));
	for await (const _ of demuxer) packets++;
	return `${(packets * 0.02).toFixed(0)}s of Opus`;
}

const checks = [
	...SEARCH_BACKENDS.map((name) => [
		`search ${name}`,
		async () => (await search('daft punk one more time', { backends: [name], signal })).value.map(({ title }) => title)[0],
	]),
	['video', async () => (await getVideo(VIDEO, { signal })).value.title],
	['playlist', async () => `${(await getPlaylist('PLFgquLnL59alCl_2TQvOiD5Vgm1hCaGSI', { signal })).videos.length} videos`],
	['mix', async () => `${(await getPlaylist(`RD${VIDEO}`, { signal })).videos.length} videos`],
	['spotify track', async () => (await getTrack(parseSpotify('https://open.spotify.com/track/4cOdK2wGLETKBW3PvgPWqT'), { signal })).title],
	['spotify album', async () => `${(await spotifyList(parseSpotify('https://open.spotify.com/album/2noRn2Aes5aoNVsU6iWThc'), { signal })).tracks.length} tracks`],
	['apple song', async () => (await getSong(parseApple('https://music.apple.com/us/album/x/1559885420?i=1559885421'), { signal })).title],
	['apple album', async () => `${(await appleList(parseApple('https://music.apple.com/us/album/x/1559885420'), { signal })).tracks.length} tracks`],
	...[VIDEO, ...SONGS].flatMap((id) => STREAM_BACKENDS.map((name) => [`audio ${id} ${name}`, () => play(id, name)])),
];

const results = await Promise.all(
	checks.map(async ([name, run]) => {
		try {
			return [true, name, await run()];
		} catch (error) {
			return [false, name, error.message];
		}
	}),
);
for (const [ok, name, detail] of results) console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${detail}`);

// One failing backend is what the fallbacks are for. A kind of source with none left is a real failure.
const working = (prefix) => results.some(([ok, name]) => ok && name.startsWith(prefix));
const broken = ['search', 'video', 'playlist', 'mix', 'spotify track', 'spotify album', 'apple song', 'apple album', ...SONGS.map((id) => `audio ${id}`)].filter((prefix) => !working(prefix));
if (broken.length > 0) console.log(`\nNothing works for: ${broken.join(', ')}`);
process.exit(broken.length > 0 ? 1 : 0);
