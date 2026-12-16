/**
 * The optional console line that tells Enderite a server is up (instead of the usual "Done (…)!" line). The daemon matches it with
 * Go's RE2 engine, so only syntax both engines share is accepted: no look-around and no back-references, which RE2 lacks.
 */
export const MAX_READY_PATTERN = 200;

export function readyPatternError(p: string): string | null {
  if (p.length > MAX_READY_PATTERN) return `The ready pattern is longer than ${MAX_READY_PATTERN} characters`;
  if (/\(\?(?:=|!|<=|<!|<[A-Za-z])/.test(p)) return 'The ready pattern may not use look-ahead, look-behind or named groups (use plain groups)';
  if (/\\[1-9]/.test(p) || /\\k</.test(p)) return 'The ready pattern may not use back-references';
  try { new RegExp(p); } catch (e) { return `The ready pattern is not a valid regular expression: ${(e as Error).message}`; }
  return null;
}
