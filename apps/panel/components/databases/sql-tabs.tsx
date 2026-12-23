'use client';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowDown, ArrowUp, ChevronLeft, ChevronRight, Download, Pencil, Plus, Trash2 } from 'lucide-react';
import type { DbInstanceDto, DbTaskDto, SqlColumnDto, SqlDatabaseDto, SqlIndexDto, SqlResultDto, SqlTableDto, SqlUserDto } from '@enderite/shared';
import { api, upload } from '@/lib/api';
import { useAuth } from '@/components/auth-provider';
import { cellIsLong, cellText, columnEditable, FILTER_OPS, isBinary, lastPage, looksDestructive, pageSummary, rowKey } from '@/lib/databases';
import { cn, formatBytes } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Card, CardTitle } from '@/components/ui/card';
import { ErrorText, Input, Label } from '@/components/ui/input';
import { CopyButton, msg, SELECT } from './common';
import { useDialogs } from '@/components/ui/dialogs';
import { useT } from '@/components/appearance-provider';
import { rich } from '@/lib/i18n/rich';
import { useBackLayer } from '@/lib/back-layer';
import { pageNumber, useUrlParams, useUrlState } from '@/lib/url-state';

const B = (id: string) => `/databases/${id}`;
const q = encodeURIComponent;

interface Created { user: string; host: string; password: string }
function Secret({ c, onClose }: { c: Created; onClose: () => void }) {
  const { t } = useT();
  return (
    <div className="mt-3 rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-sm">
      <p className="font-medium">{t('sql-tabs.savePasswordNow')}</p>
      <p className="mt-1 text-xs text-muted">{rich(t('sql-tabs.userCodeCodeYou'), { code: (c) => <code className="text-fg">{c}</code> }, { user: c.user })}</p>
      <div className="mt-2 flex items-center gap-2"><code className="rounded bg-bg px-2 py-1">{c.password}</code><CopyButton text={c.password} /><Button size="sm" variant="ghost" onClick={onClose}>{t('common.done')}</Button></div>
    </div>
  );
}

// ───────── databases and users ─────────
type Pick = { dbs: string[]; all: boolean };
const hasPick = (p: Pick) => p.all || p.dbs.length > 0;
const pickBody = (p: Pick) => (p.all ? { allDatabases: true } : p.dbs.length ? { databases: p.dbs } : {});

/** Choose one, several or all databases (all = every database that exists now; system schemas are never included). */
function DbPicker({ label, dbs, value, onChange }: { label: string; dbs: string[]; value: Pick; onChange: (v: Pick) => void }) {
  const { t } = useT();
  return (
    <fieldset className="block min-w-0">
      <legend className="mb-1.5 text-xs font-medium text-muted">{label}</legend>
      <div className="max-h-32 space-y-1 overflow-auto rounded-md border border-border bg-surface p-2 text-sm">
        <label className="flex items-center gap-2 font-medium"><input type="checkbox" checked={value.all} onChange={(e) => onChange({ dbs: [], all: e.target.checked })} />{t('sql-tabs.allDatabases')}</label>
        {dbs.map((d) => (
          <label key={d} className="flex items-center gap-2"><input type="checkbox" disabled={value.all} checked={value.all || value.dbs.includes(d)} onChange={(e) => onChange({ all: false, dbs: e.target.checked ? [...value.dbs, d] : value.dbs.filter((x) => x !== d) })} />{d}</label>
        ))}
        {dbs.length === 0 && <p className="text-muted">{t('sql-tabs.noDatabasesYet')}</p>}
      </div>
      {value.all && <p className="mt-1 text-xs text-muted">{t('sql-tabs.everyDatabaseExistsNow')}</p>}
    </fieldset>
  );
}

export function SqlAdminTab({ inst, onChange, users, setUsers }: { inst: DbInstanceDto; onChange: () => void; users: SqlUserDto[]; setUsers: (u: SqlUserDto[]) => void }) {
  const { t } = useT();
  const { confirm: ask, prompt: askText } = useDialogs();
  const { can } = useAuth();
  const manage = can('databases.manage');
  const running = inst.state === 'RUNNING';
  const [dbs, setDbs] = useState<SqlDatabaseDto[] | null>(null);
  const [error, setError] = useState('');
  const [name, setName] = useState('');
  const [withUser, setWithUser] = useState(true);
  const [secret, setSecret] = useState<Created | null>(null);
  const [busy, setBusy] = useState(false);
  const [nu, setNu] = useState<{ user: string; pick: Pick; access: string }>({ user: '', pick: { dbs: [], all: false }, access: 'all' });
  const [grant, setGrant] = useState<{ user: string; host: string; pick: Pick; access: string }>({ user: '', host: '%', pick: { dbs: [], all: false }, access: 'readwrite' });
  const load = useCallback(async () => {
    if (!running) return;
    try { const [d, u] = await Promise.all([api<SqlDatabaseDto[]>('GET', `${B(inst.id)}/databases`), api<SqlUserDto[]>('GET', `${B(inst.id)}/users`)]); setDbs(d); setUsers(u); setError(''); } catch (e) { setError(msg(e)); }
  }, [inst.id, running, setUsers]);
  useEffect(() => { void load(); }, [load]);
  const act = async (f: () => Promise<unknown>) => { setBusy(true); setError(''); try { await f(); await load(); onChange(); } catch (e) { setError(msg(e)); } finally { setBusy(false); } };
  if (!running) return <Card><p className="text-sm text-muted">{t('sql-tabs.startInstanceManageIts')}</p></Card>;
  const user = dbs?.filter((d) => !d.system) ?? [];
  return (
    <div className="space-y-4">
      <Card>
        <CardTitle>{t('sql-tabs.databases')}</CardTitle>
        {dbs && (
          <div className="mt-3 overflow-x-auto"><table className="w-full text-left text-sm">
            <thead className="text-xs text-muted"><tr><th className="py-1.5 pr-3 font-medium">{t('sql-tabs.name')}</th><th className="pr-3 font-medium">{t('sql-tabs.tables')}</th><th className="pr-3 font-medium">{t('sql-tabs.size')}</th><th className="pr-3 font-medium">{t('sql-tabs.collation')}</th><th /></tr></thead>
            <tbody className="divide-y divide-border">
              {dbs.map((d) => (
                <tr key={d.name}><td className="py-2 pr-3 font-medium">{d.name}{d.system && <span className="ml-2 text-xs font-normal text-muted">{t('common.system')}</span>}</td><td className="pr-3 text-muted">{d.tables}</td><td className="pr-3 text-muted">{formatBytes(d.sizeBytes)}</td><td className="pr-3 text-muted">{d.collation}</td>
                  <td className="text-right">{manage && !d.system && <Button size="icon" variant="ghost" aria-label={t('sql-tabs.drop', { name: d.name })} disabled={busy} onClick={() => void askText({ title: t('sql-tabs.delete', { name: d.name }), body: t('sql-tabs.deletesEverythingGood', { name: d.name }), label: t('sql-tabs.typeItsNameConfirm'), confirm: t('common.delete'), danger: true }).then((c) => { if (c !== null) void act(() => api('DELETE', `${B(inst.id)}/databases?database=${q(d.name)}&confirm=${q(c)}`)); })}><Trash2 size={14} /></Button>}</td></tr>
              ))}
            </tbody></table></div>
        )}
        {manage && (
          <form className="mt-4 flex flex-wrap items-end gap-3" onSubmit={(e) => { e.preventDefault(); void act(async () => { const r = await api<{ name: string; user: Created | null }>('POST', `${B(inst.id)}/databases`, { name, createUser: withUser }); setName(''); if (r.user) setSecret(r.user); }); }}>
            <label className="block min-w-48 flex-1"><span className="mb-1.5 block text-xs font-medium text-muted">{t('sql-tabs.newDatabase')}</span><Input value={name} onChange={(e) => setName(e.target.value)} placeholder="luckperms" required /></label>
            <label className="flex h-9 items-center gap-2 text-sm"><input type="checkbox" checked={withUser} onChange={(e) => setWithUser(e.target.checked)} />{t('sql-tabs.alsoCreateUserSame')}</label>
            <Button type="submit" disabled={busy || !name}><Plus size={14} />{t('common.create')}</Button>
          </form>
        )}
        {secret && <Secret c={secret} onClose={() => setSecret(null)} />}
      </Card>

      <Card>
        <CardTitle>{t('sql-tabs.users')}</CardTitle>
        {users.length === 0 ? <p className="mt-3 text-sm text-muted">{t('sql-tabs.noUsersBesidesSystem')}</p> : (
          <div className="mt-3 overflow-x-auto"><table className="w-full text-left text-sm">
            <thead className="text-xs text-muted"><tr><th className="py-1.5 pr-3 font-medium">{t('sql-tabs.user')}</th><th className="pr-3 font-medium">{t('sql-tabs.access')}</th><th /></tr></thead>
            <tbody className="divide-y divide-border">
              {users.map((u) => (
                <tr key={`${u.user}@${u.host}`}><td className="py-2 pr-3"><span className="font-medium">{u.user}</span><span className="text-muted">@{u.host}</span></td><td className="pr-3 text-muted">{u.databases.length ? u.databases.join(', ') : 'nothing'}</td>
                  <td className="whitespace-nowrap text-right">{manage && <>
                    <Button size="sm" variant="ghost" disabled={busy} onClick={() => void act(async () => { setSecret(await api<Created>('POST', `${B(inst.id)}/users/password`, { user: u.user, host: u.host })); })}>{t('sql-tabs.newPassword')}</Button>
                    <Button size="icon" variant="ghost" aria-label={t('sql-tabs.drop2', { user: u.user })} disabled={busy} onClick={() => void ask({ title: t('sql-tabs.deleteUser'), body: t('sql-tabs.pluginsUsingWillStop', { user: u.user, host: u.host }), confirm: t('common.delete'), danger: true }).then((yes) => { if (yes) void act(() => api('POST', `${B(inst.id)}/users/drop`, { user: u.user, host: u.host })); })}><Trash2 size={14} /></Button></>}</td></tr>
              ))}
            </tbody></table></div>
        )}
        {manage && (
          <div className="mt-4 grid gap-4 lg:grid-cols-2">
            <form className="rounded-lg border border-border bg-bg p-4" onSubmit={(e) => { e.preventDefault(); void act(async () => { setSecret(await api<Created>('POST', `${B(inst.id)}/users`, { user: nu.user, ...pickBody(nu.pick), access: hasPick(nu.pick) ? nu.access : undefined })); setNu({ user: '', pick: { dbs: [], all: false }, access: 'all' }); }); }}>
              <p className="text-sm font-medium">{t('sql-tabs.newUser')}</p>
              <div className="mt-3 grid gap-3 sm:grid-cols-3">
                <label className="block"><span className="mb-1.5 block text-xs font-medium text-muted">{t('sql-tabs.name')}</span><Input value={nu.user} onChange={(e) => setNu({ ...nu, user: e.target.value })} required /></label>
                <DbPicker label={t('sql-tabs.databasesOptional')} dbs={user.map((d) => d.name)} value={nu.pick} onChange={(pick) => setNu({ ...nu, pick })} />
                <label className="block"><span className="mb-1.5 block text-xs font-medium text-muted">{t('sql-tabs.access2')}</span><select className={SELECT} value={nu.access} onChange={(e) => setNu({ ...nu, access: e.target.value })} disabled={!hasPick(nu.pick)}><option value="all">{t('sql-tabs.full')}</option><option value="readwrite">{t('sql-tabs.readWrite')}</option><option value="readonly">{t('sql-tabs.readOnly')}</option></select></label>
              </div>
              <Button className="mt-3" size="sm" type="submit" disabled={busy || !nu.user}>{t('sql-tabs.createUser')}</Button>
            </form>
            <form className="rounded-lg border border-border bg-bg p-4" onSubmit={(e) => { e.preventDefault(); void act(() => api('POST', `${B(inst.id)}/users/grant`, { user: grant.user, host: grant.host, access: grant.access, ...pickBody(grant.pick) })); }}>
              <p className="text-sm font-medium">{t('sql-tabs.changeUserSAccess')}</p>
              <div className="mt-3 grid gap-3 sm:grid-cols-3">
                <label className="block"><span className="mb-1.5 block text-xs font-medium text-muted">{t('sql-tabs.user')}</span><select className={SELECT} value={`${grant.user}@${grant.host}`} onChange={(e) => { const [u, h] = e.target.value.split('@') as [string, string]; setGrant({ ...grant, user: u, host: h }); }} required><option value="@%">{t('sql-tabs.choose')}</option>{users.map((u) => <option key={`${u.user}@${u.host}`} value={`${u.user}@${u.host}`}>{u.user}@{u.host}</option>)}</select></label>
                <DbPicker label={t('sql-tabs.databases')} dbs={user.map((d) => d.name)} value={grant.pick} onChange={(pick) => setGrant({ ...grant, pick })} />
                <label className="block"><span className="mb-1.5 block text-xs font-medium text-muted">{t('sql-tabs.access2')}</span><select className={SELECT} value={grant.access} onChange={(e) => setGrant({ ...grant, access: e.target.value })}><option value="all">{t('sql-tabs.full')}</option><option value="readwrite">{t('sql-tabs.readWrite')}</option><option value="readonly">{t('sql-tabs.readOnly')}</option><option value="none">{t('sql-tabs.removeAccess')}</option></select></label>
              </div>
              <Button className="mt-3" size="sm" type="submit" disabled={busy || !grant.user || !hasPick(grant.pick)}>{t('sql-tabs.apply')}</Button>
            </form>
          </div>
        )}
      </Card>
      <ErrorText>{error}</ErrorText>
    </div>
  );
}

// ───────── data editor ─────────
interface Described { columns: SqlColumnDto[]; indexes: SqlIndexDto[]; primaryKey: string[]; createSql: string; kind: 'TABLE' | 'VIEW'; editable: boolean }
interface Browsed { columns: string[]; rows: unknown[][]; total: number; totalExact: boolean; primaryKey: string[]; editable: boolean; page: number; pageSize: number }
interface Flt { column: string; op: string; value: string }

/** Choosing a database and a table. What is chosen lives in the address, so going back steps through it. */
export function SqlDataTab({ inst }: { inst: DbInstanceDto }) {
  const { t: tx } = useT();
  const url = useUrlParams();
  const [dbs, setDbs] = useState<SqlDatabaseDto[]>([]);
  const db = url.get('db') ?? dbs[0]?.name ?? '';
  const [tables, setTables] = useState<SqlTableDto[]>([]);
  const table = url.get('table') ?? '';
  const [pageSize, setPageSize] = useState(50);
  const [error, setError] = useState('');
  const running = inst.state === 'RUNNING';

  useEffect(() => { if (!running) return; api<SqlDatabaseDto[]>('GET', `${B(inst.id)}/databases`).then((d) => setDbs(d.filter((x) => !x.system))).catch((e) => setError(msg(e))); }, [inst.id, running]);
  useEffect(() => {
    setTables([]);
    if (!db || !running) return;
    let live = true;
    api<SqlTableDto[]>('GET', `${B(inst.id)}/tables?database=${q(db)}`).then((r) => { if (live) { setTables(r); setError(''); } }).catch((e) => { if (live) setError(msg(e)); });
    return () => { live = false; };
  }, [db, inst.id, running]);

  if (!running) return <Card><p className="text-sm text-muted">{tx('sql-tabs.startInstanceBrowseIts')}</p></Card>;
  return (
    <div className="grid gap-4 lg:grid-cols-[14rem_minmax(0,1fr)]">
      <Card className="p-3">
        <Label>{tx('sql-tabs.database')}</Label>
        <select aria-label={tx('sql-tabs.database')} className={SELECT} value={db} onChange={(e) => url.only({ tab: 'data', db: e.target.value })}>{dbs.length === 0 && <option value="">{tx('sql-tabs.noDatabases')}</option>}{dbs.map((d) => <option key={d.name}>{d.name}</option>)}</select>
        <ul className="mt-3 max-h-[60vh] space-y-0.5 overflow-auto">
          {tables.map((t) => (
            <li key={t.name}><button onClick={() => { if (t.name !== table) url.only({ tab: 'data', db, table: t.name }); }} className={cn('flex w-full items-center justify-between gap-2 rounded-md px-2 py-1.5 text-left text-sm', table === t.name ? 'bg-surface-2' : 'text-muted hover:bg-surface-2 hover:text-fg')}>
              <span className="truncate">{t.name}</span><span className="shrink-0 text-xs text-muted">{t.kind === 'VIEW' ? 'view' : t.rows !== null ? t.rows.toLocaleString('en-US') : ''}</span></button></li>
          ))}
          {db && tables.length === 0 && <li className="px-2 py-1.5 text-sm text-muted">{tx('sql-tabs.noTables')}</li>}
        </ul>
      </Card>

      <div className="min-w-0 space-y-3">
        {!table ? <Card><p className="text-sm text-muted">{tx('sql-tabs.chooseTableSeeIts')}</p></Card> : (
          <SqlTable key={`${db}/${table}`} inst={inst} db={db} table={table} pageSize={pageSize} setPageSize={setPageSize} />
        )}
        <ErrorText>{error}</ErrorText>
      </div>
    </div>
  );
}

/** The rows and the structure of one table. */
function SqlTable({ inst, db, table, pageSize, setPageSize }: { inst: DbInstanceDto; db: string; table: string; pageSize: number; setPageSize: (n: number) => void }) {
  const { t: tx, tn } = useT();
  const { confirm: ask } = useDialogs();
  const { can } = useAuth();
  const canQuery = can('databases.query');
  const url = useUrlParams();
  const page = pageNumber(url.get('page'));
  const setPage = (n: number, mode: 'push' | 'replace' = 'push') => url.set({ page: n > 1 ? String(n) : null }, mode);
  const [view, setView] = useUrlState<'rows' | 'structure'>('view', 'rows', ['rows', 'structure']);
  const [desc, setDesc] = useState<Described | null>(null);
  const [data, setData] = useState<Browsed | null>(null);
  const [sort, setSort] = useState<{ column: string; dir: 'asc' | 'desc' } | null>(null);
  const [filters, setFilters] = useState<Flt[]>([]);
  const [applied, setApplied] = useState<Flt[]>([]);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [edit, setEdit] = useState<{ mode: 'insert' | 'update'; row: number; values: Record<string, { v: string; isNull: boolean }>; orig: Record<string, unknown> } | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const request = useRef(0);
  useBackLayer(() => setEdit(null), edit !== null);

  useEffect(() => { api<Described>('GET', `${B(inst.id)}/table?database=${q(db)}&table=${q(table)}`).then(setDesc).catch((e) => setError(msg(e))); }, [table, db, inst.id]);
  // a row being edited is found by its place on the page, so another page ends the edit
  useEffect(() => { setEdit(null); }, [page]);

  const browse = useCallback(async () => {
    const mine = ++request.current;
    try {
      const r = await api<Browsed>('POST', `${B(inst.id)}/rows/browse`, { database: db, table, page, pageSize, sort: sort?.column, dir: sort?.dir, filters: applied.map((f) => ({ column: f.column, op: f.op, value: f.value })) });
      if (mine !== request.current) return; // going back and forth quickly: only the newest answer counts
      setData(r); setError(''); setSelected(new Set());
    } catch (e) { if (mine === request.current) setError(msg(e)); }
  }, [inst.id, db, table, page, pageSize, sort, applied]);
  useEffect(() => { void browse(); }, [browse]);

  const editable = !!data?.editable && desc?.kind === 'TABLE' && canQuery;
  const colMeta = useMemo(() => new Map((desc?.columns ?? []).map((c) => [c.name, c])), [desc]);
  const act = async (f: () => Promise<unknown>) => { setBusy(true); setError(''); try { await f(); await browse(); } catch (e) { setError(msg(e)); } finally { setBusy(false); } };

  const startEdit = (i: number) => {
    if (!data) return;
    const row = data.rows[i]!; const values: Record<string, { v: string; isNull: boolean }> = {}; const orig: Record<string, unknown> = {};
    data.columns.forEach((c, ci) => { const raw = row[ci]; orig[c] = raw; values[c] = { v: raw === null || isBinary(raw) ? '' : String(raw), isNull: raw === null }; });
    setEdit({ mode: 'update', row: i, values, orig });
  };
  const startInsert = () => {
    const values: Record<string, { v: string; isNull: boolean }> = {};
    for (const c of desc?.columns ?? []) values[c.name] = { v: '', isNull: false };
    setEdit({ mode: 'insert', row: -1, values, orig: {} });
  };
  const save = () => {
    if (!edit || !data) return;
    void act(async () => {
      if (edit.mode === 'update') {
        const set: Record<string, unknown> = {};
        for (const [c, st] of Object.entries(edit.values)) {
          const meta = colMeta.get(c); if (!meta || !columnEditable(meta)) continue;
          const next = st.isNull ? null : st.v; const was = edit.orig[c];
          if (next !== (was === null ? null : String(was))) set[c] = next;
        }
        if (Object.keys(set).length === 0) { setEdit(null); return; }
        await api('PUT', `${B(inst.id)}/rows`, { database: db, table, key: rowKey(data.columns, data.rows[edit.row]!, data.primaryKey), set });
      } else {
        const values: Record<string, unknown> = {};
        for (const [c, st] of Object.entries(edit.values)) {
          const meta = colMeta.get(c); if (!meta || !columnEditable(meta)) continue;
          if (st.isNull) values[c] = null; else if (st.v !== '') values[c] = st.v; // empty = let the column default apply
        }
        await api('POST', `${B(inst.id)}/rows`, { database: db, table, values });
      }
      setEdit(null);
    });
  };
  const removeSelected = async () => {
    if (!data || selected.size === 0) return;
    if (!(await ask({ title: tn('sql-tabs.deleteRows', selected.size), body: tx('sql-tabs.fromCannotUndone', { table }), confirm: tx('common.delete'), danger: true }))) return;
    void act(() => api('POST', `${B(inst.id)}/rows/delete`, { database: db, table, keys: [...selected].map((i) => rowKey(data.columns, data.rows[i]!, data.primaryKey)) }));
  };
  const toggleSort = (c: string) => { setPage(1, 'replace'); setSort((s) => (s?.column !== c ? { column: c, dir: 'asc' } : s.dir === 'asc' ? { column: c, dir: 'desc' } : null)); };

  return (
    <>
      <Card className="p-4">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="text-base font-medium">{table}</h3>
          <div className="ml-2 flex rounded-md border border-border text-xs">{(['rows', 'structure'] as const).map((v) => <button key={v} onClick={() => setView(v)} className={cn('px-3 py-1.5 capitalize', view === v ? 'bg-surface-2' : 'text-muted')}>{v}</button>)}</div>
          <div className="ml-auto flex gap-2">
            {editable && selected.size > 0 && <Button size="sm" variant="danger" disabled={busy} onClick={removeSelected}><Trash2 size={14} />{tx('sql-tabs.delete2', { size: selected.size })}</Button>}
            {editable && <Button size="sm" disabled={busy} onClick={startInsert}><Plus size={14} />{tx('sql-tabs.insertRow')}</Button>}
          </div>
        </div>
        {data && !data.editable && desc?.kind === 'TABLE' && <p className="mt-2 text-xs text-muted">{tx('sql-tabs.tableHasNoPrimary')}</p>}
        {desc?.kind === 'VIEW' && <p className="mt-2 text-xs text-muted">{tx('sql-tabs.viewsReadOnlyHere')}</p>}

        {view === 'structure' && desc && (
          <div className="mt-4 space-y-4">
            <div className="overflow-x-auto"><table className="w-full text-left text-sm"><thead className="text-xs text-muted"><tr>{[tx('sql-tabs.column'), tx('sql-tabs.type'), tx('sql-tabs.null'), tx('sql-tabs.key'), tx('sql-tabs.default'), tx('sql-tabs.extra')].map((h) => <th key={h} className="py-1.5 pr-3 font-medium">{h}</th>)}</tr></thead>
              <tbody className="divide-y divide-border">{desc.columns.map((c) => <tr key={c.name}><td className="py-1.5 pr-3 font-medium">{c.name}</td><td className="pr-3 font-mono text-xs">{c.type}</td><td className="pr-3">{c.nullable ? 'yes' : 'no'}</td><td className="pr-3">{c.key}</td><td className="pr-3 font-mono text-xs text-muted">{c.default ?? 'NULL'}</td><td className="pr-3 text-muted">{c.extra}</td></tr>)}</tbody></table></div>
            {desc.indexes.length > 0 && <div><p className="text-xs font-medium text-muted">{tx('sql-tabs.indexes')}</p><ul className="mt-1 text-sm">{desc.indexes.map((i) => <li key={i.name}><span className="font-medium">{i.name}</span> <span className="text-muted">({i.columns.join(', ')}){i.unique ? ` ${tx('sql-tabs.unique')}` : ''} · {i.type}</span></li>)}</ul></div>}
            <div><div className="flex items-center justify-between"><p className="text-xs font-medium text-muted">{tx('sql-tabs.createStatement')}</p><CopyButton text={desc.createSql} /></div><pre className="mt-1 max-h-72 overflow-auto rounded-md bg-bg p-3 text-xs">{desc.createSql}</pre></div>
          </div>
        )}

        {view === 'rows' && (<>
          <form className="mt-4 space-y-2" onSubmit={(e) => { e.preventDefault(); setPage(1, 'replace'); setApplied(filters.filter((f) => f.column)); }}>
            {filters.map((f, i) => (
              <div key={i} className="flex flex-wrap gap-2">
                <select aria-label={tx('sql-tabs.filterColumn')} className={cn(SELECT, 'w-40')} value={f.column} onChange={(e) => setFilters(filters.map((x, j) => (j === i ? { ...x, column: e.target.value } : x)))}>{(data?.columns ?? []).map((c) => <option key={c}>{c}</option>)}</select>
                <select aria-label={tx('sql-tabs.filterOperator')} className={cn(SELECT, 'w-36')} value={f.op} onChange={(e) => setFilters(filters.map((x, j) => (j === i ? { ...x, op: e.target.value } : x)))}>{FILTER_OPS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</select>
                {FILTER_OPS.find((o) => o.value === f.op)?.needsValue && <Input aria-label={tx('sql-tabs.filterValue')} className="w-48" value={f.value} onChange={(e) => setFilters(filters.map((x, j) => (j === i ? { ...x, value: e.target.value } : x)))} />}
                <Button type="button" size="icon" variant="ghost" aria-label={tx('sql-tabs.removeFilter')} onClick={() => { const n = filters.filter((_, j) => j !== i); setFilters(n); setApplied(n); setPage(1, 'replace'); }}><Trash2 size={14} /></Button>
              </div>
            ))}
            <div className="flex gap-2">
              <Button type="button" size="sm" variant="secondary" onClick={() => setFilters([...filters, { column: data?.columns[0] ?? '', op: 'eq', value: '' }])}><Plus size={14} />{tx('sql-tabs.filter')}</Button>
              {filters.length > 0 && <Button type="submit" size="sm">{tx('sql-tabs.apply')}</Button>}
            </div>
          </form>

          {data && (
            <div className="mt-3 overflow-x-auto rounded-lg border border-border">
              <table className="w-full text-left text-sm">
                <thead className="bg-surface-2 text-xs text-muted"><tr>
                  {editable && <th className="w-8 px-2 py-2"><input type="checkbox" aria-label={tx('sql-tabs.selectAllRows')} checked={selected.size === data.rows.length && data.rows.length > 0} onChange={(e) => setSelected(e.target.checked ? new Set(data.rows.map((_, i) => i)) : new Set())} /></th>}
                  {editable && <th className="w-8" />}
                  {data.columns.map((c) => <th key={c} className="whitespace-nowrap px-3 py-2 font-medium"><button className="inline-flex items-center gap-1 hover:text-fg" onClick={() => toggleSort(c)}>{c}{data.primaryKey.includes(c) && <span title={tx('sql-tabs.primaryKey')}>🔑</span>}{sort?.column === c && (sort.dir === 'asc' ? <ArrowUp size={12} /> : <ArrowDown size={12} />)}</button></th>)}
                </tr></thead>
                <tbody className="divide-y divide-border">
                  {data.rows.map((r, i) => (
                    <tr key={i} className="hover:bg-surface-2/50">
                      {editable && <td className="px-2"><input type="checkbox" aria-label={tx('sql-tabs.selectRow', { value: i + 1 })} checked={selected.has(i)} onChange={() => setSelected((s) => { const n = new Set(s); if (n.has(i)) n.delete(i); else n.add(i); return n; })} /></td>}
                      {editable && <td><button className="p-1 text-muted hover:text-fg" aria-label={tx('sql-tabs.editRow', { value: i + 1 })} onClick={() => startEdit(i)}><Pencil size={13} /></button></td>}
                      {r.map((v, ci) => <td key={ci} className={cn('max-w-xs px-3 py-1.5 align-top', v === null && 'italic text-muted', isBinary(v) && 'text-muted')} title={cellIsLong(v) ? String(v) : undefined}><span className={cn('block', cellIsLong(v) ? 'max-h-16 overflow-hidden whitespace-pre-wrap break-words' : 'truncate')}>{cellText(v)}</span></td>)}
                    </tr>
                  ))}
                  {data.rows.length === 0 && <tr><td colSpan={data.columns.length + 2} className="px-3 py-6 text-center text-muted">{applied.length ? tx('sql-tabs.noRowsMatchFilters') : tx('sql-tabs.tableEmpty')}</td></tr>}
                </tbody>
              </table>
            </div>
          )}
          {data && (
            <div className="mt-3 flex flex-wrap items-center gap-3 text-sm">
              <span className="text-muted">{pageSummary(data.page, data.pageSize, data.total, data.rows.length, data.totalExact)}</span>
              <div className="ml-auto flex items-center gap-2">
                <select aria-label={tx('sql-tabs.rowsPerPage')} className={cn(SELECT, 'w-24')} value={pageSize} onChange={(e) => { setPageSize(Number(e.target.value)); setPage(1, 'replace'); }}>{[25, 50, 100, 250, 500].map((n) => <option key={n} value={n}>{tx('sql-tabs.page', { n })}</option>)}</select>
                <Button size="icon" variant="secondary" aria-label={tx('sql-tabs.previousPage')} disabled={page <= 1} onClick={() => setPage(page - 1)}><ChevronLeft size={14} /></Button>
                <span className="text-xs text-muted">{page} / {lastPage(data.total, pageSize)}</span>
                <Button size="icon" variant="secondary" aria-label={tx('sql-tabs.nextPage')} disabled={page >= lastPage(data.total, pageSize)} onClick={() => setPage(page + 1)}><ChevronRight size={14} /></Button>
              </div>
            </div>
          )}
        </>)}

        {edit && desc && (
          <div className="mt-4 rounded-lg border border-accent/40 bg-bg p-4" role="dialog" aria-label={edit.mode === 'insert' ? tx('sql-tabs.insertRow') : tx('sql-tabs.editRow2')}>
            <p className="text-sm font-medium">{edit.mode === 'insert' ? tx('sql-tabs.insertRowInto', { table }) : tx('sql-tabs.editRow3', { table })}</p>
            <div className="mt-3 grid gap-3 sm:grid-cols-2">
              {desc.columns.map((c) => {
                const st = edit.values[c.name] ?? { v: '', isNull: false }; const ok = columnEditable(c); const long = c.type.toLowerCase().includes('text') || cellIsLong(st.v);
                return (
                  <div key={c.name}>
                    <Label>{c.name} <span className="font-normal opacity-70">{c.type}{c.key === 'PRI' ? ` ${tx('sql-tabs.key2')}` : ''}{c.extra ? ` · ${c.extra}` : ''}</span></Label>
                    {long ? <textarea aria-label={c.name} rows={3} disabled={!ok || st.isNull} className="w-full rounded-md border border-border bg-bg px-3 py-2 text-sm disabled:opacity-50" value={st.v} onChange={(e) => setEdit({ ...edit, values: { ...edit.values, [c.name]: { ...st, v: e.target.value } } })} />
                      : <Input aria-label={c.name} disabled={!ok || st.isNull} value={st.v} placeholder={edit.mode === 'insert' && c.default !== null ? tx('sql-tabs.default2', { default: c.default }) : edit.mode === 'insert' && c.extra.includes('auto_increment') ? 'auto' : ''} onChange={(e) => setEdit({ ...edit, values: { ...edit.values, [c.name]: { ...st, v: e.target.value } } })} />}
                    {ok && c.nullable && <label className="mt-1 flex items-center gap-1.5 text-xs text-muted"><input type="checkbox" checked={st.isNull} onChange={(e) => setEdit({ ...edit, values: { ...edit.values, [c.name]: { ...st, isNull: e.target.checked } } })} />NULL</label>}
                    {!ok && <p className="mt-1 text-xs text-muted">{tx('sql-tabs.editableHere')}</p>}
                  </div>
                );
              })}
            </div>
            {edit.mode === 'insert' && <p className="mt-2 text-xs text-muted">{tx('sql-tabs.emptyFieldsUseColumn')}</p>}
            <div className="mt-3 flex gap-2"><Button size="sm" disabled={busy} onClick={save}>{edit.mode === 'insert' ? tx('sql-tabs.insert') : tx('sql-tabs.saveChanges')}</Button><Button size="sm" variant="ghost" onClick={() => setEdit(null)}>{tx('common.cancel')}</Button></div>
          </div>
        )}
      </Card>
      <ErrorText>{error}</ErrorText>
    </>
  );
}

// ───────── SQL console ─────────
export function SqlConsoleTab({ inst }: { inst: DbInstanceDto }) {
  const { t } = useT();
  const { confirm: ask } = useDialogs();
  const [dbs, setDbs] = useState<SqlDatabaseDto[]>([]);
  const [db, setDb] = useState('');
  const [sql, setSql] = useState('SELECT VERSION();');
  const [result, setResult] = useState<SqlResultDto | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [history, setHistory] = useState<string[]>([]);
  const running = inst.state === 'RUNNING';
  useEffect(() => { if (running) api<SqlDatabaseDto[]>('GET', `${B(inst.id)}/databases`).then((d) => setDbs(d.filter((x) => !x.system))).catch((e) => setError(msg(e))); }, [inst.id, running]);
  const run = async () => {
    const warn = looksDestructive(sql);
    if (warn && !(await ask({ title: t('sql-tabs.runStatement'), body: warn, confirm: t('sql-tabs.runAnyway'), danger: true }))) return;
    setBusy(true); setError('');
    try { setResult(await api<SqlResultDto>('POST', `${B(inst.id)}/sql`, { database: db || undefined, sql })); setHistory((h) => [sql, ...h.filter((x) => x !== sql)].slice(0, 15)); } catch (e) { setError(msg(e)); setResult(null); } finally { setBusy(false); }
  };
  if (!running) return <Card><p className="text-sm text-muted">{t('sql-tabs.startInstanceRunSql')}</p></Card>;
  return (
    <div className="space-y-4">
      <Card>
        <div className="flex flex-wrap items-end gap-3">
          <label className="block w-56"><span className="mb-1.5 block text-xs font-medium text-muted">{t('sql-tabs.database')}</span><select className={SELECT} value={db} onChange={(e) => setDb(e.target.value)}><option value="">{t('sql-tabs.noneSelected')}</option>{dbs.map((d) => <option key={d.name}>{d.name}</option>)}</select></label>
          <Button disabled={busy || !sql.trim()} onClick={() => void run()}>{busy ? t('sql-tabs.running') : t('sql-tabs.run')}</Button>
          <span className="pb-2 text-xs text-muted">{t('sql-tabs.oneStatementPerRun')}</span>
        </div>
        <textarea aria-label="SQL" spellCheck={false} className="mt-3 h-44 w-full rounded-md border border-border bg-bg p-3 font-mono text-sm" value={sql} onChange={(e) => setSql(e.target.value)} onKeyDown={(e) => { if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); void run(); } }} />
        {history.length > 0 && <div className="mt-2 flex flex-wrap gap-1.5">{history.map((h) => <button key={h} className="max-w-56 truncate rounded-md border border-border px-2 py-1 font-mono text-xs text-muted hover:text-fg" onClick={() => setSql(h)} title={h}>{h.replace(/\s+/g, ' ')}</button>)}</div>}
        <ErrorText>{error}</ErrorText>
      </Card>
      {result && (
        <Card className="p-4">
          <p className="text-xs text-muted">{result.columns.length ? `${result.rows.length} row${result.rows.length === 1 ? '' : 's'}${result.truncated ? ` ${t('sql-tabs.moreRowsExistLimited')}` : ''}` : `${result.affectedRows ?? 0} row${result.affectedRows === 1 ? '' : 's'} affected${result.insertId ? t('sql-tabs.insertId', { insertId: result.insertId }) : ''}`} {t('sql-tabs.ms', { ms: result.ms })}</p>
          {result.columns.length > 0 && (
            <div className="mt-3 overflow-x-auto rounded-lg border border-border"><table className="w-full text-left text-sm">
              <thead className="bg-surface-2 text-xs text-muted"><tr>{result.columns.map((c, i) => <th key={i} className="whitespace-nowrap px-3 py-2 font-medium">{c}</th>)}</tr></thead>
              <tbody className="divide-y divide-border">{result.rows.map((r, i) => <tr key={i}>{r.map((v, ci) => <td key={ci} className={cn('max-w-xs truncate px-3 py-1.5', v === null && 'italic text-muted')}>{cellText(v)}</td>)}</tr>)}</tbody>
            </table></div>
          )}
        </Card>
      )}
    </div>
  );
}

// ───────── import / export ─────────
export function SqlImportTab({ inst, onTask }: { inst: DbInstanceDto; onTask: () => void }) {
  const { t, tn } = useT();
  const { can } = useAuth();
  const manage = can('databases.manage');
  const [src, setSrc] = useState({ host: '', port: 3306, user: 'root', password: '' });
  const [probe, setProbe] = useState<{ version: string; databases: { name: string; tables: number; sizeBytes: number }[] } | null>(null);
  const [sel, setSel] = useState<string[]>([]);
  const [opts, setOpts] = useState({ overwrite: false, copyUsers: false, targetName: '' });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [fileDb, setFileDb] = useState('');
  const [fileOverwrite, setFileOverwrite] = useState(false);
  const [dbs, setDbs] = useState<SqlDatabaseDto[]>([]);
  const [exportDb, setExportDb] = useState('');
  const [structureOnly, setStructureOnly] = useState(false);
  const [note, setNote] = useState('');
  const running = inst.state === 'RUNNING';
  useEffect(() => { if (running) api<SqlDatabaseDto[]>('GET', `${B(inst.id)}/databases`).then((d) => { const u = d.filter((x) => !x.system); setDbs(u); setExportDb((c) => c || u[0]?.name || ''); }).catch(() => undefined); }, [inst.id, running]);
  if (!manage) return <Card><p className="text-sm text-muted">{t('sql-tabs.youNeedDatabasesManage')}</p></Card>;
  if (!running) return <Card><p className="text-sm text-muted">{t('sql-tabs.startInstanceFirst')}</p></Card>;
  const guard = async (f: () => Promise<unknown>) => { setBusy(true); setError(''); setNote(''); try { await f(); onTask(); } catch (e) { setError(msg(e)); } finally { setBusy(false); } };
  const renameBlocked = opts.targetName && opts.copyUsers;
  return (
    <div className="space-y-4">
      <Card>
        <CardTitle>{t('sql-tabs.copyFromAnotherMariadb')}</CardTitle>
        <p className="mt-2 text-sm text-muted">{t('sql-tabs.enterCredentialsServerHas')}</p>
        <form className="mt-4 grid gap-3 sm:grid-cols-4" onSubmit={(e) => { e.preventDefault(); void guard(async () => { setProbe(null); const r = await api<NonNullable<typeof probe>>('POST', '/databases/probe', src); setProbe(r); setSel([]); }); }}>
          <label className="block"><span className="mb-1.5 block text-xs font-medium text-muted">{t('sql-tabs.host')}</span><Input value={src.host} onChange={(e) => setSrc({ ...src, host: e.target.value })} placeholder={t('sql-tabs.127001')} required /></label>
          <label className="block"><span className="mb-1.5 block text-xs font-medium text-muted">{t('sql-tabs.port')}</span><Input type="number" value={src.port} onChange={(e) => setSrc({ ...src, port: Number(e.target.value) })} required /></label>
          <label className="block"><span className="mb-1.5 block text-xs font-medium text-muted">{t('sql-tabs.user')}</span><Input value={src.user} onChange={(e) => setSrc({ ...src, user: e.target.value })} required /></label>
          <label className="block"><span className="mb-1.5 block text-xs font-medium text-muted">{t('sql-tabs.password')}</span><Input type="password" autoComplete="off" value={src.password} onChange={(e) => setSrc({ ...src, password: e.target.value })} /></label>
          <div className="sm:col-span-4"><Button type="submit" variant="secondary" disabled={busy}>{t('sql-tabs.connectListDatabases')}</Button></div>
        </form>
        {probe && (
          <div className="mt-4">
            <p className="text-sm">{t('sql-tabs.connectedMariadbMysqlPick', { version: probe.version })}</p>
            <ul className="mt-2 grid gap-1.5 sm:grid-cols-2">
              {probe.databases.map((d) => (
                <li key={d.name}><label className={cn('flex cursor-pointer items-center gap-2 rounded-md border px-3 py-2 text-sm', sel.includes(d.name) ? 'border-accent bg-accent/10' : 'border-border')}>
                  <input type="checkbox" checked={sel.includes(d.name)} onChange={() => setSel((s) => (s.includes(d.name) ? s.filter((x) => x !== d.name) : [...s, d.name]))} /><span className="font-medium">{d.name}</span><span className="ml-auto text-xs text-muted">{t('sql-tabs.tables2', { tables: d.tables, formatBytes: formatBytes(d.sizeBytes) })}</span></label></li>
              ))}
              {probe.databases.length === 0 && <li className="text-sm text-muted">{t('sql-tabs.serverHasNoUser')}</li>}
            </ul>
            <div className="mt-3 space-y-2 text-sm">
              <label className="flex items-center gap-2"><input type="checkbox" checked={opts.copyUsers} onChange={(e) => setOpts({ ...opts, copyUsers: e.target.checked })} />{t('sql-tabs.alsoCopyUsersHave')}</label>
              <label className="flex items-center gap-2"><input type="checkbox" checked={opts.overwrite} onChange={(e) => setOpts({ ...opts, overwrite: e.target.checked })} />{t('sql-tabs.replaceDatabasesAlreadyExist')}</label>
              {sel.length === 1 && <label className="block max-w-xs"><span className="mb-1.5 block text-xs font-medium text-muted">{t('sql-tabs.nameDifferentlyHereOptional')}</span><Input value={opts.targetName} onChange={(e) => setOpts({ ...opts, targetName: e.target.value })} placeholder={sel[0]} /></label>}
              {renameBlocked && <p className="text-xs text-danger">{t('sql-tabs.copyingUsersPossibleTogether')}</p>}
            </div>
            <Button className="mt-3" disabled={busy || sel.length === 0 || !!renameBlocked} onClick={() => void guard(async () => { await api<DbTaskDto>('POST', `${B(inst.id)}/import/live`, { ...src, databases: sel, overwrite: opts.overwrite, copyUsers: opts.copyUsers, targetName: sel.length === 1 && opts.targetName ? opts.targetName : undefined }); setNote(t('sql-tabs.copyStartedFollowActivity')); })}>{sel.length ? tn('sql-tabs.copyDatabases', sel.length) : t('sql-tabs.copyDatabase')}</Button>
          </div>
        )}
      </Card>

      <Card>
        <CardTitle>{t('sql-tabs.importSqlFile')}</CardTitle>
        <p className="mt-2 text-sm text-muted">{t('sql-tabs.uploadDumpFromMysqldump')}</p>
        <div className="mt-3 grid gap-3 sm:grid-cols-3">
          <label className="block"><span className="mb-1.5 block text-xs font-medium text-muted">{t('sql-tabs.file')}</span><input type="file" aria-label={t('sql-tabs.sqlFile')} accept=".sql,.gz" className="block w-full text-sm" onChange={(e) => { const f = e.target.files?.[0] ?? null; setFile(f); if (f && !fileDb) setFileDb(f.name.replace(/\.(sql|gz|sql\.gz)$/gi, '').replace(/[^A-Za-z0-9_$-]/g, '_').slice(0, 64)); }} /></label>
          <label className="block"><span className="mb-1.5 block text-xs font-medium text-muted">{t('sql-tabs.intoDatabase')}</span><Input value={fileDb} onChange={(e) => setFileDb(e.target.value)} placeholder={t('sql-tabs.databaseName')} list="sql-dbs" /><datalist id="sql-dbs">{dbs.map((d) => <option key={d.name} value={d.name} />)}</datalist></label>
          <label className="mt-6 flex items-center gap-2 text-sm"><input type="checkbox" checked={fileOverwrite} onChange={(e) => setFileOverwrite(e.target.checked)} />{t('sql-tabs.replaceIfHasTables')}</label>
        </div>
        <Button className="mt-3" disabled={busy || !file || !fileDb} onClick={() => void guard(async () => { await upload(`${B(inst.id)}/import/file?database=${q(fileDb)}&name=${q(file!.name)}${fileOverwrite ? '&overwrite=true' : ''}`, file!); setNote(t('sql-tabs.uploadFinishedImportRunning')); setFile(null); })}>{busy ? t('sql-tabs.uploading') : t('sql-tabs.uploadImport')}</Button>
      </Card>

      <Card>
        <CardTitle>{t('sql-tabs.export')}</CardTitle>
        <div className="mt-3 flex flex-wrap items-end gap-3">
          <label className="block w-56"><span className="mb-1.5 block text-xs font-medium text-muted">{t('sql-tabs.database')}</span><select className={SELECT} value={exportDb} onChange={(e) => setExportDb(e.target.value)}>{dbs.map((d) => <option key={d.name}>{d.name}</option>)}</select></label>
          <label className="flex h-9 items-center gap-2 text-sm"><input type="checkbox" checked={structureOnly} onChange={(e) => setStructureOnly(e.target.checked)} />{t('sql-tabs.structureOnly')}</label>
          <Button asChild variant="secondary" className={cn(!exportDb && 'pointer-events-none opacity-50')}><a href={`/api/v1${B(inst.id)}/export?database=${q(exportDb)}${structureOnly ? '&structureOnly=true' : ''}`}><Download size={14} />{t('sql-tabs.downloadSqlGz')}</a></Button>
        </div>
      </Card>
      {note && <p className="text-sm text-emerald-400">{note}</p>}
      <ErrorText>{error}</ErrorText>
    </div>
  );
}
