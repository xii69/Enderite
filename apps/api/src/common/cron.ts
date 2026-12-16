/**
 * Minimal, dependency-free 5-field cron (minute hour day-of-month month day-of-week) with time zones.
 * Supports `*`, lists (1,5), ranges (1-5), steps (*\/15, 10-30/5), month/weekday names and @hourly/@daily/@weekly/@monthly.
 * Day-of-month and day-of-week follow the classic rule: when both are restricted, either may match.
 */
export class CronError extends Error {}

export interface CronSpec { minutes: number[]; hours: number[]; dom: Set<number>; months: Set<number>; dow: Set<number>; domStar: boolean; dowStar: boolean }

const ALIASES: Record<string, string> = { '@hourly': '0 * * * *', '@daily': '0 0 * * *', '@midnight': '0 0 * * *', '@weekly': '0 0 * * 0', '@monthly': '0 0 1 * *' };
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const DAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

function parseField(src: string, min: number, max: number, names: string[] | null, nameBase: number, label: string): { values: number[]; star: boolean } {
  const out = new Set<number>();
  const num = (t: string): number => {
    const lower = t.toLowerCase();
    if (names) { const i = names.indexOf(lower); if (i >= 0) return i + nameBase; }
    if (!/^\d{1,3}$/.test(t)) throw new CronError(`${label}: "${t}" is not a number`);
    return Number(t);
  };
  for (const part of src.split(',')) {
    if (!part) throw new CronError(`${label}: empty list item`);
    const [range, stepS, extra] = part.split('/');
    if (extra !== undefined) throw new CronError(`${label}: too many "/" in "${part}"`);
    const step = stepS === undefined ? 1 : Number(stepS);
    if (!Number.isInteger(step) || step < 1) throw new CronError(`${label}: invalid step "${stepS}"`);
    let lo: number, hi: number;
    if (range === '*') { lo = min; hi = max; }
    else if (range!.includes('-')) { const [a, b, c] = range!.split('-'); if (c !== undefined) throw new CronError(`${label}: bad range "${range}"`); lo = num(a!); hi = num(b!); }
    else { lo = num(range!); hi = stepS === undefined ? lo : max; }
    if (lo < min || hi > max || lo > hi) throw new CronError(`${label}: ${lo}-${hi} is outside ${min}-${max}`);
    for (let v = lo; v <= hi; v += step) out.add(v);
  }
  return { values: [...out].sort((a, b) => a - b), star: src === '*' || src.startsWith('*/') };
}

export function parseCron(expr: string): CronSpec {
  const e = ALIASES[expr.trim().toLowerCase()] ?? expr.trim();
  const f = e.split(/\s+/);
  if (f.length !== 5) throw new CronError('A cron expression has 5 fields: minute hour day-of-month month day-of-week');
  const minutes = parseField(f[0]!, 0, 59, null, 0, 'minute');
  const hours = parseField(f[1]!, 0, 23, null, 0, 'hour');
  const dom = parseField(f[2]!, 1, 31, null, 0, 'day of month');
  const months = parseField(f[3]!, 1, 12, MONTHS, 1, 'month');
  const dow = parseField(f[4]!, 0, 7, DAYS, 0, 'day of week');
  const dowSet = new Set(dow.values.map((d) => d % 7)); // 7 = Sunday too
  return { minutes: minutes.values, hours: hours.values, dom: new Set(dom.values), months: new Set(months.values), dow: dowSet, domStar: dom.star, dowStar: dow.star };
}

export function validTimezone(tz: string): boolean {
  try { new Intl.DateTimeFormat('en-US', { timeZone: tz }); return true; } catch { return false; }
}

const fmtCache = new Map<string, Intl.DateTimeFormat>();
function fmt(tz: string) {
  let f = fmtCache.get(tz);
  if (!f) { f = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric' }); fmtCache.set(tz, f); }
  return f;
}
function localParts(ms: number, tz: string) {
  const p: Record<string, number> = {};
  for (const x of fmt(tz).formatToParts(new Date(ms))) if (x.type !== 'literal') p[x.type] = Number(x.value);
  return { y: p.year!, mo: p.month!, d: p.day!, h: p.hour!, mi: p.minute!, s: p.second! };
}
function offsetMs(ms: number, tz: string): number {
  const p = localParts(ms, tz);
  return Date.UTC(p.y, p.mo - 1, p.d, p.h, p.mi, p.s) - Math.floor(ms / 1000) * 1000;
}
/** Local wall-clock time in `tz` → UTC instant; null when that wall-clock time does not exist (DST gap). */
function toUtc(y: number, mo: number, d: number, h: number, mi: number, tz: string): number | null {
  const guess = Date.UTC(y, mo - 1, d, h, mi);
  let t = guess - offsetMs(guess, tz);
  const o2 = offsetMs(t, tz);
  if (guess - o2 !== t) t = guess - o2;
  const p = localParts(t, tz);
  return p.y === y && p.mo === mo && p.d === d && p.h === h && p.mi === mi ? t : null;
}

function dayMatches(spec: CronSpec, y: number, mo: number, d: number): boolean {
  if (!spec.months.has(mo)) return false;
  const dowOk = spec.dow.has(new Date(Date.UTC(y, mo - 1, d)).getUTCDay());
  const domOk = spec.dom.has(d);
  if (!spec.domStar && !spec.dowStar) return domOk || dowOk;
  if (!spec.domStar) return domOk;
  if (!spec.dowStar) return dowOk;
  return true;
}

/** First run strictly after `after`, or null if the expression can never fire (e.g. 31 February). */
export function nextRun(spec: CronSpec, tz: string, after: Date): Date | null {
  const start = Math.floor(after.getTime() / 60_000) * 60_000 + 60_000;
  const first = localParts(start, tz);
  let day = Date.UTC(first.y, first.mo - 1, first.d);
  for (let i = 0; i < 3000; i++, day += 86_400_000) {
    const dt = new Date(day);
    const y = dt.getUTCFullYear(), mo = dt.getUTCMonth() + 1, d = dt.getUTCDate();
    if (!dayMatches(spec, y, mo, d)) continue;
    for (const h of spec.hours) {
      for (const mi of spec.minutes) {
        if (i === 0 && (h < first.h || (h === first.h && mi < first.mi))) continue;
        const t = toUtc(y, mo, d, h, mi, tz);
        if (t !== null && t >= start) return new Date(t);
      }
    }
  }
  return null;
}

/** Smallest gap between two consecutive runs, sampled over the next few runs (used to refuse absurdly frequent backups). */
export function minGapSeconds(spec: CronSpec, tz: string, from: Date, samples = 12): number {
  let prev = nextRun(spec, tz, from), min = Infinity;
  for (let i = 0; i < samples && prev; i++) {
    const n = nextRun(spec, tz, prev);
    if (!n) break;
    min = Math.min(min, (n.getTime() - prev.getTime()) / 1000);
    prev = n;
  }
  return min;
}
