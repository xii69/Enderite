import type { ServerTrend } from '@enderite/shared';

export const TREND_MINUTES = 30;
export const TREND_POINTS = 15;
export interface TrendSample { serverId: string; at: number; cpuPercent: number; memoryBytes: number; memoryLimitBytes: number }

/** Averages the samples of the last TREND_MINUTES into TREND_POINTS slots. A slot with no sample is skipped, never invented. */
export function buildTrends(samples: TrendSample[], now: number): Record<string, ServerTrend> {
  const slot = (TREND_MINUTES * 60_000) / TREND_POINTS, start = now - TREND_MINUTES * 60_000;
  const by = new Map<string, Array<{ cpu: number[]; mem: number[] }>>();
  for (const s of samples) {
    if (s.at < start || s.at > now) continue;
    const i = Math.min(TREND_POINTS - 1, Math.floor((s.at - start) / slot));
    const slots = by.get(s.serverId) ?? Array.from({ length: TREND_POINTS }, () => ({ cpu: [], mem: [] }));
    slots[i]!.cpu.push(s.cpuPercent);
    if (s.memoryLimitBytes > 0) slots[i]!.mem.push((s.memoryBytes / s.memoryLimitBytes) * 100);
    by.set(s.serverId, slots);
  }
  const avg = (a: number[]) => Math.round((a.reduce((x, y) => x + y, 0) / a.length) * 10) / 10;
  const out: Record<string, ServerTrend> = {};
  for (const [id, slots] of by) out[id] = { cpu: slots.filter((s) => s.cpu.length).map((s) => avg(s.cpu)), memory: slots.filter((s) => s.mem.length).map((s) => avg(s.mem)) };
  return out;
}
