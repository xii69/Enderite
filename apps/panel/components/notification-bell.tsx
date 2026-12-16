'use client';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import Link from 'next/link';
import { Bell } from 'lucide-react';
import { api } from '@/lib/api';
import { badge, type Note, type NoteList } from '@/lib/notifications';
import { placePopover, type Placement } from '@/lib/popover';
import { cn } from '@/lib/utils';
import { NoteRow } from './notification-row';
import { useT } from '@/components/appearance-provider';

/** The latest events (crashes, failed backups, offline nodes, …). Read and delete are saved for the administrator, so PC and phone agree. */
export function NotificationBell({ className }: { className?: string }) {
  const { t: tx } = useT();
  const [list, setList] = useState<NoteList | null>(null);
  const [open, setOpen] = useState(false);
  const [error, setError] = useState('');
  const [place, setPlace] = useState<Placement | null>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const pop = useRef<HTMLDivElement>(null);

  const load = useCallback(() => api<NoteList>('GET', '/notifications?limit=15').then((r) => { setList(r); setError(''); }, (e: Error) => setError(e.message)), []);
  useEffect(() => {
    void load();
    const t = setInterval(() => { if (document.visibilityState === 'visible') void load(); }, 30_000);
    const onChange = () => void load(); // the Notifications page changes the same state
    window.addEventListener('enderite:notifications', onChange);
    return () => { clearInterval(t); window.removeEventListener('enderite:notifications', onChange); };
  }, [load]);

  const reposition = useCallback(() => {
    if (!btn.current) return;
    const r = btn.current.getBoundingClientRect();
    setPlace(placePopover(r, { width: document.documentElement.clientWidth, height: window.visualViewport?.height ?? window.innerHeight }));
  }, []);
  useLayoutEffect(() => {
    if (!open) return;
    reposition();
    window.addEventListener('resize', reposition); window.addEventListener('scroll', reposition, true);
    window.visualViewport?.addEventListener('resize', reposition);
    return () => { window.removeEventListener('resize', reposition); window.removeEventListener('scroll', reposition, true); window.visualViewport?.removeEventListener('resize', reposition); };
  }, [open, reposition]);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => { const t = e.target as Node; if (!pop.current?.contains(t) && !btn.current?.contains(t)) setOpen(false); };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { setOpen(false); btn.current?.focus(); } };
    document.addEventListener('pointerdown', onDown); document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('pointerdown', onDown); document.removeEventListener('keydown', onKey); };
  }, [open]);

  const unread = list?.unread ?? 0;
  const act = (path: string, body: { ids?: string[]; all?: boolean }) => api('POST', path, body).then(() => { window.dispatchEvent(new Event('enderite:notifications')); return load(); }, (e: Error) => setError(e.message));
  const read = (n: Note) => act('/notifications/read', { ids: n.ids });
  const del = (n: Note) => act('/notifications/delete', { ids: n.ids });

  return (
    <div className={cn('relative', className)}>
      <button ref={btn} data-testid="bell" type="button" onClick={() => { if (!open) void load(); setOpen(!open); }} aria-expanded={open} aria-haspopup="dialog" aria-label={unread ? tx('notif-ui.notificationsNew', { unread }) : tx('notif-ui.notifications')} className="relative rounded-md p-1.5 text-muted hover:bg-surface-2 hover:text-fg">
        <Bell size={15} aria-hidden />
        {unread > 0 && <span className="absolute -right-0.5 -top-0.5 grid h-4 min-w-4 place-items-center rounded-full bg-danger px-1 text-[10px] font-medium text-white" data-testid="bell-count">{badge(unread)}</span>}
      </button>
      {open && place && createPortal(
        <div ref={pop} role="dialog" aria-label={tx('notif-ui.notifications')} data-testid="bell-panel"
          style={{ position: 'fixed', left: place.left, top: place.top, bottom: place.bottom, width: place.width, maxHeight: place.maxHeight }}
          className="z-50 flex flex-col overflow-hidden rounded-xl border border-border bg-surface text-fg shadow-2xl">
          <div className="flex items-center justify-between gap-2 border-b border-border px-3 py-2">
            <p className="text-xs font-medium text-muted">{tx('notif-ui.recentEvents')}</p>
            {unread > 0 && <button type="button" onClick={() => void act('/notifications/read', { all: true })} className="rounded px-1.5 py-1 text-xs text-accent hover:bg-surface-2">{tx('notif-ui.markAllRead')}</button>}
          </div>
          <ul className="min-h-0 flex-1 divide-y divide-border overflow-y-auto overscroll-contain">
            {error && <li role="alert" className="px-3 py-3 text-xs text-danger">{error}</li>}
            {list && list.items.length === 0 && !error && <li className="px-3 py-6 text-center text-sm text-muted">{tx('notif-ui.nothingHasHappenedNeeds')}</li>}
            {(list?.items ?? []).map((n) => <NoteRow key={n.id} n={n} onRead={read} onDelete={del} onOpen={() => setOpen(false)} />)}
          </ul>
          <div className="flex items-center justify-between gap-2 border-t border-border px-3 py-2 text-[11px] text-muted">
            <span>{tx('notif-ui.kept14Days')}</span>
            <Link href="/notifications" onClick={() => setOpen(false)} className="rounded px-1.5 py-1 text-xs text-accent hover:bg-surface-2">{tx('notif-ui.seeAllPushSettings')}</Link>
          </div>
        </div>, document.body)}
    </div>
  );
}
