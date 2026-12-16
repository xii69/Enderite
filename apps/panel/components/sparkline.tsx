import { useT } from '@/components/appearance-provider';

/** A tiny line of the last values. Draws nothing for fewer than two values: a single point says nothing about a trend. */
export function Sparkline({ values, label, max = 100, className }: { values: readonly number[]; label: string; max?: number; className?: string }) {
  const { t } = useT();
  if (values.length < 2) return null;
  const w = 56, h = 16, top = Math.max(max, ...values, 1);
  const pts = values.map((v, i) => `${((i / (values.length - 1)) * w).toFixed(1)},${(h - 1 - (Math.max(0, v) / top) * (h - 2)).toFixed(1)}`).join(' ');
  const last = values[values.length - 1]!;
  return (
    <svg role="img" aria-label={t('node-chart.nowLowestHighestOver', { label, round: Math.round(last), round2: Math.round(Math.min(...values)), round3: Math.round(Math.max(...values)) })} viewBox={`0 0 ${w} ${h}`} width={w} height={h} className={className ?? 'text-accent'} data-testid="sparkline">
      <title>{t('node-chart.overLast30Minutes', { label })}</title>
      <polyline points={pts} fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" strokeLinecap="round" />
    </svg>
  );
}
