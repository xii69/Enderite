'use client';
import { DEFAULT_APP_JAVA, HAS_BUILDS, JAVA_CHOICES, buildLabel, isApp } from '@/lib/software';
import { FormEvent, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { AlertTriangle } from 'lucide-react';
import { SOFTWARE_GROUPS } from '@enderite/shared';
import type { BuildInfoDto, JavaRequirementDto, JavaRuntimeDto, NodeDto, ServerDto, SoftwareInfo, SoftwareType, VersionInfoDto } from '@enderite/shared';
import { api } from '@/lib/api';
import { javaWarning, runtimeLabel, splitArgs, usableRuntimes } from '@/lib/java';
import { MemorySettings } from '@/components/server/memory-settings';
import type { FlagPreset, HeapMode } from '@enderite/shared';
import { useAuth } from '@/components/auth-provider';
import { exposesBeyondHost, parseFlags, parseProperties, SCOPES } from '@/lib/servers';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { ErrorText, Input, Label } from '@/components/ui/input';
import type { TemplateDto } from '@/lib/templates';
import { useT } from '@/components/appearance-provider';
import { rich } from '@/lib/i18n/rich';

const SELECT = 'h-9 w-full rounded-md border border-border bg-bg px-3 text-sm';

export default function NewServerPage() {
  const { t: tx } = useT();
  const router = useRouter();
  const { can } = useAuth();
  const [nodes, setNodes] = useState<NodeDto[]>([]);
  const [software, setSoftware] = useState<SoftwareInfo[]>([]);
  const [versions, setVersions] = useState<VersionInfoDto[] | null>(null);
  const [builds, setBuilds] = useState<BuildInfoDto[]>([]);
  const [java, setJava] = useState<JavaRequirementDto | null>(null);
  const [error, setError] = useState('');
  const [lookupError, setLookupError] = useState('');
  const [busy, setBusy] = useState(false);
  const [f, setF] = useState({
    name: '', nodeId: '', software: 'PAPER' as SoftwareType, snapshots: false, mcVersion: '', buildId: '', javaVersion: '', javaRuntimeId: '', programArgs: '',
    memoryMb: '3072', heapMode: 'MANUAL' as HeapMode, heapValue: '2048', flagPreset: 'RECOMMENDED' as FlagPreset, cpuPercent: '200', diskMb: '10240', flags: '', props: '', scope: 'HOST_LOCAL', hostPort: '', bindIp: '', eula: false, manualJar: false, appPort: '8080', importFiles: false,
  });
  const [runtimes, setRuntimes] = useState<JavaRuntimeDto[]>([]);
  useEffect(() => { api<{ runtimes: JavaRuntimeDto[] }>('GET', '/java').then((r) => setRuntimes(r.runtimes)).catch(() => setRuntimes([])); }, []);
  const effNode = f.nodeId || (nodes.length === 1 ? nodes[0]!.id : '');
  const runtimeOptions = effNode ? usableRuntimes(runtimes, effNode, java?.required ?? 0) : [];
  const chosenRuntime = runtimeOptions.find((r) => r.id === f.javaRuntimeId);
  const chosenMajor = chosenRuntime ? chosenRuntime.major : f.javaVersion ? Number(f.javaVersion) : java?.recommended ?? 0;
  const warnJava = java ? javaWarning(java.required, chosenMajor) : null;
  const [templates, setTemplates] = useState<TemplateDto[]>([]);
  const [tplId, setTplId] = useState('');
  const tplVersion = useRef<string | null>(null);
  function applyTemplate(id: string, list = templates) {
    setTplId(id);
    const t = list.find((x) => x.id === id);
    if (!t) { tplVersion.current = null; return; }
    tplVersion.current = t.mcVersion;
    setF((p) => ({ ...p, software: t.software as SoftwareType, memoryMb: String(t.memoryMb), heapValue: p.heapMode === 'MANUAL' ? String(Math.max(256, Math.floor((t.memoryMb * 2) / 3 / 128) * 128)) : p.heapValue, cpuPercent: String(t.cpuPercent), diskMb: String(t.diskMb), javaVersion: t.javaVersion ? String(t.javaVersion) : '', flags: t.jvmFlags.join(' '), props: Object.entries(t.properties).map(([k, v]) => `${k}=${v}`).join('\n') }));
  }
  useEffect(() => {
    api<TemplateDto[]>('GET', '/templates').then((l) => { setTemplates(l); const id = new URLSearchParams(window.location.search).get('template'); if (id) applyTemplate(id, l); }).catch(() => setTemplates([]));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const set = <K extends keyof typeof f>(k: K, v: (typeof f)[K]) => setF((p) => ({ ...p, [k]: v }));
  const meta = software.find((s) => s.type === f.software);
  const app = isApp(f.software);

  useEffect(() => {
    api<NodeDto[]>('GET', '/nodes').then((n) => { setNodes(n); const first = n.find((x) => x.status === 'ONLINE') ?? n[0]; void first; }).catch((e) => setError((e as Error).message));
    api<SoftwareInfo[]>('GET', '/software').then(setSoftware).catch((e) => setError((e as Error).message));
  }, []);

  useEffect(() => {
    let live = true;
    setVersions(null); setLookupError(''); setBuilds([]); setJava(null);
    if (app) { setVersions([]); setF((p) => ({ ...p, mcVersion: '', buildId: '', javaVersion: String(DEFAULT_APP_JAVA), flagPreset: 'NONE', props: '' })); return; }
    api<VersionInfoDto[]>('GET', `/software/${f.software}/versions${f.snapshots ? '?snapshots=true' : ''}`)
      .then((v) => { if (!live) return; setVersions(v); setF((p) => ({ ...p, mcVersion: tplVersion.current && v.some((x) => x.id === tplVersion.current) ? tplVersion.current : v[0]?.id ?? '', buildId: '' })); })
      .catch((e) => { if (live) { setVersions([]); setLookupError(tx('new-server.couldFetchVersionsFrom', { message: (e as Error).message })); } });
    return () => { live = false; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [f.software, f.snapshots]);

  useEffect(() => {
    if (!f.mcVersion || app) return;
    let live = true;
    setLookupError('');
    api<JavaRequirementDto>('GET', `/software/${f.software}/versions/${encodeURIComponent(f.mcVersion)}/java`).then((j) => { if (live) { setJava(j); setF((p) => ({ ...p, javaVersion: '' })); } }).catch((e) => { if (live) { setJava(null); setLookupError((e as Error).message); } });
    if (HAS_BUILDS.includes(f.software)) api<BuildInfoDto[]>('GET', `/software/${f.software}/versions/${encodeURIComponent(f.mcVersion)}/builds`).then((b) => { if (live) setBuilds(b); }).catch(() => { if (live) setBuilds([]); });
    return () => { live = false; };
  }, [f.software, f.mcVersion]);

  const mem = Number(f.memoryMb);
  const flagsPreview = useMemo(() => parseFlags(f.flags), [f.flags]);

  async function submit(e: FormEvent) {
    e.preventDefault(); setError('');
    const { props, error: pe } = parseProperties(f.props);
    if (pe) return setError(pe);
    setBusy(true);
    try {
      const s = await api<ServerDto>('POST', '/servers', {
        name: f.name.trim(), ...(f.nodeId ? { nodeId: f.nodeId } : {}), software: f.software, ...(app ? {} : { mcVersion: f.mcVersion }), ...(f.buildId && !app ? { buildId: f.buildId } : {}),
        ...(f.javaRuntimeId ? { javaRuntimeId: f.javaRuntimeId } : f.javaVersion ? { javaVersion: Number(f.javaVersion) } : {}),
        ...(splitArgs(f.programArgs).length ? { programArgs: splitArgs(f.programArgs) } : {}),
        memoryMb: mem, heapMode: f.heapMode, ...(f.heapMode !== 'AUTO' ? { heapValue: Number(f.heapValue) } : {}), flagPreset: f.flagPreset, cpuPercent: Number(f.cpuPercent), diskMb: Number(f.diskMb), ...(flagsPreview.length ? { jvmFlags: flagsPreview } : {}),
        port: { scope: f.scope, ...(app ? { containerPort: Number(f.appPort) } : {}), ...(f.hostPort ? { hostPort: Number(f.hostPort) } : {}), ...(f.bindIp && exposesBeyondHost(f.scope) ? { bindIp: f.bindIp } : {}) },
        ...(app ? {} : { properties: props, eulaAccepted: meta?.needsEula ? f.eula : false }), ...(f.manualJar && !app ? { manualJar: true } : {}),
      });
      router.push(`/servers/${s.id}${f.importFiles && can('servers.import') ? '?import=1' : ''}`);
    } catch (err) { setError((err as Error).message); setBusy(false); }
  }

  const scope = SCOPES.find((s) => s.value === f.scope)!;
  return (
    <form onSubmit={submit} className="mx-auto max-w-3xl space-y-6" aria-label={tx('new-server.createServer')}>
      <header><h1 className="text-xl font-semibold">{tx('new-server.newServer')}</h1><p className="text-sm text-muted">{app ? tx('new-server.javaAppRunsYour') : tx('new-server.softwareDownloadedFromOfficial')}</p></header>
      <ErrorText>{error}</ErrorText>
      {templates.length > 0 && (
        <Card><Label htmlFor="tpl">{tx('new-server.startFromTemplateOptional')}</Label>
          <select id="tpl" className={SELECT} value={tplId} onChange={(e) => applyTemplate(e.target.value)}><option value="">{tx('common.none')}</option>{templates.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}</select>
          <p className="mt-1 text-xs text-muted">{tx('new-server.fillsSoftwareVersionResources')}</p></Card>
      )}

      <Card className="grid gap-4 md:grid-cols-2">
        <div className="md:col-span-2"><Label htmlFor="name">{tx('new-server.name')}</Label><Input id="name" required maxLength={64} value={f.name} onChange={(e) => set('name', e.target.value)} /></div>
        <div className="md:col-span-2"><Label htmlFor="node">{tx('new-server.node')}</Label>
          <select id="node" className={SELECT} value={f.nodeId} onChange={(e) => set('nodeId', e.target.value)}>
            <option value="">{tx('new-server.automaticBestOpenNode')}</option>
            {nodes.map((n) => <option key={n.id} value={n.id}>{n.name} ({n.cordoned ? 'cordoned' : n.status.toLowerCase()})</option>)}
          </select></div>
        <div><Label htmlFor="sw">{tx('new-server.software')}</Label>
          <select id="sw" className={SELECT} value={f.software} onChange={(e) => set('software', e.target.value as SoftwareType)}>
            {SOFTWARE_GROUPS.filter((g) => software.some((s) => s.group === g)).map((g) => (
              <optgroup key={g} label={g}>{software.filter((s) => s.group === g).map((s) => <option key={s.type} value={s.type}>{s.label}</option>)}</optgroup>
            ))}
          </select></div>
        {!app && <div><Label htmlFor="ver">{tx('new-server.version')}</Label>
          <select id="ver" required disabled={!versions?.length} className={SELECT} value={f.mcVersion} onChange={(e) => set('mcVersion', e.target.value)}>
            {versions === null ? <option>{tx('common.loading')}</option> : versions.map((v) => <option key={v.id} value={v.id}>{v.id}{v.kind === 'snapshot' ? ' (snapshot)' : ''}</option>)}
          </select></div>}
        {f.software === 'VANILLA' && <label className="flex items-center gap-2 text-sm md:col-span-2"><input type="checkbox" checked={f.snapshots} onChange={(e) => set('snapshots', e.target.checked)} />{tx('new-server.includeSnapshots')}</label>}
        {HAS_BUILDS.includes(f.software) && (
          <div className="md:col-span-2"><Label htmlFor="build">{tx('new-server.build')}</Label>
            <select id="build" className={SELECT} value={f.buildId} onChange={(e) => set('buildId', e.target.value)}>
              <option value="">{f.software === 'FORGE' ? tx('new-server.recommendedBuild') : tx('new-server.newestStableRecommended')}</option>
              {builds.map((b) => <option key={b.id} value={b.id}>{buildLabel(b)}</option>)}
            </select>
            {builds.find((b) => b.id === f.buildId)?.channel.toUpperCase() !== 'STABLE' && f.buildId && <p className="mt-1.5 text-xs text-warn">{tx('new-server.buildMarkedStableMay')}</p>}</div>
        )}
        {f.software === 'SPIGOT' && <p className="text-xs text-warn md:col-span-2"><AlertTriangle size={12} className="mr-1 inline" aria-hidden />{tx('new-server.spigotCompiledNodeBuildtools')}</p>}
        <ErrorText>{lookupError}</ErrorText>
        {app && <div className="md:col-span-2"><Label htmlFor="appjava">{tx('new-server.java')}</Label>
          <select id="appjava" className={SELECT} value={f.javaVersion} onChange={(e) => set('javaVersion', e.target.value)} disabled={!!f.javaRuntimeId}>
            {JAVA_CHOICES.map((j) => <option key={j} value={j}>{j === DEFAULT_APP_JAVA ? tx('new-server.javaDefault', { j }) : `Java ${j}`}</option>)}</select>
          <p className="mt-1.5 text-xs text-muted">{tx('new-server.enderiteCannotTellWhat')}</p></div>}
        {!app && <div className="md:col-span-2"><Label htmlFor="java">{tx('new-server.java')}</Label>
          <select id="java" className={SELECT} value={f.javaVersion} onChange={(e) => set('javaVersion', e.target.value)} disabled={!java || !!f.javaRuntimeId}>
            <option value="">{java ? tx('new-server.recommendedJava', { recommended: java.recommended }) : tx('new-server.selectVersionFirst')}</option>
            {java?.allowed.filter((j) => j !== java.recommended).map((j) => <option key={j} value={j}>{`Java ${j}`}</option>)}
          </select>
          {java && <p className="mt-1.5 text-xs text-muted">{tx('new-server.versionRequiresJavaNewer', { required: java.required })}</p>}
          {!app && warnJava && <p role="status" className="mt-1.5 text-xs text-warn"><AlertTriangle size={12} className="mr-1 inline" aria-hidden />{warnJava}</p>}</div>}
        {runtimeOptions.length > 0 && (
          <div className="md:col-span-2"><Label htmlFor="jruntime">{tx('new-server.useJavaYouInstalled')}</Label>
            <select id="jruntime" className={SELECT} value={f.javaRuntimeId} onChange={(e) => set('javaRuntimeId', e.target.value)}>
              <option value="">{tx('new-server.noneUseStockJava')}</option>
              {runtimeOptions.map((r) => <option key={r.id} value={r.id}>{runtimeLabel(r)}</option>)}
            </select></div>
        )}
        <div className="md:col-span-2"><Label htmlFor="pargs">{tx('new-server.programArgumentsOptional')}</Label><Input id="pargs" className="font-mono" value={f.programArgs} onChange={(e) => set('programArgs', e.target.value)} placeholder={app ? '--config=app.conf' : '--forceUpgrade'} />
          <p className="mt-1.5 text-xs text-muted">{app ? tx('new-server.passedAfterJar') : tx('new-server.passedAfterServerJar')} {app ? tx('new-server.portBindAddressOptions') : tx('new-server.manageJavaVersionsJava')}</p></div>
      </Card>

      <Card className="grid gap-4 md:grid-cols-3">
        <div><Label htmlFor="mem">{tx('new-server.memoryLimitMib')}</Label><Input id="mem" type="number" min={256} required value={f.memoryMb} onChange={(e) => set('memoryMb', e.target.value)} /></div>
        <div><Label htmlFor="cpu">{tx('new-server.cpuOneCore')}</Label><Input id="cpu" type="number" min={10} required value={f.cpuPercent} onChange={(e) => set('cpuPercent', e.target.value)} /></div>
        <div><Label htmlFor="disk">{tx('new-server.diskMib')}</Label><Input id="disk" type="number" min={128} required value={f.diskMb} onChange={(e) => set('diskMb', e.target.value)} />
          <p className="mt-1 text-xs text-muted">{tx('new-server.checkedWhenServerStarts')}</p></div>
        {(() => {
          const n = nodes.find((x) => x.id === effNode);
          if (!n || !n.memTotalMb || !(mem >= 256)) return null;
          const after = n.allocatedMemoryMb + mem;
          if (after <= n.memTotalMb * 0.85) return null;
          return <p role="note" className="rounded-md border border-warn/40 bg-warn/10 px-3 py-2 text-xs text-warn md:col-span-3" data-testid="create-memory-note">{tx('new-server.serverLimitsAddUp', { name: n.name, after, memTotalMb: n.memTotalMb, round: Math.round((after / n.memTotalMb) * 100) })}</p>;
        })()}
        <MemorySettings software={f.software} memoryMb={mem} value={{ heapMode: f.heapMode, heapValue: f.heapValue, flagPreset: f.flagPreset }} onChange={(v) => setF((p) => ({ ...p, ...v }))} suggestHeapMb={Number.isFinite(mem) && mem >= 384 ? Math.max(256, Math.floor((mem * 2) / 3 / 128) * 128) : undefined} />
      </Card>

      <Card className="space-y-4">
        <fieldset>
          <legend className="mb-2 text-sm font-medium">{tx('new-server.whoConnect')}</legend>
          <div className="space-y-2">
            {SCOPES.map((s) => (
              <label key={s.value} className="flex cursor-pointer items-start gap-2 text-sm">
                <input type="radio" name="scope" className="mt-1" checked={f.scope === s.value} onChange={() => set('scope', s.value)} />
                <span><span className="font-medium">{s.label}</span><span className="block text-xs text-muted">{s.help}</span></span>
              </label>
            ))}
          </div>
        </fieldset>
        {exposesBeyondHost(f.scope) && (
          <p role="note" className="rounded-md border border-warn/40 bg-warn/10 px-3 py-2 text-xs text-warn">
            <AlertTriangle size={12} className="mr-1 inline" aria-hidden />{f.scope === 'PUBLIC' ? tx('new-server.publishWarnInternet') : tx('new-server.publishWarnNetwork')}
          </p>
        )}
        {app && <div className="max-w-xs"><Label htmlFor="appport">{tx('new-server.portProgramListens')}</Label><Input id="appport" type="number" min={1} max={65535} required value={f.appPort} onChange={(e) => set('appPort', e.target.value)} />
          <p className="mt-1 text-xs text-muted">{tx('new-server.insideContainerProgramMust')}</p></div>}
        {f.scope !== 'INTERNAL' && (
          <div className="grid gap-4 md:grid-cols-2">
            <div><Label htmlFor="hp">{tx('new-server.hostPortOptional')}</Label><Input id="hp" type="number" min={1024} max={65535} placeholder={tx('new-server.autoAllocate')} value={f.hostPort} onChange={(e) => set('hostPort', e.target.value)} />
              <p className="mt-1 text-xs text-muted">{tx('new-server.leaveEmptyPickFirst', { label: scope.label })}</p></div>
            {exposesBeyondHost(f.scope) && <div><Label htmlFor="bip">{tx('new-server.bindIpOptional')}</Label><Input id="bip" className="font-mono" placeholder={tx('new-server.nodeDefault')} value={f.bindIp} onChange={(e) => set('bindIp', e.target.value)} /></div>}
          </div>
        )}
      </Card>

      <Card className="grid gap-4">
        <div><Label htmlFor="flags">{tx('new-server.extraJvmFlagsOptional')}</Label><Input id="flags" className="font-mono" placeholder="-XX:+UseG1GC" value={f.flags} onChange={(e) => set('flags', e.target.value)} />
          <p className="mt-1 text-xs text-muted">{tx('new-server.heapSizeSetFrom')}</p></div>
        {!app && <div><Label htmlFor="props">{tx('new-server.serverPropertiesOptionalKey')}</Label>
          <textarea id="props" rows={3} className="w-full rounded-md border border-border bg-bg px-3 py-2 font-mono text-xs focus:border-accent" placeholder={`motd=${tx('new-server.myServer')}\nmax-players=10`} value={f.props} onChange={(e) => set('props', e.target.value)} /></div>}
        {!app && <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={f.manualJar} onChange={(e) => set('manualJar', e.target.checked)} />{tx('new-server.iWillUploadMy')}</label>}
        {can('servers.import') && <label className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-1" checked={f.importFiles} onChange={(e) => set('importFiles', e.target.checked)} />
          <span>{rich(tx('new-server.iAlreadyHaveServer'), { span: (c) => <span className="block text-xs text-muted">{c}</span> })}</span></label>}
        {meta?.needsEula && (
          <label className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-1" checked={f.eula} onChange={(e) => set('eula', e.target.checked)} />
            <span>{rich(tx('new-server.iAcceptMinecraftEula'), { a: (c) => <a className="text-accent underline" href="https://aka.ms/MinecraftEULA" target="_blank" rel="noreferrer">{c}</a>, code: (c) => <code className="font-mono">{c}</code> })}</span></label>
        )}
      </Card>

      <div className="flex gap-2"><Button type="submit" disabled={busy || (!app && !f.mcVersion) || nodes.length === 0 || (!!meta?.needsEula && !f.eula)}>{busy ? tx('new-server.creating') : tx('new-server.createServer')}</Button><Button type="button" variant="ghost" onClick={() => router.push('/servers')}>{tx('common.cancel')}</Button></div>
    </form>
  );
}
