export interface SampleRow {
  at: Date;
  cpuPercent: number;
  memoryBytes: bigint;
  memoryLimitBytes: bigint;
  netRxBytes: bigint;
  netTxBytes: bigint;
  diskUsedBytes: bigint;
}

export interface MetricPoint {
  t: string;
  cpuPercent: number;
  memoryBytes: number;
  memoryLimitBytes: number;
  netRxBps: number;
  netTxBps: number;
  diskUsedBytes: number;
}

export const RANGES = { '1h': 3_600_000, '6h': 21_600_000, '24h': 86_400_000, '7d': 604_800_000 } as const;
export type Range = keyof typeof RANGES;

/** Network counters are cumulative per container run; a drop means a restart, which is not negative traffic. */
export function rate(prev: bigint, cur: bigint, seconds: number): number {
  if (seconds <= 0 || cur < prev) return 0;
  return Number(cur - prev) / seconds;
}

/**
 * Averages ordered samples into at most `maxPoints` buckets over [since, since+range]. CPU/memory are bucket means,
 * network is bytes per second derived from consecutive counters (so counter resets never show as spikes).
 */
export function downsample(rows: SampleRow[], sinceMs: number, rangeMs: number, maxPoints = 120): MetricPoint[] {
  if (rows.length === 0) return [];
  const bucketMs = Math.max(30_000, Math.ceil(rangeMs / maxPoints));
  const buckets = new Map<number, { n: number; cpu: number; mem: number; lim: number; rx: number; tx: number; rxN: number; disk: number; last: number }>();
  let prev: SampleRow | null = null;
  for (const r of rows) {
    const key = Math.floor((r.at.getTime() - sinceMs) / bucketMs);
    const b = buckets.get(key) ?? { n: 0, cpu: 0, mem: 0, lim: 0, rx: 0, tx: 0, rxN: 0, disk: 0, last: 0 };
    b.n++; b.cpu += r.cpuPercent; b.mem += Number(r.memoryBytes); b.lim = Number(r.memoryLimitBytes); b.disk = Number(r.diskUsedBytes); b.last = r.at.getTime();
    if (prev) {
      const secs = (r.at.getTime() - prev.at.getTime()) / 1000;
      // gaps (server was stopped) are not traffic either
      if (secs <= 300) { b.rx += rate(prev.netRxBytes, r.netRxBytes, secs); b.tx += rate(prev.netTxBytes, r.netTxBytes, secs); b.rxN++; }
    }
    buckets.set(key, b);
    prev = r;
  }
  return [...buckets.entries()].sort((a, b) => a[0] - b[0]).map(([key, b]) => ({
    t: new Date(sinceMs + key * bucketMs + bucketMs / 2).toISOString(),
    cpuPercent: round(b.cpu / b.n),
    memoryBytes: Math.round(b.mem / b.n),
    memoryLimitBytes: b.lim,
    netRxBps: b.rxN ? Math.round(b.rx / b.rxN) : 0,
    netTxBps: b.rxN ? Math.round(b.tx / b.rxN) : 0,
    diskUsedBytes: b.disk,
  }));
}
const round = (n: number) => Math.round(n * 10) / 10;
