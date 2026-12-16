/** A line diff (longest common subsequence) for showing what a save would change. Fine for config files; refuses huge inputs. */
export type DiffLine = { t: ' ' | '+' | '-'; s: string };
export const MAX_DIFF_LINES = 4000;

export function lineDiff(before: string, after: string): DiffLine[] | null {
  const a = before === '' ? [] : before.split('\n');
  const b = after === '' ? [] : after.split('\n');
  if (a.length > MAX_DIFF_LINES || b.length > MAX_DIFF_LINES) return null;
  // trim the common head and tail so the table only covers what changed
  let head = 0;
  while (head < a.length && head < b.length && a[head] === b[head]) head++;
  let tail = 0;
  while (tail < a.length - head && tail < b.length - head && a[a.length - 1 - tail] === b[b.length - 1 - tail]) tail++;
  const ax = a.slice(head, a.length - tail), bx = b.slice(head, b.length - tail);
  const n = ax.length, m = bx.length;
  const lcs: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) lcs[i]![j] = ax[i] === bx[j] ? lcs[i + 1]![j + 1]! + 1 : Math.max(lcs[i + 1]![j]!, lcs[i]![j + 1]!);
  const out: DiffLine[] = a.slice(0, head).map((s) => ({ t: ' ', s }));
  let i = 0, j = 0;
  while (i < n || j < m) {
    if (i < n && j < m && ax[i] === bx[j]) { out.push({ t: ' ', s: ax[i]! }); i++; j++; }
    else if (i < n && (j >= m || lcs[i + 1]![j]! >= lcs[i]![j + 1]!)) { out.push({ t: '-', s: ax[i]! }); i++; }
    else { out.push({ t: '+', s: bx[j]! }); j++; }
  }
  return out.concat(a.slice(a.length - tail).map((s) => ({ t: ' ' as const, s })));
}
export const changedLines = (d: DiffLine[]) => ({ added: d.filter((l) => l.t === '+').length, removed: d.filter((l) => l.t === '-').length });
/** Keeps changes with `context` lines around them, so a long file shows only what matters. Gaps are marked with an ellipsis line. */
export function withContext(d: DiffLine[], context = 2): Array<DiffLine | { t: '…' }> {
  const keep = d.map((l, i) => l.t !== ' ' || d.slice(Math.max(0, i - context), i + context + 1).some((x) => x.t !== ' '));
  const out: Array<DiffLine | { t: '…' }> = [];
  d.forEach((l, i) => { if (keep[i]) out.push(l); else if (out[out.length - 1]?.t !== '…') out.push({ t: '…' }); });
  return out;
}
