'use client';
import { useEffect, useState } from 'react';
import { AlertTriangle, Play, RotateCcw, Square, Skull, Wrench, Zap } from 'lucide-react';
import type { TimelineDto, TimelineEventDto } from '@enderite/shared';
import { api } from '@/lib/api';
import { actorLabel, byDay, formatSeconds, runEnd } from '@/lib/timeline';
import { Card, CardTitle } from '@/components/ui/card';
import { cn } from '@/lib/utils';
import { useUrlState } from '@/lib/url-state';
import { useT } from '@/components/appearance-provider';

const ICON: Record<string, React.ReactNode> = {
  start: <Play size={14} aria-hidden />, stop: <Square size={14} aria-hidden />, restart: <RotateCcw size={14} aria-hidden />, kill: <Skull size={14} aria-hidden />,
  crash: <AlertTriangle size={14} aria-hidden />, 'restart-scheduled': <Zap size={14} aria-hidden />, 'gave-up': <AlertTriangle size={14} aria-hidden />,
};
const SELECT = 'rounded-md border border-border bg-bg px-3 text-sm';
const time = (iso: string) => new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

/** What happened to this server and who did it: starts, stops, crashes and updates, with how long each run lasted. */
export function Timeline({ id }: { id: string }) {
  const { t: tx, tn } = useT();
  const [days, setDays] = useUrlState<string>('days', '30', ['1', '7', '30', '90']);
  const [t, setT] = useState<TimelineDto | null>(null);
  const [error, setError] = useState('');
  useEffect(() => {
    let live = true;
    setT(null); setError('');
    api<TimelineDto>('GET', `/servers/${id}/timeline?days=${days}`).then((r) => { if (live) setT(r); }).catch((e) => { if (live) setError((e as Error).message); });
    return () => { live = false; };
  }, [id, days]);
  const e = (x: TimelineEventDto) => (
    <li key={x.id} className="flex items-start gap-3 px-5 py-2 text-sm" data-kind={x.kind}>
      <span className={cn('mt-0.5 shrink-0', x.kind === 'crash' || x.kind === 'gave-up' || !x.success ? 'text-danger' : 'text-muted')}>{ICON[x.kind] ?? <Wrench size={14} aria-hidden />}</span>
      <span className="min-w-0 flex-1">
        <span>{x.title}{!x.success && x.kind !== 'crash' && <span className="ml-2 text-xs text-danger">{tx('common.failed')}</span>}</span>
        <span className="ml-2 text-xs text-muted">{tx('timeline.by', { actorLabel: actorLabel(x.by) })}</span>
        {x.detail && <span className="block break-words text-xs text-muted">{x.detail}</span>}
      </span>
      <time className="shrink-0 text-xs text-muted" dateTime={x.at}>{time(x.at)}</time>
    </li>
  );
  return (
    <Card className="p-0" data-testid="timeline">
      <div className="flex flex-wrap items-center justify-between gap-3 px-5 pt-4">
        <CardTitle>{tx('timeline.timeline')}</CardTitle>
        <label className="flex items-center gap-2 text-xs text-muted">{tx('timeline.showLast')}<select aria-label={tx('timeline.timelinePeriod')} className={cn(SELECT, 'h-8 w-auto')} value={days} onChange={(ev) => setDays(ev.target.value)}>
            {[['1', tx('timeline.24Hours')], ['7', tx('timeline.7Days')], ['30', tx('timeline.30Days')], ['90', tx('timeline.90Days')]].map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select></label>
      </div>
      {error ? <p className="px-5 py-4 text-sm text-danger">{error}</p> : t === null ? <p className="px-5 py-4 text-sm text-muted">{tx('common.loading')}</p> : t.events.length === 0 ? <p className="px-5 py-4 text-sm text-muted">{tx('timeline.nothingHappenedPeriod')}</p> : (
        <>
          <p className="px-5 pt-2 text-sm text-muted" data-testid="timeline-summary">
            {tx('timeline.summary', { starts: tn('timeline.starts', t.summary.starts), crashes: tn('timeline.crashes', t.summary.crashes), longest: t.summary.longestRunSeconds !== null ? tx('timeline.longest', { duration: formatSeconds(t.summary.longestRunSeconds) }) : '' })}
          </p>
          {t.runs.length > 0 && (
            <div className="px-5 pt-3">
              <h3 className="text-xs font-medium uppercase tracking-wide text-muted">{tx('timeline.runs')}</h3>
              <ul className="mt-1 divide-y divide-border rounded-md border border-border text-sm" data-testid="timeline-runs">
                {t.runs.slice(0, 10).map((r) => (
                  <li key={r.startedAt} className="flex flex-wrap items-center justify-between gap-x-3 px-3 py-1.5">
                    <span>{new Date(r.startedAt).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })} <span className="text-xs text-muted">{tx('timeline.started', { actorLabel: actorLabel(r.startedBy) })}</span></span>
                    <span className={cn('text-xs', r.end === 'crashed' ? 'text-danger' : 'text-muted')}>{r.seconds !== null ? `${formatSeconds(r.seconds)} · ` : ''}{runEnd(r)}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
          <div className="pb-2 pt-3">
            {byDay(t.events).map((g) => (
              <section key={g.day}>
                <h3 className="px-5 pt-2 text-xs font-medium uppercase tracking-wide text-muted">{g.day}</h3>
                <ul>{g.items.map(e)}</ul>
              </section>
            ))}
            {t.summary.events >= 500 && <p className="px-5 pt-2 text-xs text-muted">{tx('timeline.showingNewest500Events')}</p>}
          </div>
        </>
      )}
    </Card>
  );
}
