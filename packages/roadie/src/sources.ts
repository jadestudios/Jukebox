import { getText, open } from '@jadestudios/fetchquest';

export interface Release {
	/** Identifies the build. Also the name of the folder it is kept in. */
	id: string;
	sha256: string;
	url: string;
}

export const ALLOWED_HOSTS = [
	'github.com',
	'release-assets.githubusercontent.com',
	'objects.githubusercontent.com',
];

const RELEASES = 'https://github.com/yt-dlp/yt-dlp/releases';

/** Release names end up in paths, so only accept harmless ones. */
export const isReleaseId = (id: unknown): id is string => typeof id === 'string' && /^\w[\w.-]{0,63}$/.test(id) && !id.includes('..');

function checkId(id: string | undefined): string {
	if (!isReleaseId(id)) throw new Error('The download server answered with an unexpected version');
	return id;
}

/** Follows the redirects of an address to see where it ends. */
async function follow(url: string, signal: AbortSignal): Promise<string> {
	const response = await open(url, { allowedHosts: ALLOWED_HOSTS, method: 'HEAD' }, signal);
	await response.body?.cancel();
	if (!response.ok) throw new Error(`${new URL(url).host} responded with status ${response.status}`);
	return response.url;
}

const text = (url: string, signal: AbortSignal) => getText(url, { allowedHosts: ALLOWED_HOSTS, maxBytes: 64 * 1024, signal });

function readChecksum(list: string, name: string): string {
	for (const line of list.split('\n')) {
		const [, hash, file] = /^([\da-f]{64})\s+\*?(\S+)\s*$/i.exec(line) ?? [];
		if (hash && file === name) return hash.toLowerCase();
	}

	throw new Error('The download has no published checksum');
}

function isMusl(): boolean {
	if (process.platform !== 'linux') return false;
	const report = process.report.getReport() as { header?: { glibcVersionRuntime?: string } };
	return !report.header?.glibcVersionRuntime;
}

/** The name of the standalone yt-dlp build for a system. */
export function ytDlpAsset(platform: string = process.platform, arch: string = process.arch, musl: boolean = isMusl()): string {
	const linux = musl ? 'yt-dlp_musllinux' : 'yt-dlp_linux';
	const assets: Record<string, string> = {
		'win32-x64': 'yt-dlp.exe',
		'win32-arm64': 'yt-dlp_arm64.exe',
		'win32-ia32': 'yt-dlp_x86.exe',
		'linux-x64': linux,
		'linux-arm64': `${linux}_aarch64`,
		'darwin-x64': 'yt-dlp_macos',
		'darwin-arm64': 'yt-dlp_macos',
	};
	const asset = assets[`${platform}-${arch}`];
	if (!asset) throw new Error(`There is no yt-dlp build for ${platform} ${arch}`);
	return asset;
}

export async function latestRelease(signal: AbortSignal): Promise<Release> {
	const asset = ytDlpAsset();
	const id = checkId(/\/releases\/tag\/([^/?#]+)$/.exec(await follow(`${RELEASES}/latest`, signal))?.[1]);
	const base = `${RELEASES}/download/${id}`;
	return { id, url: `${base}/${asset}`, sha256: readChecksum(await text(`${base}/SHA2-256SUMS`, signal), asset) };
}
