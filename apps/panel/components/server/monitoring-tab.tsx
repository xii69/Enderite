'use client';
import { useEffect, useState } from 'react';
import { Area, AreaChart, CartesianGrid, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import type { ServerDto } from '@enderite/shared';
import { api } from '@/lib/api';
import { Card, CardTitle } from '@/components/ui/card';
import { ErrorText } from '@/components/ui/input';
import { formatBytes } from '@/lib/utils';
import { PerformanceCard } from './performance-card';
import { DiskCard } from './disk-card';
import { useAuth } from '@/components/auth-provider';
import { useUrlState } from '@/lib/url-state';
import { useT } from '@/components/appearance-provider';

interface Point { t: string; cpuPercent: number; memoryBytes: number; memoryLimitBytes: number; netRxBps: number; netTxBps: number; diskUsedBytes: number }
interface Metrics { range: string; intervalSeconds: number; points: Point[] }
const RANGES = ['1h', '6h', '24h', '7d'] as const;

function Chart({ title, rows, series, format, domain, lines }: { title: string; rows: Record<string, number | string>[]; series: { key: string; name: string; color: string }[]; format: (n: number) => string; domain?: [number, number | 'auto']; lines?: { y: number; label: string; color: string }[] }) {
  const { t } = useT();
  return (
    <Card className="p-4"><CardTitle>{title}</CardTitle>
      <div className="mt-3 h-44" role="img" aria-label={t('monitoring-tab.overTime', { title })}>
        <ResponsiveContainer>
          <AreaChart data={rows} margin={{ top: 4, right: 4, left: 0, bottom: 0 }}>
            <CartesianGrid stroke="var(--color-border)" vertical={false} />
            <XAxis dataKey="label" stroke="var(--color-muted)" fontSize={11} tickLine={false} axisLine={false} minTickGap={40} />
            <YAxis stroke="var(--color-muted)" fontSize={11} tickLine={false} axisLine={false} width={56} tickFormatter={format} domain={domain ?? [0, 'auto']} />
            <Tooltip contentStyle={{ background: 'var(--color-surface-2)', border: '1px solid var(--color-border)', borderRadius: 8, fontSize: 12, color: 'var(--color-fg)' }} formatter={(v, n) => [format(Number(v ?? 0)), String(n ?? '')]} />
            {(lines ?? []).map((l) => <ReferenceLine key={l.label} y={l.y} stroke={l.color} strokeDasharray="4 3" label={{ value: l.label, fill: l.color, fontSize: 10, position: 'insideTopRight' }} />)}
            {series.map((s) => <Area key={s.key} type="monotone" dataKey={s.key} name={s.name} stroke={s.color} fill={s.color} fillOpacity={0.12} strokeWidth={2} isAnimationActive={false} />)}
          </AreaChart>
        </ResponsiveContainer>
      </div>
    </Card>
  );
}

export function MonitoringTab({ server }: { server: ServerDto }) {
  const { t: tx } = useT();
  const { canOn } = useAuth();
  const [range, setRange] = useUrlState<(typeof RANGES)[number]>('range', '1h', RANGES);
  const [data, setData] = useState<Metrics | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let live = true;
    const load = () => api<Metrics>('GET', `/servers/${server.id}/metrics?range=${range}`).then((m) => { if (live) { setData(m); setError(''); } }).catch((e) => { if (live) setError((e as Error).message); });
    void load();
    const t = setInterval(() => void load(), 15_000);
    return () => { live = false; clearInterval(t); };
  }, [server.id, range]);

  const fmt = (iso: string) => { const d = new Date(iso); return range === '7d' || range === '24h' ? d.toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' }) : d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }); };
  const rows = (data?.points ?? []).map((p) => ({ ...p, label: fmt(p.t), memoryPct: p.memoryLimitBytes ? (p.memoryBytes / p.memoryLimitBytes) * 100 : 0 }));

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <p className="text-xs text-muted">{tx('monitoring-tab.sampledFromContainerEvery', { value: data?.intervalSeconds ?? 30 })}</p>
        <div role="group" aria-label={tx('monitoring-tab.timeRange')} className="flex gap-1">
          {RANGES.map((r) => <button key={r} onClick={() => setRange(r)} aria-pressed={range === r} className={`rounded-md px-2.5 py-1 text-xs ${range === r ? 'bg-surface-2 text-fg' : 'text-muted hover:text-fg'}`}>{r}</button>)}
        </div>
      </div>
      <ErrorText>{error}</ErrorText>
      <PerformanceCard s={server} />
      {canOn(server.id, 'servers.files') && <DiskCard server={server} />}
      {data && rows.length === 0 ? (
        <Card className="text-center text-sm text-muted">{tx('monitoring-tab.noSamplesRangeYet')}</Card>
      ) : !data ? <p className="text-sm text-muted">{tx('common.loading')}</p> : (
        <div className="grid gap-4 lg:grid-cols-2">
          <Chart title={tx('monitoring-tab.cpuOneCore')} rows={rows} series={[{ key: 'cpuPercent', name: 'CPU', color: '#3b82f6' }]} format={(n) => `${Math.round(n)}%`} />
          <Chart title={tx('monitoring-tab.memoryLimitMib', { memoryMb: server.memoryMb })} rows={rows} series={[{ key: 'memoryBytes', name: tx('monitoring-tab.used'), color: '#22c55e' }]} format={formatBytes} domain={[0, server.memoryMb * 1024 * 1024]} lines={[{ y: server.memoryPlan.heapMb * 1048576, label: tx('monitoring-tab.heapMib', { heapMb: server.memoryPlan.heapMb }), color: '#8b8b96' }, ...(server.live?.peakMemoryBytes ? [{ y: server.live.peakMemoryBytes, label: tx('monitoring-tab.peakRun'), color: '#f59e0b' }] : [])]} />
          <Chart title={tx('monitoring-tab.networkPerSecond')} rows={rows} series={[{ key: 'netRxBps', name: tx('monitoring-tab.in'), color: '#a78bfa' }, { key: 'netTxBps', name: tx('monitoring-tab.out'), color: '#f59e0b' }]} format={(n) => `${formatBytes(n)}/s`} />
          <Chart title={tx('monitoring-tab.diskUsedServerData')} rows={rows} series={[{ key: 'diskUsedBytes', name: tx('monitoring-tab.disk'), color: '#f472b6' }]} format={formatBytes} />
        </div>
      )}
    </div>
  );
}
