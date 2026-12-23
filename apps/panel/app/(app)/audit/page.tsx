'use client';
import { FormEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Download, Search } from 'lucide-react';
import { api } from '@/lib/api';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { ErrorText, Input, Label } from '@/components/ui/input';
import { timeAgo } from '@/lib/utils';
import { EMPTY_FILTERS, activeFilterCount, auditExportPath, auditQuery, groupActions, summarizeMetadata, type AuditFilters, actionLabel } from '@/lib/audit';
import { pageNumber, useUrlParams } from '@/lib/url-state';
import { useT } from '@/components/appearance-provider';

interface Row { id: string; action: string; success: boolean; targetType: string | null; targetId: string | null; ip: string | null; tokenName: string | null; metadata: unknown; createdAt: string; admin: { username: string } | null }
interface Page { items: Row[]; page: number; pageSize: number; total: number }
interface Facets { actions: string[]; admins: string[]; targetTypes: string[] }
const PAGE_SIZE = 50;
const SELECT = 'h-9 w-full rounded-md border border-border bg-bg px-3 text-sm';

export default function AuditPage() {
  const { t, tn } = useT();
  // the applied filters and the page live in the address, so going back returns to the list as it was
  const url = useUrlParams();
  const page = pageNumber(url.get('page'));
  const inUrl = JSON.stringify(Object.keys(EMPTY_FILTERS).map((k) => url.get(k) ?? ''));
  const applied = useMemo(() => {
    const values = JSON.parse(inUrl) as string[];
    return Object.fromEntries(Object.keys(EMPTY_FILTERS).map((k, i) => [k, values[i]])) as unknown as AuditFilters;
  }, [inUrl]);
  const [draft, setDraft] = useState<AuditFilters>(EMPTY_FILTERS);
  useEffect(() => { setDraft(applied); }, [applied]);
  const setPage = (n: number) => url.set({ page: n > 1 ? String(n) : null });
  const [data, setData] = useState<Page | null>(null);
  const [facets, setFacets] = useState<Facets>({ actions: [], admins: [], targetTypes: [] });
  const [err, setErr] = useState('');

  const request = useRef(0);
  const load = useCallback(async () => {
    const mine = ++request.current;
    try {
      const r = await api<Page>('GET', `/audit-logs${auditQuery(applied, page, PAGE_SIZE)}`);
      if (mine === request.current) { setData(r); setErr(''); }
    } catch (e) { if (mine === request.current) setErr((e as Error).message); }
  }, [applied, page]);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => { api<Facets>('GET', '/audit-logs/facets').then(setFacets).catch(() => undefined); }, []);

  function apply(e: FormEvent) { e.preventDefault(); url.only({ ...draft }); }
  function reset() { setDraft(EMPTY_FILTERS); url.only({}); }
  const set = <K extends keyof AuditFilters>(k: K, v: AuditFilters[K]) => setDraft((d) => ({ ...d, [k]: v }));
  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;
  const active = activeFilterCount(applied);

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div><h1 className="text-xl font-semibold">{t('audit-page.auditLog')}</h1><p className="text-sm text-muted">{t('audit-page.whoDidWhatFrom')}</p></div>
        <a href={auditExportPath(applied)} download className="inline-flex h-9 items-center gap-2 rounded-md border border-border bg-surface px-3 text-sm hover:bg-surface-2"><Download size={15} aria-hidden />{t('audit-page.exportCsv', { value: active ? ` (${tn('audit-page.filters', active)})` : '' })}</a>
      </div>

      <Card><form onSubmit={apply} aria-label={t('audit-page.filterAuditLog')} className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4 2xl:grid-cols-8">
        <div className="sm:col-span-2"><Label htmlFor="aq">{t('audit-page.search')}</Label><Input id="aq" placeholder={t('audit-page.actionTargetIdIp')} value={draft.q} onChange={(e) => set('q', e.target.value)} maxLength={100} /></div>
        <div><Label htmlFor="aa">{t('audit-page.action')}</Label>
          <select id="aa" className={SELECT} value={draft.action} onChange={(e) => set('action', e.target.value)}>
            <option value="">{t('audit-page.anyAction')}</option>
            {groupActions(facets.actions).map(([g, list]) => <optgroup key={g} label={g}><option value={`${g}.`}>{t('audit-page.allActions', { g })}</option>{list.map((a) => <option key={a} value={a}>{actionLabel(a)} ({a})</option>)}</optgroup>)}
          </select></div>
        <div><Label htmlFor="ad">{t('audit-page.administrator')}</Label>
          <select id="ad" className={SELECT} value={draft.admin} onChange={(e) => set('admin', e.target.value)}><option value="">{t('audit-page.anyone')}</option>{facets.admins.map((a) => <option key={a} value={a}>{actionLabel(a)} ({a})</option>)}</select></div>
        <div><Label htmlFor="at">{t('audit-page.target')}</Label>
          <select id="at" className={SELECT} value={draft.targetType} onChange={(e) => set('targetType', e.target.value)}><option value="">{t('audit-page.anyTarget')}</option>{facets.targetTypes.map((a) => <option key={a} value={a}>{actionLabel(a)} ({a})</option>)}</select></div>
        <div><Label htmlFor="as">{t('audit-page.outcome')}</Label>
          <select id="as" className={SELECT} value={draft.success} onChange={(e) => set('success', e.target.value as AuditFilters['success'])}><option value="">{t('audit-page.any')}</option><option value="true">{t('audit-page.succeeded')}</option><option value="false">{t('audit-page.failed')}</option></select></div>
        <div><Label htmlFor="af">{t('audit-page.from')}</Label><Input id="af" type="date" value={draft.from} onChange={(e) => set('from', e.target.value)} /></div>
        <div><Label htmlFor="ato">{t('audit-page.to')}</Label><Input id="ato" type="date" value={draft.to} onChange={(e) => set('to', e.target.value)} /></div>
        <div className="flex items-end gap-2 sm:col-span-2 lg:col-span-4 2xl:col-span-8">
          <Button type="submit"><Search size={14} aria-hidden />{t('audit-page.applyFilters')}</Button>
          <Button type="button" variant="ghost" onClick={reset} disabled={!active && activeFilterCount(draft) === 0}>{t('audit-page.clear')}</Button>
        </div>
      </form></Card>

      {err && <ErrorText>{err}</ErrorText>}
      <Card className="divide-y divide-border p-0" aria-live="polite">
        {!data ? <p className="p-5 text-sm text-muted">{t('common.loading')}</p>
          : data.items.length === 0 ? <p className="p-5 text-sm text-muted">{active ? t('audit-page.nothingMatchesTheseFilters') : t('audit-page.noActivityRecordedYet')}</p>
          : data.items.map((r) => {
            const meta = summarizeMetadata(r.metadata);
            return (
              <div key={r.id} className="grid gap-x-4 gap-y-1 px-4 py-3 text-sm sm:grid-cols-[11rem_9rem_minmax(0,1.2fr)_minmax(0,1fr)_9rem] sm:items-baseline sm:px-5">
                <time className="text-xs text-muted" dateTime={r.createdAt} title={new Date(r.createdAt).toLocaleString()}>{new Date(r.createdAt).toLocaleString()} <span className="whitespace-nowrap">· {timeAgo(r.createdAt)}</span></time>
                <span className="truncate text-xs">{r.admin?.username ?? <span className="text-muted">{t('audit-page.systemUnknown')}</span>}{r.tokenName && <span className="block truncate text-[11px] text-muted" title={r.tokenName}>{t('audit-page.withToken', { name: r.tokenName })}</span>}</span>
                <span className="min-w-0"><span>{actionLabel(r.action)}</span><span className="ml-2 break-all font-mono text-[11px] text-muted">{r.action}</span>{!r.success && <span className="ml-2 rounded bg-danger/15 px-1.5 py-0.5 text-[11px] text-danger">{t('common.failed')}</span>}</span>
                <span className="min-w-0 break-all text-xs text-muted">{r.targetType ? `${r.targetType}${r.targetId ? ` ${r.targetId}` : ''}` : ''}{meta && <span className="mt-0.5 block text-[11px]" title={meta}>{meta.length > 160 ? `${meta.slice(0, 160)}…` : meta}</span>}</span>
                <span className="font-mono text-xs text-muted sm:text-right">{r.ip ?? ''}</span>
              </div>
            );
          })}
      </Card>

      {data && data.total > 0 && (
        <nav aria-label={t('audit-page.pages')} className="flex flex-wrap items-center justify-between gap-3 text-sm">
          <span className="text-muted tabular-nums">{t('audit-page.of', { value: (data.page - 1) * data.pageSize + 1, min: Math.min(data.total, data.page * data.pageSize), total: data.total })}</span>
          <span className="flex items-center gap-2">
            <Button variant="ghost" disabled={page <= 1} onClick={() => setPage(page - 1)}>{t('audit-page.newer')}</Button>
            <span className="tabular-nums text-muted">{t('audit-page.page', { page, pages })}</span>
            <Button variant="ghost" disabled={page >= pages} onClick={() => setPage(page + 1)}>{t('audit-page.older')}</Button>
          </span>
        </nav>
      )}
    </div>
  );
}
