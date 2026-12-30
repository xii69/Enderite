'use client';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { Plus } from 'lucide-react';
import type { Paginated, ServerDto, ServerGroupBy, ServerPreferences, ServerTrend, ServerView } from '@enderite/shared';
import { SERVER_GROUPS } from '@enderite/shared';
import { DEFAULT_VIEW, groupServers, matchingView, pinFirst } from '@/lib/server-view';
import { api } from '@/lib/api';
import { isTransient, moveItem, SORT_LABEL, sortServers, tagCounts, type ServerSortKey } from '@/lib/servers';
import { bulkPlan, type BulkAction } from '@/lib/bulk';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { ErrorText, Input } from '@/components/ui/input';
import { useAuth } from '@/components/auth-provider';
import { GroupSection, ServerGrid } from '@/components/server/server-grid';
import { BulkSendDialog } from '@/components/server/bulk-send-dialog';
import { useDialogs } from '@/components/ui/dialogs';
import { useUrlParams, useUrlState } from '@/lib/url-state';
import { useT } from '@/components/appearance-provider';

export default function ServersPage() {
  const { confirm: ask, prompt: askPrompt } = useDialogs();
  const { t, tn } = useT();
  const askText = askPrompt;
  const [items, setItems] = useState<ServerDto[] | null>(null);
  // the filters live in the address, so coming back from a server shows the same list
  const url = useUrlParams();
  const [urlQ, setUrlQ] = useUrlState<string>('q', '');
  const [q, setQ] = useState('');
  useEffect(() => { setQ(urlQ); }, [urlQ]);
  // written once typing pauses, and never as a step of its own: browsers limit how often a page may change its address
  useEffect(() => {
    if (q === urlQ) return;
    const timer = setTimeout(() => setUrlQ(q, 'replace'), 400);
    return () => clearTimeout(timer);
  }, [q, urlQ, setUrlQ]);
  const [state, setState] = useUrlState<string>('state', '');
  const [error, setError] = useState('');
  const [sort, setSort] = useUrlState<ServerSortKey>('sort', 'manual', Object.keys(SORT_LABEL) as ServerSortKey[]);
  const [tag, setTag] = useUrlState<string>('tag', '');
  const [known, setKnown] = useState<Array<{ tag: string; count: number }>>([]);
  const [sel, setSel] = useState<Set<string>>(new Set());
  const [bulk, setBulk] = useState('');
  const [report, setReport] = useState('');
  const [groupBy, setGroupBy] = useUrlState<ServerGroupBy>('group', 'none', SERVER_GROUPS);
  const [pinned, setPinned] = useUrlState<string>('pinned', '');
  const favOnly = pinned === '1';
  const [prefs, setPrefs] = useState<ServerPreferences>({ favorites: [], views: [], quickCommands: [] });
  const [players, setPlayers] = useState<Record<string, { online: number; max: number }>>({});
  const [trends, setTrends] = useState<Record<string, ServerTrend>>({});
  const [sendMode, setSendMode] = useState<'command' | 'upload' | null>(null);
  const saving = useRef(false); // while an order is being saved, polling must not put the old order back
  const { can } = useAuth();
  const canSelect = can('servers.power') || can('servers.console.command') || can('servers.files.edit');

  const request = useRef(0); // a slow answer for an earlier filter must not replace a newer one
  const load = useCallback(() => {
    const qs = new URLSearchParams({ pageSize: '100', ...(q ? { q } : {}), ...(state ? { state } : {}), ...(tag ? { tag } : {}) });
    const mine = ++request.current;
    return api<Paginated<ServerDto>>('GET', `/servers?${qs}`).then((r) => { if (!saving.current && mine === request.current) { setItems(r.items); setError(''); if (!q && !state && !tag) setKnown(tagCounts(r.items)); } }).catch((e) => setError((e as Error).message));
  }, [q, state, tag]);

  useEffect(() => { void load(); }, [load]);
  const loadPrefs = useCallback(() => api<ServerPreferences>('GET', '/servers/preferences').then(setPrefs, () => undefined), []);
  useEffect(() => { void loadPrefs(); }, [loadPrefs]);
  useEffect(() => {
    const t = () => api<Record<string, ServerTrend>>('GET', '/servers/trends').then(setTrends, () => undefined);
    void t(); const i = setInterval(() => void t(), 30_000); return () => clearInterval(i);
  }, []);
  useEffect(() => {
    const t = () => api<Record<string, { online: number; max: number }>>('GET', '/servers/players-online').then(setPlayers, () => undefined);
    void t(); const i = setInterval(() => void t(), 20_000); return () => clearInterval(i);
  }, []);
  const favorites = useMemo(() => new Set(prefs.favorites), [prefs.favorites]);
  async function pin(id: string, on: boolean) {
    const prev = prefs; setPrefs({ ...prefs, favorites: on ? [...prefs.favorites, id] : prefs.favorites.filter((x) => x !== id) });
    try { await api(on ? 'PUT' : 'DELETE', `/servers/favorites/${id}`); } catch (e) { setPrefs(prev); setError((e as Error).message); }
  }
  const current = { q, state, tag, sort, groupBy, favoritesOnly: favOnly };
  const active = matchingView(prefs.views, current);
  function open(v: ServerView | undefined) {
    const c = { ...DEFAULT_VIEW, ...(v?.config ?? {}) };
    setQ(c.q);
    url.only({ q: c.q, state: c.state, tag: c.tag, sort: c.sort === 'manual' ? null : c.sort, group: c.groupBy === 'none' ? null : c.groupBy, pinned: c.favoritesOnly ? '1' : null });
  }
  async function saveViews(views: ServerView[]) {
    try { const r = await api<{ views: ServerView[] }>('PUT', '/servers/views', { views }); setPrefs((p) => ({ ...p, views: r.views })); setError(''); return r.views; }
    catch (e) { setError((e as Error).message); return null; }
  }
  async function saveCurrent() {
    const name = await askText({ title: t('servers.saveView'), label: t('servers.saveViewName'), confirm: t('common.save') });
    if (!name) return;
    const same = prefs.views.find((v) => v.name.toLowerCase() === name.trim().toLowerCase());
    const next = same ? prefs.views.map((v) => (v.id === same.id ? { ...v, config: current } : v)) : [...prefs.views, { id: '', name: name.trim(), config: current }];
    await saveViews(next);
  }
  useEffect(() => {
    const t = setInterval(() => void load(), items?.some((s) => isTransient(s.state)) ? 1000 : 6000);
    return () => clearInterval(t);
  }, [load, items]);

  const shown = useMemo(() => {
    if (!items) return null;
    const sorted = pinFirst(sortServers(items, sort), favorites);
    return favOnly ? sorted.filter((s) => favorites.has(s.id)) : sorted;
  }, [items, sort, favorites, favOnly]);
  // dragging only makes sense in the full list in the saved order: a filtered or re-sorted view would hide where the row goes
  const canReorder = sort === 'manual' && !q && !state && !tag && groupBy === 'none' && !favOnly;

  async function reorder(from: number, to: number) {
    if (!items || !shown) return;
    // the order on screen (pinned servers first) is what gets saved
    const prev = items, next = moveItem(shown, from, to);
    setItems(next); saving.current = true; setError('');
    try { await api('PUT', '/servers/order', { ids: next.map((s) => s.id) }); }
    catch (e) { setItems(prev); setError(t('servers.saveOrderFailed', { error: (e as Error).message })); }
    finally { saving.current = false; }
  }

  const toggle = (id: string) => setSel((cur) => { const n = new Set(cur); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const picked = (items ?? []).filter((s) => sel.has(s.id));
  async function runBulk(action: BulkAction) {
    const plan = bulkPlan(action, picked);
    if (plan.run.length === 0) { setReport(t(`bulk.nothingTo_${action}`, { skipped: plan.skipped.map((x) => `${x.name} (${x.reason})`).join(', ') })); return; }
    if (action !== 'start' && !(await ask({ title: tn(action === 'stop' ? 'servers.bulkStopTitle' : 'servers.bulkRestartTitle', plan.run.length), body: t('servers.bulkBody'), confirm: action === 'stop' ? t('power.stop') : t('power.restart'), danger: true }))) return;
    setBulk(action); setReport(''); setError('');
    const failed: string[] = [];
    for (const id of plan.run) {
      try { await api('POST', `/servers/${id}/power`, { action }); } catch (e) { failed.push(`${items?.find((s) => s.id === id)?.name ?? id}: ${(e as Error).message}`); }
    }
    const okCount = plan.run.length - failed.length;
    setReport([tn(action === 'start' ? 'bulk.started' : action === 'stop' ? 'bulk.stopped' : 'bulk.restarted', okCount), plan.skipped.length ? t('bulk.leftAlone', { skipped: plan.skipped.map((x) => `${x.name} (${x.reason})`).join(', ') }) : '', failed.length ? t('bulk.failed', { failed: failed.join('; ') }) : ''].filter(Boolean).join(' '));
    setBulk(''); void load();
  }

  const running = items?.filter((s) => s.state === 'RUNNING').length ?? 0;

  return (
    <div className="space-y-6">
      <header className="flex items-center justify-between gap-3">
        <div><h1 className="text-xl font-semibold">{t('servers.title')}</h1><p className="text-sm text-muted">{t('servers.subtitle')}{items && items.length > 0 ? ` · ${t('servers.subtitleCount', { total: items.length, running })}` : ''}.</p></div>
        {can('servers.create') && <Button asChild><Link href="/servers/new"><Plus size={15} aria-hidden />{t('servers.new')}</Link></Button>}
      </header>
      <div className="flex flex-wrap gap-2">
        <Input aria-label={t('servers.searchLabel')} placeholder={t('servers.search')} className="w-full sm:max-w-xs" value={q} onChange={(e) => setQ(e.target.value)} />
        <select aria-label={t('servers.filterState')} className="h-9 rounded-md border border-border bg-bg px-3 text-sm" value={state} onChange={(e) => setState(e.target.value)}>
          <option value="">{t('servers.allStates')}</option>
          {['RUNNING', 'OFFLINE', 'STARTING', 'STOPPING', 'CRASHED', 'INSTALLING', 'ERROR'].map((s) => <option key={s} value={s}>{t(`state.${s}` as 'state.RUNNING')}</option>)}
        </select>
        {known.length > 0 && (
          <select aria-label={t('servers.filterTag')} className="h-9 rounded-md border border-border bg-bg px-3 text-sm" value={tag} onChange={(e) => setTag(e.target.value)}>
            <option value="">{t('servers.allTags')}</option>
            {known.map((k) => <option key={k.tag} value={k.tag}>{k.tag} ({k.count})</option>)}
          </select>
        )}
        <select aria-label={t('servers.sortLabel')} className="h-9 rounded-md border border-border bg-bg px-3 text-sm" value={sort} onChange={(e) => setSort(e.target.value as ServerSortKey)}>
          {(Object.keys(SORT_LABEL) as ServerSortKey[]).map((k) => <option key={k} value={k}>{t('servers.sort', { by: t(`servers.sort.${k}` as 'servers.sort.name') })}</option>)}
        </select>
      </div>
      <div className="-mt-2 flex flex-wrap items-center gap-2 text-sm" data-testid="view-bar">
        <select aria-label={t('servers.groupLabel')} className="h-9 rounded-md border border-border bg-bg px-3 text-sm" value={groupBy} onChange={(e) => setGroupBy(e.target.value as ServerGroupBy)}>
          {SERVER_GROUPS.map((g) => <option key={g} value={g}>{t(`servers.group.${g}` as 'servers.group.none')}</option>)}
        </select>
        <label className="inline-flex h-9 items-center gap-2 rounded-md border border-border px-3"><input type="checkbox" checked={favOnly} onChange={(e) => setPinned(e.target.checked ? '1' : '')} className="h-4 w-4" />{t('servers.pinnedOnly')}</label>
        <select aria-label={t('servers.savedViews')} className="h-9 rounded-md border border-border bg-bg px-3 text-sm" value={active?.id ?? ''} onChange={(e) => open(prefs.views.find((v) => v.id === e.target.value))}>
          <option value="">{prefs.views.length ? t('servers.viewsPlaceholder') : t('servers.noViews')}</option>
          {prefs.views.map((v) => <option key={v.id} value={v.id}>{v.name}</option>)}
        </select>
        <Button size="sm" variant="secondary" onClick={() => void saveCurrent()}>{t('servers.saveView')}</Button>
        {active && <Button size="sm" variant="ghost" onClick={() => void (async () => { if (await ask({ title: t('servers.deleteViewTitle', { name: active.name }), body: t('servers.deleteViewBody'), confirm: t('common.delete'), danger: true })) await saveViews(prefs.views.filter((v) => v.id !== active.id)); })()}>{t('servers.deleteView', { name: active.name })}</Button>}
      </div>
      {shown && shown.length > 1 && (
        <p className="-mt-3 text-xs text-muted" data-testid="reorder-hint">{canReorder ? t('servers.reorderOn') : t('servers.reorderOff')}</p>
      )}
      {sel.size > 0 && canSelect && (
        <div role="toolbar" aria-label={t('servers.bulkBar')} className="flex flex-wrap items-center gap-2 rounded-lg border border-accent/40 bg-accent/10 px-3 py-2 text-sm" data-testid="bulk-bar">
          <span className="tabular-nums">{t('servers.selected', { n: sel.size })}</span>
          {can('servers.power') && (['start', 'stop', 'restart'] as BulkAction[]).map((a) => <Button key={a} size="sm" variant="secondary" disabled={bulk !== ''} onClick={() => void runBulk(a)}>{t(`power.${a}`)}</Button>)}
          {can('servers.console.command') && <Button size="sm" variant="secondary" onClick={() => setSendMode('command')}>{t('servers.sendCommand')}</Button>}
          {can('servers.files.edit') && <Button size="sm" variant="secondary" onClick={() => setSendMode('upload')}>{t('servers.uploadFile')}</Button>}
          <Button size="sm" variant="ghost" onClick={() => setSel(new Set())}>{t('servers.clearSelection')}</Button>
        </div>
      )}
      {sendMode && <BulkSendDialog mode={sendMode} servers={picked} onClose={() => setSendMode(null)} onDone={() => void load()} />}
      {report && <p role="status" className="text-sm text-muted" data-testid="bulk-report">{report}</p>}
      <ErrorText>{error}</ErrorText>
      {shown === null ? <p className="text-sm text-muted">{t('common.loading')}</p> : shown.length === 0 ? (
        <Card className="text-center text-sm text-muted">{q || state || tag ? t('servers.noMatch') : <>{t('servers.noneYet')} <Link className="text-accent underline" href="/servers/new">{t('servers.createFirst')}</Link>.</>}</Card>
      ) : groupBy === 'none' ? (
        <ServerGrid items={shown} canReorder={canReorder} onReorder={(f, t) => void reorder(f, t)} reload={() => void load()} onError={setError} selectable={canSelect} selected={sel} onToggle={toggle} onToggleAll={(on) => setSel(on ? new Set(shown.map((x) => x.id)) : new Set())} favorites={favorites} onFavorite={(id, on) => void pin(id, on)} trends={trends} players={players} />
      ) : (
        <div className="space-y-5">
          {groupServers(shown, groupBy).map((g) => (
            <GroupSection key={g.key} id={g.key} label={g.label} count={g.items.length}>
              <ServerGrid items={g.items} canReorder={false} onReorder={() => undefined} reload={() => void load()} onError={setError} selectable={canSelect} selected={sel} onToggle={toggle} onToggleAll={(on) => setSel((cur) => { const n = new Set(cur); for (const x of g.items) { if (on) n.add(x.id); else n.delete(x.id); } return n; })} favorites={favorites} onFavorite={(id, on) => void pin(id, on)} trends={trends} players={players} />
            </GroupSection>
          ))}
        </div>
      )}
    </div>
  );
}
