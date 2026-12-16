'use client';
import { Area, AreaChart, CartesianGrid, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { formatBytes } from '@/lib/utils';
import { useT } from '@/components/appearance-provider';

export interface MetricPoint { at: string; cpuPercent: number; memUsedBytes: number; memTotalBytes: number }

export function NodeChart({ data, kind }: { data: MetricPoint[]; kind: 'cpu' | 'mem' }) {
  const { t } = useT();
  const rows = data.map((d) => ({ t: new Date(d.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }), v: kind === 'cpu' ? d.cpuPercent : (d.memUsedBytes / d.memTotalBytes) * 100, raw: d }));
  if (rows.length < 2) return <p className="grid h-40 place-items-center text-sm text-muted">{t('node-chart.collectingSamplesOneEvery')}</p>;
  return (
    <div className="h-40" role="img" aria-label={kind === 'cpu' ? t('node-chart.cpuUsageOverTime') : t('node-chart.memoryUsageOverTime')}>
      <ResponsiveContainer>
        <AreaChart data={rows} margin={{ top: 4, right: 4, left: -20, bottom: 0 }}>
          <defs><linearGradient id={`g-${kind}`} x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stopColor="#3b82f6" stopOpacity={0.35} /><stop offset="100%" stopColor="#3b82f6" stopOpacity={0} /></linearGradient></defs>
          <CartesianGrid stroke="var(--color-border)" vertical={false} />
          <XAxis dataKey="t" stroke="var(--color-muted)" fontSize={11} tickLine={false} axisLine={false} minTickGap={32} />
          <YAxis stroke="var(--color-muted)" fontSize={11} tickLine={false} axisLine={false} domain={[0, 100]} unit="%" />
          <Tooltip contentStyle={{ background: 'var(--color-surface-2)', border: '1px solid var(--color-border)', borderRadius: 8, fontSize: 12, color: 'var(--color-fg)' }}
            formatter={(v, _n, p) => { const n = Number(v ?? 0); return [kind === 'cpu' ? `${n.toFixed(1)}%` : `${n.toFixed(1)}% (${formatBytes((p.payload as { raw: MetricPoint }).raw.memUsedBytes)})`, kind === 'cpu' ? 'CPU' : t('node-chart.memory')]; }} />
          <Area type="monotone" dataKey="v" stroke="#3b82f6" strokeWidth={2} fill={`url(#g-${kind})`} isAnimationActive={false} />
        </AreaChart>
      </ResponsiveContainer>
    </div>
  );
}
