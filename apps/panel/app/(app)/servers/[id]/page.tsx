'use client';
import { FormEvent, useCallback, useEffect, useState } from 'react';
import { useParams, useRouter } from 'next/navigation';
import Link from 'next/link';
import type { BuildInfoDto, CrashDto, InstallationDto, JavaRuntimeDto, ServerActivityDto, ServerDto, VersionInfoDto } from '@enderite/shared';
import type { FileEntry } from '@/lib/files';
import { javaSummary, javaWarning, runtimeLabel, sameList, splitArgs, usableRuntimes } from '@/lib/java';
import { actionLabel } from '@/lib/audit';
import { api, upload } from '@/lib/api';
import { isTransient, memoryReading, parseFlags, softwareTitle } from '@/lib/servers';
import { heapValueOf, MemorySettings, type MemoryChoice } from '@/components/server/memory-settings';
import { Button } from '@/components/ui/button';
import { Copy } from 'lucide-react';
import { Card, CardTitle } from '@/components/ui/card';
import { ErrorText, Input, Label } from '@/components/ui/input';
import { HealthCard } from '@/components/server/health-card';
import { EnvironmentCard } from '@/components/server/environment-card';
import { ServerIcon, ServerIconCard } from '@/components/icons';
import { PowerButtons, StateBadge } from '@/components/server-ui';
import { useAuth } from '@/components/auth-provider';
import { SERVER_TABS, type Permission, type ServerTab } from '@enderite/shared';
import { resolveTab, tabLabel } from '@/lib/server-tabs';
import { useAppearance, useT } from '@/components/appearance-provider';
import { cn, formatBytes, timeAgo } from '@/lib/utils';
import { useUrlParams } from '@/lib/url-state';
import { ConsoleTab } from '@/components/server/console-tab';
import { ShellTab } from '@/components/server/shell-tab';
import { FilesTab } from '@/components/server/files-tab';
import { ConfigTab } from '@/components/server/config-tab';
import { MonitoringTab } from '@/components/server/monitoring-tab';
import { Timeline } from '@/components/server/timeline';
import { UpdateAssistant } from '@/components/server/update-assistant';
import { SftpCard } from '@/components/server/sftp-card';
import { TagsCard } from '@/components/server/tags-card';
import { PlayersTab } from '@/components/server/players-tab';
import { WorldsTab } from '@/components/server/worlds-tab';
import { ScrollTabs } from '@/components/scroll-tabs';
import { CloneDialog } from '@/components/server/clone-dialog';
import { AddressCard } from '@/components/server/address-card';
import { NetworkTab } from '@/components/server/network-tab';
import { PluginsTab } from '@/components/server/plugins-tab';
import { BackupsTab } from '@/components/server/backups-tab';
import { SchedulesTab } from '@/components/server/schedules-tab';
import { HAS_BUILDS, JAVA_CHOICES, buildLabel, isApp, tabShown } from '@/lib/software';
import { TransferCard } from '@/components/server/transfer-card';
import { ImportDialog } from '@/components/server/import-dialog';
import { useDialogs } from '@/components/ui/dialogs';
import { rich } from '@/lib/i18n/rich';

const TABS = SERVER_TABS;
type Tab = ServerTab;
const TAB_PERM: Record<Tab, Permission> = { Overview: 'servers.view', Console: 'servers.console', Players: 'servers.console', Worlds: 'servers.files', Files: 'servers.files', Shell: 'servers.shell', Config: 'servers.files', Plugins: 'servers.plugins', Backups: 'servers.backups', Schedules: 'servers.schedules', Network: 'servers.view', Monitoring: 'servers.view', Installation: 'servers.view', Settings: 'servers.settings', Activity: 'servers.view' };
const SELECT = 'h-9 w-full rounded-md border border-border bg-bg px-3 text-sm';

function Overview({ s }: { s: ServerDto }) {
  const { t } = useT();
  const [crashes, setCrashes] = useState<CrashDto[]>([]);
  useEffect(() => { api<CrashDto[]>('GET', `/servers/${s.id}/crashes`).then(setCrashes).catch(() => setCrashes([])); }, [s.id, s.state]);
  const rows: [string, React.ReactNode][] = [
    [t('server-page.software'), `${softwareTitle(s)}${s.buildId ? ` ${t('server-page.build', { buildId: s.buildId })}` : ''}`],
    [t('server-page.java'), javaSummary(s)],
    [t('server-page.node'), s.node.name],
    [t('server-page.address'), <AddressCard key="addr" s={s} />],
    [t('server-page.memory'), s.heapMode === 'MANUAL' ? t('server-page.mibServerMemoryMib', { heapMb: s.memoryPlan.heapMb, memoryMb: s.memoryMb, value: s.flagPreset === 'RECOMMENDED' ? ` ${t('server-page.recommendedJvmFlags')}` : '' }) : t('server-page.mibHeapAboutMib', { memoryMb: s.memoryMb, heapMb: s.memoryPlan.heapMb, value: s.heapMode === 'AUTO' ? t('server-page.automatic') : '', value2: s.flagPreset === 'RECOMMENDED' ? t('server-page.recommendedJvmFlags2') : '' })],
    ['CPU', t('server-page.oneCore', { cpuPercent: s.cpuPercent })],
    [t('server-page.diskLimit'), t('server-page.mib', { diskMb: s.diskMb })],
    ...(isApp(s.software) ? [] : [['EULA', s.eulaAcceptedAt ? t('server-page.accepted', { timeAgo: timeAgo(s.eulaAcceptedAt) }) : t('server-page.required')] as [string, React.ReactNode]]),
  ];
  return (
    <div className="grid items-start gap-4 xl:grid-cols-2 2xl:grid-cols-3">
      {s.node.status === 'OFFLINE' && <Card role="alert" className="border-warn/50 text-sm xl:col-span-2 2xl:col-span-3">{rich(t('server-page.strongNodeReachableStrong'), { strong: (c) => <strong>{c}</strong> }, { name: s.node.name })}</Card>}
      {s.lastError && <div className="xl:col-span-2 2xl:col-span-3"><ErrorText>{s.lastError}</ErrorText></div>}
      {s.live && <LiveUsage s={s} live={s.live} />}
      <HealthCard s={s} />
      {!s.nativeLibsOk && (
        <Card role="note" className="border-warn/50 text-sm xl:col-span-2 2xl:col-span-3">{rich(t('server-page.strongNodeSDaemon'), { strong: (c) => <strong>{c}</strong> }, { name: s.node.name })}</Card>
      )}
      <Card><dl className="grid gap-x-6 gap-y-3 text-sm sm:grid-cols-2">{rows.map(([k, v]) => <div key={k}><dt className="text-xs text-muted">{k}</dt><dd className="font-mono text-[13px]">{v}</dd></div>)}</dl></Card>
      <Card className="space-y-3"><CardTitle>{t('server-page.crashHistory')}</CardTitle>
        {crashes.length === 0 ? <p className="text-sm text-muted">{t('server-page.noCrashesRecorded')}</p> : crashes.map((c) => (
          <details key={c.id} className="rounded-md border border-border p-3 text-sm">
            <summary className="cursor-pointer">{t('server-page.exitCode', { timeAgo: timeAgo(c.createdAt), value: c.exitCode ?? t('server-page.unknown') })}{c.oomKilled && ` ${t('server-page.outMemory')}`}</summary>
            {c.memory?.diagnosis && (
              <div role="note" className="mt-2 rounded-md border border-warn/40 bg-warn/10 px-3 py-2 text-xs" data-testid="crash-diagnosis">
                <p><strong>{c.memory.diagnosis.kind === 'heap' ? t('server-page.javaHeap') : c.memory.diagnosis.kind === 'off-heap' ? t('server-page.memoryOutsideHeap') : c.memory.diagnosis.kind === 'tmp' ? t('server-page.tmpFull') : t('server-page.memory')}:</strong> {c.memory.diagnosis.text}</p>
                <p className="mt-1 text-muted">{t('server-page.limitThenMibHeap', { limitMb: c.memory.limitMb, heapMb: c.memory.heapMb })}{c.memory.peakMb != null && <>{t('server-page.peakSampledMib', { peakMb: c.memory.peakMb })}</>}{rich(t('server-page.suggestedLimitStrongMib'), { strong: (c) => <strong>{c}</strong> }, { suggestedLimitMb: c.memory.diagnosis.suggestedLimitMb })}</p>
              </div>
            )}
            <pre className="mt-2 max-h-64 overflow-auto whitespace-pre-wrap font-mono text-xs text-muted">{c.logTail || t('server-page.noLogOutput')}</pre>
          </details>
        ))}
      </Card>
    </div>
  );
}

function StartupCard({ s, reload, onError }: { s: ServerDto; reload: () => void; onError: (m: string) => void }) {
  const { t } = useT();
  const { canOn } = useAuth();
  const stopped = ['OFFLINE', 'CRASHED', 'ERROR'].includes(s.state);
  const [runtimes, setRuntimes] = useState<JavaRuntimeDto[]>([]);
  const [jars, setJars] = useState<string[] | null>(null);
  const [f, setF] = useState({ javaVersion: String(s.javaVersion), version: s.mcVersion, runtime: s.javaRuntimeId ?? '', jar: s.jarFileName, args: s.programArgs.join(' '), flags: s.jvmFlags.join(' '), ready: s.readyPattern ?? '' });
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  const [err, setErr] = useState('');
  useEffect(() => { api<{ runtimes: JavaRuntimeDto[] }>('GET', '/java').then((r) => setRuntimes(r.runtimes)).catch(() => setRuntimes([])); }, []);
  useEffect(() => { api<{ entries: FileEntry[] }>('GET', `/servers/${s.id}/files?path=`).then((r) => setJars(r.entries.filter((e) => e.type === 'file' && e.name.toLowerCase().endsWith('.jar')).map((e) => e.name))).catch(() => setJars(null)); }, [s.id, s.installation?.status]);
  const [required, setRequired] = useState(0);
  const options = usableRuntimes(runtimes, s.node.id, 0);
  const pickedMajor = [...options, ...(s.javaRuntime ? [s.javaRuntime] : [])].find((r) => r.id === f.runtime)?.major ?? 0;
  // The version's Java requirement is only needed to warn about a runtime newer than 17, so it is only asked for then.
  const needRequired = pickedMajor > 17 && !isApp(s.software);
  useEffect(() => { if (!needRequired) { setRequired(0); return; } api<{ required: number }>('GET', `/software/${s.software}/versions/${encodeURIComponent(s.mcVersion)}/java`).then((j) => setRequired(j.required)).catch(() => setRequired(0)); }, [needRequired, s.software, s.mcVersion]);
  const warnJava = f.runtime ? javaWarning(required, pickedMajor) : null;
  const current = s.javaRuntime && !options.some((r) => r.id === s.javaRuntime?.id) ? s.javaRuntime : null;
  const jarChoices = [...new Set([...(jars ?? []), ...(s.jarFileName ? [s.jarFileName] : [])])];
  const dirty = f.version !== s.mcVersion || (isApp(s.software) && !f.runtime && f.javaVersion !== String(s.javaVersion)) || f.runtime !== (s.javaRuntimeId ?? '') || f.jar !== s.jarFileName || !sameList(splitArgs(f.args), s.programArgs) || !sameList(splitArgs(f.flags), s.jvmFlags) || (!isApp(s.software) && f.ready.trim() !== (s.readyPattern ?? ''));
  async function save(e: FormEvent) {
    e.preventDefault(); setErr(''); setNote(''); setBusy(true);
    try {
      await api('PATCH', `/servers/${s.id}`, { ...(f.version.trim() && f.version.trim() !== s.mcVersion && !isApp(s.software) ? { mcVersion: f.version.trim() } : {}), ...(isApp(s.software) && !f.runtime && f.javaVersion !== String(s.javaVersion) ? { javaVersion: Number(f.javaVersion) } : {}), javaRuntimeId: f.runtime || null, ...(f.jar ? { jarFileName: f.jar } : {}), programArgs: splitArgs(f.args), jvmFlags: parseFlags(f.flags), ...(!isApp(s.software) && f.ready.trim() !== (s.readyPattern ?? '') ? { readyPattern: f.ready.trim() || null } : {}) });
      setNote(t('server-page.savedChangesApplyNext')); reload();
    } catch (x) { setErr((x as Error).message); onError((x as Error).message); } finally { setBusy(false); }
  }
  return (
    <Card className="space-y-3 xl:col-span-2">
      <CardTitle>{t('server-page.startup')}</CardTitle>
      <form onSubmit={(e) => void save(e)} className="grid gap-3 md:grid-cols-2">
        <div><Label htmlFor="st-java">{t('server-page.java')}</Label>
          <select id="st-java" className={SELECT} disabled={!stopped || !canOn(s.id, 'servers.settings')} value={f.runtime} onChange={(e) => setF({ ...f, runtime: e.target.value })}>
            <option value="">{isApp(s.software) ? t('server-page.stockJava', { javaVersion: f.javaVersion }) : t('server-page.defaultStockJavaMinecraft')}</option>
            {current && <option value={current.id}>{t('server-page.available', { runtimeLabel: runtimeLabel(current) })}</option>}
            {options.map((r) => <option key={r.id} value={r.id}>{runtimeLabel(r)}</option>)}
          </select>
          <p className="mt-1 text-xs text-muted">{rich(t('server-page.installMoreLinkJava'), { link: (c) => <Link href="/java" className="text-accent hover:underline">{c}</Link> })}</p>
          {warnJava && <p role="status" className="mt-1 text-xs text-warn">{warnJava}</p>}</div>
        {isApp(s.software) && (
          <div><Label htmlFor="st-jv">{t('server-page.stockJavaVersion')}</Label>
            <select id="st-jv" className={SELECT} disabled={!stopped || !canOn(s.id, 'servers.settings') || !!f.runtime} value={f.javaVersion} onChange={(e) => setF({ ...f, javaVersion: e.target.value })}>
              {JAVA_CHOICES.map((j) => <option key={j} value={j}>{t('server-page.java2', { j })}</option>)}</select>
            <p className="mt-1 text-xs text-muted">{t('server-page.usedWhenNoInstalled')}</p></div>
        )}
        <div><Label htmlFor="st-jar">{t('server-page.serverJar')}</Label>
          {jars ? (
            <select id="st-jar" className={SELECT} disabled={!stopped || !canOn(s.id, 'servers.settings')} value={f.jar} onChange={(e) => setF({ ...f, jar: e.target.value })}>
              {jarChoices.map((j) => <option key={j} value={j}>{j}</option>)}</select>
          ) : <Input id="st-jar" className="font-mono" disabled={!stopped} value={f.jar} onChange={(e) => setF({ ...f, jar: e.target.value })} />}
          <p className="mt-1 text-xs text-muted">{t('server-page.anyJarServerFolder')}</p></div>
        {!isApp(s.software) && <div className="md:col-span-2"><Label htmlFor="st-ver">{t('server-page.recordedVersion')}</Label><Input id="st-ver" className="max-w-xs font-mono" disabled={!canOn(s.id, 'servers.settings')} value={f.version} onChange={(e) => setF({ ...f, version: e.target.value })} />
          <p className="mt-1 text-xs text-muted">{t('server-page.whatEnderiteRecordsServer')}</p></div>}
        {s.startSettingsHidden ? <p className="text-xs text-muted md:col-span-2">{t('health-card.startSettingsHidden')}</p> : (<>
          <div><Label htmlFor="st-flags">{t('server-page.jvmFlags')}</Label><Input id="st-flags" className="font-mono" disabled={!stopped} value={f.flags} onChange={(e) => setF({ ...f, flags: e.target.value })} placeholder="-XX:+UseG1GC" /></div>
          <div><Label htmlFor="st-args">{t('server-page.programArguments')}</Label><Input id="st-args" className="font-mono" disabled={!stopped} value={f.args} onChange={(e) => setF({ ...f, args: e.target.value })} placeholder="--forceUpgrade" /><p className="mt-1 text-xs text-muted">{isApp(s.software) ? t('server-page.passedAfterJarYour') : t('server-page.passedAfterJarPort')}</p></div>
        </>)}
        {!isApp(s.software) && (
          <div className="md:col-span-2"><Label htmlFor="st-ready">{t('server-page.readyPatternOptional')}</Label>
            <Input id="st-ready" className="max-w-xl font-mono" disabled={!stopped || !canOn(s.id, 'servers.settings') || !s.readyPatternSupported} value={f.ready} onChange={(e) => setF({ ...f, ready: e.target.value })} placeholder="Done \(" />
            <p className="mt-1 text-xs text-muted">{s.readyPatternSupported ? t('server-page.regularExpressionConsoleLine') : t('server-page.daemonNodeTooOld')}</p></div>
        )}
        <div className="md:col-span-2 flex items-center gap-3">
          <Button type="submit" size="sm" disabled={!stopped || busy || !dirty || !canOn(s.id, 'servers.settings')}>{t('server-page.saveStartupSettings')}</Button>
          {!stopped && <span className="text-xs text-muted">{t('server-page.stopServerChangeThese')}</span>}
          {note && <span className="text-xs text-ok" role="status">{note}</span>}
        </div>
        {err && <div className="md:col-span-2"><ErrorText>{err}</ErrorText></div>}
      </form>
    </Card>
  );
}

function Installation({ s, reload, onError, onImport }: { s: ServerDto; reload: () => void; onError: (m: string) => void; onImport?: () => void }) {
  const { t } = useT();
  const { confirm: ask } = useDialogs();
  const { canOn } = useAuth();
  const maySoftware = canOn(s.id, 'servers.software');
  const [hist, setHist] = useState<InstallationDto[]>([]);
  const [versions, setVersions] = useState<VersionInfoDto[]>([]);
  const [builds, setBuilds] = useState<BuildInfoDto[]>([]);
  const [target, setTarget] = useState({ mcVersion: s.mcVersion, buildId: '' });
  const [ack, setAck] = useState(false);
  const [busy, setBusy] = useState(false);
  const stopped = ['OFFLINE', 'CRASHED', 'ERROR'].includes(s.state);
  const paperFamily = HAS_BUILDS.includes(s.software);

  useEffect(() => { api<InstallationDto[]>('GET', `/servers/${s.id}/installations`).then(setHist).catch((e) => onError((e as Error).message)); }, [s.id, s.installation?.status, s.installation?.progress, onError]);
  useEffect(() => { if (isApp(s.software)) return; api<VersionInfoDto[]>('GET', `/software/${s.software}/versions`).then(setVersions).catch(() => setVersions([])); }, [s.software]);
  useEffect(() => {
    // a recorded version the upstream does not list (your own build) has no builds to fetch
    if (!paperFamily || !versions.some((v) => v.id === target.mcVersion)) { setBuilds([]); return; }
    api<BuildInfoDto[]>('GET', `/software/${s.software}/versions/${encodeURIComponent(target.mcVersion)}/builds`).then(setBuilds).catch(() => setBuilds([]));
  }, [s.software, target.mcVersion, paperFamily, versions]);

  async function run(body: object) {
    setBusy(true); onError('');
    try { await api('POST', `/servers/${s.id}/install`, body); reload(); } catch (e) { onError((e as Error).message); } finally { setBusy(false); }
  }
  async function onFile(file: File | undefined) {
    if (!file) return;
    setBusy(true); onError('');
    try { await upload(`/servers/${s.id}/install/upload?name=${encodeURIComponent(file.name)}`, file); reload(); } catch (e) { onError((e as Error).message); } finally { setBusy(false); }
  }

  return (
    <div className="grid items-start gap-4 xl:grid-cols-2">
      <StartupCard s={s} reload={reload} onError={onError} />
      {s.installation && s.installation.status !== 'SUCCEEDED' && (
        <Card role="status" className="xl:col-span-2"><CardTitle>{t('server-page.currentInstallation')}</CardTitle>
          <p className="mt-2 text-sm">{s.installation.status === 'FAILED' ? <span className="text-danger">{t('server-page.failed', { error: s.installation.error })}</span> : `${s.installation.status.toLowerCase()} · ${s.installation.progress}%`}</p>
          {s.installation.status !== 'FAILED' && <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-surface-2"><div className="h-full bg-accent transition-all" style={{ width: `${s.installation.progress}%` }} /></div>}
        </Card>
      )}
      <Card className="space-y-3">
        <CardTitle>{t('server-page.software')}</CardTitle>
        {!stopped && <p className="text-sm text-muted">{t('server-page.stopServerChangeIts')}</p>}
        <div className="flex flex-wrap gap-2">
          {!isApp(s.software) && <Button variant="secondary" size="sm" disabled={!stopped || busy || !maySoftware} onClick={() => void ask({ title: t('server-page.reDownloadCurrentVersion'), body: t('server-page.existingJarKeptServer'), confirm: t('server-page.reDownload') }).then((yes) => { if (yes) void run({ action: 'reinstall' }); })}>{t('server-page.reinstallCurrentVersion')}</Button>}
          <label className={cn('inline-flex h-8 cursor-pointer items-center rounded-md border border-border bg-surface-2 px-3 text-sm', (!stopped || busy || !maySoftware) && 'pointer-events-none opacity-50')}>{t('server-page.uploadCustomJar')}<input type="file" accept=".jar" className="sr-only" disabled={!stopped || busy || !maySoftware} onChange={(e) => { void onFile(e.target.files?.[0]); e.target.value = ''; }} />
          </label>
          {onImport && <Button variant="secondary" size="sm" disabled={!stopped || busy} onClick={onImport}>{t('server-page.importExistingFiles')}</Button>}
        </div>
        <p className="text-xs text-muted">{t('server-page.uploadedJarsCannotChecksum')}</p>
      </Card>
      {maySoftware && !isApp(s.software) && <UpdateAssistant s={s} stopped={stopped} busy={busy} update={run} reload={reload} onError={onError} />}
      {s.software !== 'SPIGOT' && !isApp(s.software) && (
        <Card className="space-y-3">
          <CardTitle>{t('server-page.changeVersion')}</CardTitle>
          <p className="text-xs text-muted">{t('server-page.downloadsNewServerSoftware')}</p>
          <div className="grid gap-3 sm:grid-cols-2">
            <div><Label htmlFor="uv">{t('server-page.version')}</Label>
              <select id="uv" className={SELECT} value={target.mcVersion} onChange={(e) => setTarget({ mcVersion: e.target.value, buildId: '' })}>
                {[...new Set([s.mcVersion, ...versions.map((v) => v.id)])].map((v) => <option key={v} value={v}>{v}</option>)}</select></div>
            {paperFamily && <div><Label htmlFor="ub">{t('server-page.build2')}</Label>
              <select id="ub" className={SELECT} value={target.buildId} onChange={(e) => setTarget({ ...target, buildId: e.target.value })}>
                <option value="">{t('server-page.newestStable')}</option>{builds.map((b) => <option key={b.id} value={b.id}>{buildLabel(b)}</option>)}</select></div>}
          </div>
          <label className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-1" checked={ack} onChange={(e) => setAck(e.target.checked)} /><span>{t('server-page.skipAutomaticBackupRecommended')}</span></label>
          <Button size="sm" disabled={!stopped || busy || !maySoftware} onClick={() => void run({ action: 'update', mcVersion: target.mcVersion, ...(target.buildId ? { buildId: target.buildId } : {}), ...(ack ? { acknowledgeNoBackup: true } : { backupFirst: true }) })}>{ack ? t('server-page.update') : t('server-page.backUpUpdate')}</Button>
        </Card>
      )}
      <Card className="space-y-2 xl:col-span-2"><CardTitle>{t('server-page.history')}</CardTitle>
        {hist.length === 0 ? <p className="text-sm text-muted">{t('server-page.nothingYet')}</p> : hist.map((h) => (
          <details key={h.id} className="rounded-md border border-border p-3 text-sm">
            <summary className="cursor-pointer">{h.kind} · {h.mcVersion}{h.buildId ? ` #${h.buildId}` : ''} · <span className={h.status === 'FAILED' ? 'text-danger' : ''}>{h.status.toLowerCase()}</span> · {h.verified ? t('server-page.checksumVerified') : t('server-page.verified')} · {timeAgo(h.createdAt)}</summary>
            {h.sha256 && <p className="mt-2 break-all font-mono text-xs text-muted">{t('server-page.sha256', { sha256: h.sha256 })}</p>}
            {h.error && <p className="mt-2 text-xs text-danger">{h.error}</p>}
            <pre className="mt-2 max-h-48 overflow-auto whitespace-pre-wrap font-mono text-xs text-muted">{h.log || t('server-page.noLog')}</pre>
          </details>
        ))}
      </Card>
    </div>
  );
}

function LiveUsage({ s, live }: { s: ServerDto; live: NonNullable<ServerDto['live']> }) {
  const { t } = useT();
  const r = memoryReading(live, s.memoryMb, s.memoryPlan.heapMb);
  const mb = (b?: number) => (b == null ? null : formatBytes(b));
  const parts: [string, number | undefined][] = [[t('server-page.processMemory'), live.anonBytes], [t('server-page.sharedTmp'), live.shmemBytes], [t('server-page.pageCache'), live.fileBytes], [t('server-page.kernel'), live.kernelBytes]];
  return (
    <Card><CardTitle>{t('server-page.liveUsage')}</CardTitle>
      <p className="mt-2 text-sm tabular-nums">{t('server-page.memory2', { formatBytes: formatBytes(live.memoryBytes), formatBytes2: formatBytes(live.memoryLimitBytes) })}{typeof live.cpuPercent === 'number' && <> {t('server-page.cpu', { cpuPercent: live.cpuPercent.toFixed(0) })}</>}</p>
      <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-surface-2" role="progressbar" aria-label={t('server-page.memory')} aria-valuenow={Math.round((live.memoryBytes / live.memoryLimitBytes) * 100)} aria-valuemin={0} aria-valuemax={100}>
        <div className="h-full bg-accent" style={{ width: `${Math.min(100, (live.memoryBytes / live.memoryLimitBytes) * 100)}%` }} /></div>
      <p className="mt-2 text-xs text-muted tabular-nums" data-testid="memory-peak">{t('server-page.peakSinceStartLimit', { formatBytes: formatBytes(live.peakMemoryBytes ?? live.memoryBytes), peakPct: r.peakPct, heapMb: s.memoryPlan.heapMb })}{r.outsideHeapMb != null && <> {t('server-page.aboutMibOutsideHeap', { outsideHeapMb: r.outsideHeapMb })}</>}</p>
      {parts.some(([, v]) => v != null) && (
        <p className="mt-1 text-xs text-muted tabular-nums" data-testid="memory-breakdown">{parts.filter(([, v]) => v != null).map(([k, v]) => `${k} ${mb(v)}`).join(' · ')}</p>
      )}
      {r.warning && <p role="alert" className="mt-2 text-xs text-warn" data-testid="memory-warning">{r.warning}</p>}
      {typeof live.throttlePercent === 'number' && live.throttlePercent >= 5 && <p role="alert" className="mt-2 text-xs text-warn" data-testid="cpu-throttle">{t('server-page.cpuLimitHeldServer', { throttlePercent: live.throttlePercent })}</p>}
      {typeof live.diskUsedBytes === 'number' && <p className="mt-2 text-xs text-muted tabular-nums">{t('server-page.diskMib', { formatBytes: formatBytes(live.diskUsedBytes), diskMb: s.diskMb })} {live.diskHard ? t('server-page.hardLimitWritesFail') : t('server-page.softLimitCheckedEvery')}</p>}
    </Card>
  );
}

function Settings({ s, reload, onError }: { s: ServerDto; reload: () => void; onError: (m: string) => void }) {
  const { t: tx } = useT();
  const { confirm: ask } = useDialogs();
  const router = useRouter();
  const { can, canOn } = useAuth();
  const stopped = ['OFFLINE', 'CRASHED', 'ERROR'].includes(s.state);
  const [f, setF] = useState({ name: s.name, description: s.description ?? '', memoryMb: String(s.memoryMb), cpuPercent: String(s.cpuPercent), diskMb: String(s.diskMb) });
  const [mc, setMc] = useState<MemoryChoice>({ heapMode: s.heapMode, heapValue: s.heapValue == null ? '' : String(s.heapValue), flagPreset: s.flagPreset });
  const [saved, setSaved] = useState(false);
  const [deleteData, setDeleteData] = useState(false);
  const [crash, setCrash] = useState({ policy: s.crashPolicy, retries: String(s.crashMaxRetries), base: String(s.crashBackoffBaseSec), max: String(s.crashBackoffMaxSec) });
  const [crashSaved, setCrashSaved] = useState(false);
  const [tpl, setTpl] = useState('');
  const [tplDone, setTplDone] = useState('');
  async function saveCrash(e: FormEvent) {
    e.preventDefault(); onError(''); setCrashSaved(false);
    try { await api('PATCH', `/servers/${s.id}`, { crashPolicy: crash.policy, crashMaxRetries: Number(crash.retries), crashBackoffBaseSec: Number(crash.base), crashBackoffMaxSec: Number(crash.max) }); setCrashSaved(true); reload(); }
    catch (err) { onError((err as Error).message); }
  }
  async function saveTemplate(e: FormEvent) {
    e.preventDefault(); onError(''); setTplDone('');
    try { const t = await api<{ name: string }>('POST', `/templates/from-server/${s.id}`, { name: tpl.trim() }); setTplDone(tx('server-page.templateSaved', { name: t.name })); setTpl(''); } catch (err) { onError((err as Error).message); }
  }
  async function save(e: FormEvent) {
    e.preventDefault(); onError(''); setSaved(false);
    try {
      await api('PATCH', `/servers/${s.id}`, { name: f.name.trim(), description: f.description, ...(stopped ? { memoryMb: Number(f.memoryMb), cpuPercent: Number(f.cpuPercent), diskMb: Number(f.diskMb), heapMode: mc.heapMode, heapValue: heapValueOf(mc), flagPreset: mc.flagPreset } : {}) });
      setSaved(true); reload();
    } catch (err) { onError((err as Error).message); }
  }
  async function remove() {
    if (!(await ask({ title: tx('server-page.deleteServer'), body: deleteData ? tx('server-page.deleteAllItsFiles', { name: s.name }) : tx('server-page.deleteItsFilesStay', { name: s.name }), confirm: tx('common.delete'), danger: true }))) return;
    try { await api('DELETE', `/servers/${s.id}?deleteData=${deleteData}`); router.push('/servers'); } catch (err) { onError((err as Error).message); }
  }
  return (
    <div className="grid items-start gap-4 xl:grid-cols-2">
      <Card className="xl:col-span-2"><form onSubmit={save} className="grid gap-4 md:grid-cols-3" aria-label={tx('server-page.serverSettings')}>
        <div className="md:col-span-3"><Label htmlFor="sn">{tx('server-page.name')}</Label><Input id="sn" required maxLength={64} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></div>
        <div className="md:col-span-3"><Label htmlFor="sd">{tx('server-page.description')}</Label><Input id="sd" maxLength={500} value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} /></div>
        <div><Label htmlFor="sm">{tx('server-page.memoryLimitMib')}</Label><Input id="sm" type="number" min={256} disabled={!stopped} value={f.memoryMb} onChange={(e) => setF({ ...f, memoryMb: e.target.value })} /></div>
        <div><Label htmlFor="sc">{tx('server-page.cpu2')}</Label><Input id="sc" type="number" min={10} disabled={!stopped} value={f.cpuPercent} onChange={(e) => setF({ ...f, cpuPercent: e.target.value })} /></div>
        <div><Label htmlFor="sk">{tx('server-page.diskMib2')}</Label><Input id="sk" type="number" min={128} disabled={!stopped} value={f.diskMb} onChange={(e) => setF({ ...f, diskMb: e.target.value })} /></div>
        <MemorySettings software={s.software} memoryMb={Number(f.memoryMb)} value={mc} onChange={setMc} disabled={!stopped} idPrefix="set" suggestHeapMb={s.memoryPlan.heapMb} />
        <p className="text-xs text-muted md:col-span-3">{tx('server-page.javaJarJvmFlags')}</p>
        {!stopped && <p className="text-xs text-muted md:col-span-3">{tx('server-page.resourceLimitsOnlyChanged')}</p>}
        <div className="flex items-center gap-3 md:col-span-3"><Button type="submit">{tx('common.save')}</Button>{saved && <span role="status" className="text-sm text-ok">{tx('server-page.saved')}</span>}</div>
      </form></Card>
      {canOn(s.id, 'servers.files.edit') && <ServerIconCard s={s} reload={reload} />}
      <TagsCard s={s} reload={reload} />
      {!s.startSettingsHidden && <EnvironmentCard s={s} disabled={!stopped} reload={reload} onError={onError} />}
      <Card><form onSubmit={saveCrash} className="grid gap-4 md:grid-cols-4" aria-label={tx('server-page.crashRecovery')}>
        <div className="md:col-span-4"><CardTitle>{tx('server-page.crashRecovery')}</CardTitle><p className="mt-1 text-xs text-muted">{tx('server-page.whenServerExitsUnexpectedly')}</p></div>
        <div><Label htmlFor="cp">{tx('server-page.policy')}</Label><select id="cp" className={SELECT} value={crash.policy} onChange={(e) => setCrash({ ...crash, policy: e.target.value as typeof crash.policy })}><option value="NEVER">{tx('server-page.neverRestart')}</option><option value="ONCE">{tx('server-page.restartOnce')}</option><option value="RETRY_N">{tx('server-page.retryUpNTimes')}</option><option value="CONTINUOUS">{tx('server-page.keepRestartingBackOff')}</option></select></div>
        <div><Label htmlFor="cr">{tx('server-page.maxRetries')}</Label><Input id="cr" type="number" min={1} max={20} disabled={crash.policy !== 'RETRY_N'} value={crash.retries} onChange={(e) => setCrash({ ...crash, retries: e.target.value })} /></div>
        <div><Label htmlFor="cb">{tx('server-page.firstDelayS')}</Label><Input id="cb" type="number" min={1} max={3600} disabled={crash.policy === 'NEVER'} value={crash.base} onChange={(e) => setCrash({ ...crash, base: e.target.value })} /></div>
        <div><Label htmlFor="cm">{tx('server-page.longestDelayS')}</Label><Input id="cm" type="number" min={1} max={86400} disabled={crash.policy === 'NEVER'} value={crash.max} onChange={(e) => setCrash({ ...crash, max: e.target.value })} /></div>
        <div className="flex items-center gap-3 md:col-span-4"><Button type="submit">{tx('common.save')}</Button>{crashSaved && <span role="status" className="text-sm text-ok">{tx('server-page.saved')}</span>}</div>
      </form></Card>
      {can('templates.manage') && <Card><form onSubmit={saveTemplate} className="flex flex-wrap items-end gap-3" aria-label={tx('server-page.saveTemplate')}>
        <div className="min-w-56 flex-1"><Label htmlFor="tn">{tx('server-page.saveTemplate')}</Label><Input id="tn" required maxLength={64} placeholder={tx('server-page.templateName')} value={tpl} onChange={(e) => setTpl(e.target.value)} /></div>
        <Button type="submit" variant="secondary">{tx('server-page.saveTemplate2')}</Button>{tplDone && <span role="status" className="text-sm text-ok">{tplDone}</span>}
        <p className="w-full text-xs text-muted">{tx('server-page.capturesSoftwareVersionResources')}</p>
      </form></Card>}
      {canOn(s.id, 'servers.transfer') && <TransferCard s={s} stopped={stopped} reload={reload} />}
      {canOn(s.id, 'servers.delete') && <Card className="space-y-3 border-danger/30"><CardTitle className="text-danger">{tx('server-page.dangerZone')}</CardTitle>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={deleteData} onChange={(e) => setDeleteData(e.target.checked)} />{tx('server-page.alsoPermanentlyDeleteServer')}</label>
        <Button variant="danger" size="sm" disabled={!stopped} onClick={() => void remove()}>{tx('server-page.deleteServer2')}</Button>
        {!stopped && <p className="text-xs text-muted">{tx('server-page.stopServerBeforeDeleting')}</p>}
      </Card>}
    </div>
  );
}

function Activity({ id }: { id: string }) {
  const { t } = useT();
  const [items, setItems] = useState<ServerActivityDto[] | null>(null);
  useEffect(() => { api<ServerActivityDto[]>('GET', `/servers/${id}/activity`).then(setItems).catch(() => setItems([])); }, [id]);
  return (
    <Card className="divide-y divide-border p-0">
      {items === null ? <p className="p-5 text-sm text-muted">{t('common.loading')}</p> : items.length === 0 ? <p className="p-5 text-sm text-muted">{t('server-page.noActivity')}</p> : items.map((a) => (
        <div key={a.id} className="flex items-center justify-between gap-3 px-5 py-2.5 text-sm">
          <span><span title={a.action}>{actionLabel(a.action)}</span>{!a.success && <span className="ml-2 text-xs text-danger">{t('common.failed')}</span>}<span className="ml-2 text-xs text-muted">{a.admin?.username ?? 'system'}</span></span>
          <time className="text-xs text-muted" dateTime={a.createdAt}>{timeAgo(a.createdAt)}</time>
        </div>
      ))}
    </Card>
  );
}

export default function ServerPage() {
  const { t: tx } = useT();
  const { id } = useParams<{ id: string }>();
  const [s, setS] = useState<ServerDto | null>(null);
  const urlp = useUrlParams();
  const setParam = urlp.set;
  const serverName = s?.name;
  useEffect(() => { if (serverName) document.title = `${serverName} · Enderite`; }, [serverName]);
  const rawTab = urlp.get('tab');
  // without ?tab= the page opens the section this administrator chose in Settings (Overview when none, or when it is not available here)
  const { can, canOn } = useAuth();
  const mine = useAppearance().account?.defaultTab;
  const { tab, home } = resolveTab(rawTab, mine, s?.software ?? 'PAPER', (x) => !s || canOn(s.id, TAB_PERM[x]));
  // the tab lives in the URL so the browser's back button steps between tabs and folders instead of leaving the server
  const [cloning, setCloning] = useState(false);
  const setTab = (t: Tab) => { if (t !== tab) urlp.only({ tab: t === home ? null : t }); };
  const [error, setError] = useState('');
  const [missing, setMissing] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const wantsImport = urlp.get('import') === '1';
  const importAllowed = canOn(id, 'servers.import');
  const importReady = !!s && ['OFFLINE', 'CRASHED', 'ERROR'].includes(s.state);
  // the create form sends you here with ?import=1; the dialog opens as soon as the installation is done
  useEffect(() => { if (wantsImport && importAllowed && importReady) { setImportOpen(true); setParam({ import: null }, 'replace'); } }, [wantsImport, importAllowed, importReady, setParam]);

  const load = useCallback(() => api<ServerDto>('GET', `/servers/${id}`).then(setS).catch((e) => { if ((e as { status?: number }).status === 404) setMissing(true); else setError((e as Error).message); }), [id]);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    const t = setInterval(() => void load(), s && isTransient(s.state) ? 1500 : 5000);
    return () => clearInterval(t);
  }, [load, s]);

  if (missing) return <Card className="text-center text-sm text-muted">{rich(tx('server-page.serverDoesExistLink'), { link: (c) => <Link href="/servers" className="text-accent underline">{c}</Link> })}</Card>;
  if (!s) return <p className="text-sm text-muted">{error || tx('common.loading')}</p>;
  return (
    <div className="space-y-6 pb-16 lg:pb-0">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div><Link href="/servers" className="text-xs text-muted hover:text-fg">{tx('server-page.servers')}</Link>
          <div className="mt-1 flex items-center gap-3"><ServerIcon server={s} /><h1 className="text-xl font-semibold">{s.name}</h1><StateBadge state={s.state} /></div>
          {s.description && <p className="mt-1 text-sm text-muted">{s.description}</p>}</div>
        <div className="flex items-start gap-2">
        {can('servers.create') && <Button size="sm" variant="secondary" onClick={() => setCloning(true)}><Copy size={14} aria-hidden />{tx('server-page.clone')}</Button>}
        {canOn(s.id, 'servers.power', 'servers.kill') && <div className="hidden lg:block"><PowerButtons server={s} onDone={() => void load()} onError={setError} /></div>}
        </div>
      </header>
      {cloning && <CloneDialog server={s} onClose={() => setCloning(false)} />}
      {canOn(s.id, 'servers.power', 'servers.kill') && (
        <div className="bottom-chrome fixed inset-x-0 bottom-[calc(var(--nav-h)+env(safe-area-inset-bottom))] z-20 border-t border-border bg-surface/95 px-3 py-2 backdrop-blur lg:hidden" data-testid="power-bar">
          <PowerButtons server={s} onDone={() => void load()} onError={setError} className="flex-nowrap [&>button]:h-11 [&>button]:flex-1" />
        </div>
      )}
      <ErrorText>{error}</ErrorText>
      <div className="md:flex md:items-start md:gap-6 lg:block lg:space-y-6">
      <ScrollTabs label={tx('server-page.serverSections')} current={tab} onSelect={(t) => setTab(t as Tab)} tabs={TABS.filter((t) => canOn(s.id, TAB_PERM[t]) && tabShown(t, s.software)).map((t) => ({ key: t, label: tabLabel(t, s.software) }))} />
      <div className="mt-6 min-w-0 flex-1 space-y-6 md:mt-0 lg:mt-0">
      {tab === 'Overview' && <Overview s={s} />}
      {tab === 'Console' && <ConsoleTab server={s} />}
      {tab === 'Players' && <PlayersTab server={s} />}
      {tab === 'Worlds' && <WorldsTab server={s} />}
      {tab === 'Files' && <><FilesTab server={s} onImport={importAllowed ? () => setImportOpen(true) : undefined} />{canOn(s.id, 'servers.sftp') && <SftpCard server={s} />}</>}
      {tab === 'Shell' && tabShown('Shell', s.software) && <ShellTab server={s} />}
      {tab === 'Config' && tabShown('Config', s.software) && <ConfigTab server={s} />}
      {tab === 'Plugins' && tabShown('Plugins', s.software) && <PluginsTab server={s} />}
      {tab === 'Backups' && <BackupsTab server={s} />}
      {tab === 'Schedules' && <SchedulesTab server={s} />}
      {tab === 'Network' && <NetworkTab server={s} />}
      {tab === 'Monitoring' && <MonitoringTab server={s} />}
      {tab === 'Installation' && <Installation s={s} reload={() => void load()} onError={setError} onImport={importAllowed ? () => setImportOpen(true) : undefined} />}
      {tab === 'Settings' && <Settings s={s} reload={() => void load()} onError={setError} />}
      {tab === 'Activity' && <div className="space-y-4"><Timeline id={s.id} /><Activity id={s.id} /></div>}
      {importOpen && <ImportDialog server={s} onClose={() => setImportOpen(false)} onDone={() => void load()} />}
      {wantsImport && importAllowed && !importReady && s.state === 'INSTALLING' && <p role="status" className="text-xs text-muted">{tx('server-page.importStepOpensWhen')}</p>}
      </div>
      </div>
    </div>
  );
}
