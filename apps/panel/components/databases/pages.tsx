'use client';
import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Database as DbIcon, Plus } from 'lucide-react';
import type { DbInstanceDto, NodeDto, SqlUserDto } from '@enderite/shared';
import { api } from '@/lib/api';
import { useAuth } from '@/components/auth-provider';
import { apiBase, KIND_LABEL, type DbKindName } from '@/lib/databases';
import { cn } from '@/lib/utils';
import { useUrlOpen, useUrlParams } from '@/lib/url-state';
import { Button } from '@/components/ui/button';
import { Card, CardTitle } from '@/components/ui/card';
import { ErrorText, Input, Label } from '@/components/ui/input';
import { BackupsCard, ConnectCard, msg, PowerBar, SchedulesCard, SELECT, StateBadge, TasksCard, useInstance, useTasks } from './common';
import { describeMaxConnections, MAX_CONNECTIONS_MARIADB_OWN, MAX_CONNECTIONS_MAX, MAX_CONNECTIONS_MIN, MAX_CONNECTIONS_NEW, parseMaxConnections } from '@/lib/db-connections';
import { SqlAdminTab, SqlConsoleTab, SqlDataTab, SqlImportTab } from './sql-tabs';
import { RedisConsoleTab, RedisImportTab, RedisInfoTab, RedisKeysTab } from './redis-tabs';
import { useT } from '@/components/appearance-provider';

const POLICIES = ['noeviction', 'allkeys-lru', 'allkeys-lfu', 'volatile-lru', 'volatile-lfu', 'volatile-ttl', 'allkeys-random', 'volatile-random'];

// ───────── list + create ─────────
export function DatabaseListPage({ kind }: { kind: DbKindName }) {
  const { t: tx } = useT();
  const { can, me } = useAuth();
  const manage = can(kind === 'MARIADB' ? 'databases.manage' : 'redis.manage');
  const canAdd = manage && !!me?.allDatabases; // someone limited to chosen databases cannot add one
  const router = useRouter();
  const label = KIND_LABEL[kind];
  const [data, setData] = useState<{ instances: DbInstanceDto[]; defaults: { image: string; memoryMb: number; maxConnections?: number | null } } | null>(null);
  const [nodes, setNodes] = useState<NodeDto[]>([]);
  const [error, setError] = useState('');
  const [show, setShow] = useUrlOpen('add');
  const [busy, setBusy] = useState(false);
  const [f, setF] = useState({ hosting: 'MANAGED', name: '', memoryMb: 0, maxConnections: '', maxMemoryPolicy: 'noeviction', appendOnly: true, host: '', port: kind === 'MARIADB' ? 3306 : 6379, adminUser: kind === 'MARIADB' ? 'root' : 'default', adminPassword: '' });
  // The list refreshes itself every few seconds. Its own failure is kept apart from the error of something the administrator
  // just tried, otherwise the next successful refresh would wipe that message before it can be read.
  const [loadError, setLoadError] = useState('');
  const load = useCallback(async () => { try { setData(await api('GET', apiBase(kind))); setLoadError(''); } catch (e) { setLoadError(msg(e)); } }, [kind]);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => { if (manage) api<NodeDto[]>('GET', '/nodes').then(setNodes).catch(() => undefined); }, [manage]);
  const settling = data?.instances.some((i) => i.state === 'CREATING' || i.state === 'STARTING') ?? false;
  useEffect(() => { const t = setInterval(() => void load(), settling ? 2000 : 8000); return () => clearInterval(t); }, [load, settling]);
  const local = nodes.find((n) => n.isLocal);

  const create = async () => {
    setBusy(true); setError('');
    try {
      let maxConnections: number | undefined;
      if (f.hosting === 'MANAGED' && kind === 'MARIADB' && f.maxConnections.trim() !== '') {
        const p = parseMaxConnections(f.maxConnections);
        if (!p.ok) { setError(p.error); setBusy(false); return; }
        maxConnections = p.value;
      }
      const body = f.hosting === 'MANAGED'
        ? { hosting: 'MANAGED', name: f.name, nodeId: local?.id, memoryMb: f.memoryMb || undefined, maxConnections, ...(kind === 'REDIS' ? { maxMemoryPolicy: f.maxMemoryPolicy, appendOnly: f.appendOnly } : {}) }
        : { hosting: 'EXTERNAL', name: f.name, host: f.host, port: f.port, adminUser: f.adminUser, adminPassword: f.adminPassword };
      const r = await api<DbInstanceDto>('POST', apiBase(kind), body);
      router.replace(`${apiBase(kind)}/${r.id}`); // back goes to the list, not to the filled-in form
    } catch (e) { setError(msg(e)); } finally { setBusy(false); }
  };

  return (
    <div className="mx-auto max-w-5xl">
      <div className="flex flex-wrap items-center gap-3">
        <div className="min-w-0 flex-1">
          <h1 className="text-xl font-semibold">{kind === 'MARIADB' ? tx('db-pages.databases') : 'Redis'}</h1>
          <p className="mt-1 text-sm text-muted">{kind === 'MARIADB' ? tx('db-pages.mariadbServersPluginsLike') : tx('db-pages.redisServersCachesCross')}</p>
        </div>
        {canAdd && <Button onClick={() => setShow(!show)}><Plus size={14} />{tx('db-pages.add', { label })}</Button>}
      </div>

      {show && canAdd && (
        <Card className="mt-5">
          <form onSubmit={(e) => { e.preventDefault(); void create(); }}>
            <div className="grid gap-3 sm:grid-cols-2">
              <label className="block"><span className="mb-1.5 block text-xs font-medium text-muted">{tx('db-pages.how')}</span>
                <select className={SELECT} value={f.hosting} onChange={(e) => setF({ ...f, hosting: e.target.value })}>
                  <option value="MANAGED">{tx('db-pages.runDockerEnderite')}</option><option value="EXTERNAL">{tx('db-pages.connectOneAlreadyExists')}</option>
                </select></label>
              <label className="block"><span className="mb-1.5 block text-xs font-medium text-muted">{tx('db-pages.name')}</span><Input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value.toLowerCase() })} placeholder={kind === 'MARIADB' ? 'main' : 'cache'} required /></label>
              {f.hosting === 'MANAGED' ? (<>
                <label className="block"><span className="mb-1.5 block text-xs font-medium text-muted">{tx('db-pages.memoryLimitMb')}</span><Input type="number" min={128} value={f.memoryMb || ''} placeholder={String(data?.defaults.memoryMb ?? '')} onChange={(e) => setF({ ...f, memoryMb: Number(e.target.value) })} /></label>
                {kind === 'MARIADB' && <label className="block"><span className="mb-1.5 block text-xs font-medium text-muted">{tx('db-pages.mostClientsOnce')}</span><Input inputMode="numeric" data-testid="max-connections" value={f.maxConnections} placeholder={String(data?.defaults.maxConnections ?? MAX_CONNECTIONS_NEW)} onChange={(e) => setF({ ...f, maxConnections: e.target.value })} /></label>}
                {kind === 'REDIS' && <>
                  <label className="block"><span className="mb-1.5 block text-xs font-medium text-muted">{tx('db-pages.whenMemoryFull')}</span><select className={SELECT} value={f.maxMemoryPolicy} onChange={(e) => setF({ ...f, maxMemoryPolicy: e.target.value })}>{POLICIES.map((p) => <option key={p}>{p}</option>)}</select></label>
                  <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={f.appendOnly} onChange={(e) => setF({ ...f, appendOnly: e.target.checked })} />{tx('db-pages.saveWritesDiskAppend')}</label></>}
                {!local && <p className="text-sm text-danger sm:col-span-2">{tx('db-pages.noLocalNodeFound')}</p>}
                <p className="text-xs text-muted sm:col-span-2">{tx('db-pages.imageOnlyListensMachine', { image: data?.defaults.image })}</p>
              </>) : (<>
                <label className="block"><span className="mb-1.5 block text-xs font-medium text-muted">{tx('db-pages.host')}</span><Input value={f.host} onChange={(e) => setF({ ...f, host: e.target.value })} placeholder="127.0.0.1" required /></label>
                <label className="block"><span className="mb-1.5 block text-xs font-medium text-muted">{tx('db-pages.port')}</span><Input type="number" value={f.port} onChange={(e) => setF({ ...f, port: Number(e.target.value) })} required /></label>
                <label className="block"><span className="mb-1.5 block text-xs font-medium text-muted">{kind === 'MARIADB' ? tx('db-pages.adminUserNeedsCreate') : tx('db-pages.user')}</span><Input value={f.adminUser} onChange={(e) => setF({ ...f, adminUser: e.target.value })} required /></label>
                <label className="block"><span className="mb-1.5 block text-xs font-medium text-muted">{tx('db-pages.password')}</span><Input type="password" autoComplete="off" value={f.adminPassword} onChange={(e) => setF({ ...f, adminPassword: e.target.value })} /></label>
                <p className="text-xs text-muted sm:col-span-2">{tx('db-pages.connectionTestedWhenYou')}</p>
              </>)}
            </div>
            <div className="mt-4 flex gap-2"><Button type="submit" disabled={busy || !f.name || (f.hosting === 'MANAGED' && !local)}>{busy ? tx('db-pages.adding') : tx('db-pages.add2')}</Button><Button type="button" variant="ghost" onClick={() => setShow(false)}>{tx('common.cancel')}</Button></div>
          </form>
        </Card>
      )}
      <ErrorText>{error || loadError}</ErrorText>

      <div className="mt-5 grid gap-3 sm:grid-cols-2">
        {data?.instances.map((i) => (
          <Link key={i.id} href={`${apiBase(kind)}/${i.id}`} className="rounded-xl border border-border bg-surface p-4 transition-colors hover:bg-surface-2">
            <div className="flex items-center gap-2"><DbIcon size={16} className="text-muted" /><span className="min-w-0 flex-1 truncate font-medium">{i.name}</span><StateBadge state={i.state} /></div>
            <p className="mt-2 text-xs text-muted">{i.hosting === 'MANAGED' ? tx('db-pages.runsDocker') : tx('db-pages.external')} · {i.version ?? label}{i.host ? ` · ${i.host}:${i.port}` : ''}</p>
            {i.lastError && i.state !== 'RUNNING' && <p className="mt-1 truncate text-xs text-danger" title={i.lastError}>{i.lastError}</p>}
          </Link>
        ))}
      </div>
      {data && data.instances.length === 0 && !show && <Card className="mt-5"><p className="text-sm text-muted">{tx('db-pages.noInstancesYet', { label })}{manage ? ` ${tx('db-pages.useAddRunOne', { label })}` : ''}</p></Card>}
    </div>
  );
}

// ───────── settings and removal ─────────
function SettingsCard({ kind, inst, reload }: { kind: DbKindName; inst: DbInstanceDto; reload: () => Promise<void> }) {
  const { t } = useT();
  const { can } = useAuth();
  const router = useRouter();
  const [f, setF] = useState({ name: inst.name, memoryMb: inst.memoryMb ?? 0, maxConnections: inst.maxConnections == null ? '' : String(inst.maxConnections), cpuPercent: inst.cpuPercent ?? 100, maxMemoryPolicy: inst.maxMemoryPolicy ?? 'noeviction', appendOnly: inst.appendOnly, host: inst.host ?? '', port: inst.port ?? 0, adminUser: inst.adminUser, adminPassword: '' });
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState('');
  const [purge, setPurge] = useState(false);
  if (!can(kind === 'MARIADB' ? 'databases.manage' : 'redis.manage')) return null;
  const managed = inst.hosting === 'MANAGED';
  const stopped = inst.state === 'STOPPED';
  const save = async () => {
    setBusy(true); setError(''); setSaved(false);
    try {
      // only a MariaDB limit that was typed and differs from the stored one is sent (an empty field on an old instance stays unset)
      let maxConnections: number | undefined;
      if (managed && stopped && kind === 'MARIADB' && f.maxConnections.trim() !== '') {
        const p = parseMaxConnections(f.maxConnections);
        if (!p.ok) { setError(p.error); setBusy(false); return; }
        if (p.value !== inst.maxConnections) maxConnections = p.value;
      }
      await api('PATCH', `${apiBase(kind)}/${inst.id}`, managed
        ? { name: f.name, ...(stopped ? { memoryMb: f.memoryMb, cpuPercent: f.cpuPercent, ...(maxConnections !== undefined ? { maxConnections } : {}), ...(kind === 'REDIS' ? { maxMemoryPolicy: f.maxMemoryPolicy, appendOnly: f.appendOnly } : {}) } : {}) }
        : { name: f.name, host: f.host, port: f.port, adminUser: f.adminUser, ...(f.adminPassword ? { adminPassword: f.adminPassword } : {}) });
      setSaved(true); await reload();
    } catch (e) { setError(msg(e)); } finally { setBusy(false); }
  };
  const remove = async () => {
    setBusy(true); setError('');
    try { await api('DELETE', `${apiBase(kind)}/${inst.id}?confirm=${encodeURIComponent(confirm)}${managed && purge ? '&purge=true' : ''}`); router.push(apiBase(kind)); } catch (e) { setError(msg(e)); setBusy(false); }
  };
  return (
    <div className="space-y-4">
      <Card>
        <CardTitle>{t('db-pages.settings')}</CardTitle>
        <form className="mt-3 grid gap-3 sm:grid-cols-2" onSubmit={(e) => { e.preventDefault(); void save(); }}>
          <label className="block"><span className="mb-1.5 block text-xs font-medium text-muted">{t('db-pages.name')}</span><Input value={f.name} onChange={(e) => setF({ ...f, name: e.target.value.toLowerCase() })} /></label>
          {managed ? (<>
            <label className="block"><span className="mb-1.5 block text-xs font-medium text-muted">{t('db-pages.memoryLimitMb')}</span><Input type="number" min={128} disabled={!stopped} value={f.memoryMb} onChange={(e) => setF({ ...f, memoryMb: Number(e.target.value) })} /></label>
            <label className="block"><span className="mb-1.5 block text-xs font-medium text-muted">{t('db-pages.cpuLimitOneCore')}</span><Input type="number" min={10} disabled={!stopped} value={f.cpuPercent} onChange={(e) => setF({ ...f, cpuPercent: Number(e.target.value) })} /></label>
            {kind === 'MARIADB' && <label className="block sm:col-span-2"><span className="mb-1.5 block text-xs font-medium text-muted">{t('db-pages.mostClientsOnceMax')}</span>
              <Input inputMode="numeric" data-testid="max-connections" className="max-w-xs" disabled={!stopped} value={f.maxConnections} placeholder={describeMaxConnections(null)} onChange={(e) => setF({ ...f, maxConnections: e.target.value })} />
              <span className="mt-1 block text-xs text-muted">{t('db-pages.nowFromClientFinds', { describeMaxConnections: describeMaxConnections(inst.maxConnections), maxConnectionsMin: MAX_CONNECTIONS_MIN, maxConnectionsMax: MAX_CONNECTIONS_MAX.toLocaleString('en-US'), maxConnectionsMariadbOwn: MAX_CONNECTIONS_MARIADB_OWN })}</span></label>}
            {kind === 'REDIS' && <>
              <label className="block"><span className="mb-1.5 block text-xs font-medium text-muted">{t('db-pages.whenMemoryFull')}</span><select className={SELECT} disabled={!stopped} value={f.maxMemoryPolicy} onChange={(e) => setF({ ...f, maxMemoryPolicy: e.target.value })}>{POLICIES.map((p) => <option key={p}>{p}</option>)}</select></label>
              <label className="flex items-center gap-2 text-sm"><input type="checkbox" disabled={!stopped} checked={f.appendOnly} onChange={(e) => setF({ ...f, appendOnly: e.target.checked })} />{t('db-pages.appendOnlyFile')}</label></>}
            {!stopped && <p className="text-xs text-muted sm:col-span-2">{kind === 'REDIS' ? t('db-pages.stopToChangeRedis') : t('db-pages.stopToChangeMariadb')} {t('db-pages.renameKeepsAddress')}</p>}
          </>) : (<>
            <label className="block"><span className="mb-1.5 block text-xs font-medium text-muted">{t('db-pages.host')}</span><Input value={f.host} onChange={(e) => setF({ ...f, host: e.target.value })} /></label>
            <label className="block"><span className="mb-1.5 block text-xs font-medium text-muted">{t('db-pages.port')}</span><Input type="number" value={f.port} onChange={(e) => setF({ ...f, port: Number(e.target.value) })} /></label>
            <label className="block"><span className="mb-1.5 block text-xs font-medium text-muted">{t('db-pages.user')}</span><Input value={f.adminUser} onChange={(e) => setF({ ...f, adminUser: e.target.value })} /></label>
            <label className="block"><span className="mb-1.5 block text-xs font-medium text-muted">{t('db-pages.newPasswordLeaveEmpty')}</span><Input type="password" autoComplete="off" value={f.adminPassword} onChange={(e) => setF({ ...f, adminPassword: e.target.value })} /></label>
          </>)}
          <div className="sm:col-span-2"><Button type="submit" disabled={busy}>{t('common.save')}</Button>{saved && <span className="ml-3 text-sm text-emerald-400">{t('db-pages.saved')}</span>}</div>
        </form>
        <ErrorText>{error}</ErrorText>
      </Card>
      <Card className="border-danger/30">
        <CardTitle className="text-danger">{t('db-pages.remove')}</CardTitle>
        <p className="mt-2 text-sm text-muted">{managed ? t('db-pages.removesContainerFromEnderite') : t('db-pages.forgetsConnectionExternalServer')}</p>
        {managed && <label className="mt-2 flex items-center gap-2 text-sm"><input type="checkbox" checked={purge} onChange={(e) => setPurge(e.target.checked)} />{t('db-pages.alsoDeleteItsData')}</label>}
        <div className="mt-3 flex flex-wrap items-end gap-3"><label className="block w-64"><span className="mb-1.5 block text-xs font-medium text-muted">{t('db-pages.typeConfirm', { name: inst.name })}</span><Input value={confirm} onChange={(e) => setConfirm(e.target.value)} /></label><Button variant="danger" disabled={busy || confirm !== inst.name} onClick={() => void remove()}>{t('db-pages.remove')}</Button></div>
      </Card>
    </div>
  );
}

function LogsCard({ kind, inst }: { kind: DbKindName; inst: DbInstanceDto }) {
  const { t } = useT();
  const [lines, setLines] = useState<string[] | null>(null);
  const [error, setError] = useState('');
  const load = useCallback(async () => { try { setLines((await api<{ lines: string[] }>('GET', `${apiBase(kind)}/${inst.id}/logs?tail=300`)).lines); setError(''); } catch (e) { setError(msg(e)); } }, [kind, inst.id]);
  useEffect(() => { void load(); }, [load]);
  return (
    <Card>
      <div className="flex items-center"><CardTitle className="flex-1">{t('db-pages.serverLog')}</CardTitle><Button size="sm" variant="ghost" onClick={() => void load()}>{t('db-pages.refresh')}</Button></div>
      <pre className="mt-3 max-h-96 overflow-auto rounded-md bg-bg p-3 text-xs text-muted">{lines ? (lines.length ? lines.join('\n') : t('db-pages.noOutput')) : t('common.loading')}</pre>
      <ErrorText>{error}</ErrorText>
    </Card>
  );
}

// ───────── detail ─────────
type Tab = 'databases' | 'data' | 'sql' | 'info' | 'keys' | 'console' | 'import' | 'backups' | 'connect' | 'logs' | 'settings';

export function DatabaseDetailPage({ kind, id }: { kind: DbKindName; id: string }) {
  const { t: tx } = useT();
  const { can } = useAuth();
  const { inst, error, reload } = useInstance(kind, id);
  const { tasks, error: taskError, reload: reloadTasks, running, finishedTick } = useTasks(kind, id);
  const url = useUrlParams();
  const tab = url.get('tab');
  const [users, setUsers] = useState<SqlUserDto[]>([]);
  const [names, setNames] = useState<string[]>([]);
  const manage = can(kind === 'MARIADB' ? 'databases.manage' : 'redis.manage');
  const query = can(kind === 'MARIADB' ? 'databases.query' : 'redis.query');
  const write = can(kind === 'MARIADB' ? 'databases.edit' : 'redis.edit');
  // Names offered when picking what to back up or schedule.
  useEffect(() => {
    if (inst?.state !== 'RUNNING' || !manage) return;
    if (kind === 'MARIADB') api<{ name: string; system: boolean }[]>('GET', `/databases/${id}/databases`).then((d) => setNames(d.filter((x) => !x.system).map((x) => x.name))).catch(() => undefined);
    else api<{ databases: { db: number }[] }>('GET', `/redis/${id}/info`).then((i) => setNames(i.databases.map((d) => `db${d.db}`))).catch(() => undefined);
  }, [kind, id, inst?.state, manage, finishedTick]);
  useEffect(() => { if (finishedTick) void reload(); }, [finishedTick, reload]);

  if (!inst) return <div className="mx-auto max-w-5xl">{error ? <ErrorText>{error}</ErrorText> : <p className="text-sm text-muted">{tx('common.loading')}</p>}</div>;
  const tabs: [Tab, string, boolean][] = kind === 'MARIADB'
    ? [['databases', tx('db-pages.databasesUsers'), true], ['data', tx('db-pages.data'), query], ['sql', tx('db-pages.sqlConsole'), write], ['import', tx('db-pages.importExport'), manage], ['backups', tx('db-pages.backups'), manage], ['connect', tx('db-pages.connect'), true], ['logs', tx('db-pages.logs'), manage && inst.hosting === 'MANAGED'], ['settings', tx('db-pages.settings'), manage]]
    : [['info', tx('db-pages.overview'), true], ['keys', tx('db-pages.keys'), query], ['console', tx('db-pages.console'), write], ['import', tx('db-pages.importExport'), manage], ['backups', tx('db-pages.backups'), manage], ['connect', tx('db-pages.connect'), true], ['logs', tx('db-pages.logs'), manage && inst.hosting === 'MANAGED'], ['settings', tx('db-pages.settings'), manage]];
  const visible = tabs.filter((t) => t[2]);
  const current = visible.some((t) => t[0] === tab) ? tab : visible[0]?.[0];
  const afterTask = () => { void reloadTasks(); };

  return (
    <div className="mx-auto max-w-6xl space-y-4">
      <div>
        <Link href={apiBase(kind)} className="text-xs text-muted hover:text-fg">← {kind === 'MARIADB' ? tx('db-pages.databases') : 'Redis'}</Link>
        <div className="mt-1 flex flex-wrap items-center gap-3">
          <h1 className="text-xl font-semibold">{inst.name}</h1><StateBadge state={inst.state} />
          <span className="text-sm text-muted">{inst.hosting === 'MANAGED' ? tx('db-pages.runsDocker') : tx('db-pages.external')}{inst.version ? ` · ${KIND_LABEL[kind]} ${inst.version}` : ''}{inst.node ? ` · ${inst.node.name}` : ''}</span>
          <div className="ml-auto"><PowerBar kind={kind} inst={inst} reload={reload} /></div>
        </div>
        {inst.lastError && inst.state !== 'RUNNING' && inst.state !== 'STOPPED' && <ErrorText>{inst.lastError}</ErrorText>}
      </div>

      <div className="flex gap-1 overflow-x-auto border-b border-border" role="tablist">
        {visible.map(([k, label]) => <button key={k} role="tab" aria-selected={current === k} onClick={() => { if (k !== current) url.only({ tab: k === visible[0]?.[0] ? null : k }); }} className={cn('shrink-0 border-b-2 px-3 py-2 text-sm transition-colors', current === k ? 'border-accent text-fg' : 'border-transparent text-muted hover:text-fg')}>{label}</button>)}
      </div>

      <TasksCard kind={kind} id={id} tasks={tasks} reload={reloadTasks} error={taskError} />

      {current === 'databases' && <SqlAdminTab inst={inst} onChange={() => void reload()} users={users} setUsers={setUsers} />}
      {current === 'data' && <SqlDataTab inst={inst} />}
      {current === 'sql' && <SqlConsoleTab inst={inst} />}
      {current === 'info' && <RedisInfoTab inst={inst} />}
      {current === 'keys' && <RedisKeysTab inst={inst} />}
      {current === 'console' && <RedisConsoleTab inst={inst} />}
      {current === 'import' && (kind === 'MARIADB' ? <SqlImportTab inst={inst} onTask={afterTask} /> : <RedisImportTab inst={inst} onTask={afterTask} />)}
      {current === 'backups' && <><BackupsCard kind={kind} inst={inst} tasksRunning={running} refresh={tasks?.map((t) => `${t.id}${t.status}`).join(',') ?? ''} onTask={afterTask} databases={names} /><SchedulesCard kind={kind} inst={inst} databases={names} /></>}
      {current === 'connect' && <ConnectCard kind={kind} inst={inst} users={users} />}
      {current === 'logs' && <LogsCard kind={kind} inst={inst} />}
      {current === 'settings' && <SettingsCard kind={kind} inst={inst} reload={reload} />}
    </div>
  );
}
