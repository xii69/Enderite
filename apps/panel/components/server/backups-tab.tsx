'use client';
import { useAuth } from '@/components/auth-provider';
import { FormEvent, useCallback, useEffect, useState } from 'react';
import { Download, Lock, LockOpen, RotateCcw, Trash2 } from 'lucide-react';
import type { ServerDto } from '@enderite/shared';
import { api } from '@/lib/api';
import { backupActions, type BackupDto, type DestinationDto, isActive, locationLabel, parseExcludes, retentionSummary, statusLabel, triggerLabel } from '@/lib/backups';
import { Button } from '@/components/ui/button';
import { Card, CardTitle } from '@/components/ui/card';
import { ErrorText, Input, Label } from '@/components/ui/input';
import { cn, formatBytes, timeAgo } from '@/lib/utils';
import { useDialogs } from '@/components/ui/dialogs';
import { useT } from '@/components/appearance-provider';

interface Listing { backups: BackupDto[]; retention: { backupRetainCount: number; backupRetainDays: number } }
const TONE: Record<string, string> = { SUCCEEDED: 'bg-ok/15 text-ok', FAILED: 'bg-danger/15 text-danger', RUNNING: 'bg-warn/15 text-warn', PENDING: 'bg-warn/15 text-warn', RESTORING: 'bg-warn/15 text-warn' };
const SELECT = 'h-9 w-full rounded-md border border-border bg-bg px-3 text-sm';

export function BackupsTab({ server }: { server: ServerDto }) {
  const { t } = useT();
  const { confirm: ask } = useDialogs();
  const { canOn } = useAuth();
  const mayRestore = canOn(server.id, 'servers.backups.restore'), mayDownload = canOn(server.id, 'servers.backups.download'), mayDelete = canOn(server.id, 'servers.backups.delete');
  const [data, setData] = useState<Listing | null>(null);
  const [dests, setDests] = useState<DestinationDto[]>([]);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [f, setF] = useState({ name: '', destinationId: '', keepLocal: false, exclude: '', snapshotFirst: true });
  const [ret, setRet] = useState({ count: '', days: '' });
  const stopped = ['OFFLINE', 'CRASHED', 'ERROR'].includes(server.state);

  const load = useCallback(async () => {
    try { const d = await api<Listing>('GET', `/servers/${server.id}/backups`); setData(d); setRet((r) => (r.count === '' ? { count: String(d.retention.backupRetainCount), days: String(d.retention.backupRetainDays) } : r)); }
    catch (e) { setError((e as Error).message); }
  }, [server.id]);
  useEffect(() => { void load(); api<DestinationDto[]>('GET', '/backup-destinations').then(setDests).catch(() => setDests([])); }, [load]);
  const anyActive = !!data?.backups.some(isActive);
  useEffect(() => { if (!anyActive) return; const t = setInterval(() => void load(), 2000); return () => clearInterval(t); }, [anyActive, load]);

  async function create(e: FormEvent) {
    e.preventDefault(); setError('');
    const { patterns, error: pe } = parseExcludes(f.exclude);
    if (pe) return setError(pe);
    setBusy(true);
    try {
      await api('POST', `/servers/${server.id}/backups`, { ...(f.name.trim() ? { name: f.name.trim() } : {}), ...(f.destinationId ? { destinationId: f.destinationId, keepLocal: f.keepLocal } : {}), ...(patterns.length ? { exclude: patterns } : {}) });
      setF({ ...f, name: '' }); await load();
    } catch (err) { setError((err as Error).message); } finally { setBusy(false); }
  }
  const act = async (fn: () => Promise<unknown>) => { setError(''); try { await fn(); await load(); } catch (e) { setError((e as Error).message); } };
  const restore = async (b: BackupDto) => {
    if (!(await ask({ title: t('backups.restoreBackup'), body: t('backups.replaceCurrentData', { name: server.name, name2: b.name, value: f.snapshotFirst ? ` ${t('backups.safetyBackupCurrentData')}` : ` ${t('backups.noSafetyBackupWill')}` }), confirm: t('backups.restore'), danger: true }))) return;
    void act(() => api('POST', `/servers/${server.id}/backups/${b.id}/restore`, { snapshotFirst: f.snapshotFirst }));
  };
  const remove = async (b: BackupDto) => { if (await ask({ title: t('backups.deleteBackup'), body: t('backups.removesArchive', { name: b.name }), confirm: t('common.delete'), danger: true })) void act(() => api('DELETE', `/servers/${server.id}/backups/${b.id}`)); };
  async function saveRetention(e: FormEvent) {
    e.preventDefault();
    await act(() => api('PUT', `/servers/${server.id}/backup-retention`, { backupRetainCount: Number(ret.count), backupRetainDays: Number(ret.days) }));
  }

  return (
    <div className="space-y-4">
      <ErrorText>{error}</ErrorText>
      <Card><form onSubmit={create} className="grid gap-3 md:grid-cols-3" aria-label={t('backups.createBackup')}>
        <CardTitle className="md:col-span-3">{t('backups.newBackup')}</CardTitle>
        <div><Label htmlFor="b-name">{t('backups.nameOptional')}</Label><Input id="b-name" maxLength={80} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></div>
        <div><Label htmlFor="b-dest">{t('backups.store')}</Label>
          <select id="b-dest" className={SELECT} value={f.destinationId} onChange={(e) => setF({ ...f, destinationId: e.target.value })}>
            <option value="">{t('backups.nodeLocalDisk')}</option>{dests.map((d) => <option key={d.id} value={d.id}>S3: {d.name}</option>)}
          </select></div>
        <div className="flex items-end"><label className="flex items-center gap-2 text-sm"><input type="checkbox" disabled={!f.destinationId} checked={f.keepLocal} onChange={(e) => setF({ ...f, keepLocal: e.target.checked })} />{t('backups.alsoKeepCopyNode')}</label></div>
        <div className="md:col-span-3"><Label htmlFor="b-ex">{t('backups.excludePatternsOnePer')}</Label><Input id="b-ex" className="font-mono" value={f.exclude} onChange={(e) => setF({ ...f, exclude: e.target.value })} placeholder="logs/, cache/" /></div>
        <div className="flex items-center gap-3 md:col-span-3"><Button type="submit" disabled={busy || anyActive}>{t('backups.backUpNow')}</Button>
          <span className="text-xs text-muted">{server.state === 'RUNNING' ? t('backups.serverKeepsRunningWorld') : t('backups.serverStoppedSoArchive')}</span></div>
      </form></Card>

      <Card className="space-y-2">
        <div className="flex items-center justify-between"><CardTitle>{t('backups.backups')}</CardTitle>
          <label className="flex items-center gap-2 text-xs text-muted"><input type="checkbox" checked={f.snapshotFirst} onChange={(e) => setF({ ...f, snapshotFirst: e.target.checked })} />{t('backups.safetyBackupBeforeRestoring')}</label></div>
        {!stopped && <p className="text-xs text-muted">{t('backups.stopServerRestoreBackup')}</p>}
        {data === null ? <p className="text-sm text-muted">{t('common.loading')}</p> : data.backups.length === 0 ? <p className="text-sm text-muted">{t('backups.noBackupsYet')}</p> : (
          <ul className="divide-y divide-border">{data.backups.map((b) => {
            const a = backupActions(b, stopped, anyActive);
            return (
              <li key={b.id} className="space-y-1 py-2 text-sm">
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                  <span className="font-medium">{b.name}</span>
                  <span className={cn('rounded px-1.5 py-0.5 text-[10px]', TONE[b.status])}>{b.status === 'RUNNING' ? t('backups.running', { progress: b.progress }) : statusLabel(b.status)}</span>
                  <span className="text-xs text-muted">{triggerLabel(b.trigger)} · {locationLabel(b)}{b.sizeBytes !== null ? ` · ${formatBytes(b.sizeBytes)}` : ''} · {timeAgo(b.createdAt)}</span>
                  {b.locked && <Lock size={12} className="text-muted" aria-label={t('backups.locked')} />}
                  <span className="ml-auto flex gap-1.5">
                    {mayRestore && <Button size="sm" variant="secondary" disabled={!a.restore} onClick={() => restore(b)} aria-label={t('backups.restore2', { name: b.name })}><RotateCcw size={13} aria-hidden /> {t('backups.restore')}</Button>}
                    {a.download && mayDownload ? <a className="inline-flex h-8 items-center gap-1 rounded-md border border-border px-2.5 text-xs hover:bg-surface-2" href={`/api/v1/servers/${server.id}/backups/${b.id}/download`} aria-label={t('backups.download', { name: b.name })}><Download size={13} aria-hidden /> {t('backups.download2')}</a> : null}
                    {mayDelete && <><Button size="sm" variant="secondary" disabled={!a.lock} onClick={() => void act(() => api('PATCH', `/servers/${server.id}/backups/${b.id}`, { locked: !b.locked }))} aria-label={b.locked ? t('backups.unlock', { name: b.name }) : t('backups.lock', { name: b.name })}>{b.locked ? <LockOpen size={13} aria-hidden /> : <Lock size={13} aria-hidden />}</Button>
                    <Button size="sm" variant="danger" disabled={!a.remove} onClick={() => remove(b)} aria-label={t('backups.delete', { name: b.name })}><Trash2 size={13} aria-hidden /></Button></>}
                  </span>
                </div>
                {b.error && <p className="text-xs text-danger">{b.error}</p>}
                {b.exclude.length > 0 && <p className="text-xs text-muted">{t('backups.excludes', { exclude: b.exclude.join(', ') })}</p>}
              </li>);
          })}</ul>
        )}
      </Card>

      {mayDelete && <Card><form onSubmit={saveRetention} className="grid items-end gap-3 md:grid-cols-4" aria-label={t('backups.retention')}>
        <CardTitle className="md:col-span-4">{t('backups.retention')}</CardTitle>
        <div><Label htmlFor="r-count">{t('backups.keepNewest0All')}</Label><Input id="r-count" type="number" min={0} max={1000} value={ret.count} onChange={(e) => setRet({ ...ret, count: e.target.value })} /></div>
        <div><Label htmlFor="r-days">{t('backups.deleteOlderThanDays')}</Label><Input id="r-days" type="number" min={0} max={3650} value={ret.days} onChange={(e) => setRet({ ...ret, days: e.target.value })} /></div>
        <div><Button type="submit" disabled={ret.count === '' || ret.days === ''}>{t('backups.saveApply')}</Button></div>
        <p className="text-xs text-muted md:col-span-4">{retentionSummary(Number(ret.count) || 0, Number(ret.days) || 0)}</p>
      </form></Card>}
    </div>
  );
}
