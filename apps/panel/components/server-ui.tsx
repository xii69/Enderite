'use client';
import { useRef, useState } from 'react';
import Link from 'next/link';
import { Play, RotateCw, Square, Zap } from 'lucide-react';
import type { ServerDto } from '@enderite/shared';
import { api } from '@/lib/api';
import { swipeAction, swipeLeft } from '@/lib/swipe';
import { allowedPower, softwareTitle, STATE_META, type PowerAction } from '@/lib/servers';
import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { ServerIcon } from '@/components/icons';
import { cn, formatBytes } from '@/lib/utils';
import { useAuth } from '@/components/auth-provider';
import { useDialogs } from '@/components/ui/dialogs';
import { useT } from '@/components/appearance-provider';

const TONE = { ok: 'bg-ok/15 text-ok', warn: 'bg-warn/15 text-warn', bad: 'bg-danger/15 text-danger', idle: 'bg-surface-2 text-muted', busy: 'bg-accent/15 text-accent' } as const;

export function StateBadge({ state }: { state: ServerDto['state'] }) {
  const { t } = useT();
  const m = STATE_META[state];
  return <span className={cn('inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-xs font-medium', TONE[m.tone])}><span aria-hidden className={cn('h-1.5 w-1.5 rounded-full bg-current', m.tone === 'busy' && 'animate-pulse')} />{t(`state.${state}`)}</span>;
}

const ICON = { start: Play, stop: Square, restart: RotateCw, kill: Zap } as const;

/** Only offers actions the API would accept; errors from the API are shown, never hidden. */
export function PowerButtons({ server, onDone, onError, compact, className }: { server: ServerDto; onDone: () => void; onError: (m: string) => void; compact?: boolean; className?: string }) {
  const { confirm: ask } = useDialogs();
  const { t } = useT();
  const [busy, setBusy] = useState<PowerAction | null>(null);
  const ok = allowedPower(server);
  const { canOn } = useAuth();
  const mine = (['start', 'stop', 'restart', 'kill'] as const).filter((a) => canOn(server.id, a === 'kill' ? 'servers.kill' : 'servers.power'));
  async function run(a: PowerAction) {
    if (a === 'kill' && !(await ask({ title: t('power.killTitle'), body: t('power.killBody'), confirm: t('power.kill'), danger: true }))) return;
    setBusy(a); onError('');
    try { await api('POST', `/servers/${server.id}/power`, { action: a }); onDone(); } catch (e) { onError((e as Error).message); } finally { setBusy(null); }
  }
  return (
    <div className={`flex flex-wrap gap-1.5 ${className ?? ''}`} role="group" aria-label={t('power.group', { name: server.name })}>
      {mine.map((a) => {
        const I = ICON[a];
        return (
          <Button key={a} size={compact ? 'icon' : 'sm'} variant={a === 'kill' ? 'danger' : a === 'start' ? 'primary' : 'secondary'} disabled={!ok[a] || busy !== null}
            onClick={() => void run(a)} aria-label={t('power.action', { action: t(`power.${a}`), name: server.name })} title={t(`power.${a}`)}>
            <I size={14} aria-hidden />{!compact && t(`power.${a}`)}
          </Button>
        );
      })}
    </div>
  );
}

export function ServerRow({ s, reload, onError }: { s: ServerDto; reload: () => void; onError: (m: string) => void }) {
  const { canOn } = useAuth();
  const { confirm: ask } = useDialogs();
  const { t } = useT();
  const touch = useRef<{ x: number; y: number } | null>(null);
  const [hint, setHint] = useState('');
  const act = swipeAction(s);
  // touch only: swipe a row to the left to start or stop it (the buttons stay for everyone else)
  async function swiped() {
    if (!act || !canOn(s.id, 'servers.power')) return;
    if (act === 'stop' && !(await ask({ title: t('power.stopTitle', { name: s.name }), body: t('power.stopBody'), confirm: t('power.stop') }))) return;
    setHint(act === 'start' ? t('power.starting') : t('power.stopping'));
    try { await api('POST', `/servers/${s.id}/power`, { action: act }); reload(); } catch (e) { onError((e as Error).message); } finally { setHint(''); }
  }
  return (
    <Card className="flex h-full min-w-0 flex-col justify-between gap-3"
      onTouchStart={(e) => { const t = e.touches[0]; touch.current = t ? { x: t.clientX, y: t.clientY } : null; }}
      onTouchEnd={(e) => { const t = e.changedTouches[0]; const st = touch.current; touch.current = null; if (t && st && swipeLeft(t.clientX - st.x, t.clientY - st.y)) void swiped(); }}>
      <div className="flex min-w-0 flex-1 items-start gap-3">
        <ServerIcon server={s} />
        <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2"><Link href={`/servers/${s.id}`} className="truncate font-medium hover:text-accent">{s.name}</Link><StateBadge state={s.state} /></div>
        <p className="mt-0.5 truncate text-xs text-muted">{softwareTitle(s)} · {s.node.name} · {s.address ?? s.addressNote}</p>
        {s.state === 'INSTALLING' && s.installation && <p className="mt-1 text-xs text-accent">{t('power.installing', { percent: s.installation.progress })}</p>}
        {s.lastError && (s.state === 'ERROR' || s.state === 'CRASHED') && <p className="mt-1 truncate text-xs text-danger">{s.lastError}</p>}
        </div>
      </div>
      <div className="flex items-center justify-between gap-2">
        <p className="text-xs text-muted tabular-nums" role={hint ? 'status' : undefined}>{hint || (s.live ? `${formatBytes(s.live.memoryBytes)} / ${formatBytes(s.live.memoryLimitBytes)}` : '\u00a0')}</p>
        {canOn(s.id, 'servers.power', 'servers.kill') && <PowerButtons server={s} onDone={reload} onError={onError} compact />}
      </div>
    </Card>
  );
}

