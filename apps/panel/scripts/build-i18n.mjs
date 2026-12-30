// The texts are written one area per file with all languages side by side (lib/i18n/areas), which is right for editing
// them and wrong for shipping them: every visitor would download all ten languages. This writes one file per language
// (lib/i18n/generated), and the panel loads only the one it shows. Runs before dev, build and typecheck.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const i18n = join(dirname(fileURLToPath(import.meta.url)), '..', 'lib', 'i18n');
const ts = createRequire(import.meta.url)('typescript');

/** Runs one of the text files (they import only each other) and returns what it exports. */
const cache = new Map();
function load(file) {
  if (cache.has(file)) return cache.get(file).exports;
  const module = { exports: {} };
  cache.set(file, module);
  const { outputText } = ts.transpileModule(readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } });
  const local = (id) => {
    if (!id.startsWith('.')) throw new Error(`${file}: a text file may only import other text files, not ${id}`);
    const base = resolve(dirname(file), id);
    return load(base.endsWith('areas') ? join(base, 'index.ts') : `${base}.ts`);
  };
  new Function('module', 'exports', 'require', outputText)(module, module.exports, local);
  return module.exports;
}

const { areaCatalog } = load(join(i18n, 'areas', 'index.ts'));
const out = join(i18n, 'generated');
mkdirSync(out, { recursive: true });
for (const code of ['en', 'es', 'fr', 'de', 'pt', 'ru', 'tr', 'fa', 'ar', 'zh']) {
  const core = load(join(i18n, `${code}.ts`))[code];
  const texts = code === 'en' ? core : { ...core, ...areaCatalog(code) };
  const type = code === 'en' ? "Record<import('../en').MessageKey, string>" : 'Record<string, string>';
  // JSON.parse of one string is read by browsers much faster than the same object written out as code
  writeFileSync(join(out, `${code}.ts`), `// Written by scripts/build-i18n.mjs. Do not edit.\nconst texts: ${type} = JSON.parse(${JSON.stringify(JSON.stringify(texts))});\nexport default texts;\n`);
}
console.log('one text file per language written to lib/i18n/generated');
