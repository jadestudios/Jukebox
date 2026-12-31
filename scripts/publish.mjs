// Publishes every package whose version is not on npm yet. Can be run again if it stops halfway.
// Pass --dry-run to only see what would be published.
import { spawnSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';

const readJson = async (path) => JSON.parse(await readFile(new URL(`../${path}/package.json`, import.meta.url), 'utf8'));

const { workspaces } = await readJson('.');
const packages = await Promise.all(
	workspaces.map(async (path) => {
		const { name, version } = await readJson(path);
		const url = `https://registry.npmjs.org/${name.replace('/', '%2f')}/${version}`;
		const response = await fetch(url, { signal: AbortSignal.timeout(30_000) });
		if (!response.ok && response.status !== 404) throw new Error(`npm answered ${response.status} for ${name}`);
		return { name, version, published: response.ok };
	}),
);

// The workspaces are listed with dependencies first, so they are published in that order
for (const { name, version, published } of packages) {
	if (published) {
		console.log(`${name}@${version} is already on npm`);
		continue;
	}

	console.log(`Publishing ${name}@${version}`);
	const command = ['npm publish --workspace', name, ...process.argv.slice(2).filter((flag) => flag === '--dry-run')].join(' ');
	const { status } = spawnSync(command, { cwd: new URL('..', import.meta.url), shell: true, stdio: 'inherit' });
	if (status !== 0) process.exit(1);
}
