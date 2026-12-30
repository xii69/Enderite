'use client';
import { useAuth } from '@/components/auth-provider';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { ArrowLeft, History, RefreshCw, RotateCcw, Trash2 } from 'lucide-react';
import type { ServerDto } from '@enderite/shared';
import { api } from '@/lib/api';
import { trn } from '@/lib/i18n';
import { useUrlParams } from '@/lib/url-state';
import { cn, formatBytes, timeAgo } from '@/lib/utils';
import { useT } from '@/components/appearance-provider';
import { useDialogs } from '@/components/ui/dialogs';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { ErrorText, Input } from '@/components/ui/input';

interface FileCopy { id: string; action: 'upload' | 'extract' | 'delete' | 'restore'; createdAt: string; paths: string[]; pathCount: number; files: number; bytes: number; notKept: number }
interface Detail { copy: FileCopy; files: Array<{ path: string; size: number }>; truncated: boolean }
interface Restored { files: number; copy: FileCopy | null; copyNote?: string }

/** The API takes at most this many paths in one restore. */
const MAX_PATHS = 1000;
const files = (n: number) => trn('copies.count.file', n);

/**
 * The copies the node keeps before files are replaced or removed: a list (?copies=1), and the files of one of them (&copy=id)
 * to put back only some. Both are in the address, so the browser's back button steps out of them one at a time.
 */
export function FileCopies({ server, onChanged }: { server: ServerDto; onChanged: () => void }) {
  const { t } = useT();
  const { confirm: ask } = useDialogs();
  const url = useUrlParams();
  const { canOn } = useAuth();
  const mayRestore = canOn(server.id, 'servers.files.edit'), mayDelete = canOn(server.id, 'servers.files.delete');
  const openId = url.get('copy') ?? '';
  const base = `/servers/${server.id}/files/copies`;

  const [copies, setCopies] = useState<FileCopy[] | null>(null);
  const [detail, setDetail] = useState<Detail | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [filter, setFilter] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(''); const [note, setNote] = useState(''); const [warn, setWarn] = useState('');

  const load = useCallback(async () => {
    try { setCopies((await api<{ copies: FileCopy[] }>('GET', base)).copies); }
    catch (e) { setError((e as Error).message); setCopies([]); }
  }, [base]);
  useEffect(() => { void load(); }, [load]);

  useEffect(() => {
    setDetail(null); setPicked(new Set()); setFilter('');
    if (!openId) return;
    let live = true;
    setError('');
    api<Detail>('GET', `${base}/${encodeURIComponent(openId)}`)
      .then((d) => { if (live) setDetail(d); })
      .catch((e) => { if (live) { setError((e as Error).message); url.close('copy'); void load(); } });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openId, base]);

  const shown = useMemo(() => {
    const q = filter.trim().toLowerCase();
    return (detail?.files ?? []).filter((f) => !q || f.path.toLowerCase().includes(q));
  }, [detail, filter]);
  const allShown = shown.length > 0 && shown.every((f) => picked.has(f.path));

  async function restore(copy: FileCopy, paths?: string[]) {
    setBusy(true); setError(''); setNote(''); setWarn('');
    const send = (overwrite: boolean) => api<Restored>('POST', `${base}/${copy.id}/restore`, { ...(paths ? { paths } : {}), overwrite });
    try {
      let r: Restored;
      try { r = await send(false); }
      catch (e) {
        // only this refusal can be answered with "replace them"; a folder where a file was, or a full disk, cannot
        const message = (e as Error).message;
        if (!/exist again/i.test(message)) throw e;
        const detailText = message.replace(/^conflict: /i, '').replace(/\.? Choose overwrite to replace them\.?$/i, '.');
        if (!(await ask({ title: t('copies.replaceTitle'), body: t('copies.replaceBody', { detail: detailText }), confirm: t('copies.replace'), danger: true }))) return;
        r = await send(true);
      }
      setNote(`${t('copies.restored', { count: files(r.files) })}${r.copy ? ` ${t('copies.replacedKept')}` : ''}`);
      if (r.copyNote) setWarn(t('copies.replacedNotKept', { why: r.copyNote }));
      setPicked(new Set());
    } catch (e) { setError((e as Error).message); }
    finally { setBusy(false); void load(); onChanged(); }
  }

  async function remove(copy: FileCopy) {
    if (!(await ask({ title: t('copies.deleteTitle'), body: t('copies.deleteBody'), confirm: t('copies.delete'), danger: true }))) return;
    setBusy(true); setError(''); setNote(''); setWarn('');
    try {
      await api('DELETE', `${base}/${copy.id}`);
      if (openId === copy.id) url.close('copy');
    } catch (e) { setError((e as Error).message); }
    finally { setBusy(false); void load(); }
  }

  const summary = (c: FileCopy) => `${c.paths.slice(0, 3).join(', ')}${c.pathCount > 3 ? ` ${t('copies.morePaths', { n: c.pathCount - Math.min(3, c.paths.length) })}` : ''}`;
  const facts = (c: FileCopy) => `${files(c.files)} · ${formatBytes(c.bytes)}`;
  const head = (c: FileCopy) => (
    <>
      <p className="text-sm font-medium">{t(`copies.action.${c.action}`)} <span className="font-normal text-muted" title={new Date(c.createdAt).toLocaleString()}>· {timeAgo(c.createdAt)} · {facts(c)}</span></p>
      <p className="truncate font-mono text-xs text-muted" dir="ltr" title={c.paths.join('\n')}>{summary(c)}</p>
      {c.notKept > 0 && <p className="text-xs text-warn">{t('copies.notKept', { count: files(c.notKept) })}</p>}
    </>
  );
  const actions = (c: FileCopy) => (
    <>
      {mayRestore && <Button size="sm" variant="secondary" disabled={busy} onClick={() => void restore(c)}><RotateCcw size={14} aria-hidden />{t('copies.restoreAll')}</Button>}
      {mayDelete && <Button size="sm" variant="ghost" disabled={busy} onClick={() => void remove(c)}><Trash2 size={14} aria-hidden />{t('copies.delete')}</Button>}
    </>
  );

  return (
    <Card className="space-y-3 p-4" aria-label={t('copies.title')} data-testid="file-copies">
      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" variant="ghost" onClick={() => url.close(openId ? 'copy' : 'copies')}><ArrowLeft size={16} aria-hidden />{openId ? t('copies.list') : t('copies.back')}</Button>
        <h3 className="flex flex-1 items-center gap-2 text-sm font-medium"><History size={16} aria-hidden />{t('copies.title')}</h3>
        {!openId && <Button size="icon" variant="ghost" aria-label={t('files-tab.refresh')} title={t('files-tab.refresh')} onClick={() => { setError(''); void load(); }}><RefreshCw size={14} /></Button>}
      </div>
      {!openId && <p className="text-xs text-muted">{t('copies.about')}</p>}
      {server.state === 'RUNNING' && <p className="text-xs text-warn">{t('copies.running')}</p>}
      <ErrorText>{error}</ErrorText>
      {note && <p role="status" className="text-sm text-ok">{note}</p>}
      {warn && <p role="status" className="text-sm text-warn">{warn}</p>}

      {!openId && (copies === null ? <p className="text-sm text-muted">{t('common.loading')}</p>
        : copies.length === 0 ? (!error && <p className="py-6 text-center text-sm text-muted">{t('copies.none')}</p>)
          : (
            <ul className="divide-y divide-border rounded-md border border-border">
              {copies.map((c) => (
                <li key={c.id} className="flex flex-wrap items-center gap-2 px-3 py-2">
                  <div className="min-w-0 flex-1 basis-56">{head(c)}</div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <Button size="sm" variant="secondary" onClick={() => { setNote(''); setWarn(''); url.open({ copy: c.id }); }}>{t('copies.show')}</Button>
                    {actions(c)}
                  </div>
                </li>
              ))}
            </ul>
          ))}

      {openId && (!detail ? <p className="text-sm text-muted">{t('common.loading')}</p> : (
        <>
          <div className="min-w-0">{head(detail.copy)}</div>
          <div className="flex flex-wrap items-center gap-1.5">
            <Button size="sm" disabled={!mayRestore || busy || picked.size === 0 || picked.size > MAX_PATHS} onClick={() => void restore(detail.copy, [...picked])}><RotateCcw size={14} aria-hidden />{t('copies.restoreSelected', { n: picked.size })}</Button>
            {actions(detail.copy)}
          </div>
          {picked.size > MAX_PATHS && <p className="text-xs text-warn">{t('copies.tooMany')}</p>}
          {detail.truncated && <p className="text-xs text-warn">{t('copies.truncated', { n: detail.files.length })}</p>}
          {detail.files.length === 0 ? <p className="py-6 text-center text-sm text-muted">{t('copies.noFiles')}</p> : (
            <>
              <Input type="search" aria-label={t('copies.filter')} placeholder={t('copies.filter')} value={filter} onChange={(e) => setFilter(e.target.value)} />
              <label className="flex items-center gap-2 px-3 text-xs text-muted">
                <input type="checkbox" checked={allShown} onChange={() => setPicked((s) => { const n = new Set(s); for (const f of shown) { if (allShown) n.delete(f.path); else n.add(f.path); } return n; })} />
                {t('copies.selectAll')}
              </label>
              <ul className="max-h-[28rem] divide-y divide-border overflow-auto rounded-md border border-border text-sm">
                {shown.map((f) => (
                  <li key={f.path}>
                    <label className={cn('flex cursor-pointer items-center gap-2 px-3 py-1.5 hover:bg-surface-2/60', picked.has(f.path) && 'bg-accent/15')}>
                      <input type="checkbox" checked={picked.has(f.path)} onChange={() => setPicked((s) => { const n = new Set(s); if (n.has(f.path)) n.delete(f.path); else n.add(f.path); return n; })} />
                      <span className="min-w-0 flex-1 break-all font-mono" dir="ltr">{f.path}</span>
                      <span className="shrink-0 text-xs text-muted">{formatBytes(f.size)}</span>
                    </label>
                  </li>
                ))}
              </ul>
            </>
          )}
        </>
      ))}
    </Card>
  );
}
