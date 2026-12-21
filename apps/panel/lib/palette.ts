import type { ResolvedIcon } from '@enderite/shared';

/** Ranking for the command palette (Ctrl/Cmd+K): every word typed must appear, earlier and at word starts counts more. */
export interface PaletteItem { id: string; label: string; hint?: string; group: 'Go to' | 'Servers' | 'Actions'; keywords?: string; href: string; glyph?: ResolvedIcon }

function score(item: PaletteItem, words: string[]): number {
  const label = item.label.toLowerCase();
  const hay = `${label} ${(item.hint ?? '').toLowerCase()} ${(item.keywords ?? '').toLowerCase()}`;
  let total = 0;
  for (const w of words) {
    const at = hay.indexOf(w);
    if (at < 0) return -1;
    const inLabel = label.indexOf(w);
    total += inLabel === 0 ? 100 : inLabel > 0 ? (label[inLabel - 1] === ' ' || label[inLabel - 1] === '-' ? 70 : 40) : 10;
    total -= Math.min(at, 30) / 10;
  }
  return total;
}

/** The items matching `query`, best first; with an empty query, the first `limit` in their given order. */
export function rankItems(items: readonly PaletteItem[], query: string, limit = 12): PaletteItem[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return items.slice(0, limit);
  return items
    .map((it, i) => ({ it, i, s: score(it, words) }))
    .filter((x) => x.s >= 0)
    .sort((a, b) => b.s - a.s || a.i - b.i)
    .slice(0, limit)
    .map((x) => x.it);
}
