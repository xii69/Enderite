'use client';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Paginated, ServerDto } from '@enderite/shared';
import { api } from '@/lib/api';
import { eventLabel, type Note, type NoteList } from '@/lib/notifications';
import { pushSupport, urlBase64ToUint8Array } from '@/lib/push';
import { Button } from '@/components/ui/button';
import { Card, CardTitle } from '@/components/ui/card';
import { ErrorText } from '@/components/ui/input';
import { NoteRow } from '@/components/notification-row';
import { useDialogs } from '@/components/ui/dialogs';
import { SELECT } from '@/components/databases/common';
import { useUrlState } from '@/lib/url-state';
import { useT } from '@/components/appearance-provider';

const PAGE = 30;

export default function NotificationsPage() {
  const { t, tn } = useT();
  const { confirm } = useDialogs();
  const [items, setItems] = useState<Note[]>([]);
  const [meta, setMeta] = useState<{ total: number; unread: number; events: string[] }>({ total: 0, unread: 0, events: [] });
  const [servers, setServers] = useState<Record<string, string>>({});
  const [unread, setUnread] = useUrlState<string>('unread', '');
  const unreadOnly = unread === '1';
  const [server, setServer] = useUrlState<string>('server', '');
  const [event, setEvent] = useUrlState<string>('event', '');
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(true);

  const query = useCallback((offset: number) => {
    const q = new URLSearchParams({ limit: String(PAGE), offset: String(offset) });
    if (unreadOnly) q.set('unread', '1'); if (server) q.set('server', server); if (event) q.set('event', event);
    return `/notifications?${q}`;
  }, [unreadOnly, server, event]);
  const request = useRef(0);
  const reload = useCallback(() => { const mine = ++request.current; return api<NoteList>('GET', query(0)).then((r) => { if (mine !== request.current) return; setItems(r.items); setMeta({ total: r.total, unread: r.unread, events: r.events }); setError(''); setPicked(new Set()); }, (e: Error) => { if (mine === request.current) setError(e.message); }).finally(() => setLoading(false)); }, [query]);
  useEffect(() => { void reload(); }, [reload]);
  useEffect(() => { const f = () => void reload(); window.addEventListener('enderite:notifications', f); return () => window.removeEventListener('enderite:notifications', f); }, [reload]);
  useEffect(() => { api<Paginated<ServerDto>>('GET', '/servers?pageSize=100').then((r) => setServers(Object.fromEntries(r.items.map((s) => [s.id, s.name]))), () => setServers({})); }, []);
  const more = () => api<NoteList>('GET', query(items.length)).then((r) => setItems((cur) => [...cur, ...r.items.filter((n) => !cur.some((c) => c.id === n.id))]), (e: Error) => setError(e.message));

  const changed = () => window.dispatchEvent(new Event('enderite:notifications'));
  const act = (path: string, body: { ids?: string[]; all?: boolean }) => api('POST', path, body).then(() => { changed(); }, (e: Error) => setError(e.message));
  const idsOf = (list: Note[]) => list.flatMap((n) => n.ids);
  const chosen = useMemo(() => items.filter((n) => picked.has(n.id)), [items, picked]);
  const allPicked = items.length > 0 && chosen.length === items.length;

  return (
    <div className="space-y-6">
      <header><h1 className="text-xl font-semibold">{t('notifications-page.notifications')}</h1><p className="mt-1 text-sm text-muted">{t('notifications-page.crashesFailedBackupsOffline')}</p></header>
      <PushCard />
      <Card className="space-y-4">
        <div className="flex flex-wrap items-end gap-3">
          <label className="text-xs text-muted">{t('notifications-page.server')}<select className={`${SELECT} mt-1 block`} value={server} onChange={(e) => setServer(e.target.value)} aria-label={t('notifications-page.filterServer')}><option value="">{t('notifications-page.all')}</option>{Object.entries(servers).map(([id, name]) => <option key={id} value={id}>{name}</option>)}</select></label>
          <label className="text-xs text-muted">{t('notifications-page.type')}<select className={`${SELECT} mt-1 block`} value={event} onChange={(e) => setEvent(e.target.value)} aria-label={t('notifications-page.filterType')}><option value="">{t('notifications-page.all')}</option>{meta.events.map((e) => <option key={e} value={e}>{eventLabel(e)}</option>)}</select></label>
          <label className="flex items-center gap-2 pb-2 text-sm"><input type="checkbox" checked={unreadOnly} onChange={(e) => setUnread(e.target.checked ? '1' : '')} className="h-4 w-4" />{t('notifications-page.unreadOnly')}</label>
          <span className="ml-auto flex flex-wrap items-center gap-2 pb-0.5">
            <span className="text-xs text-muted" data-testid="note-total">{tn('notifications-page.entries', meta.total)} · {t('notifications-page.unread', { n: meta.unread })}</span>
            {meta.unread > 0 && <Button size="sm" variant="secondary" onClick={() => void act('/notifications/read', { all: true })}>{t('notif-ui.markAllRead')}</Button>}
          </span>
        </div>
        {chosen.length > 0 && (
          <div className="flex flex-wrap items-center gap-2 rounded-md bg-surface-2 px-3 py-2 text-sm" data-testid="bulk-bar">
            <span>{t('notifications-page.selected', { chosen: chosen.length })}</span>
            <Button size="sm" variant="secondary" onClick={() => void act('/notifications/read', { ids: idsOf(chosen) })}>{t('notifications-page.markRead')}</Button>
            <Button size="sm" variant="danger" onClick={async () => { if (await confirm({ title: t('notifications-page.deleteNotifications'), body: tn('notifications-page.deleteSelected', chosen.length), confirm: t('common.delete'), danger: true })) void act('/notifications/delete', { ids: idsOf(chosen) }); }}>{t('common.delete')}</Button>
          </div>
        )}
        {error && <ErrorText>{error}</ErrorText>}
        {loading ? <p className="text-sm text-muted">{t('common.loading')}</p> : items.length === 0 ? <p className="py-6 text-center text-sm text-muted">{t('notifications-page.nothingHere')}</p> : (
          <>
            <label className="flex items-center gap-2 px-2 text-xs text-muted"><input type="checkbox" className="h-4 w-4" checked={allPicked} onChange={(e) => setPicked(e.target.checked ? new Set(items.map((n) => n.id)) : new Set())} aria-label={t('notifications-page.selectAllShown')} />{t('notifications-page.selectAllShown')}</label>
            <ul className="divide-y divide-border rounded-lg border border-border">
              {items.map((n) => <NoteRow key={n.id} n={n} serverName={n.serverId ? servers[n.serverId] : undefined} selected={picked.has(n.id)}
                onSelect={(x, on) => setPicked((p) => { const s = new Set(p); if (on) s.add(x.id); else s.delete(x.id); return s; })}
                onRead={(x) => void act('/notifications/read', { ids: x.ids })} onDelete={(x) => void act('/notifications/delete', { ids: x.ids })} />)}
            </ul>
            {items.length < meta.total && <div className="text-center"><Button variant="secondary" size="sm" onClick={() => void more()}>{t('notifications-page.showMore')}</Button></div>}
          </>
        )}
      </Card>
    </div>
  );
}

/** Turn push notifications on or off for this browser or phone. */
function PushCard() {
  const { t } = useT();
  const [state, setState] = useState<'checking' | 'unsupported' | 'blocked' | 'off' | 'on'>('checking');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const check = useCallback(async () => {
    const sup = pushSupport({ serviceWorker: 'serviceWorker' in navigator ? navigator.serviceWorker : undefined, PushManager: 'PushManager' in window ? window.PushManager : undefined, Notification: 'Notification' in window ? Notification : undefined });
    if (sup !== 'ok') { setState(sup); return; }
    try {
      const reg = await navigator.serviceWorker.ready;
      const sub = await reg.pushManager.getSubscription();
      if (!sub) { setState('off'); return; }
      const r = await api<{ subscribed: boolean }>('GET', `/notifications/push?endpoint=${encodeURIComponent(sub.endpoint)}`);
      setState(r.subscribed ? 'on' : 'off');
    } catch { setState('off'); }
  }, []);
  useEffect(() => { void check(); }, [check]);

  async function enable() {
    setBusy(true); setError('');
    try {
      const reg = await navigator.serviceWorker.ready;
      const perm = await Notification.requestPermission();
      if (perm !== 'granted') { setState(perm === 'denied' ? 'blocked' : 'off'); return; }
      const { publicKey } = await api<{ publicKey: string }>('GET', '/notifications/push');
      const sub = (await reg.pushManager.getSubscription()) ?? (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlBase64ToUint8Array(publicKey) }));
      const j = sub.toJSON();
      await api('POST', '/notifications/push/subscribe', { endpoint: sub.endpoint, p256dh: j.keys?.p256dh ?? '', auth: j.keys?.auth ?? '' });
      setState('on');
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }
  async function disable() {
    setBusy(true); setError('');
    try {
      const reg = await navigator.serviceWorker.ready;
      const sub = await reg.pushManager.getSubscription();
      if (sub) { await api('POST', '/notifications/push/unsubscribe', { endpoint: sub.endpoint }); await sub.unsubscribe(); }
      setState('off');
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }

  return (
    <Card>
      <CardTitle>{t('notifications-page.pushNotificationsDevice')}</CardTitle>
      <p className="mt-1 text-sm text-muted">{t('notifications-page.getCrashesFailedBackups')}</p>
      <div className="mt-3 flex flex-wrap items-center gap-3" data-testid="push-card" data-state={state}>
        {state === 'checking' && <span className="text-sm text-muted">{t('notifications-page.checking')}</span>}
        {state === 'unsupported' && <span className="text-sm text-muted">{t('notifications-page.browserDoesSupportPush')}</span>}
        {state === 'blocked' && <span className="text-sm text-muted">{t('notifications-page.notificationsBlockedSiteAllow')}</span>}
        {state === 'off' && <Button size="sm" disabled={busy} onClick={() => void enable()}>{t('notifications-page.turnDevice')}</Button>}
        {state === 'on' && <><span className="text-sm text-success">{t('notifications-page.device')}</span><Button size="sm" variant="secondary" disabled={busy} onClick={() => void disable()}>{t('notifications-page.turnOff')}</Button></>}
      </div>
      {error && <ErrorText>{error}</ErrorText>}
    </Card>
  );
}
