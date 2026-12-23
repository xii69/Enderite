import { tr } from '@/lib/i18n';

export interface FileEntry { name: string; type: 'file' | 'dir' | 'symlink' | 'other'; size: number; modified: string; mode: string }

export const joinPath = (dir: string, name: string) => (dir ? `${dir.replace(/\/+$/, '')}/${name}` : name);

export function parentPath(p: string): string {
  const parts = p.split('/').filter(Boolean);
  parts.pop();
  return parts.join('/');
}

export function breadcrumbs(p: string): { name: string; path: string }[] {
  const parts = p.split('/').filter(Boolean);
  return [{ name: 'server', path: '' }, ...parts.map((name, i) => ({ name, path: parts.slice(0, i + 1).join('/') }))];
}

const LANGS: Record<string, string> = {
  yml: 'yaml', yaml: 'yaml', json: 'json', toml: 'ini', properties: 'ini', cfg: 'ini', conf: 'ini', ini: 'ini',
  txt: 'plaintext', log: 'plaintext', md: 'markdown', xml: 'xml', sh: 'shell', js: 'javascript', html: 'html', css: 'css', csv: 'plaintext', mcmeta: 'json',
  env: 'ini', hocon: 'ini', lang: 'ini', json5: 'javascript', jsonc: 'javascript', ts: 'typescript', py: 'python', lua: 'lua', kts: 'kotlin', bat: 'bat', cmd: 'bat',
  sk: 'plaintext', mcfunction: 'plaintext', snbt: 'plaintext', secret: 'plaintext', list: 'plaintext', example: 'plaintext', dist: 'plaintext',
};
const TEXT_NAMES = new Set(['eula.txt', 'server.properties', 'bukkit.yml', 'spigot.yml', 'paper.yml', 'commands.yml', 'help.yml', 'permissions.yml', 'ops.json', 'whitelist.json', 'banned-players.json', 'banned-ips.json', 'usercache.json']);

export function languageFor(name: string): string {
  const ext = name.includes('.') ? name.slice(name.lastIndexOf('.') + 1).toLowerCase() : '';
  return LANGS[ext] ?? 'plaintext';
}

/** Whether the editor should be offered; the daemon still refuses binary or oversized files authoritatively. */
export function looksEditable(e: Pick<FileEntry, 'name' | 'type' | 'size'>): boolean {
  if (e.type !== 'file' || e.size > 2 * 1024 * 1024) return false;
  if (TEXT_NAMES.has(e.name)) return true;
  const ext = e.name.includes('.') ? e.name.slice(e.name.lastIndexOf('.') + 1).toLowerCase() : '';
  return ext in LANGS || !e.name.includes('.');
}

/** A client-side name check mirroring the daemon's rules, so mistakes are caught before a round-trip. */
export function validEntryName(n: string): string | null {
  if (!n.trim()) return tr('files-lib.enterName');
  if (n === '.' || n === '..') return tr('files-lib.nameAllowed');
  if (/[\\/\0]/.test(n)) return tr('files-lib.namesCannotContain');
  if (n.length > 255) return tr('files-lib.nameTooLong');
  return null;
}

// ───────── file manager helpers ─────────
export type SortKey = 'name' | 'size' | 'modified';
export interface Sort { key: SortKey; dir: 'asc' | 'desc' }

/** Folders always come first; within each group the chosen column decides. */
export function sortEntries(entries: FileEntry[], sort: Sort): FileEntry[] {
  const m = sort.dir === 'asc' ? 1 : -1;
  return [...entries].sort((a, b) => {
    const ad = a.type === 'dir', bd = b.type === 'dir';
    if (ad !== bd) return ad ? -1 : 1;
    const byName = a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
    const c = sort.key === 'size' ? (ad ? 0 : a.size - b.size) : sort.key === 'modified' ? Date.parse(a.modified) - Date.parse(b.modified) : byName;
    return c === 0 ? byName : c * m; // ties always fall back to the name, ascending
  });
}

export const matchesFilter = (name: string, q: string) => !q.trim() || name.toLowerCase().includes(q.trim().toLowerCase());

const ARCHIVE_EXT = ['.tar.gz', '.tgz', '.zip', '.tar'];
export const isArchiveName = (n: string) => ARCHIVE_EXT.some((e) => n.toLowerCase().endsWith(e));
/** "world.zip" → "world", "backup.tar.gz" → "backup". */
export function archiveStem(n: string): string {
  const l = n.toLowerCase();
  const e = ARCHIVE_EXT.find((x) => l.endsWith(x));
  return e ? n.slice(0, n.length - e.length) || n : n;
}

export type FileKind = 'folder' | 'archive' | 'image' | 'code' | 'text' | 'jar' | 'other';
export function fileKind(e: Pick<FileEntry, 'name' | 'type'>): FileKind {
  if (e.type === 'dir') return 'folder';
  const ext = e.name.includes('.') ? e.name.slice(e.name.lastIndexOf('.') + 1).toLowerCase() : '';
  if (isArchiveName(e.name)) return 'archive';
  if (ext === 'jar') return 'jar';
  if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'ico', 'svg'].includes(ext)) return 'image';
  if (['yml', 'yaml', 'json', 'toml', 'properties', 'cfg', 'conf', 'ini', 'xml', 'sh', 'js', 'html', 'css', 'mcmeta', 'env', 'hocon', 'lang', 'json5', 'jsonc', 'ts', 'py', 'lua', 'kts', 'bat', 'cmd', 'sk', 'mcfunction', 'snbt'].includes(ext)) return 'code';
  if (['txt', 'log', 'md', 'csv', 'secret', 'list', 'example', 'dist'].includes(ext)) return 'text';
  return 'other';
}

/** A sensible name for a new zip: the item's own name, or the folder's name for several. */
export function defaultZipName(names: string[], dir: string): string {
  if (names.length === 1) return `${names[0]}.zip`;
  const folder = dir.split('/').filter(Boolean).pop();
  return `${folder ?? 'archive'}.zip`;
}

/** Names between `anchor` and `target` (inclusive) in display order. */
export function rangeBetween(order: string[], anchor: string, target: string): string[] {
  const a = order.indexOf(anchor), b = order.indexOf(target);
  if (a < 0 || b < 0) return [target];
  return order.slice(Math.min(a, b), Math.max(a, b) + 1);
}

/** What a click does to the selection (Explorer/Finder rules). */
export function clickSelection(order: string[], selected: ReadonlySet<string>, anchor: string | null, clicked: string, mods: { ctrl: boolean; shift: boolean }): { selected: Set<string>; anchor: string } {
  if (mods.shift && anchor) {
    const range = rangeBetween(order, anchor, clicked);
    return { selected: mods.ctrl ? new Set([...selected, ...range]) : new Set(range), anchor };
  }
  if (mods.ctrl) {
    const next = new Set(selected);
    if (next.has(clicked)) next.delete(clicked); else next.add(clicked);
    return { selected: next, anchor: clicked };
  }
  return { selected: new Set([clicked]), anchor: clicked };
}

/** True when `target` is `dir` itself or inside one of the moved folders (a move that would loop into itself). */
export function movesIntoItself(dir: string, names: string[], target: string): boolean {
  return names.some((n) => { const p = joinPath(dir, n); return target === p || target.startsWith(`${p}/`); });
}

export const ensureZipName = (n: string) => (n.toLowerCase().endsWith('.zip') ? n : `${n}.zip`);

export const PREVIEW_MAX_BYTES = 8 * 1024 * 1024;
/** Raster images the browser can show safely from a blob. SVG is left out: it can carry script. */
export function canPreview(name: string, size: number): boolean {
  return /\.(png|jpe?g|gif|webp|bmp|ico)$/i.test(name) && size <= PREVIEW_MAX_BYTES;
}
