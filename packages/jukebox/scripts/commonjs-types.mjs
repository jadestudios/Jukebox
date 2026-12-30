// discord.js has separate types for import and require, which TypeScript treats as different classes.
// CommonJS bots therefore need a copy of our types that TypeScript reads as CommonJS.
import { cp, rm, stat, writeFile } from 'node:fs/promises';

const dist = new URL('../dist/', import.meta.url);
const target = new URL('../dist-cjs/', import.meta.url);

await rm(target, { recursive: true, force: true });
await cp(dist, target, { recursive: true, filter: async (source) => source.endsWith('.d.ts') || (await stat(source)).isDirectory() });
await writeFile(new URL('package.json', target), '{ "type": "commonjs" }\n');
