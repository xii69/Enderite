'use client';
import { useEffect, useState } from 'react';
import { Card, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { ErrorText } from '@/components/ui/input';
import { api } from '@/lib/api';
import { useAuth } from '@/components/auth-provider';
import type { ServerDto } from '@enderite/shared';
import { useT } from '@/components/appearance-provider';
import { rich } from '@/lib/i18n/rich';

interface Reading { source: 'paper' | 'vanilla' | null; tps: { windows: string[]; values: number[] } | null; mspt: Array<{ avg: number; min: number; max: number }> | null; tick: { targetTps: number; avgMs: number; targetMs: number } | null; lines: string[]; note: string | null }
interface Advice { level: 'unknown' | 'ok' | 'watch' | 'raise'; text: string; suggestedMb: number | null; samples: number; peakMb: number; p95Mb: number; limitMb: number }
interface Profiler { url: string | null; running: boolean; sparkMissing: boolean }

const tpsTone = (v: number) => (v >= 19 ? 'text-ok' : v >= 15 ? 'text-warn' : 'text-danger');

/** Memory-limit advice from stored samples, a TPS/MSPT measurement taken from the server's own console, and spark profiling. */
export function PerformanceCard({ s }: { s: ServerDto }) {
  const { t: tx } = useT();
  const { canOn } = useAuth();
  const running = s.state === 'RUNNING';
  const canConsole = canOn(s.id, 'servers.console.command');
  const [advice, setAdvice] = useState<Advice | null>(null);
  const [reading, setReading] = useState<Reading | null>(null);
  const [prof, setProf] = useState<Profiler | null>(null);
  const [secs, setSecs] = useState('60');
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    let live = true;
    api<Advice>('GET', `/servers/${s.id}/memory-advice`).then((a) => { if (live) setAdvice(a); }).catch(() => undefined);
    return () => { live = false; };
  }, [s.id, s.memoryMb]);
  useEffect(() => {
    if (!running || !canConsole) return;
    let live = true;
    const load = () => api<Profiler>('GET', `/servers/${s.id}/profiler`).then((p) => { if (live) setProf(p); }).catch(() => undefined);
    void load();
    const t = setInterval(() => void load(), 5000);
    return () => { live = false; clearInterval(t); };
  }, [s.id, running, canConsole]);

  async function act<T>(name: string, f: () => Promise<T>, done?: (r: T) => void) {
    setBusy(name); setError('');
    try { const r = await f(); done?.(r); } catch (e) { setError((e as Error).message); } finally { setBusy(''); }
  }
  const secsN = Number(secs);
  const secsOk = Number.isInteger(secsN) && secsN >= 10 && secsN <= 600;

  return (
    <Card data-testid="performance-card"><CardTitle>{tx('performance-card.performance')}</CardTitle>
      <ErrorText>{error}</ErrorText>
      {advice && (
        <div className="mt-2 text-sm" data-testid="memory-advice">
          <p className={advice.level === 'raise' ? 'text-warn' : advice.level === 'watch' ? 'text-warn' : 'text-muted'}>{advice.text}</p>
          {advice.level !== 'unknown' && <p className="mt-1 text-xs text-muted tabular-nums">{tx('performance-card.peakMib95thPercentile', { peakMb: advice.peakMb, p95Mb: advice.p95Mb, limitMb: advice.limitMb, samples: advice.samples })}</p>}
        </div>
      )}
      {canConsole && (
        <div className="mt-4 border-t border-border pt-3">
          <div className="flex flex-wrap items-center gap-3">
            <Button size="sm" disabled={!running || busy === 'measure'} onClick={() => void act('measure', () => api<Reading>('POST', `/servers/${s.id}/performance/measure`), setReading)}>{busy === 'measure' ? tx('performance-card.measuring') : tx('performance-card.measureTpsNow')}</Button>
            {!running && <span className="text-xs text-muted">{tx('performance-card.serverMustRunningAsked')}</span>}
          </div>
          {reading && (
            <div className="mt-3 text-sm" data-testid="perf-reading">
              {reading.tps && <p className="tabular-nums">{tx('performance-card.tps')} {reading.tps.windows.map((w, i) => <span key={w} className="mr-3">{w}: <span className={tpsTone(reading.tps!.values[i] ?? 0)}>{reading.tps!.values[i]}</span></span>)}</p>}
              {reading.mspt && <p className="mt-1 text-xs text-muted tabular-nums">{tx('performance-card.tickTimeAvgMin')} {reading.mspt.map((m) => `${m.avg}/${m.min}/${m.max}`).join(' · ')}</p>}
              {reading.tick && <p className="tabular-nums">{tx('performance-card.averageMsPerTick', { avgMs: reading.tick.avgMs, targetMs: reading.tick.targetMs })}</p>}
              {reading.note && <p className="text-warn" role="alert">{reading.note}</p>}
            </div>
          )}
          <div className="mt-4 border-t border-border pt-3" data-testid="profiler">
            <p className="text-sm font-medium">{tx('performance-card.profilerSpark')}</p>
            <p className="mt-1 text-xs text-muted">{tx('performance-card.needsSparkPluginServer')}</p>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              <input aria-label={tx('performance-card.profilerSeconds')} inputMode="numeric" value={secs} onChange={(e) => setSecs(e.target.value)} className="w-20 rounded-md border border-border bg-surface px-2 py-1 text-sm" />
              <span className="text-xs text-muted">{tx('performance-card.seconds10600')}</span>
              <Button size="sm" disabled={!running || !secsOk || busy === 'start'} onClick={() => void act('start', () => api('POST', `/servers/${s.id}/profiler/start`, { seconds: secsN }))}>{tx('performance-card.startProfiler')}</Button>
              {prof?.running && <Button size="sm" variant="secondary" disabled={busy === 'stop'} onClick={() => void act('stop', () => api('POST', `/servers/${s.id}/profiler/stop`))}>{tx('performance-card.stopUpload')}</Button>}
            </div>
            {prof?.running && <p className="mt-2 text-xs text-muted">{tx('performance-card.profilerRunActive')}</p>}
            {prof?.sparkMissing && !prof.url && <p className="mt-2 text-xs text-warn">{tx('performance-card.consoleReportsUnknownSpark')}</p>}
            {prof?.url && <p className="mt-2 text-sm">{rich(tx('performance-card.latestReport'), { a: (c) => <a href={prof.url ?? undefined} target="_blank" rel="noreferrer noopener" className="text-accent underline" data-testid="spark-url">{c}</a> }, { url: prof.url })}</p>}
          </div>
        </div>
      )}
    </Card>
  );
}
