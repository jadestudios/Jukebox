import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const packages = ['applejack', 'blender', 'fetchquest', 'jukebox', 'roadie', 'spotter', 'tubular', 'walkie'];

export default defineConfig({
	resolve: {
		// Test the sources, so a stale build can never hide a failure
		alias: Object.fromEntries(
			packages.map((name) => [
				`@jadestudios/${name}`,
				fileURLToPath(new URL(`./packages/${name}/src/index.ts`, import.meta.url)),
			]),
		),
	},
	test: { include: ['packages/*/test/**/*.test.ts'] },
});
