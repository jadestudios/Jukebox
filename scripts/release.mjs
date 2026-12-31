// Creates a GitHub release for every package version that has a section in the changelog, unless it exists.
// Pass --dry-run to only see the releases. Otherwise it needs the GitHub CLI and a GH_TOKEN.
import { spawnSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { setTimeout as sleep } from 'node:timers/promises';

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

// GitHub's own errors and lost connections, which are worth another try
const TEMPORARY = /HTTP 5\d\d|error connecting|timeout|timed out|connection reset|\bEOF\b/i;
const RETRY_DELAYS = [3_000, 10_000];

/** Creates a release unless it exists. Returns whether it was created. */
async function release(tag, args, notes) {
	for (let attempt = 0; ; attempt++) {
		// Checked every time, since a failed request may still have created the release
		let result = gh(['release', 'view', tag]);
		if (result.ok) return attempt > 0;

		if (/release not found/i.test(result.output)) {
			result = gh(['release', 'create', tag, ...args], notes);
			if (result.ok) return true;
		}

		if (attempt === RETRY_DELAYS.length || !TEMPORARY.test(result.output)) throw new Error(`${tag}: ${result.output}`);
		console.log(`${tag} failed, trying again: ${result.output.trim()}`);
		await sleep(RETRY_DELAYS[attempt]);
	}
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

	const target = process.env.GITHUB_SHA ? ['--target', process.env.GITHUB_SHA] : [];
	const latest = `--latest=${shortName === 'jukebox'}`;
	const created = await release(tag, ['--title', title, '--notes-file', '-', latest, ...target], body);
	console.log(created ? `Released ${tag}` : `${tag} is already released`);
}
