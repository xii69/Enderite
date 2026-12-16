'use client';
import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { AlertTriangle, CheckCircle2, RefreshCw, XCircle } from 'lucide-react';
import type { HealthLevel, PanelHealthDto } from '@enderite/shared';
import { api } from '@/lib/api';
import { Button } from '@/components/ui/button';
import { Card, CardTitle } from '@/components/ui/card';
import { ErrorText } from '@/components/ui/input';
import { cn, timeAgo } from '@/lib/utils';
import { tr, type MessageKey } from '@/lib/i18n';
import { useT } from '@/components/appearance-provider';

const icon = (level: HealthLevel): React.ReactNode =>
  level === 'ok' ? <CheckCircle2 size={16} className="text-ok" aria-label={tr('health-page.fine')} />
    : level === 'warn' ? <AlertTriangle size={16} className="text-warn" aria-label={tr('health-page.needsLook')} />
      : <XCircle size={16} className="text-danger" aria-label={tr('health-page.needsAttention')} />;
const HEADLINE: Record<HealthLevel, MessageKey> = { ok: 'health-page.everythingLooksFine', warn: 'health-page.someThingsWorthLook', bad: 'health-page.somethingNeedsAttention' };

/** One page that answers "is my installation healthy?": offline or old nodes, full disks, failing backups, certificates about to expire. */
export default function HealthPage() {
  const { t } = useT();
  const [r, setR] = useState<PanelHealthDto | null>(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const load = useCallback(() => { setBusy(true); setErr(''); api<PanelHealthDto>('GET', '/health/panel').then(setR).catch((e) => setErr((e as Error).message)).finally(() => setBusy(false)); }, []);
  useEffect(() => { load(); }, [load]);
  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div><h1 className="text-xl font-semibold">{t('health-page.health')}</h1><p className="text-sm text-muted">{t('health-page.nodesDisksBackupsCertificates')}</p></div>
        <Button variant="secondary" size="sm" onClick={load} disabled={busy}><RefreshCw size={14} className={cn('mr-1', busy && 'animate-spin')} aria-hidden />{t('health-page.checkAgain')}</Button>
      </header>
      <ErrorText>{err}</ErrorText>
      {!r && !err && <p className="text-sm text-muted">{t('health-page.checking')}</p>}
      {r && (
        <>
          <p className="flex items-center gap-2 text-sm" role="status" data-testid="health-headline" data-level={r.level}>{icon(r.level)}<span className="font-medium">{t(HEADLINE[r.level])}</span><span className="text-muted">{t('health-page.checked', { timeAgo: timeAgo(r.generatedAt) })}</span></p>
          <div className="grid items-start gap-4 lg:grid-cols-2">
            {r.sections.map((s) => (
              <Card key={s.id} data-testid={`health-${s.id}`} data-level={s.level}>
                <CardTitle className="flex items-center gap-2">{icon(s.level)}{s.title}</CardTitle>
                <ul className="mt-2 divide-y divide-border">
                  {s.findings.map((f, i) => (
                    <li key={i} className="flex items-start gap-2 py-2 text-sm">
                      <span className="mt-0.5 shrink-0">{icon(f.level)}</span>
                      <span className="min-w-0">
                        <span className="block">{f.href ? <Link href={f.href} className="underline-offset-2 hover:underline">{f.title}</Link> : f.title}</span>
                        {f.detail && <span className="block break-words text-xs text-muted">{f.detail}</span>}
                      </span>
                    </li>
                  ))}
                </ul>
              </Card>
            ))}
          </div>
        </>
      )}
    </div>
  );
}
