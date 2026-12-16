export const MAX_TAGS = 8;
export const MAX_TAG_LENGTH = 24;
const TAG = /^[\p{L}\p{N}][\p{L}\p{N} _.-]*$/u;

/** Cleans a tag list (trims, drops blanks and case-insensitive duplicates). Returns an error message when it cannot be used. */
export function normalizeTags(input: readonly string[]): { tags: string[] } | { error: string } {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of input) {
    const t = raw.trim().replace(/\s+/g, ' ');
    if (!t) continue;
    if (t.length > MAX_TAG_LENGTH) return { error: `A tag has at most ${MAX_TAG_LENGTH} characters ("${t.slice(0, 12)}…")` };
    if (!TAG.test(t)) return { error: `The tag "${t}" may only contain letters, digits, spaces and . _ -, and must start with a letter or digit` };
    const k = t.toLowerCase();
    if (seen.has(k)) continue;
    seen.add(k); out.push(t);
  }
  if (out.length > MAX_TAGS) return { error: `A server can have at most ${MAX_TAGS} tags` };
  return { tags: out };
}
