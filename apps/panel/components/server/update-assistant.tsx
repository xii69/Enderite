'use client';
import { useCallback, useEffect, useState } from 'react';
import { AlertTriangle, CheckCircle2, Undo2 } from 'lucide-react';
import type { ServerDto, SoftwareUpdateDto } from '@enderite/shared';
import { api } from '@/lib/api';
import { Button } from '@/components/ui/button';
import { Card, CardTitle } from '@/components/ui/card';
import { Label } from '@/components/ui/input';
import { useDialogs } from '@/components/ui/dialogs';
import { timeAgo } from '@/lib/utils';
import { useT } from '@/components/appearance-provider';
import { rich } from '@/lib/i18n/rich';

const SELECT = 'h-9 w-full rounded-md border border-border bg-surface-2 px-3 text-sm';

/** Looks for newer software, says what an update would affect (Java, plugins), takes a backup, updates, and can put the old jar back. */
export function UpdateAssistant({ s, stopped, busy, update, reload, onError }: {
  s: ServerDto; stopped: boolean; busy: boolean; update: (body: object) => Promise<void>; reload: () => void; onError: (m: string) => void;
}) {
  const { t: tx, tn } = useT();
  const { confirm: ask } = useDialogs();
  const [info, setInfo] = useState<SoftwareUpdateDto | null>(null);
  const [target, setTarget] = useState('');
  const [working, setWorking] = useState(false);

  const load = useCallback((t: string) => {
    api<SoftwareUpdateDto>('GET', `/servers/${s.id}/software-update${t ? `?target=${encodeURIComponent(t)}` : ''}`).then(setInfo).catch((e) => onError((e as Error).message));
  }, [s.id, onError]);
  useEffect(() => { load(target); }, [load, target, s.installation?.status, s.mcVersion, s.buildId]);

  if (!info) return <Card><CardTitle>{tx('update-assistant.updates')}</CardTitle><p className="mt-2 text-sm text-muted">{tx('update-assistant.checkingUpdates')}</p></Card>;
  if (!info.supported) return <Card><CardTitle>{tx('update-assistant.updates')}</CardTitle><p className="mt-2 text-sm text-muted">{info.reason}</p></Card>;

  const t = info.target;
  const bad = t?.plugins.filter((p) => p.fit === 'incompatible') ?? [];
  const unknown = t?.plugins.filter((p) => p.fit === 'unknown') ?? [];
  const nothing = !info.newerBuild && info.newerVersions.length === 0;

  async function go(body: { mcVersion: string; buildId?: string }, title: string, extra?: string) {
    const yes = await ask({ title, body: tx('update-assistant.backupTakenFirstCurrent', { value: extra ? `${extra}\n\n` : '', value2: s.jarFileName ?? 'server.jar' }), confirm: tx('update-assistant.backUpUpdate') });
    if (yes) await update({ action: 'update', ...body, backupFirst: true });
  }
  async function rollback() {
    const r = info!.rollback;
    const yes = await ask({ title: tx('update-assistant.rollBackPreviousJar'), body: tx('update-assistant.putsBackJarUse', { value: r.toVersion ?? tx('update-assistant.previousVersion'), value2: r.toBuildId ? ` ${tx('update-assistant.build', { id: r.toBuildId })}` : '', value3: s.jarFileName ?? 'server.jar' }), confirm: tx('update-assistant.rollBack') });
    if (!yes) return;
    setWorking(true); onError('');
    try { await api('POST', `/servers/${s.id}/install/rollback`); reload(); load(target); } catch (e) { onError((e as Error).message); } finally { setWorking(false); }
  }

  return (
    <Card className="space-y-3 xl:col-span-2">
      <CardTitle>{tx('update-assistant.updates')}</CardTitle>
      <p className="text-sm">{rich(tx('update-assistant.runningStrongStrong'), { strong: (c) => <strong>{c}</strong> }, { software: info.software, mcVersion: info.mcVersion, value: info.buildId ? ` ${tx('update-assistant.build', { id: info.buildId })}` : '' })} {info.lastBackupAt ? tx('update-assistant.lastBackup', { timeAgo: timeAgo(info.lastBackupAt) }) : tx('update-assistant.noBackupYetUpdate')}</p>
      {info.problem && <p className="text-sm text-muted" data-testid="update-problem"><AlertTriangle size={13} className="mr-1 inline" aria-hidden />{info.problem}</p>}
      {nothing && !info.problem && <p className="flex items-center gap-2 text-sm text-muted"><CheckCircle2 size={14} aria-hidden />{tx('update-assistant.nothingNewerFound')}{info.buildId ? ` ${tx('update-assistant.stableBuildsOnly')}` : ''}.</p>}
      {info.newerBuild && (
        <div className="flex flex-wrap items-center gap-3 rounded-md border border-border p-3 text-sm">
          <span>{rich(tx('update-assistant.newerStableBuildAvailable'), { strong: (c) => <strong>{c}</strong> }, { mcVersion: info.mcVersion, buildId: info.newerBuild.buildId })}</span>
          <Button size="sm" disabled={!stopped || busy || working} onClick={() => void go({ mcVersion: info.mcVersion, buildId: info.newerBuild!.buildId }, tx('update-assistant.updateBuild', { buildId: info.newerBuild!.buildId }))}>{tx('update-assistant.updateBuild2', { buildId: info.newerBuild.buildId })}</Button>
        </div>
      )}
      {info.newerVersions.length > 0 && (
        <div className="space-y-3 rounded-md border border-border p-3 text-sm">
          <div><Label htmlFor="ut">{tx('update-assistant.newerVersions')}</Label>
            <select id="ut" className={SELECT} value={target} onChange={(e) => setTarget(e.target.value)}>
              <option value="">{tx('update-assistant.chooseVersionSeeWhat')}</option>
              {info.newerVersions.map((v) => <option key={v} value={v}>{v}</option>)}
            </select></div>
          {t && (
            <div className="space-y-2" role="status">
              {t.javaChange ? <p><AlertTriangle size={13} className="mr-1 inline text-warn" aria-hidden />{tx('update-assistant.needsJavaServerUses', { version: t.version, javaRequired: t.javaRequired, javaNow: t.javaNow })}</p>
                : <p className="text-muted">{tx('update-assistant.java')} {t.javaRequired ? `${tx('update-assistant.needsJava', { version: t.version, javaRequired: t.javaRequired })} ` : ''}{tx('update-assistant.noChangeNeeded')}</p>}
              {t.plugins.length === 0 ? <p className="text-muted">{tx('update-assistant.noPluginsRecordedServer')}</p> : (
                <>
                  {bad.length > 0 && <div><p className="text-warn"><AlertTriangle size={13} className="mr-1 inline" aria-hidden />{tn('update-assistant.notListed', bad.length, { version: t.version })}</p>
                    <ul className="ml-5 list-disc text-xs">{bad.map((p) => <li key={p.id}>{p.name} <span className="text-muted">{tx('update-assistant.listedFor', { versions: p.testedFor.join(', ') })}</span></li>)}</ul></div>}
                  {unknown.length > 0 && <p className="text-xs text-muted">{tn('update-assistant.noStated', unknown.length, { names: unknown.map((p) => p.name).join(', ') })}</p>}
                  {bad.length === 0 && unknown.length === 0 && <p className="text-muted">{tx('update-assistant.everyPluginListsSupport', { version: t.version })}</p>}
                </>
              )}
              <Button size="sm" disabled={!stopped || busy || working} onClick={() => void go({ mcVersion: t.version }, tx('update-assistant.update', { version: t.version }), bad.length ? tn('update-assistant.notListedConfirm', bad.length, { version: t.version, names: bad.map((p) => p.name).join(', ') }) : undefined)}>{tx('update-assistant.update2', { version: t.version })}</Button>
            </div>
          )}
        </div>
      )}
      {!stopped && <p className="text-xs text-muted">{tx('update-assistant.stopServerUpdate')}</p>}
      {info.rollback.available && (
        <div className="flex flex-wrap items-center gap-3 border-t border-border pt-3 text-sm">
          <span className="text-muted">{tx('update-assistant.jarReplacedLastUpdate', { value: info.rollback.toVersion ? ` (${info.rollback.toVersion}${info.rollback.toBuildId ? ` ${tx('update-assistant.build', { id: info.rollback.toBuildId })}` : ''})` : '' })}</span>
          <Button variant="secondary" size="sm" disabled={!stopped || busy || working} onClick={() => void rollback()}><Undo2 size={14} className="mr-1" aria-hidden />{tx('update-assistant.rollBack')}</Button>
        </div>
      )}
    </Card>
  );
}
