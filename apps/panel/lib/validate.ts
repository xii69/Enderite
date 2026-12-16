import { parseDocument } from 'yaml';

export interface Issue { line: number; column: number; message: string; severity: 'error' | 'warning' }

const lineOf = (text: string, pos: number) => {
  const head = text.slice(0, Math.max(0, pos));
  const line = head.split('\n').length;
  return { line, column: pos - (head.lastIndexOf('\n') + 1) + 1 };
};

/** Older engines name the bad token and ten characters around it instead of a position: find that spot in the text. */
function snippetPosition(text: string, msg: string): number {
  const m = /^Unexpected token '?([\s\S])'?, (\.\.\.)?"([\s\S]*?)"(\.\.\.)? is not valid JSON/.exec(msg);
  if (!m) return /end of JSON/i.test(msg) ? text.length : 0;
  const idx = text.indexOf(m[3]!);
  if (idx < 0) return 0;
  const from = idx + (m[2] ? 10 : 0);
  const at = text.indexOf(m[1]!, from);
  return at >= 0 ? at : from;
}

function json(text: string): Issue[] {
  if (!text.trim()) return [];
  try { JSON.parse(text); return []; } catch (e) {
    const msg = (e as Error).message;
    const pos = /position (\d+)/.exec(msg);
    const lc = /line (\d+) column (\d+)/.exec(msg);
    const at = lc ? { line: Number(lc[1]), column: Number(lc[2]) } : lineOf(text, pos ? Number(pos[1]) : snippetPosition(text, msg));
    return [{ ...at, message: msg.replace(/^JSON\.parse: /, ''), severity: 'error' }];
  }
}

function yaml(text: string): Issue[] {
  if (!text.trim()) return [];
  const doc = parseDocument(text, { prettyErrors: false, uniqueKeys: true });
  return [...doc.errors.map((e) => ({ e, severity: 'error' as const })), ...doc.warnings.map((e) => ({ e, severity: 'warning' as const }))].map(({ e, severity }) => {
    const lp = e.linePos?.[0];
    const at = lp ? { line: lp.line, column: lp.col } : lineOf(text, e.pos?.[0] ?? 0);
    return { line: at.line, column: at.column, message: e.message.split('\n')[0]!, severity };
  });
}

function properties(text: string): Issue[] {
  const out: Issue[] = [];
  const seen = new Map<string, number>();
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i]!.replace(/\r$/, '');
    if (!raw.trim() || /^\s*[#!]/.test(raw)) continue;
    if (i > 0 && /(^|[^\\])(\\\\)*\\$/.test(lines[i - 1]!.replace(/\r$/, ''))) continue; // continuation of a backslash line
    const m = /^\s*([^=:\s][^=:]*?)\s*[=:]/.exec(raw);
    if (!m) { out.push({ line: i + 1, column: 1, message: 'Expected "key=value" (missing "=")', severity: 'error' }); continue; }
    const key = m[1]!;
    const first = seen.get(key);
    if (first !== undefined) out.push({ line: i + 1, column: 1, message: `Duplicate key "${key}" (first on line ${first})`, severity: 'warning' });
    else seen.set(key, i + 1);
  }
  return out;
}

/** The kind of syntax check that makes sense for a file name, or null when we do not check it. */
export function validatorFor(name: string): 'json' | 'yaml' | 'properties' | null {
  const n = name.toLowerCase();
  if (/\.(json|mcmeta)$/.test(n)) return 'json';
  if (/\.(ya?ml)$/.test(n)) return 'yaml';
  if (/\.properties$/.test(n)) return 'properties';
  return null;
}

/** Syntax problems of a config file, with 1-based lines. Empty when the file is fine or not a checked kind. */
export function validate(name: string, text: string): Issue[] {
  switch (validatorFor(name)) {
    case 'json': return json(text);
    case 'yaml': return yaml(text);
    case 'properties': return properties(text);
    default: return [];
  }
}
