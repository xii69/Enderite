import { getLocale, tr, trn } from '@/lib/i18n';
/** Pure helpers for the console view (kept free of React so they are unit-tested). */

// eslint-disable-next-line no-control-regex
const ANSI = /\x1b\[[0-9;?]*[ -/]*[@-~]/g;
export const stripAnsi = (s: string) => s.replace(ANSI, '');

export type Segment = { text: string; color?: string; bold?: boolean; italic?: boolean; underline?: boolean; strike?: boolean };

/** Palette tuned for the dark console background (contrast >= 4.5:1). */
const BASIC = ['#6b7280', '#f87171', '#4ade80', '#facc15', '#60a5fa', '#c084fc', '#22d3ee', '#e5e7eb'];
const BRIGHT = ['#9ca3af', '#fca5a5', '#86efac', '#fde68a', '#93c5fd', '#d8b4fe', '#67e8f9', '#ffffff'];
const MC: Record<string, string> = {
  '0': '#9ca3af', '1': '#6d8cff', '2': '#4ade80', '3': '#22d3ee', '4': '#f87171', '5': '#c084fc', '6': '#fbbf24', '7': '#d1d5db',
  '8': '#9ca3af', '9': '#93c5fd', a: '#86efac', b: '#67e8f9', c: '#fca5a5', d: '#f0abfc', e: '#fde68a', f: '#ffffff',
};
const hex = (n: number) => Math.max(0, Math.min(255, n)).toString(16).padStart(2, '0');
function xterm(n: number): string | undefined {
  if (n < 0 || n > 255) return undefined;
  if (n < 8) return BASIC[n]; if (n < 16) return BRIGHT[n - 8];
  if (n >= 232) { const v = 8 + (n - 232) * 10; return `#${hex(v)}${hex(v)}${hex(v)}`; }
  const i = n - 16; const lv = (x: number) => (x === 0 ? 0 : 55 + x * 40);
  return `#${hex(lv(Math.floor(i / 36)))}${hex(lv(Math.floor(i / 6) % 6))}${hex(lv(i % 6))}`;
}

type Style = Omit<Segment, 'text'>;
function applySgr(st: Style, params: number[]): Style {
  let s = { ...st };
  for (let i = 0; i < params.length; i++) {
    const p = params[i]!;
    if (p === 0) s = {};
    else if (p === 1) s.bold = true; else if (p === 3) s.italic = true; else if (p === 4) s.underline = true; else if (p === 9) s.strike = true;
    else if (p === 22) delete s.bold; else if (p === 23) delete s.italic; else if (p === 24) delete s.underline; else if (p === 29) delete s.strike;
    else if (p >= 30 && p <= 37) s.color = BASIC[p - 30]; else if (p >= 90 && p <= 97) s.color = BRIGHT[p - 90]; else if (p === 39) delete s.color;
    else if (p === 38 || p === 48) {
      const mode = params[i + 1];
      if (mode === 5) { const c = xterm(params[i + 2] ?? -1); if (p === 38 && c) s.color = c; i += 2; }
      else if (mode === 2) { if (p === 38) s.color = `#${hex(params[i + 2] ?? 0)}${hex(params[i + 3] ?? 0)}${hex(params[i + 4] ?? 0)}`; i += 4; }
    }
  }
  return s;
}

/**
 * Splits a console line into styled runs. Understands ANSI SGR escapes (16/256/truecolour, bold, italic, underline, strike)
 * and Minecraft section-sign codes (§0-§f colours, §l/§o/§n/§m, §r; §k obfuscation is dropped). Every other escape sequence is removed.
 */
export function parseStyled(line: string): Segment[] {
  const out: Segment[] = [];
  let st: Style = {}; let buf = '';
  const flushBuf = () => { if (buf) { out.push({ text: buf, ...st }); buf = ''; } };
  // eslint-disable-next-line no-control-regex
  const re = /\x1b\[([0-9;]*)m|\x1b\[[0-9;?]*[ -/]*[@-~]|§([0-9a-fk-or])/gi;
  let last = 0; let m: RegExpExecArray | null;
  while ((m = re.exec(line))) {
    buf += line.slice(last, m.index); last = re.lastIndex;
    if (m[1] !== undefined) { flushBuf(); st = applySgr(st, m[1] === '' ? [0] : m[1].split(';').map((x) => Number(x) || 0)); }
    else if (m[2] !== undefined) {
      flushBuf();
      const c = m[2].toLowerCase();
      if (MC[c]) st = { color: MC[c] }; // a colour code resets formatting, as in the game
      else if (c === 'l') st = { ...st, bold: true }; else if (c === 'o') st = { ...st, italic: true };
      else if (c === 'n') st = { ...st, underline: true }; else if (c === 'm') st = { ...st, strike: true };
      else if (c === 'r') st = {};
    }
  }
  buf += line.slice(last); flushBuf();
  return out;
}

export const MAX_LINES = 2000;

/** Appends lines keeping only the newest `max`. Returns the same array when nothing was added. */
export function appendLines(current: string[], add: string[], max = MAX_LINES): string[] {
  if (add.length === 0) return current;
  const next = current.concat(add);
  return next.length > max ? next.slice(next.length - max) : next;
}

export type LineLevel = 'error' | 'warn' | 'info' | 'chat' | 'plain';
export function levelOf(raw: string): LineLevel {
  const line = stripAnsi(raw);
  if (/(?:\/| )(ERROR|FATAL)\]|Exception|\tat [\w.$]+\(/.test(line)) return 'error';
  if (/(?:\/| )WARN\]/.test(line)) return 'warn';
  if (/\]: <[^>]{1,32}> /.test(line)) return 'chat';
  if (/(?:\/| )INFO\]/.test(line)) return 'info';
  return 'plain';
}

/** The console socket lives on the same origin (the panel proxies /api), so cookies and Origin line up. */
export function consoleUrl(origin: string, serverId: string, history?: HistoryPrefs): string {
  const q = history ? `?current=${history.current}&previous=${history.previous}` : '';
  return `${origin.replace(/^http/, 'ws')}/api/v1/servers/${serverId}/console${q}`;
}

/** How much of the log the console loads when it opens (lines of this run, lines of the run before; -1 = everything the node still has) and how many lines the page keeps. */
export interface HistoryPrefs { current: number; previous: number; keep: number }
export const HISTORY_KEY = 'enderite.console.history';
export const DEFAULT_HISTORY: HistoryPrefs = { current: 5000, previous: 1000, keep: 20000 };
export const CURRENT_CHOICES: Array<[number, string]> = [[200, '200 lines'], [1000, '1,000 lines'], [5000, '5,000 lines'], [20000, '20,000 lines'], [-1, 'Everything']];
export const PREVIOUS_CHOICES: Array<[number, string]> = [[0, 'None'], [200, '200 lines'], [1000, '1,000 lines'], [5000, '5,000 lines'], [-1, 'Everything']];
/** How a line-count choice reads: "1,000 lines", "Everything" (-1) or "None" (0), in the page's language. */
export const choiceLabel = (n: number) => (n === -1 ? tr('console-tab.everything') : n === 0 ? tr('common.none') : trn('console-tab.lineCount', n, { count: n.toLocaleString(getLocale()) }));
export const KEEP_CHOICES: Array<[number, string]> = [[2000, '2,000 lines'], [20000, '20,000 lines'], [100000, '100,000 lines'], [500000, '500,000 lines']];
const oneOf = (v: unknown, choices: Array<[number, string]>, d: number) => (typeof v === 'number' && choices.some(([n]) => n === v) ? v : d);
export function parseHistoryPrefs(raw: string | null): HistoryPrefs {
  try {
    const v = raw ? (JSON.parse(raw) as Partial<HistoryPrefs>) : {};
    const prefs = { current: oneOf(v.current, CURRENT_CHOICES, DEFAULT_HISTORY.current), previous: oneOf(v.previous, PREVIOUS_CHOICES, DEFAULT_HISTORY.previous), keep: oneOf(v.keep, KEEP_CHOICES, DEFAULT_HISTORY.keep) };
    // the page must be able to hold what it asks for ("everything" is held up to the largest limit)
    const want = (n: number) => (n < 0 ? Infinity : n);
    if (want(prefs.current) + want(prefs.previous) > prefs.keep) prefs.keep = KEEP_CHOICES.map(([n]) => n).find((n) => n >= want(prefs.current) + want(prefs.previous)) ?? KEEP_CHOICES[KEEP_CHOICES.length - 1]![0];
    return prefs;
  } catch { return { ...DEFAULT_HISTORY }; }
}

/** A line the panel inserts itself: where one run of the server ends and the next begins. */
export const RUN_MARK = '\u0001run';
export const isRunMark = (l: string) => l === RUN_MARK;

export type Block = { kind: 'line'; text: string; index: number } | { kind: 'trace'; head: string; rest: string[]; index: number };
const TRACE_LINE = /^\s+at\s|^\s*\.\.\. \d+ (?:more|common frames omitted)|^Caused by:|^\s*Suppressed:/;
/**
 * Folds Java stack traces: the line that names the exception stays visible, the "at …" lines (and "Caused by", "… N more") that follow it
 * go into one block. A trace needs at least `min` follow-up lines to be worth folding. `index` is the position of the block's first line.
 */
export function groupTraces(lines: readonly string[], min = 3): Block[] {
  const out: Block[] = [];
  let i = 0;
  while (i < lines.length) {
    const text = lines[i]!;
    let j = i + 1;
    while (j < lines.length && TRACE_LINE.test(stripAnsi(lines[j]!))) j++;
    if (!isRunMark(text) && j - i - 1 >= min) { out.push({ kind: 'trace', head: text, rest: lines.slice(i + 1, j) as string[], index: i }); i = j; }
    else { out.push({ kind: 'line', text, index: i }); i++; }
  }
  return out;
}

/** Shell-style command history: Up/Down walk through earlier commands without duplicating consecutive repeats. */
export class History {
  private items: string[] = [];
  private pos = -1;
  constructor(private readonly max = 100) {}
  push(cmd: string) {
    if (cmd && this.items[this.items.length - 1] !== cmd) this.items.push(cmd);
    if (this.items.length > this.max) this.items.shift();
    this.pos = -1;
  }
  prev(): string | null {
    if (this.items.length === 0) return null;
    this.pos = this.pos < 0 ? this.items.length - 1 : Math.max(0, this.pos - 1);
    return this.items[this.pos] ?? null;
  }
  next(): string | null {
    if (this.pos < 0) return null;
    this.pos++;
    if (this.pos >= this.items.length) { this.pos = -1; return ''; }
    return this.items[this.pos] ?? null;
  }
}

export const reconnectDelay = (attempt: number) => Math.min(10_000, 500 * 2 ** Math.min(attempt, 5));

// ───────────── command suggestions, saved commands, filtering, download ─────────────

/** Commands most servers know. Minecraft cannot be asked for its command list over the console, so this is a fixed list, not a live one. */
export const COMMON_COMMANDS = [
  'list', 'say ', 'tell ', 'msg ', 'kick ', 'ban ', 'ban-ip ', 'pardon ', 'pardon-ip ', 'banlist', 'op ', 'deop ', 'whitelist add ', 'whitelist remove ', 'whitelist list', 'whitelist on', 'whitelist off', 'whitelist reload',
  'gamemode ', 'give ', 'tp ', 'teleport ', 'time set ', 'time add ', 'weather clear', 'weather rain', 'weather thunder', 'difficulty ', 'gamerule ', 'defaultgamemode ', 'seed',
  'save-all', 'save-off', 'save-on', 'stop', 'setworldspawn', 'spawnpoint ', 'xp ', 'effect ', 'kill ', 'clear ', 'title ', 'worldborder ', 'tick query', 'reload', 'version', 'plugins', 'tps', 'mspt', 'timings report', 'spark profiler start', 'spark healthreport',
];

/** Up to `limit` completions for what has been typed: saved commands first, then earlier commands, then the common list. Never repeats, never returns what was typed exactly. */
export function suggestCommands(typed: string, saved: readonly string[], history: readonly string[], limit = 6): string[] {
  const t = typed.replace(/^\//, '').toLowerCase();
  if (!t.trim()) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const c of [...saved, ...[...history].reverse(), ...COMMON_COMMANDS]) {
    const k = c.toLowerCase();
    if (seen.has(k) || !k.startsWith(t) || k === t) continue;
    seen.add(k); out.push(c);
    if (out.length >= limit) break;
  }
  return out;
}

export const QUICK_KEY = (serverId: string) => `enderite.quick.${serverId}`;
export const MAX_QUICK = 20;
/** Reads saved quick commands from storage text; anything malformed is ignored. */
export function parseQuick(raw: string | null): string[] {
  if (!raw) return [];
  try {
    const v: unknown = JSON.parse(raw);
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && x.trim() !== '' && x.length <= 1000 && !/[\r\n]/.test(x)).slice(0, MAX_QUICK) : [];
  } catch { return []; }
}
export function addQuick(list: readonly string[], cmd: string): string[] {
  const c = cmd.trim();
  if (!c || c.length > 1000 || /[\r\n]/.test(c) || list.includes(c)) return [...list];
  return [...list, c].slice(-MAX_QUICK);
}

export type LevelFilter = 'all' | 'warn' | 'error';
/** Lines matching the search text (case-insensitive, colour codes ignored) and at least the chosen severity. */
export function filterLines(lines: readonly string[], query: string, level: LevelFilter): string[] {
  const q = query.trim().toLowerCase();
  if (!q && level === 'all') return [...lines];
  return lines.filter((l) => {
    if (isRunMark(l)) return false;
    const plain = stripAnsi(l).replace(/§[0-9a-fk-or]/gi, '');
    if (q && !plain.toLowerCase().includes(q)) return false;
    if (level === 'all') return true;
    const lv = levelOf(l);
    return level === 'error' ? lv === 'error' : lv === 'error' || lv === 'warn';
  });
}

export const consoleFileName = (serverName: string, now = new Date()) => `${serverName.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '') || 'server'}-console-${now.toISOString().replace(/[:T]/g, '-').slice(0, 19)}.log`;
/** The plain text of the lines, colour codes removed, one per line. */
export const linesToText = (lines: readonly string[]) => lines.map((l) => (isRunMark(l) ? `----- ${tr('console-tab.serverWasStartedAgain')} -----` : stripAnsi(l).replace(/§[0-9a-fk-or]/gi, ''))).join('\n') + (lines.length ? '\n' : '');
