'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Pencil, Plus, Trash2 } from 'lucide-react';
import type { DbInstanceDto } from '@enderite/shared';
import { api, upload } from '@/lib/api';
import { useAuth } from '@/components/auth-provider';
import { cellText, isBinary, isBinaryKey, replyText, ttlText, TYPE_LABEL } from '@/lib/databases';
import { cn, formatBytes, formatUptime } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Card, CardTitle } from '@/components/ui/card';
import { ErrorText, Input, Label } from '@/components/ui/input';
import { msg, SELECT } from './common';
import { useDialogs } from '@/components/ui/dialogs';
import { useT } from '@/components/appearance-provider';
import { rich } from '@/lib/i18n/rich';
import { useUrlParams } from '@/lib/url-state';

const B = (id: string) => `/redis/${id}`;
const qs = encodeURIComponent;

interface Info { summary: Record<string, string | number | null>; databases: { db: number; keys: number; expires: number }[] }
const num = (v: string | number | null | undefined): number => (typeof v === 'number' ? v : 0);

export function RedisInfoTab({ inst }: { inst: DbInstanceDto }) {
  const { t: tx } = useT();
  const [info, setInfo] = useState<Info | null>(null);
  const [error, setError] = useState('');
  const running = inst.state === 'RUNNING';
  useEffect(() => {
    if (!running) return;
    let alive = true;
    const load = () => api<Info>('GET', `${B(inst.id)}/info`).then((i) => { if (alive) { setInfo(i); setError(''); } }).catch((e) => alive && setError(msg(e)));
    void load(); const t = setInterval(load, 5000);
    return () => { alive = false; clearInterval(t); };
  }, [inst.id, running]);
  if (!running) return <Card><p className="text-sm text-muted">{tx('redis-tabs.startInstanceSeeLive')}</p></Card>;
  if (!info) return <Card><p className="text-sm text-muted">{error || tx('common.loading')}</p></Card>;
  const s = info.summary;
  const max = num(s.maxMemory);
  const tiles: [string, string][] = [
    [tx('redis-tabs.version'), String(s.version ?? '—')], [tx('redis-tabs.uptime'), s.uptimeSeconds === null ? '—' : formatUptime(num(s.uptimeSeconds))],
    [tx('redis-tabs.memoryUsed'), `${formatBytes(num(s.usedMemory))}${max > 0 ? ` of ${formatBytes(max)}` : ''}`], [tx('redis-tabs.peakMemory'), formatBytes(num(s.peakMemory))],
    [tx('redis-tabs.clients'), String(s.clients ?? '—')], ['Commands/s', String(s.opsPerSec ?? '—')],
    [tx('redis-tabs.hitRate'), s.hitRate === null ? tx('redis-tabs.noReadsYet') : `${s.hitRate}%`], [tx('redis-tabs.evictedKeys'), String(s.evictedKeys ?? 0)],
    [tx('redis-tabs.expiredKeys'), String(s.expiredKeys ?? 0)], [tx('redis-tabs.evictionPolicy'), String(s.memoryPolicy ?? '—')],
    [tx('redis-tabs.appendOnlyFile'), s.aofEnabled === '1' ? 'on' : 'off'], [tx('redis-tabs.lastSnapshot'), s.lastSaveStatus === 'ok' && s.lastSave ? new Date(num(s.lastSave) * 1000).toLocaleString() : String(s.lastSaveStatus ?? '—')],
  ];
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        {tiles.map(([k, v]) => <Card key={k} className="p-4"><p className="text-xs text-muted">{k}</p><p className="mt-1 break-words text-base font-medium">{v}</p></Card>)}
      </div>
      <Card>
        <CardTitle>{tx('redis-tabs.databases')}</CardTitle>
        {info.databases.length === 0 ? <p className="mt-3 text-sm text-muted">{tx('redis-tabs.noKeysYet')}</p> : (
          <table className="mt-3 w-full text-left text-sm"><thead className="text-xs text-muted"><tr><th className="py-1.5 font-medium">{tx('redis-tabs.database')}</th><th className="font-medium">{tx('redis-tabs.keys')}</th><th className="font-medium">{tx('redis-tabs.expiry')}</th></tr></thead>
            <tbody className="divide-y divide-border">{info.databases.map((d) => <tr key={d.db}><td className="py-2 font-medium">db{d.db}</td><td>{d.keys.toLocaleString('en-US')}</td><td className="text-muted">{d.expires.toLocaleString('en-US')}</td></tr>)}</tbody></table>
        )}
      </Card>
      <ErrorText>{error}</ErrorText>
    </div>
  );
}

// ───────── keys ─────────
interface KeyRow { key: string; type: string; ttl: number | null; size: number | null }
interface Detail { key: string; type: string; ttl: number | null; size: number | null; encoding: string | null; length: number; editable: boolean; value: unknown; next: string | number | null }

const elText = (v: unknown): string => (isBinary(v) ? cellText(v) : String(v));
const rawOf = (v: unknown): string | null => (isBinary(v) ? null : String(v));

export function RedisKeysTab({ inst }: { inst: DbInstanceDto }) {
  const { t: tx, tn, locale } = useT();
  const { confirm: ask, prompt: askText } = useDialogs();
  const { can } = useAuth();
  const canQuery = can('redis.query');
  const running = inst.state === 'RUNNING';
  // the database, the key and the place in a long key live in the address, so going back steps through them
  const url = useUrlParams();
  const rawDb = url.get('db') ?? '', db = /^([0-9]|1[0-5])$/.test(rawDb) ? Number(rawDb) : 0;
  const sel = url.get('key') ?? '', creating = url.get('new') === '1' && canQuery;
  const offsets = (url.get('at') ?? '').split('.').filter((x) => /^\d+$/.test(x)); // one per page after the first
  const pageStack = ['0', ...offsets], at = pageStack[pageStack.length - 1]!;
  const [match, setMatch] = useState('');
  const [type, setType] = useState('');
  const [keys, setKeys] = useState<KeyRow[]>([]);
  const [cursor, setCursor] = useState('0');
  const [total, setTotal] = useState<number | null>(null);
  const [loading, setLoading] = useState(false);
  const [detail, setDetail] = useState<Detail | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [draft, setDraft] = useState({ field: '', value: '', score: '', index: '' });
  const [editVal, setEditVal] = useState<string | null>(null);
  const [ttlIn, setTtlIn] = useState('');
  const [renameIn, setRenameIn] = useState('');
  const [nk, setNk] = useState({ key: '', type: 'string', field: '', value: '', score: '', ttl: '' });

  const scan = useCallback(async (from: string, append: boolean) => {
    setLoading(true);
    try {
      const p = new URLSearchParams({ db: String(db), cursor: from, count: '100' }); if (match.trim()) p.set('match', match.trim()); if (type) p.set('type', type);
      const r = await api<{ cursor: string; keys: KeyRow[]; total: number }>('GET', `${B(inst.id)}/keys?${p}`);
      setKeys((k) => (append ? [...k, ...r.keys] : r.keys)); setCursor(r.cursor); setTotal(r.total); setError('');
    } catch (e) { setError(msg(e)); } finally { setLoading(false); }
  }, [inst.id, db, match, type]);
  useEffect(() => { if (running) void scan('0', false); }, [running, scan]);

  const request = useRef(0);
  const read = useCallback(async (key: string, offset: string) => {
    const mine = ++request.current;
    setEditVal(null);
    try {
      const d = await api<Detail>('GET', `${B(inst.id)}/key?${new URLSearchParams({ db: String(db), key, offset, count: '100' })}`);
      if (mine !== request.current) return;
      setDetail(d); setError(''); setTtlIn(''); setRenameIn(key);
    } catch (e) { if (mine === request.current) { setError(msg(e)); setDetail(null); } }
  }, [inst.id, db]);
  useEffect(() => {
    if (running && sel) { void read(sel, at); return; }
    request.current++; setDetail(null);
  }, [running, sel, at, read]);
  const show = (key: string, mode: 'push' | 'replace' = 'push') => url.set({ key, new: null, at: null }, mode);

  const act = async (f: () => Promise<unknown>, reopen = true) => { setBusy(true); setError(''); try { await f(); if (reopen && sel) await read(sel, at); await scan('0', false); } catch (e) { setError(msg(e)); } finally { setBusy(false); } };
  const write = (body: Record<string, unknown>) => api('POST', `${B(inst.id)}/keys`, { db, key: sel, ...body });

  if (!running) return <Card><p className="text-sm text-muted">{tx('redis-tabs.startInstanceBrowseKeys')}</p></Card>;
  const goNext = () => { if (detail?.next === null || detail?.next === undefined) return; url.set({ at: [...offsets, String(detail.next)].join('.') }); };
  const goPrev = () => url.set({ at: offsets.slice(0, -1).join('.') });

  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(0,22rem)_minmax(0,1fr)]">
      <Card className="p-4">
        <div className="flex gap-2">
          <select aria-label={tx('redis-tabs.database')} className={cn(SELECT, 'w-24')} value={db} onChange={(e) => url.only({ tab: 'keys', db: e.target.value === '0' ? null : e.target.value })}>{Array.from({ length: 16 }, (_, i) => <option key={i} value={i}>db{i}</option>)}</select>
          <select aria-label={tx('redis-tabs.typeFilter')} className={cn(SELECT, 'flex-1')} value={type} onChange={(e) => setType(e.target.value)}><option value="">{tx('redis-tabs.allTypes')}</option>{Object.entries(TYPE_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
        </div>
        <form className="mt-2 flex gap-2" onSubmit={(e) => { e.preventDefault(); void scan('0', false); }}><Input aria-label={tx('redis-tabs.keyPattern')} placeholder={tx('redis-tabs.patternEGUser')} value={match} onChange={(e) => setMatch(e.target.value)} /><Button type="submit" variant="secondary" size="sm">{tx('redis-tabs.search')}</Button></form>
        <div className="mt-2 flex items-center justify-between text-xs text-muted"><span>{total === null ? '' : tn('redis-tabs.keysInDb', total, { count: total.toLocaleString(locale), db })}</span>{canQuery && <Button size="sm" variant="ghost" onClick={() => { if (!creating) url.open({ new: '1', key: null, at: null }); }}><Plus size={14} />{tx('redis-tabs.newKey')}</Button>}</div>
        <ul className="mt-2 max-h-[60vh] divide-y divide-border overflow-auto">
          {keys.map((k) => (
            <li key={k.key}><button onClick={() => { if (sel !== k.key) show(k.key); }} className={cn('flex w-full items-center gap-2 px-2 py-1.5 text-left text-sm', sel === k.key ? 'bg-surface-2' : 'hover:bg-surface-2/60')}>
              <span className="w-12 shrink-0 text-xs text-muted">{TYPE_LABEL[k.type] ?? k.type}</span><span className={cn('min-w-0 flex-1 truncate', isBinaryKey(k.key) && 'font-mono text-xs')} title={k.key}>{k.key}</span>{k.ttl !== null && <span className="shrink-0 text-xs text-muted">{ttlText(k.ttl)}</span>}</button></li>
          ))}
          {keys.length === 0 && !loading && <li className="px-2 py-3 text-sm text-muted">{match ? tx('redis-tabs.noKeysMatch') : tx('redis-tabs.noKeys')}</li>}
        </ul>
        {cursor !== '0' && <Button className="mt-2 w-full" size="sm" variant="secondary" disabled={loading} onClick={() => void scan(cursor, true)}>{loading ? tx('common.loading') : tx('redis-tabs.loadMore')}</Button>}
      </Card>

      <div className="min-w-0 space-y-3">
        {creating && (
          <Card>
            <CardTitle>{tx('redis-tabs.newKeyDb', { db })}</CardTitle>
            <form className="mt-3 grid gap-3 sm:grid-cols-2" onSubmit={(e) => { e.preventDefault(); void act(async () => { await api('POST', `${B(inst.id)}/keys`, { db, key: nk.key, type: nk.type, field: nk.type === 'hash' ? nk.field : undefined, value: nk.value, score: nk.type === 'zset' ? Number(nk.score) : undefined, ttl: nk.ttl ? Number(nk.ttl) : undefined }); show(nk.key, 'replace'); setNk({ key: '', type: 'string', field: '', value: '', score: '', ttl: '' }); }, false); }}>
              <label className="block"><span className="mb-1.5 block text-xs font-medium text-muted">{tx('redis-tabs.key')}</span><Input value={nk.key} onChange={(e) => setNk({ ...nk, key: e.target.value })} required /></label>
              <label className="block"><span className="mb-1.5 block text-xs font-medium text-muted">{tx('redis-tabs.type')}</span><select aria-label={tx('redis-tabs.keyType')} className={SELECT} value={nk.type} onChange={(e) => setNk({ ...nk, type: e.target.value })}>{['string', 'hash', 'list', 'set', 'zset'].map((t) => <option key={t} value={t}>{TYPE_LABEL[t]}</option>)}</select></label>
              {nk.type === 'hash' && <label className="block"><span className="mb-1.5 block text-xs font-medium text-muted">{tx('redis-tabs.field')}</span><Input value={nk.field} onChange={(e) => setNk({ ...nk, field: e.target.value })} required /></label>}
              {nk.type === 'zset' && <label className="block"><span className="mb-1.5 block text-xs font-medium text-muted">{tx('redis-tabs.score')}</span><Input type="number" step="any" value={nk.score} onChange={(e) => setNk({ ...nk, score: e.target.value })} required /></label>}
              <label className="block sm:col-span-2"><span className="mb-1.5 block text-xs font-medium text-muted">{nk.type === 'set' || nk.type === 'zset' ? tx('redis-tabs.member') : tx('redis-tabs.value')}</span><textarea className="min-h-20 w-full rounded-md border border-border bg-bg px-3 py-2 text-sm" value={nk.value} onChange={(e) => setNk({ ...nk, value: e.target.value })} required={nk.type !== 'hash'} /></label>
              <label className="block"><span className="mb-1.5 block text-xs font-medium text-muted">{tx('redis-tabs.expiresSecondsOptional')}</span><Input type="number" min={1} value={nk.ttl} onChange={(e) => setNk({ ...nk, ttl: e.target.value })} /></label>
              <div className="flex items-end gap-2 sm:col-span-2"><Button type="submit" disabled={busy}>{tx('common.create')}</Button><Button type="button" variant="ghost" onClick={() => url.close('new')}>{tx('common.cancel')}</Button></div>
            </form>
          </Card>
        )}
        {!creating && !detail && <Card><p className="text-sm text-muted">{tx('redis-tabs.chooseKeySeeChange')}</p></Card>}
        {!creating && detail && (
          <Card>
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="min-w-0 flex-1 break-all text-base font-medium">{detail.key}</h3>
              <span className="rounded-full bg-surface-2 px-2 py-0.5 text-xs">{TYPE_LABEL[detail.type] ?? detail.type}</span>
              {canQuery && <Button size="sm" variant="danger" disabled={busy} onClick={() => void ask({ title: tx('redis-tabs.deleteKey'), body: detail.key, confirm: tx('common.delete'), danger: true }).then((yes) => { if (yes) void act(async () => { await api('POST', `${B(inst.id)}/keys/delete`, { db, keys: [detail.key] }); url.set({ key: null, at: null }, 'replace'); }, false); })}><Trash2 size={14} />{tx('common.delete')}</Button>}
            </div>
            <p className="mt-1 text-xs text-muted">{tn(detail.type === 'string' ? 'redis-tabs.bytes' : 'redis-tabs.elements', detail.length, { count: detail.length.toLocaleString(locale) })} · {tx('redis-tabs.expires', { ttl: ttlText(detail.ttl) })}{detail.size !== null ? ` ${tx('redis-tabs.memory', { formatBytes: formatBytes(detail.size) })}` : ''}{detail.encoding ? ` · ${detail.encoding}` : ''}</p>

            {canQuery && (
              <div className="mt-3 flex flex-wrap gap-4">
                <form className="flex items-end gap-2" onSubmit={(e) => { e.preventDefault(); void act(() => api('POST', `${B(inst.id)}/keys/ttl`, { db, key: sel, seconds: Number(ttlIn) })); }}>
                  <label className="block"><span className="mb-1.5 block text-xs font-medium text-muted">{tx('redis-tabs.expireSeconds')}</span><Input className="w-32" type="number" min={1} value={ttlIn} onChange={(e) => setTtlIn(e.target.value)} /></label>
                  <Button size="sm" variant="secondary" type="submit" disabled={busy || !ttlIn}>{tx('redis-tabs.set')}</Button>
                  {detail.ttl !== null && <Button size="sm" variant="ghost" type="button" disabled={busy} onClick={() => void act(() => api('POST', `${B(inst.id)}/keys/ttl`, { db, key: sel, seconds: null }))}>{tx('redis-tabs.neverExpire')}</Button>}
                </form>
                <form className="flex items-end gap-2" onSubmit={(e) => { e.preventDefault(); void act(async () => { await api('POST', `${B(inst.id)}/keys/rename`, { db, key: sel, to: renameIn }); show(renameIn, 'replace'); }, false); }}>
                  <label className="block"><span className="mb-1.5 block text-xs font-medium text-muted">{tx('redis-tabs.rename')}</span><Input className="w-56" value={renameIn} onChange={(e) => setRenameIn(e.target.value)} /></label>
                  <Button size="sm" variant="secondary" type="submit" disabled={busy || !renameIn || renameIn === sel}>{tx('redis-tabs.rename2')}</Button>
                </form>
              </div>
            )}

            <div className="mt-4">
              {detail.type === 'string' && (
                editVal === null
                  ? <div><pre className="max-h-96 overflow-auto whitespace-pre-wrap break-words rounded-md bg-bg p-3 text-sm">{elText(detail.value)}</pre>{canQuery && detail.editable && rawOf(detail.value) !== null && <Button className="mt-2" size="sm" variant="secondary" onClick={() => setEditVal(rawOf(detail.value) ?? '')}><Pencil size={14} />{tx('common.edit')}</Button>}{!detail.editable && <p className="mt-2 text-xs text-muted">{tx('redis-tabs.binaryVeryLargeValues')}</p>}</div>
                  : <div><textarea aria-label={tx('redis-tabs.value')} className="h-48 w-full rounded-md border border-border bg-bg p-3 font-mono text-sm" value={editVal} onChange={(e) => setEditVal(e.target.value)} /><div className="mt-2 flex gap-2"><Button size="sm" disabled={busy || editVal === ''} onClick={() => void act(() => write({ op: 'set', value: editVal }))}>{tx('common.save')}</Button><Button size="sm" variant="ghost" onClick={() => setEditVal(null)}>{tx('common.cancel')}</Button></div></div>
              )}

              {detail.type !== 'string' && detail.type !== 'stream' && (
                <div className="overflow-x-auto rounded-lg border border-border"><table className="w-full text-left text-sm">
                  <thead className="bg-surface-2 text-xs text-muted"><tr>{detail.type === 'list' && <th className="px-3 py-2 font-medium">#</th>}{detail.type === 'hash' && <th className="px-3 py-2 font-medium">{tx('redis-tabs.field')}</th>}{detail.type === 'zset' && <th className="px-3 py-2 font-medium">{tx('redis-tabs.score')}</th>}<th className="px-3 py-2 font-medium">{detail.type === 'set' || detail.type === 'zset' ? tx('redis-tabs.member') : tx('redis-tabs.value')}</th><th /></tr></thead>
                  <tbody className="divide-y divide-border">
                    {(detail.value as unknown[]).map((row, i) => {
                      const start = Number(pageStack[pageStack.length - 1] ?? 0) || 0;
                      const [a, b] = Array.isArray(row) ? (row as [unknown, unknown]) : [row, undefined];
                      const member = detail.type === 'hash' ? b : detail.type === 'zset' ? a : row;
                      const field = detail.type === 'hash' ? String(a) : '';
                      const raw = rawOf(member);
                      return (
                        <tr key={i}>
                          {detail.type === 'list' && <td className="px-3 py-1.5 text-muted">{start + i}</td>}
                          {detail.type === 'hash' && <td className="px-3 py-1.5 font-medium">{field}</td>}
                          {detail.type === 'zset' && <td className="px-3 py-1.5 text-muted">{String(b)}</td>}
                          <td className="max-w-md break-words px-3 py-1.5">{elText(member)}</td>
                          <td className="whitespace-nowrap px-2 text-right">{canQuery && raw !== null && <>
                            {detail.type !== 'set' && <button aria-label={tx('redis-tabs.editElement')} className="p-1 text-muted hover:text-fg" onClick={() => void askText({ title: tx('redis-tabs.editElement'), label: detail.type === 'zset' ? tx('redis-tabs.newScore') : tx('redis-tabs.newValue'), initial: detail.type === 'zset' ? String(b) : raw, confirm: tx('common.save') }).then((v) => { if (v === null) return; void act(() => detail.type === 'hash' ? write({ op: 'hset', field, value: v }) : detail.type === 'list' ? write({ op: 'lset', index: start + i, value: v }) : write({ op: 'zadd', value: raw, score: Number(v) })); })}><Pencil size={13} /></button>}
                            <button aria-label={tx('redis-tabs.removeElement')} className="p-1 text-muted hover:text-danger" onClick={() => void ask({ title: tx('redis-tabs.removeElement2'), body: tx('redis-tabs.removedFromKey'), confirm: tx('redis-tabs.remove'), danger: true }).then((yes) => { if (yes) void act(() => detail.type === 'hash' ? write({ op: 'hdel', field }) : detail.type === 'list' ? write({ op: 'lrem', value: raw }) : detail.type === 'set' ? write({ op: 'srem', value: raw }) : write({ op: 'zrem', value: raw })); })}><Trash2 size={13} /></button></>}</td>
                        </tr>
                      );
                    })}
                  </tbody></table></div>
              )}
              {detail.type === 'stream' && <pre className="max-h-96 overflow-auto rounded-md bg-bg p-3 text-xs">{JSON.stringify(detail.value, null, 1)}</pre>}
              {(pageStack.length > 1 || detail.next !== null) && detail.type !== 'string' && <div className="mt-2 flex gap-2"><Button size="sm" variant="secondary" disabled={pageStack.length <= 1} onClick={goPrev}>{tx('redis-tabs.previous')}</Button><Button size="sm" variant="secondary" disabled={detail.next === null} onClick={goNext}>{tx('redis-tabs.next')}</Button></div>}
            </div>

            {canQuery && ['hash', 'list', 'set', 'zset'].includes(detail.type) && (
              <form className="mt-4 flex flex-wrap items-end gap-2 rounded-lg border border-border bg-bg p-3" onSubmit={(e) => { e.preventDefault(); const t = detail.type; void act(async () => { await write(t === 'hash' ? { op: 'hset', field: draft.field, value: draft.value } : t === 'list' ? { op: 'rpush', value: draft.value } : t === 'set' ? { op: 'sadd', value: draft.value } : { op: 'zadd', value: draft.value, score: Number(draft.score) }); setDraft({ field: '', value: '', score: '', index: '' }); }); }}>
                {detail.type === 'hash' && <label className="block"><span className="mb-1.5 block text-xs font-medium text-muted">{tx('redis-tabs.field')}</span><Input aria-label={tx('redis-tabs.newField')} className="w-40" value={draft.field} onChange={(e) => setDraft({ ...draft, field: e.target.value })} required /></label>}
                {detail.type === 'zset' && <label className="block"><span className="mb-1.5 block text-xs font-medium text-muted">{tx('redis-tabs.score')}</span><Input aria-label={tx('redis-tabs.newScore')} className="w-28" type="number" step="any" value={draft.score} onChange={(e) => setDraft({ ...draft, score: e.target.value })} required /></label>}
                <label className="block min-w-48 flex-1"><span className="mb-1.5 block text-xs font-medium text-muted">{detail.type === 'hash' ? tx('redis-tabs.value') : detail.type === 'list' ? tx('redis-tabs.addEnd') : tx('redis-tabs.member')}</span><Input aria-label={tx('redis-tabs.newValue')} value={draft.value} onChange={(e) => setDraft({ ...draft, value: e.target.value })} required={detail.type !== 'hash'} /></label>
                <Button size="sm" type="submit" disabled={busy}><Plus size={14} />{tx('redis-tabs.add')}</Button>
              </form>
            )}
          </Card>
        )}
        <ErrorText>{error}</ErrorText>
      </div>
    </div>
  );
}

// ───────── console ─────────
export function RedisConsoleTab({ inst }: { inst: DbInstanceDto }) {
  const { t } = useT();
  const [db, setDb] = useState(0);
  const [cmd, setCmd] = useState('');
  const [confirm, setConfirm] = useState('');
  const [log, setLog] = useState<{ cmd: string; out: string; err: boolean; ms?: number }[]>([]);
  const [busy, setBusy] = useState(false);
  const [hist, setHist] = useState<string[]>([]);
  const [hi, setHi] = useState(-1);
  const running = inst.state === 'RUNNING';
  if (!running) return <Card><p className="text-sm text-muted">{t('redis-tabs.startInstanceUseConsole')}</p></Card>;
  const run = async () => {
    const c = cmd.trim(); if (!c) return;
    setBusy(true);
    try { const r = await api<{ reply: unknown; ms: number }>('POST', `${B(inst.id)}/command`, { db, command: c, confirm: confirm || undefined }); setLog((l) => [...l, { cmd: c, out: replyText(r.reply), err: false, ms: r.ms }]); } catch (e) { setLog((l) => [...l, { cmd: c, out: msg(e), err: true }]); } finally { setBusy(false); }
    setHist((h) => [c, ...h.filter((x) => x !== c)].slice(0, 50)); setHi(-1); setCmd('');
  };
  return (
    <Card>
      <div className="max-h-[50vh] min-h-48 overflow-auto rounded-md bg-bg p-3 font-mono text-xs" aria-live="polite">
        {log.length === 0 && <p className="text-muted">{rich(t('redis-tabs.typeCommandExampleCode'), { code: (c) => <code>{c}</code>, code2: (c) => <code>{c}</code> })}</p>}
        {log.map((l, i) => <div key={i} className="mb-2"><div className="text-accent">db{db}&gt; {l.cmd}</div><pre className={cn('whitespace-pre-wrap break-words', l.err && 'text-danger')}>{l.out}</pre>{l.ms !== undefined && <div className="text-muted">{t('redis-tabs.ms', { ms: l.ms })}</div>}</div>)}
      </div>
      <form className="mt-3 flex flex-wrap gap-2" onSubmit={(e) => { e.preventDefault(); void run(); }}>
        <select aria-label={t('redis-tabs.database')} className={cn(SELECT, 'w-24')} value={db} onChange={(e) => setDb(Number(e.target.value))}>{Array.from({ length: 16 }, (_, i) => <option key={i} value={i}>db{i}</option>)}</select>
        <Input aria-label={t('redis-tabs.command')} className="min-w-64 flex-1 font-mono" autoComplete="off" spellCheck={false} value={cmd} placeholder="GET mykey" onChange={(e) => setCmd(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'ArrowUp' && hist.length) { e.preventDefault(); const n = Math.min(hi + 1, hist.length - 1); setHi(n); setCmd(hist[n]!); } else if (e.key === 'ArrowDown') { e.preventDefault(); const n = hi - 1; setHi(n); setCmd(n >= 0 ? hist[n]! : ''); } }} />
        <Button type="submit" disabled={busy || !cmd.trim()}>{t('redis-tabs.run')}</Button>
        <Button type="button" variant="ghost" onClick={() => setLog([])}>{t('redis-tabs.clear')}</Button>
      </form>
      {/^\s*flush(db|all)\b/i.test(cmd) && <label className="block mt-2 max-w-sm"><span className="mb-1.5 block text-xs font-medium text-muted">{t('redis-tabs.flushDeletesDataType', { name: inst.name })}</span><Input value={confirm} onChange={(e) => setConfirm(e.target.value)} /></label>}
    </Card>
  );
}

// ───────── import / export ─────────
export function RedisImportTab({ inst, onTask }: { inst: DbInstanceDto; onTask: () => void }) {
  const { t } = useT();
  const { can } = useAuth();
  const manage = can('redis.manage');
  const [src, setSrc] = useState({ host: '', port: 6379, user: '', password: '' });
  const [probe, setProbe] = useState<{ version: string; databases: { db: number; keys: number }[] } | null>(null);
  const [opt, setOpt] = useState({ sourceDb: 0, targetDb: '', match: '', overwrite: false });
  const [file, setFile] = useState<File | null>(null);
  const [fileDb, setFileDb] = useState(0);
  const [fileOw, setFileOw] = useState(false);
  const [expDb, setExpDb] = useState(0);
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  if (!manage) return <Card><p className="text-sm text-muted">{t('redis-tabs.youNeedRedisManage')}</p></Card>;
  if (inst.state !== 'RUNNING') return <Card><p className="text-sm text-muted">{t('redis-tabs.startInstanceFirst')}</p></Card>;
  const guard = async (f: () => Promise<unknown>) => { setBusy(true); setError(''); setNote(''); try { await f(); onTask(); } catch (e) { setError(msg(e)); } finally { setBusy(false); } };
  return (
    <div className="space-y-4">
      <Card>
        <CardTitle>{t('redis-tabs.copyKeysFromAnother')}</CardTitle>
        <p className="mt-2 text-sm text-muted">{t('redis-tabs.keysCopiedTheirType')}</p>
        <form className="mt-4 grid gap-3 sm:grid-cols-4" onSubmit={(e) => { e.preventDefault(); void guard(async () => { setProbe(null); setProbe(await api('POST', '/redis/probe', { host: src.host, port: src.port, user: src.user || undefined, password: src.password || undefined })); }); }}>
          <label className="block"><span className="mb-1.5 block text-xs font-medium text-muted">{t('redis-tabs.host')}</span><Input value={src.host} onChange={(e) => setSrc({ ...src, host: e.target.value })} required /></label>
          <label className="block"><span className="mb-1.5 block text-xs font-medium text-muted">{t('redis-tabs.port')}</span><Input type="number" value={src.port} onChange={(e) => setSrc({ ...src, port: Number(e.target.value) })} required /></label>
          <label className="block"><span className="mb-1.5 block text-xs font-medium text-muted">{t('redis-tabs.userOptional')}</span><Input value={src.user} onChange={(e) => setSrc({ ...src, user: e.target.value })} /></label>
          <label className="block"><span className="mb-1.5 block text-xs font-medium text-muted">{t('redis-tabs.password')}</span><Input type="password" autoComplete="off" value={src.password} onChange={(e) => setSrc({ ...src, password: e.target.value })} /></label>
          <div className="sm:col-span-4"><Button type="submit" variant="secondary" disabled={busy}>{t('redis-tabs.connectCheck')}</Button></div>
        </form>
        {probe && (
          <div className="mt-4">
            <p className="text-sm">{t('redis-tabs.connectedRedis', { version: probe.version })} {probe.databases.length ? t('redis-tabs.keys2', { databases: probe.databases.map((d) => `db${d.db} ${d.keys.toLocaleString('en-US')}`).join(', ') }) : t('redis-tabs.hasNoKeys')}</p>
            <div className="mt-3 grid gap-3 sm:grid-cols-4">
              <label className="block"><span className="mb-1.5 block text-xs font-medium text-muted">{t('redis-tabs.sourceDatabase')}</span><Input type="number" min={0} max={63} value={opt.sourceDb} onChange={(e) => setOpt({ ...opt, sourceDb: Number(e.target.value) })} /></label>
              <label className="block"><span className="mb-1.5 block text-xs font-medium text-muted">{t('redis-tabs.writeIntoDatabaseOptional')}</span><Input type="number" min={0} max={63} placeholder={String(opt.sourceDb)} value={opt.targetDb} onChange={(e) => setOpt({ ...opt, targetDb: e.target.value })} /></label>
              <label className="block"><span className="mb-1.5 block text-xs font-medium text-muted">{t('redis-tabs.onlyKeysMatching')}</span><Input placeholder="*" value={opt.match} onChange={(e) => setOpt({ ...opt, match: e.target.value })} /></label>
              <label className="mt-6 flex items-center gap-2 text-sm"><input type="checkbox" checked={opt.overwrite} onChange={(e) => setOpt({ ...opt, overwrite: e.target.checked })} />{t('redis-tabs.replaceExistingKeys')}</label>
            </div>
            <Button className="mt-3" disabled={busy} onClick={() => void guard(async () => { await api('POST', `${B(inst.id)}/import/live`, { ...src, user: src.user || undefined, password: src.password || undefined, sourceDb: opt.sourceDb, targetDb: opt.targetDb === '' ? undefined : Number(opt.targetDb), match: opt.match || undefined, overwrite: opt.overwrite }); setNote(t('redis-tabs.copyStartedFollowActivity')); })}>{t('redis-tabs.copyKeys')}</Button>
          </div>
        )}
      </Card>
      <Card>
        <CardTitle>{t('redis-tabs.importEnderiteExport')}</CardTitle>
        <p className="mt-2 text-sm text-muted">{t('redis-tabs.uploadJsonlJsonlGz')}</p>
        <div className="mt-3 grid gap-3 sm:grid-cols-3">
          <label className="block"><span className="mb-1.5 block text-xs font-medium text-muted">{t('redis-tabs.file')}</span><input type="file" aria-label={t('redis-tabs.exportFile')} accept=".jsonl,.gz" className="block w-full text-sm" onChange={(e) => setFile(e.target.files?.[0] ?? null)} /></label>
          <label className="block"><span className="mb-1.5 block text-xs font-medium text-muted">{t('redis-tabs.intoDatabase')}</span><Input type="number" min={0} max={63} value={fileDb} onChange={(e) => setFileDb(Number(e.target.value))} /></label>
          <label className="mt-6 flex items-center gap-2 text-sm"><input type="checkbox" checked={fileOw} onChange={(e) => setFileOw(e.target.checked)} />{t('redis-tabs.replaceExistingKeys')}</label>
        </div>
        <Button className="mt-3" disabled={busy || !file} onClick={() => void guard(async () => { await upload(`${B(inst.id)}/import/file?db=${fileDb}&name=${qs(file!.name)}${fileOw ? '&overwrite=true' : ''}`, file!); setNote(t('redis-tabs.uploadFinishedImportRunning')); setFile(null); })}>{busy ? t('redis-tabs.uploading') : t('redis-tabs.uploadImport')}</Button>
      </Card>
      <Card>
        <CardTitle>{t('redis-tabs.export')}</CardTitle>
        <div className="mt-3 flex items-end gap-3">
          <label className="block w-32"><span className="mb-1.5 block text-xs font-medium text-muted">{t('redis-tabs.database')}</span><Input type="number" min={0} max={63} value={expDb} onChange={(e) => setExpDb(Number(e.target.value))} /></label>
          <Button asChild variant="secondary"><a href={`/api/v1${B(inst.id)}/export?db=${expDb}`}>{t('redis-tabs.downloadJsonlGz')}</a></Button>
        </div>
      </Card>
      {note && <p className="text-sm text-emerald-400">{note}</p>}
      <ErrorText>{error}</ErrorText>
    </div>
  );
}
