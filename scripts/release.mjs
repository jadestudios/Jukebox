// Creates a GitHub release for every package version that has a section in the changelog, unless it exists.
// Pass --dry-run to only see the releases. Otherwise it needs the GitHub CLI and a GH_TOKEN.
import { spawnSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';

const read = (path) => readFile(new URL(`../${path}`, import.meta.url), 'utf8');
const readJson = async (path) => JSON.parse(await read(`${path}/package.json`));

const dryRun = process.argv.includes('--dry-run');
const sections = new Map(
	(await read('CHANGELOG.md'))
		.replaceAll('\r\n', '\n')
		.split(/^## /m)
		.slice(1)
		.map((section) => {
			const [heading] = section.split('\n', 1);
			return [heading.trim(), section.slice(heading.length).trim()];
		}),
);

function gh(args, input) {
	const { error, status, stdout, stderr } = spawnSync('gh', args, { encoding: 'utf8', input });
	if (error) throw error;
	return { ok: status === 0, output: stdout + stderr };
}

for (const path of (await readJson('.')).workspaces) {
	const { name, version } = await readJson(path);
	const shortName = name.split('/')[1];
	const title = `${shortName} ${version}`;
	const tag = `${shortName}@${version}`;
	const notes = sections.get(title);

	if (!notes) {
		// A heading with only the version covers all packages, as for 1.0.0
		if (!sections.has(version)) console.log(`::warning::No release for ${title}, because CHANGELOG.md has no "## ${title}"`);
		continue;
	}

	const body = `${notes}\n\n[${name} on npm](https://www.npmjs.com/package/${name}/v/${version})\n`;
	if (dryRun) {
		console.log(`--- ${tag}\n${body}`);
		continue;
	}

	const existing = gh(['release', 'view', tag]);
	if (existing.ok) {
		console.log(`${tag} is already released`);
		continue;
	}
	if (!/release not found/i.test(existing.output)) throw new Error(existing.output);

	const target = process.env.GITHUB_SHA ? ['--target', process.env.GITHUB_SHA] : [];
	const latest = `--latest=${shortName === 'jukebox'}`;
	const created = gh(['release', 'create', tag, '--title', title, '--notes-file', '-', latest, ...target], body);
	if (!created.ok) throw new Error(created.output);
	console.log(`Released ${tag}`);
}
