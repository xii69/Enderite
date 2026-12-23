'use client';
import { tr, trn } from '@/lib/i18n';
import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { AlertTriangle, ChevronDown, ChevronRight, Info, Lock, RefreshCw, ScanSearch, Trash2, XCircle } from 'lucide-react';
import type { NodeDto, StorageDto, StorageItemDto, StorageNodeEntryDto } from '@enderite/shared';
import { api } from '@/lib/api';
import { useAuth } from '@/components/auth-provider';
import { useDialogs } from '@/components/ui/dialogs';
import { Button } from '@/components/ui/button';
import { Card, CardTitle } from '@/components/ui/card';
import { ErrorText } from '@/components/ui/input';
import { cn, formatBytes, timeAgo } from '@/lib/utils';
import { segmentLabel, breakdown, buildInsights, dataFilesystem, describePath, fsLevel, pct, type Insight } from '@/lib/storage';
import { useUrlParams } from '@/lib/url-state';
import { useT } from '@/components/appearance-provider';
import { rich } from '@/lib/i18n/rich';

const SELECT = 'h-9 rounded-md border border-border bg-bg px-3 text-sm';
const SEG_COLOR: Record<string, string> = { enderite: 'bg-accent', docker: 'bg-ok', database: 'bg-warn', host: 'bg-fg/50', unknown: 'bg-muted/60', free: 'bg-surface-2' };
const levelIcon = (level: Insight['level']) => ({ bad: <XCircle size={16} className="text-danger" aria-label={tr('storage-page.needsAttention')} />, warn: <AlertTriangle size={16} className="text-warn" aria-label={tr('storage-page.worthLook')} />, info: <Info size={16} className="text-accent" aria-label={tr('storage-page.goodToKnow')} /> })[level];

function Bar({ parts }: { parts: Array<{ id: string; bytes: number; label?: string }> }) {
  const total = parts.reduce((a, p) => a + p.bytes, 0);
  return (
    <div className="flex h-3 w-full overflow-hidden rounded-full border border-border bg-surface-2" role="img" aria-label={parts.map((p) => `${p.label ?? p.id}: ${formatBytes(p.bytes)}`).join(', ')}>
      {parts.map((p) => <div key={p.id} className={SEG_COLOR[p.id] ?? 'bg-accent'} style={{ width: `${pct(p.bytes, total)}%` }} title={`${p.label ?? p.id}: ${formatBytes(p.bytes)}`} />)}
    </div>
  );
}

/** Where all the disk space goes: every disk, what Enderite keeps for which server, Docker, and the rest of the machine. */
export default function StoragePage() {
  const { t: tx } = useT();
  const { can } = useAuth();
  const { confirm } = useDialogs();
  const manage = can('nodes.manage');
  const [nodes, setNodes] = useState<NodeDto[]>([]);
  const url = useUrlParams();
  const nodeId = url.get('node') ?? (nodes.find((x) => x.isLocal) ?? nodes[0])?.id ?? '';
  const [s, setS] = useState<StorageDto | null>(null);
  const [err, setErr] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(false);

  useEffect(() => { api<NodeDto[]>('GET', '/nodes').then((n) => { setNodes(n); }).catch((e) => setErr((e as Error).message)); }, []);
  const load = useCallback(() => {
    if (!nodeId) return Promise.resolve();
    setLoading(true);
    return api<StorageDto>('GET', `/nodes/${nodeId}/storage`).then((r) => { setS(r); setErr(''); }).catch((e) => { setS(null); setErr((e as Error).message); }).finally(() => setLoading(false));
  }, [nodeId]);
  useEffect(() => { setS(null); void load(); }, [load]);
  const running = s?.scan.status === 'running';
  useEffect(() => { if (!running) return; const t = setInterval(() => void load(), 2000); return () => clearInterval(t); }, [running, load]);

  async function scan(host: boolean) {
    setBusy(true); setNote(''); setErr('');
    try { await api('POST', `/nodes/${nodeId}/storage/scan`, { host }); await load(); } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  }
  async function prune(what: 'images' | 'buildcache') {
    const ok = await confirm({ title: what === 'images' ? tx('storage-page.removeUntaggedDockerImages') : tx('storage-page.removeUnusedDockerBuild'), body: what === 'images' ? tx('storage-page.onlyImagesWithoutName') : tx('storage-page.onlyCacheNothingUsing'), confirm: tx('storage-page.remove'), danger: true });
    if (!ok) return;
    setBusy(true); setNote(''); setErr('');
    try { const r = await api<{ reclaimedBytes: number }>('POST', `/nodes/${nodeId}/storage/docker/prune`, { what }); setNote(tx('storage-page.freed', { formatBytes: formatBytes(r.reclaimedBytes) })); await load(); } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  }

  async function removeLeftover(e: { id: string; disk: number; backups: number; count: number; limited: boolean }) {
    const what = [e.disk > 0 ? tr(e.limited ? 'storage-page.serverFolderLimited' : 'storage-page.serverFolder', { size: formatBytes(e.disk) }) : '', e.count > 0 ? trn('storage-page.backupArchives', e.count, { size: formatBytes(e.backups) }) : ''].filter(Boolean).join(` ${tr('storage-page.and')} `);
    const ok = await confirm({ title: tx('storage-page.deleteLeftover'), body: tx('storage-page.noServerPanelHas', { id: e.id, value: what || tx('storage-page.whateverLeft') }), confirm: tx('storage-page.deleteLeftover2'), danger: true });
    if (!ok) return;
    setBusy(true); setNote(''); setErr('');
    try {
      const r = await api<{ removed: true; freedBackupBytes: number }>('DELETE', `/nodes/${nodeId}/storage/leftover/${e.id}`);
      setNote(tx('storage-page.deletedLeftoverPressScan', { id: e.id, value: r.freedBackupBytes > 0 ? ` ${tx('storage-page.backupsFreed', { formatBytes: formatBytes(r.freedBackupBytes) })}` : '' }));
      await load();
    } catch (x) { setErr((x as Error).message); } finally { setBusy(false); }
  }

  const insights = useMemo(() => (s ? buildInsights(s) : []), [s]);
  const fs = s ? dataFilesystem(s) : null;
  const res = s?.scan.result ?? null;
  const dr = res?.dataRoot ?? null;

  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold">{tx('storage-page.storage')}</h1>
          <p className="text-sm text-muted">{tx('storage-page.whereDiskSpaceGoes')}</p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {nodes.length > 1 && <select aria-label={tx('storage-page.node')} className={SELECT} value={nodeId} onChange={(e) => url.set({ node: e.target.value })}>{nodes.map((n) => <option key={n.id} value={n.id}>{n.name}</option>)}</select>}
          <Button variant="secondary" size="sm" onClick={() => void load()} disabled={loading}><RefreshCw size={14} className={cn('mr-1', loading && 'animate-spin')} aria-hidden />{tx('storage-page.refresh')}</Button>
          {manage && <Button variant="secondary" size="sm" onClick={() => void scan(false)} disabled={busy || running} data-testid="scan-data"><ScanSearch size={14} className="mr-1" aria-hidden />{tx('storage-page.scanEnderiteData')}</Button>}
          {manage && <Button size="sm" onClick={() => void scan(true)} disabled={busy || running} data-testid="scan-host"><ScanSearch size={14} className="mr-1" aria-hidden />{tx('storage-page.scanWholeMachine')}</Button>}
        </div>
      </header>
      <ErrorText>{err}</ErrorText>
      {note && <p role="status" className="text-sm text-ok">{note}</p>}
      {!s && !err && <p className="text-sm text-muted">{tx('common.loading')}</p>}

      {s && (
        <>
          {running && <p role="status" className="rounded-md border border-border bg-surface px-3 py-2 text-sm" data-testid="scan-running">{tx('storage-page.scanningEntriesLookedReading', { value: s.scan.phase ? `(${s.scan.phase.toLowerCase()})` : '', seen: s.scan.seen.toLocaleString() })}</p>}
          {!running && !res && <p className="text-sm text-muted" data-testid="no-scan">{rich(tx('storage-page.noScanYetNode'), { strong: (c) => <strong>{c}</strong>, strong2: (c) => <strong>{c}</strong> })}</p>}
          {res && <p className="text-xs text-muted" data-testid="scan-age">{tx('storage-page.scanFinished', { timeAgo: timeAgo(res.finishedAt) })}{res.partial ? ` ${tx('storage-page.stoppedEarlySizesLower')}` : ''}{tx('storage-page.serversChangeMeanwhileScan')}</p>}

          <section aria-label={tx('storage-page.disks')} className="grid gap-4 lg:grid-cols-2">
            {s.filesystems.length === 0 && <Card><p className="text-sm text-muted">{tx('storage-page.nodeReportedNoDisk')}</p></Card>}
            {s.filesystems.map((f) => {
              const lvl = fsLevel(f);
              const segs = fs && f.mount === fs.mount ? breakdown(s, f) : [{ id: 'unknown' as const, bytes: f.usedBytes }, { id: 'free' as const, bytes: f.freeBytes }];
              return (
                <Card key={f.mount} data-testid="filesystem" data-level={lvl}>
                  <CardTitle className="flex items-center justify-between gap-2"><span className="truncate">{f.mount} <span className="font-normal">· {f.device} · {f.type}</span></span>{f.holdsData && <span className="shrink-0 rounded border border-border px-1.5 text-xs">{tx('storage-page.enderiteData')}</span>}</CardTitle>
                  <p className="mt-1 text-lg font-semibold">{formatBytes(f.usedBytes)} <span className="text-sm font-normal text-muted">{tx('storage-page.usedFree', { formatBytes: formatBytes(f.usedBytes + f.freeBytes), formatBytes2: formatBytes(f.freeBytes), pct: pct(f.usedBytes, f.usedBytes + f.freeBytes).toFixed(0) })}</span></p>
                  <div className="mt-2"><Bar parts={segs.map((x) => ({ ...x, label: segmentLabel(x.id) }))} /></div>
                  <ul className="mt-2 grid gap-x-4 gap-y-1 text-xs sm:grid-cols-2">
                    {segs.map((x) => <li key={x.id} className="flex items-center gap-2"><span className={cn('inline-block h-2.5 w-2.5 shrink-0 rounded-sm', SEG_COLOR[x.id])} aria-hidden /><span className="truncate">{segmentLabel(x.id)}</span><span className="ml-auto text-muted">{formatBytes(x.bytes)}</span></li>)}
                  </ul>
                  {f.inodesTotal > 0 && <p className="mt-2 text-xs text-muted">{tx('storage-page.fileEntriesInodesUsed', { pct: pct(f.inodesUsed, f.inodesTotal).toFixed(0) })}</p>}
                </Card>
              );
            })}
          </section>
          {s.panelDatabase && <p className="text-sm text-muted">{rich(tx('storage-page.panelSOwnDatabase'), { code: (c) => <code>{c}</code> }, { name: s.panelDatabase.name, formatBytes: formatBytes(s.panelDatabase.bytes) })}</p>}

          <section aria-label={tx('storage-page.whereLookFirst')}>
            <h2 className="mb-2 text-sm font-medium text-muted">{tx('storage-page.whereLookFirst')}</h2>
            {insights.length === 0 ? <Card><p className="text-sm text-muted">{res ? tx('storage-page.nothingStandsOut') : tx('storage-page.scanGetSuggestionsNode')}</p></Card> : (
              <Card className="p-0">
                <ul className="divide-y divide-border" data-testid="insights">
                  {insights.map((i: Insight) => (
                    <li key={i.id} className="flex flex-wrap items-start gap-3 p-4 text-sm" data-level={i.level}>
                      <span className="mt-0.5 shrink-0">{levelIcon(i.level)}</span>
                      <span className="min-w-0 flex-1"><span className="block font-medium">{i.title}</span><span className="block break-words text-xs text-muted">{i.detail}</span></span>
                      {i.bytes != null && <span className="shrink-0 text-xs text-muted">{i.action ? 'frees ' : ''}{formatBytes(i.bytes)}</span>}
                      {i.action && manage && <Button variant="danger" size="sm" disabled={busy} onClick={() => void prune(i.action === 'prune-images' ? 'images' : 'buildcache')}><Trash2 size={14} className="mr-1" aria-hidden />{tx('storage-page.remove')}</Button>}
                    </li>
                  ))}
                </ul>
              </Card>
            )}
          </section>

          {dr && <EnderiteSection dr={dr} manage={manage} busy={busy} removeLeftover={removeLeftover} />}
          {(s.docker || s.dockerError) && <DockerSection s={s} manage={manage} busy={busy} prune={prune} />}
          {res?.host && <HostSection root={res.host} total={fs?.usedBytes ?? res.host.bytes} />}
          {res && !res.host && <p className="text-xs text-muted">{rich(tx('storage-page.restMachineSystemFolders'), { strong: (c) => <strong>{c}</strong> })}</p>}
        </>
      )}
    </div>
  );
}

function Row({ className, ...p }: React.HTMLAttributes<HTMLTableRowElement>) { return <tr className={cn('border-t border-border', className)} {...p} />; }
const TH = 'px-3 py-2 text-left text-xs font-medium text-muted';
const TD = 'px-3 py-2 align-top';

type ServerUsage = { id: string; name: string | null; orphan: boolean; files: number; limited: boolean; disk: number; inside: number; backups: number; count: number };

function EnderiteSection({ dr, manage, busy, removeLeftover }: { dr: NonNullable<NonNullable<StorageDto['scan']['result']>['dataRoot']>; manage: boolean; busy: boolean; removeLeftover: (e: ServerUsage) => Promise<void> }) {
  const { t, tn } = useT();
  const serverData = dr.servers.reduce((a, x) => a + (x.mounted ? 0 : x.bytes), 0);
  const backups = dr.backups.reduce((a, x) => a + x.bytes, 0);
  const rows: Array<[string, string, number]> = [
    [t('storage-page.serverFiles'), t('storage-page.worldsPluginsSettingsEvery'), serverData],
    [t('storage-page.diskLimitImages'), t('storage-page.serversHardDiskLimit'), dr.quota.bytes],
    [t('storage-page.backups'), t('storage-page.archivesMadeBackupsTab'), backups],
    [t('storage-page.databases'), t('storage-page.managedMariadbRedis'), dr.services.reduce((a, x) => a + x.bytes, 0)],
    [t('storage-page.javaRuntimes'), t('storage-page.installedJavaPage'), dr.java.reduce((a, x) => a + x.bytes, 0)],
    [t('storage-page.consoleHistory'), t('storage-page.archivedConsoleOutput'), dr.console.bytes],
    [t('storage-page.importInbox'), t('storage-page.copiedServersWaitingImported'), dr.import?.bytes ?? 0],
    [t('storage-page.other'), t('storage-page.keysSftpAccountsAnything'), dr.other.bytes],
  ];
  const perServer = new Map<string, ServerUsage>();
  const touch = (x: StorageItemDto) => {
    let e = perServer.get(x.id);
    if (!e) perServer.set(x.id, (e = { id: x.id, name: x.name, orphan: x.orphan, files: 0, limited: false, disk: 0, inside: 0, backups: 0, count: 0 }));
    return e;
  };
  for (const x of dr.servers) { const e = touch(x); e.files = x.files; e.limited = !!x.mounted; e.inside = x.bytes; e.disk = x.mounted ? x.imageBytes ?? 0 : x.bytes; }
  for (const x of dr.backups) { const e = touch(x); e.backups = x.bytes; e.count = x.count ?? 0; }
  const list = [...perServer.values()].sort((a, b) => b.disk + b.backups - (a.disk + a.backups));
  return (
    <section aria-label={t('storage-page.enderiteData')} className="space-y-3">
      <h2 className="text-sm font-medium text-muted">{rich(t('storage-page.enderiteDataSpanDisk'), { span: (c) => <span className="font-normal">{c}</span> }, { path: dr.path, formatBytes: formatBytes(dr.physical) })}</h2>
      <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
        <Card className="overflow-x-auto p-0">
          <table className="w-full text-sm"><thead><tr><th className={TH}>{t('storage-page.what')}</th><th className={cn(TH, 'text-right')}>{t('storage-page.size')}</th></tr></thead>
            <tbody>{rows.map(([n, why, b]) => <Row key={n}><td className={TD}><span className="block">{n}</span><span className="block text-xs text-muted">{why}</span></td><td className={cn(TD, 'text-right tabular-nums')}>{formatBytes(b)}<span className="block text-xs text-muted">{pct(b, dr.physical).toFixed(0)}%</span></td></Row>)}</tbody></table>
        </Card>
        <Card className="overflow-x-auto p-0">
          <table className="w-full text-sm" data-testid="server-usage"><thead><tr><th className={TH}>{t('storage-page.server')}</th><th className={cn(TH, 'text-right')}>{t('storage-page.files')}</th><th className={cn(TH, 'text-right')}>{t('storage-page.backups')}</th><th className={cn(TH, 'text-right')}>{t('storage-page.total')}</th></tr></thead>
            <tbody>
              {list.length === 0 && <tr><td className={TD} colSpan={4}>{t('storage-page.noServerDataNode')}</td></tr>}
              {list.map((e) => (
                <Row key={e.id} data-testid="server-row">
                  <td className={TD}>
                    {e.name ? <Link className="underline-offset-2 hover:underline" href={`/servers/${e.id}`}>{e.name}</Link> : <span className="font-mono text-xs">{e.id}</span>}
                    {e.orphan && <span className="ml-2 rounded border border-warn/50 px-1.5 text-xs text-warn" title={t('storage-page.noServerPanelHas2')}>{t('storage-page.leftover')}</span>}
                    {!e.name && !e.orphan && <span className="ml-2 inline-flex items-center gap-1 text-xs text-muted"><Lock size={11} aria-hidden />{t('storage-page.shownYou')}</span>}
                    {e.limited && e.disk - e.inside >= 64 * 1024 * 1024 && <span className="block text-xs text-muted">{t('storage-page.imageFilesInside', { formatBytes: formatBytes(e.disk), formatBytes2: formatBytes(e.inside) })}</span>}
                    {e.orphan && manage && <Button variant="danger" size="sm" className="mt-1 block" disabled={busy} data-testid="delete-leftover" onClick={() => void removeLeftover(e)}><Trash2 size={14} className="mr-1 inline" aria-hidden />{t('storage-page.deleteLeftover2')}</Button>}
                  </td>
                  <td className={cn(TD, 'text-right tabular-nums')}>{formatBytes(e.disk)}</td>
                  <td className={cn(TD, 'text-right tabular-nums')}>{e.count > 0 ? <>{formatBytes(e.backups)}<span className="block text-xs text-muted">{tn('storage-page.archives', e.count)}</span></> : '–'}</td>
                  <td className={cn(TD, 'text-right font-medium tabular-nums')}>{formatBytes(e.disk + e.backups)}</td>
                </Row>
              ))}
            </tbody></table>
        </Card>
      </div>
      {dr.services.length + dr.java.length > 0 && (
        <Card className="overflow-x-auto p-0"><table className="w-full text-sm"><tbody>
          {[...dr.services.map((x) => ({ ...x, kind: 'Database' })), ...dr.java.map((x) => ({ ...x, kind: 'Java runtime' }))].map((x) => (
            <Row key={`${x.kind}${x.id}`}><td className={TD}>{x.kind}: {x.name ?? <span className="font-mono text-xs">{x.id}</span>}{x.orphan && <span className="ml-2 rounded border border-warn/50 px-1.5 text-xs text-warn">{t('storage-page.leftover')}</span>}</td><td className={cn(TD, 'text-right tabular-nums')}>{formatBytes(x.bytes)}</td></Row>
          ))}
        </tbody></table></Card>
      )}
    </section>
  );
}

function DockerSection({ s, manage, busy, prune }: { s: StorageDto; manage: boolean; busy: boolean; prune: (w: 'images' | 'buildcache') => Promise<void> }) {
  const { t: tx, tn } = useT();
  const d = s.docker;
  return (
    <section aria-label={tx('storage-page.docker')} className="space-y-3">
      <h2 className="text-sm font-medium text-muted">{tx('storage-page.docker')}</h2>
      {s.dockerError && <ErrorText>{s.dockerError}</ErrorText>}
      {d && (
        <>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {[
              [tx('storage-page.images'), formatBytes(d.layersBytes), tn('storage-page.imagesUnused', d.imageCount, { size: formatBytes(d.unusedImageBytes) })],
              [tx('storage-page.containers'), formatBytes(d.containerWritableBytes), tn('storage-page.containersWrote', d.containerCount)],
              [tx('storage-page.volumes'), formatBytes(d.volumeBytes), `${d.volumeCount} volume${d.volumeCount === 1 ? '' : 's'}`],
              [tx('storage-page.buildCache'), formatBytes(d.buildCacheBytes), `${formatBytes(d.buildCacheReclaimable)} unused`],
            ].map(([t, v, sub]) => <Card key={t}><CardTitle>{t}</CardTitle><p className="mt-1 text-lg font-semibold">{v}</p><p className="text-xs text-muted">{sub}</p></Card>)}
          </div>
          <Card className="overflow-x-auto p-0">
            <table className="w-full text-sm"><thead><tr><th className={TH}>{tx('storage-page.image')}</th><th className={cn(TH, 'text-right')}>{tx('storage-page.size')}</th><th className={cn(TH, 'text-right')}>{tx('storage-page.used')}</th></tr></thead>
              <tbody>{d.images.slice(0, 15).map((im) => <Row key={im.id}><td className={cn(TD, 'break-all')}>{im.tags.length ? im.tags.join(', ') : <span className="text-muted">{tx('storage-page.untagged', { id: im.id.slice(7, 19) })}</span>}</td><td className={cn(TD, 'text-right tabular-nums')}>{formatBytes(im.bytes)}</td><td className={cn(TD, 'text-right')}>{im.containers > 0 ? `${im.containers} container${im.containers === 1 ? '' : 's'}` : <span className="text-muted">{tx('storage-page.nothing')}</span>}</td></Row>)}</tbody></table>
          </Card>
          {manage && (
            <div className="flex flex-wrap gap-2">
              <Button variant="secondary" size="sm" disabled={busy || d.danglingImageBytes === 0} onClick={() => void prune('images')}><Trash2 size={14} className="mr-1" aria-hidden />{tx('storage-page.removeUntaggedImages', { formatBytes: formatBytes(d.danglingImageBytes) })}</Button>
              <Button variant="secondary" size="sm" disabled={busy || d.buildCacheReclaimable === 0} onClick={() => void prune('buildcache')}><Trash2 size={14} className="mr-1" aria-hidden />{tx('storage-page.removeUnusedBuildCache', { formatBytes: formatBytes(d.buildCacheReclaimable) })}</Button>
            </div>
          )}
          <p className="text-xs text-muted">{tx('storage-page.imagesShownDockerCounts')}</p>
        </>
      )}
    </section>
  );
}

function HostSection({ root, total }: { root: StorageNodeEntryDto; total: number }) {
  const { t, tn } = useT();
  return (
    <section aria-label={t('storage-page.wholeMachine')} className="space-y-2">
      <h2 className="text-sm font-medium text-muted">{rich(t('storage-page.wholeMachineSpanReadable'), { span: (c) => <span className="font-normal">{c}</span> }, { formatBytes: formatBytes(root.bytes), value: root.unreadable ? tn('storage-page.unreadableFolders', root.unreadable) : '' })}</h2>
      <Card className="p-0">
        <ul className="divide-y divide-border text-sm" data-testid="host-tree">{(root.children ?? []).map((c) => <HostNode key={c.path} n={c} total={total} depth={0} />)}</ul>
      </Card>
      <p className="text-xs text-muted">{rich(t('storage-page.sizesWhatFilesReally'), { code: (c) => <code>{c}</code> })}</p>
    </section>
  );
}

function HostNode({ n, total, depth }: { n: StorageNodeEntryDto; total: number; depth: number }) {
  const { t, tn } = useT();
  const [open, setOpen] = useState(false);
  const kids = n.children ?? [];
  const note = describePath(n.path);
  return (
    <li>
      <div className="flex items-start gap-2 px-3 py-2" style={{ paddingLeft: 12 + depth * 20 }}>
        {kids.length > 0 ? <button type="button" className="mt-0.5 text-muted hover:text-fg" aria-expanded={open} aria-label={`${open ? t('storage-page.collapse') : t('storage-page.expand')} ${n.path}`} onClick={() => setOpen(!open)}>{open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}</button> : <span className="w-3.5" />}
        <div className="min-w-0 flex-1">
          <p className="break-all"><span className="font-mono text-xs">{n.path}</span>{n.type === 'mount' && <span className="ml-2 rounded border border-border px-1.5 text-xs text-muted">{t('storage-page.anotherDisk')}</span>}{!!n.unreadable && <span className="ml-2 inline-flex items-center gap-1 text-xs text-muted" title={t('storage-page.partFolderReadableEnderite')}><Lock size={11} aria-hidden />{t('storage-page.partlyUnreadable')}</span>}</p>
          {note && <p className="text-xs text-muted">{note.what}{note.advice ? `. ${note.advice}` : ''}</p>}
          {n.bytes > 0 && <div className="mt-1 h-1.5 w-full max-w-xs overflow-hidden rounded-full bg-surface-2"><div className="h-full bg-accent" style={{ width: `${Math.max(1, pct(n.bytes, total))}%` }} /></div>}
        </div>
        <span className="shrink-0 text-right text-sm tabular-nums">{n.type === 'mount' ? '–' : formatBytes(n.bytes)}{n.type !== 'mount' && n.bytes > 0 && <span className="block text-xs text-muted">{pct(n.bytes, total).toFixed(1)}%</span>}</span>
      </div>
      {open && kids.length > 0 && (
        <ul className="divide-y divide-border border-t border-border">
          {kids.map((c) => <HostNode key={c.path} n={c} total={total} depth={depth + 1} />)}
          {!!n.restItems && <li className="px-3 py-2 text-xs text-muted" style={{ paddingLeft: 12 + (depth + 1) * 20 + 22 }}>{tn('storage-page.smallerItems', n.restItems, { size: formatBytes(n.restBytes ?? 0) })}</li>}
        </ul>
      )}
    </li>
  );
}
