'use client';
import { useEffect, useState } from 'react';
import type { DiagnosticHint, ServerDto } from '@enderite/shared';
import { Card, CardTitle } from '@/components/ui/card';
import { api } from '@/lib/api';
import { javaSummary } from '@/lib/java';
import { useT } from '@/components/appearance-provider';

type Tone = 'ok' | 'bad' | 'idle';
const TONE: Record<Tone, string> = { ok: 'text-ok', bad: 'text-warn', idle: 'text-muted' };

/** What the container can do (native libraries, fonts), what the server's log shows, and the exact command it starts with. */
export function HealthCard({ s }: { s: ServerDto }) {
  const { t } = useT();
  const [hints, setHints] = useState<DiagnosticHint[] | null>(null);
  const [hintError, setHintError] = useState('');
  useEffect(() => {
    let live = true;
    api<{ hints: DiagnosticHint[] }>('GET', `/servers/${s.id}/diagnostics`).then((r) => { if (live) { setHints(r.hints); setHintError(''); } }).catch((e) => { if (live) setHintError((e as Error).message); });
    return () => { live = false; };
  }, [s.id, s.state]);

  const rows: Array<{ k: string; v: string; tone: Tone }> = [
    { k: t('health-card.java'), v: javaSummary(s), tone: 'idle' },
    { k: t('health-card.daemonProtocol'), v: s.daemonProtocol == null ? 'unknown' : String(s.daemonProtocol), tone: s.daemonProtocol == null ? 'idle' : 'ok' },
    { k: t('health-card.nativeLibraries'), v: s.nativeLibsOk ? t('health-card.loadTmpExecutable') : t('health-card.blockedUpdateDaemonProtocol'), tone: s.nativeLibsOk ? 'ok' : 'bad' },
    { k: '/tmp', v: t('health-card.mibMemoryBacked', { tmpMb: s.memoryPlan.tmpMb }), tone: 'idle' },
    s.fonts.supported
      ? s.fonts.ok === true ? { k: t('health-card.fonts'), v: t('health-card.fontconfigBaseFontImage'), tone: 'ok' }
        : s.fonts.ok === false ? { k: t('health-card.fonts'), v: t('health-card.couldAddedImageServer'), tone: 'bad' }
          : { k: t('health-card.fonts'), v: t('health-card.checkedWhenServerNext'), tone: 'idle' }
      : { k: t('health-card.fonts'), v: t('health-card.availableUpdateDaemonProtocol'), tone: 'bad' },
  ];
  return (
    <Card className="space-y-3" data-testid="health-card">
      <CardTitle>{t('health-card.health')}</CardTitle>
      <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
        {rows.map((r) => <div key={r.k}><dt className="text-xs text-muted">{r.k}</dt><dd className={TONE[r.tone]} data-testid={`health-${r.k.toLowerCase().replace(/[^a-z]+/g, '-')}`}>{r.v}</dd></div>)}
      </dl>
      {s.fonts.supported && s.fonts.ok === false && s.fonts.note && (
        <details className="text-xs text-muted" data-testid="fonts-details">
          <summary className="cursor-pointer">{t('health-card.whyFontsMissingWhat')}</summary>
          <p className="mt-1.5">{t('health-card.onlyPluginsDrawImages')}</p>
          <p className="mt-1.5 max-h-40 overflow-auto break-words rounded bg-bg/60 px-2 py-1.5 font-mono">{s.fonts.note.length > 600 ? `${s.fonts.note.slice(0, 600)}…` : s.fonts.note}</p>
        </details>
      )}
      {hintError && <p className="text-xs text-muted">{t('health-card.logCouldChecked', { hintError })}</p>}
      {hints && hints.length === 0 && !hintError && <p className="text-xs text-muted">{t('health-card.nothingLast500Log')}</p>}
      {hints && hints.length > 0 && (
        <ul className="space-y-2" aria-label={t('health-card.problemsFoundLog')}>
          {hints.map((h) => (
            <li key={h.id} className={`rounded-md border px-3 py-2 text-xs ${h.severity === 'error' ? 'border-danger/40 bg-danger/10' : 'border-warn/40 bg-warn/10'}`} data-testid={`hint-${h.id}`}>
              <p className="font-medium">{h.title}</p>
              <p className="mt-0.5">{h.text}</p>
              <p className="mt-1 truncate font-mono text-muted" title={h.evidence}>{h.evidence}</p>
            </li>
          ))}
        </ul>
      )}
      {s.startSettingsHidden ? <p className="text-xs text-muted" data-testid="start-hidden">{t('health-card.startSettingsHidden')}</p> : (
        <details className="text-xs">
          <summary className="cursor-pointer text-muted">{t('health-card.exactLaunchCommand')}</summary>
          <pre className="mt-2 overflow-auto whitespace-pre-wrap break-all rounded-md border border-border bg-bg p-2 font-mono" data-testid="launch-command">{s.launchCommand.join(' ')}</pre>
          <p className="mt-2 text-muted">{t('health-card.environment')}</p>
          <pre className="mt-1 overflow-auto rounded-md border border-border bg-bg p-2 font-mono">{Object.entries(s.launchEnv).map(([k, v]) => `${k}=${v}`).join('\n')}</pre>
          <p className="mt-2 text-muted">{t('health-card.readOnlyWhatNext')}</p>
        </details>
      )}
    </Card>
  );
}
