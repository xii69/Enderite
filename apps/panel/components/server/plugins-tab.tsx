'use client';
import { useAuth } from '@/components/auth-provider';
import { FormEvent, useCallback, useEffect, useRef, useState } from 'react';
import { Download, ExternalLink, Power, RefreshCw, Search, Settings2, Trash2, Unlink, Upload } from 'lucide-react';
import type { ServerDto } from '@enderite/shared';
import { api, uploadWithProgress } from '@/lib/api';
import { checksumLabel, compactCount, dataFolderFor, dependencySummary, type InstalledPlugin, groupVersions, installDecision, jarUploads, pluginBadge, type RepoVersion, SOURCES, type Source, splitUpdates } from '@/lib/plugins';
import { Button } from '@/components/ui/button';
import { Card, CardTitle } from '@/components/ui/card';
import { ErrorText, Input } from '@/components/ui/input';
import { cn, formatBytes, timeAgo } from '@/lib/utils';
import { contentNoun, isModLoader, sourcesFor } from '@/lib/software';
import { ModpackCard } from './modpack-card';
import { PluginDetect } from './plugin-detect';
import { PluginConfig } from './plugin-config';
import { PluginProfiles } from './plugin-profiles';
import { useUrlOpen, useUrlState } from '@/lib/url-state';
import { useT } from '@/components/appearance-provider';

interface Installed extends InstalledPlugin { externalId: string | null; size: number; modified: string }
interface Update { fileName: string; installedVersion: string | null; latestVersion: string | null; latestVersionId: string | null; updateAvailable: boolean; versionKnown?: boolean; error: string | null }
interface Hit { source: Source; externalId: string; name: string; description: string; author: string | null; downloads: number; iconUrl: string | null; pageUrl: string; installed: boolean }
const TONE = { ok: 'bg-ok/15 text-ok', warn: 'bg-warn/15 text-warn', muted: 'bg-surface-2 text-muted' } as const;

function Versions({ server, hit, onInstalled, onError, mayInstall }: { mayInstall: boolean; server: ServerDto; hit: Hit; onInstalled: (msg: string) => void; onError: (m: string) => void }) {
  const { t, tn } = useT();
  const [list, setList] = useState<RepoVersion[] | null>(null);
  const [ack, setAck] = useState(false);
  const [busy, setBusy] = useState('');
  useEffect(() => {
    let live = true;
    api<RepoVersion[]>('GET', `/servers/${server.id}/plugins/repo/${hit.source}/${encodeURIComponent(hit.externalId)}/versions?all=true`).then((v) => { if (live) setList(v); }).catch((e) => { if (live) { setList([]); onError((e as Error).message); } });
    return () => { live = false; };
  }, [server.id, hit.source, hit.externalId, onError]);

  async function install(v: RepoVersion) {
    setBusy(v.versionId); onError('');
    try {
      const r = await api<{ verified: boolean; restartRequired: boolean; plugin: { fileName: string }; dependencies: { name: string; action: string }[]; unresolvedDependencies: { name: string; required: boolean }[] }>('POST', `/servers/${server.id}/plugins`, {
        source: hit.source, externalId: hit.externalId, versionId: v.versionId, allowIncompatible: !v.compatible, acknowledgeUnverified: ack,
      });
      onInstalled(t('plugins-tab.installed', { fileName: r.plugin.fileName, value: r.verified ? ` ${t('plugins-tab.checksumVerified')}` : ` ${t('plugins-tab.verifiableRepositoryPublishesNo')}`, value2: r.dependencies.filter((x) => x.action === 'installed').length ? ` ${t('plugins-tab.alsoInstalledRequired', { dependencies: r.dependencies.filter((x) => x.action === 'installed').map((x) => x.name).join(', ') })}` : '', value3: r.unresolvedDependencies.length ? ` ${t('plugins-tab.installTheseYourself', { unresolvedDependencies: r.unresolvedDependencies.map((x) => `${x.name}${x.required ? '' : ` (${t('plugins-tab.optional')})`}`).join(', ') })}` : '', value4: r.restartRequired ? ` ${t('plugins-tab.restartServerLoad')}` : '' }));
    } catch (e) { onError((e as Error).message); } finally { setBusy(''); }
  }

  if (!list) return <p className="py-2 text-xs text-muted">{t('plugins-tab.loadingVersions')}</p>;
  if (!list.length) return <p className="py-2 text-xs text-muted">{t('plugins-tab.noVersionsFound')}</p>;
  const needsAck = list.some((v) => installDecision(v).ok && (installDecision(v) as { needsAck: boolean }).needsAck);
  const { compatible, other } = groupVersions(list);
  const rows = (items: RepoVersion[]) => (
      <ul className="divide-y divide-border">
        {items.map((v) => {
          const d = installDecision(v);
          return (
            <li key={v.versionId} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-1.5 text-sm">
              <span className="min-w-24 font-medium">{v.versionName}</span>
              <span className="text-xs text-muted">{v.channel}</span>
              <span className={cn('rounded px-1.5 py-0.5 text-[10px]', v.compatible ? 'bg-ok/15 text-ok' : 'bg-warn/15 text-warn')}>{v.compatible ? `fits ${server.mcVersion}` : t('plugins-tab.listed', { mcVersion: server.mcVersion })}</span>
              {(() => { const ds = dependencySummary(v); return ds.auto || ds.manual.length ? <span className="text-xs text-muted">{ds.auto ? tn('plugins-tab.requiredAuto', ds.auto) : ''}{ds.manual.length ? ` ${t('plugins-tab.needsInstallSeparately', { manual: ds.manual.join(', ') })}` : ''}</span> : null; })()}
              {v.file && <span className="text-xs text-muted">{checksumLabel(v.file.algo)}{v.file.size ? ` · ${formatBytes(v.file.size)}` : ''}</span>}
              <span className="ml-auto flex items-center gap-2">
                {!d.ok ? <span className="text-xs text-muted">{d.reason}</span> : (
                  <Button size="sm" variant={v.compatible ? 'primary' : 'secondary'} disabled={!mayInstall || !!busy || (d.needsAck && !ack)} onClick={() => void install(v)} aria-label={t('plugins-tab.install', { name: hit.name, versionName: v.versionName })}>
                    <Download size={13} aria-hidden /> {busy === v.versionId ? t('plugins-tab.installing') : d.needsForce ? t('plugins-tab.installAnyway') : t('plugins-tab.install2')}
                  </Button>
                )}
              </span>
            </li>
          );
        })}
      </ul>
  );
  return (
    <div className="mt-2 rounded-md border border-border bg-bg p-3">
      {needsAck && (
        <label className="mb-2 flex items-center gap-2 text-xs text-warn">
          <input type="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)} /> {t('plugins-tab.iUnderstandRepositoryPublishes')}</label>
      )}
      <section data-testid="versions-compatible" aria-label={t('plugins-tab.versions', { mcVersion: server.mcVersion })}>
        <h4 className="mb-1 text-xs font-medium uppercase tracking-wide text-ok">{server.software === 'VELOCITY' ? t('plugins-tab.listedForProxy', { count: compatible.length }) : t('plugins-tab.listedFor', { mcVersion: server.mcVersion, count: compatible.length })}</h4>
        {compatible.length ? rows(compatible) : <p className="py-1 text-xs text-muted">{t('plugins-tab.noVersionListed', { mcVersion: server.mcVersion })}</p>}
      </section>
      {other.length > 0 && (
        <section data-testid="versions-other" aria-label={t('plugins-tab.otherVersions')} className="mt-3 rounded-md border border-warn/30 bg-warn/5 p-2">
          <h4 className="mb-1 text-xs font-medium uppercase tracking-wide text-warn">{t('plugins-tab.otherVersionsListed', { mcVersion: server.mcVersion, other: other.length })}</h4>
          <p className="mb-1 text-xs text-muted">{t('plugins-tab.theseWereMadeOther')}</p>
          {rows(other)}
        </section>
      )}
    </div>
  );
}

export function PluginsTab({ server }: { server: ServerDto }) {
  const { t: tx, tn } = useT();
  const { canOn } = useAuth();
  const mayManage = canOn(server.id, 'servers.plugins.manage'), mayEditFiles = canOn(server.id, 'servers.files.edit');
  const mayUpload = mayManage && mayEditFiles;
  const [installed, setInstalled] = useState<Installed[] | null>(null);
  const [restart, setRestart] = useState(false);
  const [updates, setUpdates] = useState<Record<string, Update>>({});
  const [q, setQ] = useState('');
  const [wide, setWide] = useState(false);
  const [hits, setHits] = useState<Hit[] | null>(null);
  const [total, setTotal] = useState(0);
  const [open, setOpen] = useState('');
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState('');
  const [confirmRemove, setConfirmRemove] = useState('');
  const [dirs, setDirs] = useState<string[]>([]);
  const [configFor, setConfigFor] = useUrlOpen('config');
  const [dragging, setDragging] = useState(false);
  const [uploading, setUploading] = useState('');
  const isProxy = server.software === 'VELOCITY';
  const mods = isModLoader(server.software);
  const noun = contentNoun(server.software).toLowerCase(); // 'mods' | 'plugins'
  const sources = sourcesFor(server.software, SOURCES.map((x) => x.id));
  const [source, setSource] = useUrlState<Source>('source', 'modrinth', sources);

  const loadInstalled = useCallback(async () => {
    try { const r = await api<{ plugins: Installed[]; restartRequired: boolean }>('GET', `/servers/${server.id}/plugins`); setInstalled(r.plugins); setRestart(r.restartRequired); } catch (e) { setError((e as Error).message); setInstalled([]); }
  }, [server.id]);
  useEffect(() => { void loadInstalled(); }, [loadInstalled]);
  const dirName = mods ? 'mods' : 'plugins';
  // ask the server folder first: listing a folder that does not exist yet (a server that never started) would be a failed request
  useEffect(() => {
    type Ls = { entries: Array<{ name: string; type: string }> };
    api<Ls>('GET', `/servers/${server.id}/files?path=`).then((root) => (root.entries.some((e) => e.name === 'plugins' && e.type === 'dir') ? api<Ls>('GET', `/servers/${server.id}/files?path=plugins`) : { entries: [] })).then((r) => setDirs(r.entries.filter((e) => e.type === 'dir').map((e) => e.name)), () => setDirs([]));
  }, [server.id, installed]);
  // look for newer releases once when the tab opens (the API caches repository answers for two minutes)
  const [autoDone, setAutoDone] = useState(false);
  useEffect(() => {
    if (autoDone || !installed?.some((p) => p.managed)) return;
    setAutoDone(true);
    api<{ plugins: Update[] }>('GET', `/servers/${server.id}/plugins/updates`).then((r) => setUpdates(Object.fromEntries(r.plugins.map((u) => [u.fileName, u]))), () => undefined);
  }, [installed, autoDone, server.id]);

  const searchId = useRef(0);
  const runSearch = useCallback(async (offset: number) => {
    const mine = ++searchId.current;
    setError('');
    if (offset === 0) { setHits(null); setOpen(''); }
    try {
      const r = await api<{ hits: Hit[]; total: number }>('GET', `/servers/${server.id}/plugins/search?source=${source}&q=${encodeURIComponent(q)}&offset=${offset}${wide ? '&includeIncompatible=true' : ''}`);
      if (mine !== searchId.current) return;
      setHits((cur) => (offset === 0 ? r.hits : [...(cur ?? []), ...r.hits])); setTotal(r.total);
    } catch (e) { if (mine !== searchId.current) return; setError((e as Error).message); setHits((cur) => cur ?? []); }
  }, [server.id, source, q, wide]);
  useEffect(() => { void runSearch(0); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [source, wide, server.id]);

  const submit = (e: FormEvent) => { e.preventDefault(); void runSearch(0); };
  const installedDone = (msg: string) => { setNote(msg); setError(''); void loadInstalled(); void runSearch(0); };

  async function act(key: string, f: () => Promise<unknown>, done: string) {
    setBusy(key); setError(''); setNote('');
    try { await f(); setNote(done); await loadInstalled(); } catch (e) { setError((e as Error).message); } finally { setBusy(''); }
  }
  async function checkUpdates() {
    setBusy('updates'); setError('');
    try { const r = await api<{ plugins: Update[] }>('GET', `/servers/${server.id}/plugins/updates`); setUpdates(Object.fromEntries(r.plugins.map((u) => [u.fileName, u]))); setNote(r.plugins.some((u) => u.updateAvailable) ? tx('plugins-tab.updatesAvailable') : tx('plugins-tab.everythingEnderiteInstalledUp')); } catch (e) { setError((e as Error).message); } finally { setBusy(''); }
  }

  const pending = installed ? splitUpdates(installed, updates) : { auto: [], needsConfirm: [] };
  async function updateAll() {
    setBusy('all'); setError(''); setNote('');
    const done: string[] = []; const failed: string[] = [];
    for (const u of pending.auto) {
      try { await api('POST', `/servers/${server.id}/plugins`, { source: u.source, externalId: u.externalId, versionId: u.versionId ?? undefined }); done.push(u.name); }
      catch (e) { failed.push(`${u.name} (${(e as Error).message})`); }
    }
    await loadInstalled();
    try { const r = await api<{ plugins: Update[] }>('GET', `/servers/${server.id}/plugins/updates`); setUpdates(Object.fromEntries(r.plugins.map((x) => [x.fileName, x]))); } catch { /* the list above still shows what was done */ }
    setNote([done.length ? tx('plugins-tab.updatedList', { count: done.length, list: done.join(', ') }) : tx('plugins-tab.updatedNone'), pending.needsConfirm.length ? tx('plugins-tab.notIncludedSpigot', { list: pending.needsConfirm.join(', ') }) : ''].filter(Boolean).join(' '));
    if (failed.length) setError(tx('plugins-tab.couldUpdate', { failed: failed.join('; ') }));
    setBusy('');
  }

  async function dropFiles(list: FileList | File[]) {
    const files = [...list];
    const { ok, rejected } = jarUploads(files);
    setError(rejected.length ? rejected.map((r) => `${r.name}: ${r.reason}`).join('; ') : ''); setNote('');
    let n = 0;
    try {
      if (ok.length) { // a server that has not started yet has no plugins/ folder
        const root = await api<{ entries: Array<{ name: string; type: string }> }>('GET', `/servers/${server.id}/files?path=`);
        const there = root.entries.some((e) => e.name === dirName && e.type === 'dir');
        if (!there) await api('POST', `/servers/${server.id}/files/mkdir`, { path: dirName });
      }
      for (const f of files.filter((x) => ok.includes(x.name))) {
        setUploading(`${f.name} 0%`);
        await uploadWithProgress(`/servers/${server.id}/files/upload?path=${encodeURIComponent(`${dirName}/${f.name}`)}`, f, (l, t) => setUploading(`${f.name} ${t ? Math.round((l / t) * 100) : 0}%`));
        n++;
      }
      if (n) setNote([tn('plugins-tab.addedJars', n), tx(server.state === 'RUNNING' ? 'plugins-tab.loadAfterRestart' : 'plugins-tab.loadNextStart'), tx('plugins-tab.handJarsNote')].join(' '));
    } catch (e) { setError(`${(e as Error).message}${n ? ` ${tx('plugins-tab.addedBefore', { n })}` : ''}`); } finally { setUploading(''); await loadInstalled(); }
  }

  const src = SOURCES.find((s) => s.id === source)!;
  return (
    <div className="space-y-4">
      <ErrorText>{error}</ErrorText>
      {note && <p role="status" className="rounded-md border border-ok/30 bg-ok/10 px-3 py-2 text-sm text-ok">{note}</p>}
      {restart && <p className="rounded-md border border-warn/30 bg-warn/10 px-3 py-2 text-sm text-warn">{tx(mods ? 'plugins-tab.runningMods' : 'plugins-tab.runningPlugins')}</p>}

      <Card>
        <div className="flex items-center justify-between">
          <CardTitle>{tx(isProxy ? 'plugins-tab.installedProxyPlugins' : mods ? 'plugins-tab.installedMods' : 'plugins-tab.installedPlugins')}</CardTitle>
          <span className="flex flex-wrap items-center gap-2">
            {mayManage && pending.auto.length > 0 && <Button size="sm" disabled={!!busy} onClick={() => void updateAll()} data-testid="update-all">{busy === 'all' ? tx('plugins-tab.updating') : tx('plugins-tab.updateAll', { auto: pending.auto.length })}</Button>}
            <Button size="sm" variant="secondary" disabled={busy === 'updates' || !installed?.some((p) => p.managed)} onClick={() => void checkUpdates()}><RefreshCw size={13} aria-hidden /> {tx('plugins-tab.checkUpdates')}</Button>
            {mayUpload && <label className="inline-flex h-8 cursor-pointer items-center gap-2 rounded-md border border-border bg-surface-2 px-3 text-sm hover:bg-border"><Upload size={13} aria-hidden />{tx('plugins-tab.uploadJar')}<input type="file" accept=".jar" multiple className="sr-only" aria-label={tx('plugins-tab.uploadJarFiles')} onChange={(e) => { if (e.target.files) void dropFiles(e.target.files); e.target.value = ''; }} /></label>}
          </span>
        </div>
        {mayUpload && <div onDragOver={(e) => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); setDragging(true); } }} onDragLeave={() => setDragging(false)} onDrop={(e) => { e.preventDefault(); setDragging(false); if (e.dataTransfer.files.length) void dropFiles(e.dataTransfer.files); }}
          className={cn('mt-2 rounded-md border border-dashed px-3 py-2 text-center text-xs', dragging ? 'border-accent bg-accent/10 text-fg' : 'border-border text-muted')} data-testid="jar-drop">
          {uploading ? tx('plugins-tab.uploading', { uploading }) : tx('plugins-tab.dropJarFilesHere', { dirName })}
        </div>}
        {!installed ? <p className="mt-3 text-sm text-muted">{tx('common.loading')}</p> : installed.length === 0 ? <p className="mt-3 text-sm text-muted">{tx(mods ? 'plugins-tab.noModsYet' : 'plugins-tab.noPluginsYet')}</p> : (
          <ul className="mt-3 divide-y divide-border">
            {installed.map((p) => {
              const b = pluginBadge(p), u = updates[p.fileName];
              return (
                <li key={p.fileName} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2 text-sm">
                  <span className={cn('font-medium', !p.enabled && 'text-muted line-through')}>{p.name}</span>
                  <span className="text-xs text-muted">{p.versionName ? `${p.versionName} · ` : ''}{p.fileName} · {formatBytes(p.size)} · {timeAgo(p.modified)}</span>
                  <span className={cn('rounded px-1.5 py-0.5 text-[10px]', TONE[b.tone])}>{b.text}</span>{p.isDependency && <span className="rounded bg-surface-2 px-1.5 py-0.5 text-[10px] text-muted" title={tx('plugins-tab.installedAutomaticallyBecauseAnother')}>{tx('plugins-tab.dependency')}</span>}
                  {u?.versionKnown === false && <span className="rounded bg-surface-2 px-1.5 py-0.5 text-[10px] text-muted" title={tx('plugins-tab.youToldEnderiteWhich')}>{tx('plugins-tab.versionUnsure')}</span>}
                  {u?.updateAvailable && <span className="rounded bg-accent/15 px-1.5 py-0.5 text-[10px] text-accent">{u.versionKnown === false ? tx('plugins-tab.maybeNewer') : 'update'}: {u.latestVersion}</span>}
                  {u?.error && <span className="text-xs text-danger">{u.error}</span>}
                  <span className="ml-auto flex items-center gap-1.5">
                    {mayManage && u?.updateAvailable && p.externalId && (
                      <Button size="sm" disabled={!!busy} onClick={() => void act(`up:${p.fileName}`, () => api('POST', `/servers/${server.id}/plugins`, { source: p.source, externalId: p.externalId, versionId: u.latestVersionId ?? undefined, acknowledgeUnverified: p.source === 'spigot' }), tx('plugins-tab.updated', { name: p.name, latestVersion: u.latestVersion }))}>{p.source === 'spigot' ? tx('plugins-tab.updateUnverified') : tx('plugins-tab.update')}</Button>
                    )}
                    {mayEditFiles && dataFolderFor(p.name, p.fileName, dirs) && !mods && <Button size="sm" variant="ghost" onClick={() => setConfigFor(configFor === p.fileName ? '' : p.fileName)} aria-label={tx('plugins-tab.editConfig', { name: p.name })}><Settings2 size={13} aria-hidden /> {tx('plugins-tab.config')}</Button>}
                    {mayManage && <><Button size="sm" variant="secondary" disabled={!!busy} onClick={() => void act(`t:${p.fileName}`, () => api('PATCH', `/servers/${server.id}/plugins/${encodeURIComponent(p.fileName)}`, { enabled: !p.enabled }), tx(p.enabled ? 'plugins-tab.nameDisabled' : 'plugins-tab.nameEnabled', { name: p.name }))} aria-label={`${p.enabled ? tx('plugins-tab.disable') : tx('plugins-tab.enable')} ${p.name}`}>
                      <Power size={13} aria-hidden /> {p.enabled ? tx('plugins-tab.disable') : tx('plugins-tab.enable')}
                    </Button>
                    {p.managed && !p.isDependency && <Button size="sm" variant="ghost" disabled={!!busy} title={tx('plugins-tab.stopTrackingWhereJar')} aria-label={tx('plugins-tab.forgetWhereCameFrom', { name: p.name })} onClick={() => void act(`l:${p.fileName}`, () => api('DELETE', `/servers/${server.id}/plugins/${encodeURIComponent(p.fileName)}/link`), tx('plugins-tab.noLongerTrackedIts', { fileName: p.fileName }))}><Unlink size={13} aria-hidden /></Button>}
                    {confirmRemove === p.fileName ? (
                      <>
                        <Button size="sm" variant="danger" disabled={!!busy} onClick={() => { setConfirmRemove(''); void act(`r:${p.fileName}`, () => api('DELETE', `/servers/${server.id}/plugins/${encodeURIComponent(p.fileName)}`), tx('plugins-tab.removedItsDataFolder', { fileName: p.fileName })); }}>{tx('plugins-tab.confirmRemove')}</Button>
                        <Button size="sm" variant="ghost" onClick={() => setConfirmRemove('')}>{tx('common.cancel')}</Button>
                      </>
                    ) : <Button size="sm" variant="ghost" disabled={!!busy} onClick={() => setConfirmRemove(p.fileName)} aria-label={tx('plugins-tab.remove', { name: p.name })}><Trash2 size={13} aria-hidden /></Button>}</>}
                  </span>
                  {configFor === p.fileName && dataFolderFor(p.name, p.fileName, dirs) && <div className="basis-full"><PluginConfig serverId={server.id} folder={dataFolderFor(p.name, p.fileName, dirs)!} running={server.state === 'RUNNING'} onClose={() => setConfigFor('')} /></div>}
                </li>
              );
            })}
          </ul>
        )}
      </Card>

      {mayManage && <PluginDetect server={server} unknownCount={installed?.filter((p) => !p.managed).length ?? 0} onChanged={() => void loadInstalled()} />}

      {mayManage && <PluginProfiles server={server} hasManaged={!!installed?.some((p) => p.managed && !p.isDependency)} onApplied={() => void loadInstalled()} />}

      {mayManage && mods && <ModpackCard server={server} onChanged={() => void loadInstalled()} />}

      <Card>
        <CardTitle>{tx(mods ? 'plugins-tab.findMods' : 'plugins-tab.findPlugins')}</CardTitle>
        <div role="tablist" aria-label={tx('plugins-tab.repository')} className="mt-3 flex gap-1">
          {SOURCES.filter((s) => sources.includes(s.id)).map((s) => <button key={s.id} role="tab" aria-selected={source === s.id} onClick={() => setSource(s.id)} className={cn('rounded-md px-3 py-1.5 text-sm', source === s.id ? 'bg-surface-2 text-fg' : 'text-muted hover:text-fg')}>{s.label}</button>)}
        </div>
        <p className="mt-2 text-xs text-muted">{src.note} {tx(mods ? 'plugins-tab.showingModsFor' : 'plugins-tab.showingPluginsFor', { target: isProxy ? 'Velocity' : `${server.software.toLowerCase()} ${server.mcVersion}` })}</p>
        <form onSubmit={submit} className="mt-3 flex flex-wrap items-center gap-3" role="search">
          <div className="relative min-w-60 flex-1"><Search size={14} aria-hidden className="pointer-events-none absolute left-3 top-2.5 text-muted" /><Input aria-label={tx(mods ? 'plugins-tab.searchMods' : 'plugins-tab.searchPlugins')} className="pl-9" placeholder={tx('plugins-tab.searchNameEmptyShows')} value={q} onChange={(e) => setQ(e.target.value)} /></div>
          {!isProxy && <label className="flex items-center gap-2 text-xs text-muted"><input type="checkbox" checked={wide} onChange={(e) => setWide(e.target.checked)} /> {tx('plugins-tab.includePluginsListed', { mcVersion: server.mcVersion })}</label>}
          <Button type="submit">{tx('plugins-tab.search')}</Button>
        </form>
        {!hits ? <p className="mt-4 text-sm text-muted">{tx('plugins-tab.searching')}</p> : hits.length === 0 ? <p className="mt-4 text-sm text-muted">{tx('plugins-tab.nothingFound')}</p> : (
          <ul className="mt-4 divide-y divide-border">
            {hits.map((h) => (
              <li key={`${h.source}:${h.externalId}`} className="py-3">
                <div className="flex flex-wrap items-start gap-3">
                  <div className="min-w-0 flex-1">
                    <p className="flex flex-wrap items-center gap-2 text-sm font-medium">{h.name}{h.installed && <span className="rounded bg-ok/15 px-1.5 py-0.5 text-[10px] text-ok">{tx('plugins-tab.installed2')}</span>}
                      <a href={h.pageUrl} target="_blank" rel="noreferrer noopener" className="text-muted hover:text-fg" aria-label={tx('plugins-tab.open', { name: h.name, label: src.label })}><ExternalLink size={12} aria-hidden /></a></p>
                    <p className="mt-0.5 line-clamp-2 text-xs text-muted">{h.description}</p>
                    <p className="mt-0.5 text-[11px] text-muted">{h.author ? `${h.author} · ` : ''}{tn('plugins-tab.downloads', h.downloads, { count: compactCount(h.downloads) })}</p>
                  </div>
                  <Button size="sm" variant="secondary" aria-expanded={open === h.externalId} onClick={() => setOpen(open === h.externalId ? '' : h.externalId)}>{open === h.externalId ? tx('plugins-tab.hideVersions') : tx('plugins-tab.versions2')}</Button>
                </div>
                {open === h.externalId && <Versions mayInstall={mayManage} server={server} hit={h} onInstalled={installedDone} onError={setError} />}
              </li>
            ))}
          </ul>
        )}
        {hits && hits.length > 0 && hits.length < total && <div className="mt-3"><Button variant="secondary" onClick={() => void runSearch(hits.length)}>{tx('plugins-tab.loadMore')}</Button></div>}
      </Card>
    </div>
  );
}
