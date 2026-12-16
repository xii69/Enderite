import { SERVER_GROUPS, type ServerGroupBy, type ServerView, type ServerViewConfig } from '@enderite/shared';

export const MAX_VIEWS = 20;
const SORTS = ['manual', 'name', 'state', 'software', 'memory', 'cpu'];
const STATES = ['', 'RUNNING', 'OFFLINE', 'STARTING', 'STOPPING', 'CRASHED', 'INSTALLING', 'ERROR'];

const str = (v: unknown, max: number): string => (typeof v === 'string' ? v.trim().slice(0, max) : '');

/** Cleans one view; returns an error text when the view cannot be kept. Unknown fields are dropped, not trusted. */
export function cleanView(raw: unknown, newId: () => string): ServerView | string {
  if (!raw || typeof raw !== 'object') return 'A view must be an object';
  const r = raw as Record<string, unknown>;
  const name = str(r.name, 40);
  if (!name) return 'A view needs a name';
  const c = (r.config && typeof r.config === 'object' ? r.config : {}) as Record<string, unknown>;
  const state = str(c.state, 20), sort = str(c.sort, 20) || 'manual', groupBy = (str(c.groupBy, 20) || 'none') as ServerGroupBy;
  if (!STATES.includes(state)) return `Unknown state "${state}"`;
  if (!SORTS.includes(sort)) return `Unknown sort "${sort}"`;
  if (!SERVER_GROUPS.includes(groupBy)) return `Unknown grouping "${groupBy}"`;
  const config: ServerViewConfig = { q: str(c.q, 100), state, tag: str(c.tag, 24), sort, groupBy, favoritesOnly: c.favoritesOnly === true };
  const id = typeof r.id === 'string' && /^[A-Za-z0-9_-]{6,40}$/.test(r.id) ? r.id : newId();
  return { id, name, config };
}

/** The complete list of views an administrator wants to keep. Names are unique (case-insensitive). */
export function cleanViews(raw: unknown, newId: () => string): { views: ServerView[] } | { error: string } {
  if (!Array.isArray(raw)) return { error: 'views must be a list' };
  if (raw.length > MAX_VIEWS) return { error: `At most ${MAX_VIEWS} views` };
  const views: ServerView[] = []; const names = new Set<string>(); const ids = new Set<string>();
  for (const item of raw) {
    const v = cleanView(item, newId);
    if (typeof v === 'string') return { error: v };
    if (names.has(v.name.toLowerCase())) return { error: `Two views are called "${v.name}"` };
    if (ids.has(v.id)) v.id = newId();
    names.add(v.name.toLowerCase()); ids.add(v.id); views.push(v);
  }
  return { views };
}

/** Pinned servers are kept only while they exist and the administrator can see them. */
export function cleanFavorites(current: string[], known: Set<string>): string[] { return current.filter((id) => known.has(id)); }

export const MAX_QUICK = 20;
/** The administrator's saved console commands: single lines, at most 1000 characters, no repeats, at most MAX_QUICK. */
export function cleanQuick(raw: unknown): { commands: string[] } | { error: string } {
  if (!Array.isArray(raw)) return { error: 'commands must be a list' };
  if (raw.length > MAX_QUICK) return { error: `At most ${MAX_QUICK} saved commands` };
  const out: string[] = [];
  for (const c of raw) {
    if (typeof c !== 'string') return { error: 'A command must be text' };
    const t = c.trim();
    if (!t) continue;
    if (t.length > 1000) return { error: 'A command has at most 1000 characters' };
    if (/[\r\n]/.test(t)) return { error: 'A command is a single line' };
    if (!out.includes(t)) out.push(t);
  }
  return { commands: out };
}
