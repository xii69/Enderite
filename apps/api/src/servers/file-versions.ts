export const VERSIONS_PER_FILE = 10;
export const VERSIONS_PER_SERVER = 300;
export const VERSION_MAX_BYTES = 512 * 1024;
export const VERSION_KEEP_DAYS = 30;

/** Whether the text being replaced is worth keeping: it exists, is text, is not huge and differs from both the new text and the last kept version. */
export function shouldKeepVersion(old: { binary: boolean; content: string; size: number } | null, next: string, lastKept: string | null): boolean {
  if (!old || old.binary) return false;
  if (old.size > VERSION_MAX_BYTES || Buffer.byteLength(old.content) > VERSION_MAX_BYTES) return false;
  if (old.content === next) return false;
  if (lastKept !== null && lastKept === old.content) return false;
  return true;
}

export interface FoundFile { path: string; name: string; type: 'file' | 'dir'; size: number }
export interface SearchResult { matches: FoundFile[]; truncated: boolean; folders: number }
export const SEARCH_MAX_DIRS = 400;
export const SEARCH_MAX_MATCHES = 200;

const norm = (s: string) => s.toLowerCase();
/** Whether a file name matches what was typed: every word of the query occurs in the name, in any order. */
export function nameMatches(name: string, query: string): boolean {
  const words = norm(query).split(/\s+/).filter(Boolean);
  const n = norm(name);
  return words.length > 0 && words.every((w) => n.includes(w));
}

/**
 * Looks for file and folder names breadth first from `start`, asking `list` for each folder. It stops at SEARCH_MAX_DIRS folders or
 * SEARCH_MAX_MATCHES matches and says so: a search of a huge world folder must not run for minutes.
 */
export async function searchNames(
  list: (dir: string) => Promise<Array<{ name: string; type: string; size: number }>>, start: string, query: string,
  skip: (dir: string) => boolean = () => false,
): Promise<SearchResult> {
  const matches: FoundFile[] = [];
  const queue = [start];
  let folders = 0, truncated = false;
  while (queue.length) {
    if (folders >= SEARCH_MAX_DIRS) { truncated = true; break; }
    const dir = queue.shift()!;
    folders++;
    let entries: Array<{ name: string; type: string; size: number }>;
    try { entries = await list(dir); } catch { continue; } // a folder that cannot be read is skipped, not fatal
    for (const e of entries) {
      const path = dir ? `${dir}/${e.name}` : e.name;
      if (nameMatches(e.name, query) && (e.type === 'file' || e.type === 'dir')) {
        if (matches.length >= SEARCH_MAX_MATCHES) { truncated = true; return { matches, truncated, folders }; }
        matches.push({ path, name: e.name, type: e.type, size: e.size });
      }
      if (e.type === 'dir' && !skip(path)) queue.push(path);
    }
  }
  return { matches, truncated, folders };
}
