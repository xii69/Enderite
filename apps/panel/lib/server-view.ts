import type { ServerDto, ServerGroupBy, ServerView, ServerViewConfig } from '@enderite/shared';
import { tr } from '@/lib/i18n';
import { softwareTitle } from './servers';

export const DEFAULT_VIEW: ServerViewConfig = { q: '', state: '', tag: '', sort: 'manual', groupBy: 'none', favoritesOnly: false };

export interface ServerGroup { key: string; label: string; items: ServerDto[] }

/** Splits the list into groups, keeping the order of the items inside each. A server with several tags (or networks) appears in each of them. */
export function groupServers(items: readonly ServerDto[], by: ServerGroupBy): ServerGroup[] {
  if (by === 'none') return [{ key: '', label: '', items: [...items] }];
  const NONE = { tag: tr('server-view.noTag'), network: tr('server-view.noNetwork') };
  const keys = (s: ServerDto): string[] => {
    switch (by) {
      case 'tag': return s.tags.length ? s.tags : [NONE.tag];
      case 'node': return [s.node.name];
      case 'network': return s.networks.length ? s.networks.map((n) => n.name) : [NONE.network];
      case 'state': return [tr(`state.${s.state}`)];
      case 'software': return [softwareTitle(s)];
    }
  };
  const map = new Map<string, ServerDto[]>();
  for (const s of items) for (const k of new Set(keys(s))) { const l = map.get(k) ?? []; l.push(s); map.set(k, l); }
  const isNone = (k: string) => k === NONE.tag || k === NONE.network;
  return [...map.entries()]
    .sort(([a], [b]) => (isNone(a) ? 1 : 0) - (isNone(b) ? 1 : 0) || a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }))
    .map(([label, list]) => ({ key: `${by}:${label}`, label, items: list }));
}

/** Pinned servers first, the rest keep their order. */
export function pinFirst<T extends { id: string }>(items: readonly T[], favorites: ReadonlySet<string>): T[] {
  return [...items.filter((s) => favorites.has(s.id)), ...items.filter((s) => !favorites.has(s.id))];
}

export const sameConfig = (a: ServerViewConfig, b: ServerViewConfig) => (Object.keys(DEFAULT_VIEW) as Array<keyof ServerViewConfig>).every((k) => a[k] === b[k]);
/** The saved view that matches what is on screen right now, if any. */
export const matchingView = (views: readonly ServerView[], now: ServerViewConfig): ServerView | undefined => views.find((v) => sameConfig({ ...DEFAULT_VIEW, ...v.config }, now));
