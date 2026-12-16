/** Pure helpers for the disk breakdown. */
export interface DiskEntry { name: string; type: 'file' | 'dir'; bytes: number; files: number }

/** Each entry's share of the folder (0-100, one decimal), so the bars add up to what the folder really holds. */
export function shares(entries: readonly DiskEntry[], total: number): Array<DiskEntry & { pct: number }> {
  return entries.map((e) => ({ ...e, pct: total > 0 ? Math.round((e.bytes / total) * 1000) / 10 : 0 }));
}
/** "world/region" → [{name:'world', path:'world'}, {name:'region', path:'world/region'}] */
export function crumbs(path: string): Array<{ name: string; path: string }> {
  const parts = path.split('/').filter(Boolean);
  return parts.map((name, i) => ({ name, path: parts.slice(0, i + 1).join('/') }));
}
export const joinPath = (dir: string, name: string) => (dir ? `${dir}/${name}` : name);
