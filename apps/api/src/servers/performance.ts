/**
 * Performance helpers: parsing what a server prints for /tps, /mspt, /tick query and spark, plus the pure rules behind the
 * CPU-throttling indicator, the sustained-memory alert and the limit advice. No I/O here, so every rule is unit-tested.
 */

const ANSI = /\u001b\[[0-9;]*m/g;
const stripLine = (l: string) => l.replace(ANSI, '').replace(/^\[[^\]]*\]\s*(\[[^\]]*\]:?|:)?\s*/, (m) => (/^\[\d/.test(m) ? '' : m)).trim();

export interface PerfReading {
  source: 'paper' | 'vanilla' | null;
  /** TPS over the windows the server reported (Paper: 5 s, 1 m, 5 m, 15 m), newest window first; `capped` when a value had the "*" over-20 marker */
  tps: { windows: string[]; values: number[] } | null;
  /** Milliseconds per tick: avg/min/max for each window Paper reports (5 s, 10 s, 1 m) */
  mspt: Array<{ avg: number; min: number; max: number }> | null;
  /** Vanilla's /tick query */
  tick: { targetTps: number; avgMs: number; targetMs: number } | null;
  /** The lines the numbers came from */
  lines: string[];
}

const NUM = '(\\d+(?:\\.\\d+)?)';

export function parsePerformance(rawLines: string[]): PerfReading {
  const out: PerfReading = { source: null, tps: null, mspt: null, tick: null, lines: [] };
  const lines = rawLines.map((l) => l.replace(ANSI, ''));
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i]!;
    let m = /TPS from last ([^:]+):\s*(.+)$/.exec(l);
    if (m) {
      const values = m[2]!.split(',').map((x) => Number(x.replace(/[^0-9.]/g, ''))).filter((n) => Number.isFinite(n));
      const windows = m[1]!.split(',').map((x) => x.trim());
      if (values.length > 0) { out.tps = { windows, values }; out.source = 'paper'; out.lines.push(l.trim()); }
      continue;
    }
    if (/Server tick times \(avg\/min\/max\)/.test(l)) {
      const next = lines[i + 1] ?? '';
      const triples = [...next.matchAll(new RegExp(`${NUM}/${NUM}/${NUM}`, 'g'))].map((t) => ({ avg: Number(t[1]), min: Number(t[2]), max: Number(t[3]) }));
      if (triples.length > 0) { out.mspt = triples; out.source = 'paper'; out.lines.push(l.trim(), next.trim()); i++; }
      continue;
    }
    m = new RegExp(`Target tick rate:\\s*${NUM}`).exec(l);
    const avg = new RegExp(`Average time per tick:\\s*${NUM}ms \\(Target:\\s*${NUM}ms\\)`).exec(lines[i + 1] ?? '');
    if (m && avg) { out.tick = { targetTps: Number(m[1]), avgMs: Number(avg[1]), targetMs: Number(avg[2]) }; out.source ??= 'vanilla'; out.lines.push(l.trim(), (lines[i + 1] ?? '').trim()); i++; }
  }
  return out;
}

/** The report link spark prints when a profiler run has finished and been uploaded. */
export function parseSparkUrl(lines: string[]): string | null {
  let found: string | null = null;
  for (const l of lines) {
    const m = /https:\/\/spark\.lucko\.me\/([A-Za-z0-9]{4,32})\b/.exec(l.replace(ANSI, ''));
    if (m) found = m[0];
  }
  return found;
}

// ───────────── CPU throttling ─────────────

export interface ThrottleSample { at: number; periods: number; throttled: number }
/** Share (0–100) of scheduler periods in which the container was held back by its CPU limit, over the samples of the last `windowMs`. */
export function throttlePercent(samples: ThrottleSample[], now: number, windowMs = 60_000): number | null {
  const inWindow = samples.filter((s) => now - s.at <= windowMs);
  if (inWindow.length < 2) return null;
  const a = inWindow[0]!, b = inWindow[inWindow.length - 1]!;
  const periods = b.periods - a.periods, throttled = b.throttled - a.throttled;
  if (periods <= 0 || throttled < 0) return null; // counters reset (a restart) or no time passed
  return Math.min(100, Math.round((throttled / periods) * 100));
}

// ───────────── sustained memory use ─────────────

export interface HighState { since: number | null; alerted: boolean }
/** Tracks how long a server has stayed at or above `thresholdPct` of its limit. `fire` is true once, when `durationMs` is reached. */
export function sustainedHigh(prev: HighState | undefined, pct: number, now: number, thresholdPct = 90, durationMs = 5 * 60_000): { state: HighState; fire: boolean } {
  if (pct < thresholdPct) return { state: { since: null, alerted: false }, fire: false };
  const since = prev?.since ?? now;
  const alerted = prev?.alerted ?? false;
  if (!alerted && now - since >= durationMs) return { state: { since, alerted: true }, fire: true };
  return { state: { since, alerted }, fire: false };
}

// ───────────── limit advice from history ─────────────

export interface MemoryAdvice {
  samples: number; windowHours: number; peakMb: number; p95Mb: number; limitMb: number; heapMb: number;
  /** peak above the heap: everything the JVM and the container used besides the heap */
  outsideHeapMb: number; reserveMb: number;
  level: 'unknown' | 'ok' | 'watch' | 'raise'; suggestedMb: number | null; text: string;
}
const up256 = (mb: number) => Math.ceil(mb / 256) * 256;
export const MIN_ADVICE_SAMPLES = 20;

/**
 * Advice from the recorded working-set samples. The heap is committed up front, so the working set cannot show how much of
 * it Java really needs (only the JVM knows); the advice is therefore about running out of room, never about "you could use less".
 */
export function adviseMemory(workingSetBytes: number[], spanMs: number, limitMb: number, heapMb: number, reserveMb: number): MemoryAdvice {
  const mb = workingSetBytes.map((b) => b / 1048576).sort((a, b) => a - b);
  const base = { samples: mb.length, windowHours: Math.round((spanMs / 3_600_000) * 10) / 10, limitMb, heapMb, reserveMb };
  if (mb.length < MIN_ADVICE_SAMPLES) {
    return { ...base, peakMb: Math.round(mb[mb.length - 1] ?? 0), p95Mb: 0, outsideHeapMb: 0, level: 'unknown', suggestedMb: null, text: `Only ${mb.length} samples so far (samples are taken every 30 s while the server runs). Advice needs at least ${MIN_ADVICE_SAMPLES}.` };
  }
  const peak = mb[mb.length - 1]!;
  const p95 = mb[Math.min(mb.length - 1, Math.floor(mb.length * 0.95))]!;
  const outside = Math.max(0, Math.round(peak - heapMb));
  const common = { ...base, peakMb: Math.round(peak), p95Mb: Math.round(p95), outsideHeapMb: outside };
  if (peak >= limitMb * 0.9) {
    const suggestedMb = up256(Math.max(limitMb + 256, peak * 1.15));
    return { ...common, level: 'raise', suggestedMb, text: `The working set peaked at ${Math.round(peak)} MiB, ${Math.round((peak / limitMb) * 100)}% of the ${limitMb} MiB limit, in the last ${base.windowHours} h. Raise the limit to ${suggestedMb} MiB to leave room.` };
  }
  if (p95 >= limitMb * 0.8) {
    return { ...common, level: 'watch', suggestedMb: null, text: `Usually ${Math.round(p95)} MiB (95th percentile), ${Math.round((p95 / limitMb) * 100)}% of the limit. Not critical, but a busy moment could reach the limit.` };
  }
  return { ...common, level: 'ok', suggestedMb: null, text: `Peak ${Math.round(peak)} MiB of ${limitMb} MiB in the last ${base.windowHours} h. There is room. Note: the heap is committed from the start, so this cannot tell how much of it Java really needs.` };
}
