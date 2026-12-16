'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Check, Copy, Download, Eye, Lock, LockOpen, Play, RotateCw, Square, Trash2, X } from 'lucide-react';
import type { DbBackupDto, DbInstanceDto, DbScheduleDto, DbTaskDto, Paginated, ServerDto } from '@enderite/shared';
import { api } from '@/lib/api';
import { useAuth } from '@/components/auth-provider';
import { anyTaskRunning, apiBase, CRON_PRESETS, cronProblem, isSettling, snippets, STATE_TEXT, type Conn, type DbKindName } from '@/lib/databases';
import { cn, formatBytes, timeAgo } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Card, CardTitle } from '@/components/ui/card';
import { ErrorText, Input, Label } from '@/components/ui/input';
import { useDialogs } from '@/components/ui/dialogs';
import { useT } from '@/components/appearance-provider';
import { rich } from '@/lib/i18n/rich';

export const SELECT = 'h-9 w-full rounded-md border border-border bg-bg px-3 text-sm';
export const msg = (e: unknown): string => (e instanceof Error ? e.message : String(e));

/** Polls an instance: quickly while it is starting, slowly otherwise. */
export function useInstance(kind: DbKindName, id: string) {
  const [inst, setInst] = useState<DbInstanceDto | null>(null);
  const [error, setError] = useState('');
  const load = useCallback(async () => {
    try { setInst(await api<DbInstanceDto>('GET', `${apiBase(kind)}/${id}`)); setError(''); } catch (e) { setError(msg(e)); }
  }, [kind, id]);
  useEffect(() => { void load(); }, [load]);
  const fast = inst ? isSettling(inst.state) : false;
  useEffect(() => { const t = setInterval(() => void load(), fast ? 1500 : 6000); return () => clearInterval(t); }, [load, fast]);
  return { inst, error, reload: load };
}

export function StateBadge({ state }: { state: DbInstanceDto['state'] }) {
  const s = STATE_TEXT[state];
  const tone = { ok: 'bg-emerald-500/15 text-emerald-400', warn: 'bg-amber-500/15 text-amber-400', bad: 'bg-danger/15 text-danger', idle: 'bg-surface-2 text-muted', busy: 'bg-accent/15 text-accent' }[s.tone];
  return <span className={cn('inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-xs font-medium', tone)}><span className={cn('h-1.5 w-1.5 rounded-full bg-current', s.tone === 'busy' && 'animate-pulse')} />{s.label}</span>;
}

export function CopyButton({ text, label }: { text: string; label?: string }) {
  const { t } = useT();
  const [done, setDone] = useState(false);
  const [err, setErr] = useState(false);
  return (
    <Button type="button" variant="ghost" size="sm" onClick={() => { navigator.clipboard.writeText(text).then(() => { setDone(true); setErr(false); setTimeout(() => setDone(false), 1500); }, () => setErr(true)); }}>
      {done ? <Check size={14} /> : <Copy size={14} />}{err ? t('db-common.copyFailed') : done ? t('db-common.copied') : label ?? t('db-common.copy')}
    </Button>
  );
}

export function PowerBar({ kind, inst, reload }: { kind: DbKindName; inst: DbInstanceDto; reload: () => Promise<void> }) {
  const { t } = useT();
  const { can } = useAuth();
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  if (inst.hosting !== 'MANAGED' || !can(kind === 'MARIADB' ? 'databases.manage' : 'redis.manage')) return null;
  const run = async (action: 'start' | 'stop' | 'restart' | 'kill') => {
    setBusy(action); setError('');
    try { await api('POST', `${apiBase(kind)}/${inst.id}/power`, { action }); await reload(); } catch (e) { setError(msg(e)); } finally { setBusy(''); }
  };
  const running = inst.state === 'RUNNING' || inst.state === 'STARTING';
  return (
    <div>
      <div className="flex flex-wrap gap-2">
        {!running && <Button size="sm" disabled={!!busy || inst.state === 'CREATING'} onClick={() => void run('start')}><Play size={14} />{t('db-common.start')}</Button>}
        {running && <Button size="sm" variant="secondary" disabled={!!busy} onClick={() => void run('restart')}><RotateCw size={14} />{t('db-common.restart')}</Button>}
        {running && <Button size="sm" variant="secondary" disabled={!!busy} onClick={() => void run('stop')}><Square size={14} />{t('db-common.stop')}</Button>}
        {running && <Button size="sm" variant="danger" disabled={!!busy} onClick={() => void run('kill')}>{t('db-common.kill')}</Button>}
      </div>
      <ErrorText>{error}</ErrorText>
    </div>
  );
}

// ───────── tasks ─────────
export function useTasks(kind: DbKindName, id: string) {
  const [tasks, setTasks] = useState<DbTaskDto[] | null>(null);
  const [error, setError] = useState('');
  const prevRunning = useRef(false);
  const [finishedTick, setFinishedTick] = useState(0);
  const load = useCallback(async () => {
    try {
      const t = await api<DbTaskDto[]>('GET', `${apiBase(kind)}/${id}/tasks`);
      setTasks(t);
      const r = anyTaskRunning(t);
      if (prevRunning.current && !r) setFinishedTick((n) => n + 1);
      prevRunning.current = r;
    } catch (e) { setError(msg(e)); }
  }, [kind, id]);
  useEffect(() => { void load(); }, [load]);
  const running = tasks ? anyTaskRunning(tasks) : false;
  useEffect(() => { if (!running) return; const t = setInterval(() => void load(), 1200); return () => clearInterval(t); }, [running, load]);
  return { tasks, error, reload: load, running, finishedTick };
}

export function TasksCard({ kind, id, tasks, reload, error }: { kind: DbKindName; id: string; tasks: DbTaskDto[] | null; reload: () => Promise<void>; error: string }) {
  const { t: tx } = useT();
  const { can } = useAuth();
  const [open, setOpen] = useState('');
  const [err, setErr] = useState('');
  const cancel = async (t: DbTaskDto) => { try { await api('POST', `${apiBase(kind)}/${id}/tasks/${t.id}/cancel`); await reload(); } catch (e) { setErr(msg(e)); } };
  const manage = can(kind === 'MARIADB' ? 'databases.manage' : 'redis.manage');
  if (!tasks) return null;
  if (tasks.length === 0 && !error) return null;
  return (
    <Card>
      <CardTitle>{tx('db-common.activity')}</CardTitle>
      <ul className="mt-3 divide-y divide-border">
        {tasks.slice(0, 8).map((t) => (
          <li key={t.id} className="py-2.5">
            <div className="flex items-center gap-3">
              <span className={cn('h-2 w-2 shrink-0 rounded-full', t.status === 'RUNNING' ? 'animate-pulse bg-accent' : t.status === 'SUCCEEDED' ? 'bg-emerald-400' : 'bg-danger')} />
              <button className="min-w-0 flex-1 truncate text-left text-sm hover:underline" onClick={() => setOpen(open === t.id ? '' : t.id)}>{t.title}</button>
              <span className="shrink-0 text-xs text-muted">{t.status === 'RUNNING' ? `${t.progress}%` : t.status === 'SUCCEEDED' ? 'done' : 'failed'} · {timeAgo(t.startedAt)}</span>
              {t.status === 'RUNNING' && manage && <Button size="sm" variant="ghost" onClick={() => void cancel(t)}><X size={14} />{tx('common.cancel')}</Button>}
            </div>
            {t.status === 'RUNNING' && <div className="mt-2 h-1 overflow-hidden rounded bg-surface-2"><div className="h-full bg-accent transition-all" style={{ width: `${t.progress}%` }} /></div>}
            {t.error && <p className="mt-1.5 text-xs text-danger">{t.error}</p>}
            {open === t.id && <pre className="mt-2 max-h-56 overflow-auto rounded-md bg-bg p-3 text-xs text-muted">{t.log.length ? t.log.join('\n') : tx('db-common.noOutputYet')}</pre>}
          </li>
        ))}
      </ul>
      <ErrorText>{error || err}</ErrorText>
    </Card>
  );
}

// ───────── backups ─────────
/** `refresh` changes whenever a task starts or ends, so the list follows backups that finish between polls. */
export function BackupsCard({ kind, inst, tasksRunning, refresh, onTask, databases }: { kind: DbKindName; inst: DbInstanceDto; tasksRunning: boolean; refresh: string; onTask: () => void; databases: string[] }) {
  const { t } = useT();
  const { confirm: ask } = useDialogs();
  const { can } = useAuth();
  const manage = can(kind === 'MARIADB' ? 'databases.manage' : 'redis.manage');
  const base = `${apiBase(kind)}/${inst.id}`;
  const [list, setList] = useState<DbBackupDto[] | null>(null);
  const [error, setError] = useState('');
  const [picked, setPicked] = useState<string[]>([]);
  const [restoreFor, setRestoreFor] = useState<DbBackupDto | null>(null);
  const [target, setTarget] = useState('');
  const [overwrite, setOverwrite] = useState(false);
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => { try { setList(await api<DbBackupDto[]>('GET', `${base}/backups`)); } catch (e) { setError(msg(e)); } }, [base]);
  useEffect(() => { void load(); }, [load, refresh]);
  const act = async (f: () => Promise<unknown>) => { setBusy(true); setError(''); try { await f(); await load(); onTask(); } catch (e) { setError(msg(e)); } finally { setBusy(false); } };
  const available = inst.state === 'RUNNING';
  return (
    <Card>
      <CardTitle>{t('db-common.backups')}</CardTitle>
      {manage && (
        <div className="mt-3 flex flex-wrap items-end gap-3">
          {databases.length > 0 && (
            <div className="min-w-48 flex-1">
              <Label>{kind === 'MARIADB' ? t('db-common.databasesNonePickedAll') : t('db-common.redisDatabasesNonePicked')}</Label>
              <div className="flex max-h-24 flex-wrap gap-1.5 overflow-auto">
                {databases.map((d) => (
                  <label key={d} className={cn('cursor-pointer rounded-md border px-2 py-1 text-xs', picked.includes(d) ? 'border-accent bg-accent/10' : 'border-border')}>
                    <input type="checkbox" className="sr-only" checked={picked.includes(d)} onChange={() => setPicked((p) => (p.includes(d) ? p.filter((x) => x !== d) : [...p, d]))} />{d}
                  </label>
                ))}
              </div>
            </div>
          )}
          <Button disabled={busy || tasksRunning || !available} onClick={() => void act(() => api('POST', `${base}/backups`, kind === 'MARIADB' ? { databases: picked } : { databases: picked.map((p) => Number(p.replace(/^db/, ''))) }))}>{t('db-common.backUpNow')}</Button>
        </div>
      )}
      {!available && manage && <p className="mt-2 text-xs text-muted">{t('db-common.instanceHasRunningTake')}</p>}
      {list && list.length === 0 && <p className="mt-4 text-sm text-muted">{t('db-common.noBackupsYetBackups')}</p>}
      {list && list.length > 0 && (
        <div className="mt-4 overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="text-xs text-muted"><tr><th className="py-1.5 pr-3 font-medium">{kind === 'MARIADB' ? t('db-common.database') : t('db-common.contents')}</th><th className="pr-3 font-medium">{t('db-common.size')}</th><th className="pr-3 font-medium">{t('db-common.taken')}</th><th className="pr-3 font-medium">{t('db-common.source')}</th><th /></tr></thead>
            <tbody className="divide-y divide-border">
              {list.map((b) => (
                <tr key={b.id}>
                  <td className="py-2 pr-3"><span className="font-medium">{b.databaseName}</span>{b.locked && <Lock size={12} className="ml-1.5 inline text-muted" aria-label={t('db-common.locked')} />}</td>
                  <td className="pr-3 text-muted">{formatBytes(b.sizeBytes)}</td><td className="pr-3 text-muted" title={b.sha256}>{timeAgo(b.createdAt)}</td><td className="pr-3 text-muted">{b.source}</td>
                  <td className="whitespace-nowrap py-1 text-right">
                    <Button asChild variant="ghost" size="icon" aria-label={t('db-common.downloadBackup')}><a href={`/api/v1${base}/backups/${b.id}/download`}><Download size={14} /></a></Button>
                    {manage && <>
                      <Button variant="ghost" size="icon" aria-label={b.locked ? t('db-common.unlockBackup') : t('db-common.lockBackup')} title={b.locked ? t('db-common.unlockRetentionMayDelete') : t('db-common.lockNeverDeletedAutomatically')} onClick={() => void act(() => api('PATCH', `${base}/backups/${b.id}`, { locked: !b.locked }))}>{b.locked ? <LockOpen size={14} /> : <Lock size={14} />}</Button>
                      <Button variant="ghost" size="sm" disabled={!available || tasksRunning} onClick={() => { setRestoreFor(b); setTarget(''); setOverwrite(false); }}>{t('db-common.restore')}</Button>
                      <Button variant="ghost" size="icon" aria-label={t('db-common.deleteBackup')} onClick={() => void ask({ title: t('db-common.deleteBackup2'), body: t('db-common.backup', { databaseName: b.databaseName }), confirm: t('common.delete'), danger: true }).then((yes) => { if (yes) void act(() => api('DELETE', `${base}/backups/${b.id}`)); })}><Trash2 size={14} /></Button>
                    </>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {restoreFor && (
        <div className="mt-4 rounded-lg border border-border bg-bg p-4">
          <p className="text-sm font-medium">{t('db-common.restore2', { databaseName: restoreFor.databaseName })}</p>
          <div className="mt-3 grid gap-3 sm:grid-cols-2">
            <label className="block"><span className="mb-1.5 block text-xs font-medium text-muted">{kind === 'MARIADB' ? t('db-common.restoreIntoDatabaseEmpty') : t('db-common.restoreIntoRedisDatabase')}</span><Input value={target} onChange={(e) => setTarget(e.target.value)} placeholder={restoreFor.databaseName} /></label>
            <label className="mt-6 flex items-center gap-2 text-sm"><input type="checkbox" checked={overwrite} onChange={(e) => setOverwrite(e.target.checked)} />{t('db-common.replaceExistingData')}</label>
          </div>
          <div className="mt-3 flex gap-2">
            <Button size="sm" disabled={busy} onClick={() => void act(async () => {
              const body: Record<string, unknown> = { backupId: restoreFor.id, overwrite };
              if (target.trim()) { if (kind === 'MARIADB') body.targetName = target.trim(); else body.targetDb = Number(target.trim()); }
              await api('POST', `${base}/backups/restore`, body); setRestoreFor(null);
            })}>{t('db-common.restore')}</Button>
            <Button size="sm" variant="ghost" onClick={() => setRestoreFor(null)}>{t('common.cancel')}</Button>
          </div>
        </div>
      )}
      <ErrorText>{error}</ErrorText>
    </Card>
  );
}

// ───────── schedules ─────────
export function SchedulesCard({ kind, inst, databases }: { kind: DbKindName; inst: DbInstanceDto; databases: string[] }) {
  const { t } = useT();
  const { confirm: ask } = useDialogs();
  const { can } = useAuth();
  const manage = can(kind === 'MARIADB' ? 'databases.manage' : 'redis.manage');
  const base = `${apiBase(kind)}/${inst.id}/schedules`;
  const [list, setList] = useState<DbScheduleDto[] | null>(null);
  const [error, setError] = useState('');
  const [cron, setCron] = useState('0 4 * * *');
  const [tz, setTz] = useState(() => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone; } catch { return 'UTC'; } });
  const [retain, setRetain] = useState(7);
  const [picked, setPicked] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const load = useCallback(async () => { try { setList(await api<DbScheduleDto[]>('GET', base)); } catch (e) { setError(msg(e)); } }, [base]);
  useEffect(() => { void load(); }, [load]);
  const problem = cronProblem(cron);
  const act = async (f: () => Promise<unknown>) => { setBusy(true); setError(''); try { await f(); await load(); } catch (e) { setError(msg(e)); } finally { setBusy(false); } };
  const bodyDbs = (d: string[]) => (kind === 'MARIADB' ? d : d);
  return (
    <Card>
      <CardTitle>{t('db-common.scheduledBackups')}</CardTitle>
      {list && list.length === 0 && <p className="mt-3 text-sm text-muted">{t('db-common.nothingScheduled')}</p>}
      {list && list.length > 0 && (
        <ul className="mt-3 divide-y divide-border">
          {list.map((s) => (
            <li key={s.id} className="flex flex-wrap items-center gap-3 py-2.5 text-sm">
              <code className="rounded bg-bg px-1.5 py-0.5 text-xs">{s.cron}</code>
              <span className="text-muted">{t('db-common.keep', { timezone: s.timezone, retainCount: s.retainCount, value: s.databases.length ? s.databases.join(', ') : t('db-common.everything') })}</span>
              <span className="ml-auto text-xs text-muted">{s.enabled ? (s.nextRunAt ? `next ${new Date(s.nextRunAt).toLocaleString()}` : 'enabled') : 'paused'}{s.lastRunAt ? ` ${t('db-common.last', { timeAgo: timeAgo(s.lastRunAt) })}` : ''}</span>
              {manage && <>
                <Button size="sm" variant="ghost" disabled={busy} onClick={() => void act(() => api('PUT', `${base}/${s.id}`, { cron: s.cron, timezone: s.timezone, retainCount: s.retainCount, databases: s.databases, enabled: !s.enabled }))}>{s.enabled ? t('db-common.pause') : t('db-common.resume')}</Button>
                <Button size="icon" variant="ghost" aria-label={t('db-common.deleteSchedule')} disabled={busy} onClick={() => void ask({ title: t('db-common.deleteSchedule2'), body: t('db-common.existingBackupsKept'), confirm: t('common.delete'), danger: true }).then((yes) => { if (yes) void act(() => api('DELETE', `${base}/${s.id}`)); })}><Trash2 size={14} /></Button>
              </>}
            </li>
          ))}
        </ul>
      )}
      {manage && (
        <form className="mt-4 rounded-lg border border-border bg-bg p-4" onSubmit={(e) => { e.preventDefault(); if (problem) return; void act(() => api('POST', base, { cron: cron.trim(), timezone: tz, retainCount: retain, databases: bodyDbs(picked).length ? picked : undefined })); }}>
          <div className="flex flex-wrap gap-1.5">{CRON_PRESETS.map((p) => <button key={p.cron} type="button" onClick={() => setCron(p.cron)} className={cn('rounded-md border px-2 py-1 text-xs', cron === p.cron ? 'border-accent bg-accent/10' : 'border-border text-muted hover:text-fg')}>{p.label}</button>)}</div>
          <div className="mt-3 grid gap-3 sm:grid-cols-3">
            <label className="block"><span className="mb-1.5 block text-xs font-medium text-muted">{t('db-common.cronMinuteHourDay')}</span><Input value={cron} onChange={(e) => setCron(e.target.value)} className="font-mono" /></label>
            <label className="block"><span className="mb-1.5 block text-xs font-medium text-muted">{t('db-common.timeZone')}</span><Input value={tz} onChange={(e) => setTz(e.target.value)} /></label>
            <label className="block"><span className="mb-1.5 block text-xs font-medium text-muted">{t('db-common.keepNewest')}</span><Input type="number" min={1} max={365} value={retain} onChange={(e) => setRetain(Number(e.target.value) || 1)} /></label>
          </div>
          {databases.length > 0 && <div className="mt-3 flex flex-wrap gap-1.5">{databases.map((d) => <label key={d} className={cn('cursor-pointer rounded-md border px-2 py-1 text-xs', picked.includes(d) ? 'border-accent bg-accent/10' : 'border-border')}><input type="checkbox" className="sr-only" checked={picked.includes(d)} onChange={() => setPicked((p) => (p.includes(d) ? p.filter((x) => x !== d) : [...p, d]))} />{d}</label>)}<span className="self-center text-xs text-muted">{t('db-common.nonePickedEverything')}</span></div>}
          {problem && <p className="mt-2 text-xs text-danger">{problem}</p>}
          <Button className="mt-3" size="sm" type="submit" disabled={busy || !!problem}>{t('db-common.addSchedule')}</Button>
        </form>
      )}
      <ErrorText>{error}</ErrorText>
    </Card>
  );
}

// ───────── connect ─────────
interface ConnInfo { hosting: 'MANAGED' | 'EXTERNAL'; internal: { host: string; port: number; network: string | null; networkId: string | null } | null; local: { host: string; port: number } | null; external: { host: string; port: number } | null; servers: { id: string; name: string; state: string }[]; nodeId: string | null }
interface ServerNets { networks: { networkId: string; name: string; aliases: string[] }[]; available: { id: string; name: string }[] }

export function ConnectCard({ kind, inst, users }: { kind: DbKindName; inst: DbInstanceDto; users: { user: string; databases: string[]; tracked: boolean }[] }) {
  const { t } = useT();
  const { can } = useAuth();
  const manage = can(kind === 'MARIADB' ? 'databases.manage' : 'redis.manage');
  const base = `${apiBase(kind)}/${inst.id}`;
  const [info, setInfo] = useState<ConnInfo | null>(null);
  const [error, setError] = useState('');
  const [user, setUser] = useState('');
  const [db, setDb] = useState('');
  const [password, setPassword] = useState('');
  const [servers, setServers] = useState<ServerDto[]>([]);
  const [pick, setPick] = useState('');
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  const load = useCallback(async () => { try { setInfo(await api<ConnInfo>('GET', `${base}/connection`)); } catch (e) { setError(msg(e)); } }, [base]);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => { if (can('servers.view')) api<Paginated<ServerDto>>('GET', '/servers?pageSize=100').then((r) => setServers(r.items)).catch(() => undefined); }, [can]);
  // Plugins should not get the server's administrator account (its grants are '*', which is not a database name).
  const tracked = users.filter((u) => u.tracked && u.user !== inst.adminUser);
  const dbOf = (u?: { databases: string[] }) => u?.databases.find((d) => d !== '*') ?? '';
  useEffect(() => { if (kind === 'MARIADB' && !user && tracked[0]) { setUser(tracked[0].user); setDb(dbOf(tracked[0])); } }, [kind, tracked, user]);
  useEffect(() => { setPassword(''); }, [user]);

  const addr = info?.internal ?? info?.external ?? null;
  const reveal = async () => {
    setError('');
    try {
      if (kind === 'MARIADB') setPassword((await api<{ password: string }>('GET', `${base}/users/password?user=${encodeURIComponent(user)}`)).password);
      else setPassword((await api<{ password: string }>('GET', `${base}/admin-credentials`)).password);
    } catch (e) { setError(msg(e)); }
  };
  const attach = async () => {
    if (!info?.internal?.networkId || !pick) return;
    setBusy(true); setError(''); setNote('');
    try {
      const cur = await api<ServerNets>('GET', `/servers/${pick}/networks`);
      if (!cur.networks.some((n) => n.networkId === info.internal!.networkId)) {
        await api('PUT', `/servers/${pick}/networks`, { networks: [...cur.networks.map((n) => ({ networkId: n.networkId, aliases: n.aliases })), { networkId: info.internal.networkId, aliases: [] }] });
      }
      setNote(t('db-common.connectedStartServerAgain')); setPick(''); await load();
    } catch (e) { setError(msg(e)); } finally { setBusy(false); }
  };

  if (!info) return <Card><CardTitle>{t('db-common.connect')}</CardTitle>{error ? <ErrorText>{error}</ErrorText> : <p className="mt-3 text-sm text-muted">{t('common.loading')}</p>}</Card>;
  const connUser = kind === 'MARIADB' ? user : inst.adminUser;
  const conn: Conn | null = addr ? { host: addr.host, port: addr.port, user: connUser || 'USER', password: password || 'PASSWORD', database: db || undefined } : null;
  const sameNode = servers.filter((s) => s.node.id === info.nodeId && !info.servers.some((c) => c.id === s.id));
  return (
    <Card>
      <CardTitle>{t('db-common.connectServer')}</CardTitle>
      {info.internal ? (
        <p className="mt-3 text-sm text-muted">{rich(t('db-common.serversSpanSpanNetwork'), { span: (c) => <span className="font-medium text-fg">{c}</span>, code: (c) => <code className="rounded bg-bg px-1.5 py-0.5 text-fg">{c}</code>, code2: (c) => <code className="rounded bg-bg px-1.5 py-0.5 text-fg">{c}</code> }, { network: info.internal.network, host: info.internal.host, port: info.internal.port, value: info.local ? `${info.local.host}:${info.local.port}` : '—' })}</p>
      ) : info.external ? <p className="mt-3 text-sm text-muted">{rich(t('db-common.externalServerCodeCode'), { code: (c) => <code className="rounded bg-bg px-1.5 py-0.5 text-fg">{c}</code> }, { host: info.external.host, port: info.external.port })}</p> : null}

      {kind === 'MARIADB' && (
        <div className="mt-4 grid gap-3 sm:grid-cols-2">
          <label className="block"><span className="mb-1.5 block text-xs font-medium text-muted">{t('db-common.user')}</span>
            <select className={SELECT} value={user} onChange={(e) => { setUser(e.target.value); setDb(dbOf(tracked.find((u) => u.user === e.target.value))); }}>
              {tracked.length === 0 && <option value="">{t('db-common.noPluginUserYet')}</option>}
              {tracked.map((u) => <option key={u.user} value={u.user}>{u.user}</option>)}
            </select></label>
          <label className="block"><span className="mb-1.5 block text-xs font-medium text-muted">{t('db-common.database')}</span><Input value={db} onChange={(e) => setDb(e.target.value)} placeholder={t('db-common.databaseName')} /></label>
        </div>
      )}
      {conn && (kind === 'REDIS' || user) && (
        <div className="mt-4 space-y-3">
          <div className="flex flex-wrap items-center gap-2 text-sm">
            <span className="text-muted">{kind === 'MARIADB' ? t('db-common.password') : t('db-common.adminPassword')}:</span>
            <code className="rounded bg-bg px-1.5 py-0.5">{password || '••••••••'}</code>
            {!password ? <Button size="sm" variant="secondary" onClick={() => void reveal()}><Eye size={14} />{t('db-common.showAudited')}</Button> : <CopyButton text={password} label={t('db-common.copyPassword')} />}
          </div>
          {snippets(kind, conn).map((s) => (
            <div key={s.title}>
              <div className="flex items-center justify-between"><span className="text-xs font-medium text-muted">{s.title}</span><CopyButton text={s.text} /></div>
              <pre className="mt-1 overflow-x-auto rounded-md bg-bg p-3 text-xs">{s.text}</pre>
            </div>
          ))}
          {!password && <p className="text-xs text-muted">{t('db-common.snippetsShowPasswordUntil')}</p>}
        </div>
      )}

      {info.internal && (
        <div className="mt-5 border-t border-border pt-4">
          <p className="text-sm font-medium">{t('db-common.serversNetwork', { network: info.internal.network })}</p>
          {info.servers.length === 0 ? <p className="mt-1 text-sm text-muted">{t('db-common.noneYet')}</p> : <ul className="mt-2 flex flex-wrap gap-2">{info.servers.map((s) => <li key={s.id} className="rounded-md border border-border px-2 py-1 text-xs">{s.name} <span className="text-muted">· {s.state.toLowerCase()}</span></li>)}</ul>}
          {manage && (
            <div className="mt-3 flex flex-wrap items-end gap-2">
              <label className="block min-w-48 flex-1"><span className="mb-1.5 block text-xs font-medium text-muted">{t('db-common.addServerMustStopped')}</span>
                <select className={SELECT} value={pick} onChange={(e) => setPick(e.target.value)}>
                  <option value="">{t('db-common.chooseServer')}</option>
                  {sameNode.map((s) => <option key={s.id} value={s.id} disabled={s.state !== 'OFFLINE' && s.state !== 'CRASHED'}>{s.name}{s.state !== 'OFFLINE' && s.state !== 'CRASHED' ? ` ${t('db-common.stopped')}` : ''}</option>)}
                </select></label>
              <Button size="sm" disabled={!pick || busy} onClick={() => void attach()}>{t('db-common.connect')}</Button>
            </div>
          )}
          {note && <p className="mt-2 text-sm text-emerald-400">{note}</p>}
        </div>
      )}
      <ErrorText>{error}</ErrorText>
    </Card>
  );
}
