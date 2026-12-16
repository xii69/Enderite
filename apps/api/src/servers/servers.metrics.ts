import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { BadRequestException } from '@nestjs/common';
import { downsample, MetricPoint, Range, RANGES } from './metrics';

export const SERVER_METRIC_RETENTION_DAYS = 7;

export interface LiveSample { cpuPercent: number; memoryBytes: number; memoryLimitBytes: number; netRxBytes: number; netTxBytes: number; diskUsedBytes: number }

@Injectable()
export class ServerMetricsService {
  private readonly last = new Map<string, number>();
  private lastPrune = 0;
  private readonly intervalMs = Number(process.env.ENDERITE_METRICS_INTERVAL_MS ?? 30_000);

  constructor(private readonly prisma: PrismaService) {}

  /** Stores a sample at most once per interval per server. Returns whether a row was written. */
  async record(serverId: string, s: LiveSample, now = Date.now()): Promise<boolean> {
    if (now - (this.last.get(serverId) ?? 0) < this.intervalMs) return false;
    this.last.set(serverId, now);
    await this.prisma.serverMetricSample.create({ data: {
      serverId, at: new Date(now), cpuPercent: s.cpuPercent, memoryBytes: BigInt(Math.round(s.memoryBytes)), memoryLimitBytes: BigInt(Math.round(s.memoryLimitBytes)),
      netRxBytes: BigInt(Math.round(s.netRxBytes)), netTxBytes: BigInt(Math.round(s.netTxBytes)), diskUsedBytes: BigInt(Math.round(s.diskUsedBytes)),
    } });
    if (now - this.lastPrune > 3_600_000) {
      this.lastPrune = now;
      await this.prisma.serverMetricSample.deleteMany({ where: { at: { lt: new Date(now - SERVER_METRIC_RETENTION_DAYS * 86_400_000) } } });
    }
    return true;
  }

  forget(serverId: string) { this.last.delete(serverId); }

  async query(serverId: string, range = '1h', now = Date.now()): Promise<{ range: Range; intervalSeconds: number; points: MetricPoint[] }> {
    if (!(range in RANGES)) throw new BadRequestException(`range must be one of ${Object.keys(RANGES).join(', ')}`);
    const r = range as Range;
    const since = now - RANGES[r];
    const rows = await this.prisma.serverMetricSample.findMany({ where: { serverId, at: { gte: new Date(since) } }, orderBy: { at: 'asc' }, take: 20_000 });
    return { range: r, intervalSeconds: Math.round(this.intervalMs / 1000), points: downsample(rows, since, RANGES[r]) };
  }
}
