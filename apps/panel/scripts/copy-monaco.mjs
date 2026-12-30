// Monaco is served from our own origin (public/monaco/vs) instead of a CDN, so the editor works offline and no
// third-party host is contacted. Runs before dev/build.
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
// monaco-editor's package "exports" hide package.json from require.resolve, so go through node_modules directly.
const pkg = join(here, '..', 'node_modules', 'monaco-editor');
const from = join(pkg, 'min', 'vs');
// the version is part of the address, so browsers may keep the files for good (next.config.ts)
const { version } = JSON.parse(readFileSync(join(pkg, 'package.json'), 'utf8'));
const root = join(here, '..', 'public', 'monaco');
const to = join(root, version, 'vs');
if (!existsSync(from)) { console.error('monaco-editor/min/vs not found; run pnpm install'); process.exit(1); }
rmSync(root, { recursive: true, force: true });
mkdirSync(dirname(to), { recursive: true });
cpSync(from, to, { recursive: true });
console.log(`monaco copied to public/monaco/${version}/vs`);
