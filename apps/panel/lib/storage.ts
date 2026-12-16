import { tr, trn, type MessageKey } from '@/lib/i18n';
import type { StorageDockerDto, StorageDto, StorageFilesystemDto, StorageNodeEntryDto } from '@enderite/shared';
import { formatBytes } from '@/lib/utils';

export type Level = 'info' | 'warn' | 'bad';
export interface Insight {
  id: string;
  level: Level;
  title: string;
  detail: string;
  /** Space this could free, when it can be said honestly (an upper bound, never a promise). */
  bytes?: number;
  /** The in-panel action, when there is one. */
  action?: 'prune-images' | 'prune-buildcache';
  /** Where to go in the panel. */
  href?: string;
}

const GiB = 1024 ** 3;
const MiB = 1024 ** 2;

export const pct = (part: number, whole: number): number => (whole > 0 ? Math.min(100, Math.max(0, (part / whole) * 100)) : 0);

export function fsLevel(f: Pick<StorageFilesystemDto, 'usedBytes' | 'freeBytes' | 'totalBytes'>): Level | 'ok' {
  // The share is of what ordinary users can use (used + available), like `df`'s Use%.
  const p = pct(f.usedBytes, f.usedBytes + f.freeBytes);
  return p >= 90 ? 'bad' : p >= 80 ? 'warn' : 'ok';
}

/** The filesystem Enderite's data lives on, else the largest one. */
export function dataFilesystem(s: Pick<StorageDto, 'filesystems'>): StorageFilesystemDto | null {
  return s.filesystems.find((f) => f.holdsData) ?? [...s.filesystems].sort((a, b) => b.totalBytes - a.totalBytes)[0] ?? null;
}

export function dockerTotal(d: StorageDockerDto | null): number {
  return d ? d.layersBytes + d.containerWritableBytes + d.volumeBytes + d.buildCacheBytes : 0;
}

export interface Segment { id: 'enderite' | 'docker' | 'database' | 'host' | 'unknown' | 'free'; bytes: number }

/**
 * Splits a filesystem into who uses it, from what was measured. "host" is what the scan could read outside Enderite's
 * own folders and Docker; "unknown" is the rest: files this user may not read (other users' folders, system databases).
 * Without a scan only the free/used split is known.
 */
export function breakdown(s: StorageDto, fs: StorageFilesystemDto): Segment[] {
  const total = fs.usedBytes + fs.freeBytes;
  const seg: Segment[] = [];
  const res = s.scan.result;
  if (res?.dataRoot && fs.holdsData) {
    const enderite = Math.min(res.dataRoot.physical, fs.usedBytes);
    const docker = Math.min(dockerTotal(s.docker), Math.max(0, fs.usedBytes - enderite));
    const db = Math.min(s.panelDatabase?.bytes ?? 0, Math.max(0, fs.usedBytes - enderite - docker));
    let host = 0;
    if (res.host) {
      // The host walk covers the whole disk, including Enderite's own folder: take that out so it is not counted twice.
      host = Math.max(0, res.host.bytes - enderite);
      host = Math.min(host, Math.max(0, fs.usedBytes - enderite - docker - db));
    }
    const known = enderite + docker + db + host;
    seg.push({ id: 'enderite', bytes: enderite }, { id: 'docker', bytes: docker }, { id: 'database', bytes: db });
    if (res.host) seg.push({ id: 'host', bytes: host });
    seg.push({ id: 'unknown', bytes: Math.max(0, fs.usedBytes - known) });
  } else {
    seg.push({ id: 'unknown', bytes: fs.usedBytes });
  }
  seg.push({ id: 'free', bytes: Math.max(0, total - fs.usedBytes) });
  return seg.filter((x) => x.bytes > 0);
}

interface PathNote { what: string; advice?: string }
const NOTES: Array<[string, { what: MessageKey; advice?: MessageKey }]> = [
  ['/var/lib/docker', { what: 'storage-lib.dockerImagesContainersVolumes', advice: 'storage-lib.dockerSectionAboveShows' }],
  ['/var/lib/containerd', { what: 'storage-lib.containerRuntimeDataUsed', advice: 'storage-lib.cleaningDockerAboveAlso' }],
  ['/var/lib/postgresql', { what: 'storage-lib.postgresqlDatabasesEnderiteS', advice: 'storage-lib.largeOnlyIfPanel' }],
  ['/var/lib/mysql', { what: 'storage-lib.mysqlMariadbDatabasesInstalled' }],
  ['/var/lib/mongodb', { what: 'storage-lib.mongodbData' }],
  ['/var/lib/redis', { what: 'storage-lib.redisData' }],
  ['/var/lib/snapd', { what: 'storage-lib.snapPackagesTheirOlder', advice: 'storage-lib.oldRevisionsRemovedSnap' }],
  ['/var/lib/apt', { what: 'storage-lib.packageLists' }],
  ['/var/lib/dpkg', { what: 'storage-lib.packageDatabase' }],
  ['/var/lib/enderite', { what: 'storage-lib.enderiteSDataServers' }],
  ['/var/lib/systemd', { what: 'storage-lib.systemdState' }],
  ['/var/lib', { what: 'storage-lib.dataInstalledServicesDatabases' }],
  ['/var/log/journal', { what: 'storage-lib.systemdJournalAllService', advice: 'storage-lib.keepLessSudoJournalctl' }],
  ['/var/log', { what: 'storage-lib.logFiles', advice: 'storage-lib.oldLogsRotatedSudo' }],
  ['/var/cache/apt', { what: 'storage-lib.downloadedPackages', advice: 'storage-lib.safeClearSudoApt' }],
  ['/var/cache', { what: 'storage-lib.cachesProgramsRebuild' }],
  ['/var/backups', { what: 'storage-lib.backupsMadeSystemEnderite', advice: 'storage-lib.enderiteKeepsLastFive' }],
  ['/var/tmp', { what: 'storage-lib.temporaryFilesSurviveReboot' }],
  ['/var/spool', { what: 'storage-lib.queuedMailPrintJobs' }],
  ['/var/mail', { what: 'storage-lib.localMail' }],
  ['/var/www', { what: 'storage-lib.webSitesServedFrom' }],
  ['/var', { what: 'storage-lib.variableDataLogsCaches' }],
  ['/usr/lib/jvm', { what: 'storage-lib.javaInstalledThroughSystem', advice: 'storage-lib.enderiteDoesUseThese' }],
  ['/usr/src', { what: 'storage-lib.kernelDriverSources', advice: 'storage-lib.oldKernelHeadersSudo' }],
  ['/usr/local', { what: 'storage-lib.programsInstalledHand' }],
  ['/usr', { what: 'storage-lib.installedProgramsLibrariesOperating' }],
  ['/opt/enderite', { what: 'storage-lib.enderiteSProgramFiles' }],
  ['/opt/enderite-tools', { what: 'storage-lib.buildToolsInstallerPut' }],
  ['/opt', { what: 'storage-lib.optionalSoftwareInstalledOutside' }],
  ['/home', { what: 'storage-lib.usersHomeFolders', advice: 'storage-lib.needsRootLookInside' }],
  ['/root', { what: 'storage-lib.rootUserSHome', advice: 'storage-lib.needsRootLookInside2' }],
  ['/tmp', { what: 'storage-lib.temporaryFiles' }],
  ['/boot', { what: 'storage-lib.kernelsBootFiles', advice: 'storage-lib.oldKernelsSudoApt' }],
  ['/lib/modules', { what: 'storage-lib.kernelModulesOneFolder' }],
  ['/swapfile', { what: 'storage-lib.swapFileMemoryOverflow' }],
  ['/swap.img', { what: 'storage-lib.swapFileMemoryOverflow' }],
  ['/srv', { what: 'storage-lib.dataServedMachine' }],
  ['/mnt', { what: 'storage-lib.manuallyMountedDisks' }],
  ['/etc', { what: 'storage-lib.systemConfiguration' }],
  ['/nix', { what: 'storage-lib.nixPackageStore' }],
];

/** What a folder on the machine is for. The most specific known path wins. */
export function describePath(path: string): PathNote | null {
  const p = path.replace(/\/+$/, '') || '/';
  let best: (typeof NOTES)[number] | null = null;
  for (const e of NOTES) if ((p === e[0] || p.startsWith(e[0] + '/')) && (!best || e[0].length > best[0].length)) best = e;
  return best ? { what: tr(best[1].what), advice: best[1].advice && tr(best[1].advice) } : null;
}

/** Hours-old results are still useful but must say how old they are. */
export function scanAgeMinutes(finishedAt: string | undefined, now = Date.now()): number | null {
  if (!finishedAt) return null;
  const t = Date.parse(finishedAt);
  return Number.isFinite(t) ? Math.max(0, Math.round((now - t) / 60000)) : null;
}

const sum = (xs: Array<{ bytes: number }>) => xs.reduce((a, x) => a + x.bytes, 0);

/** "Where to look first": the findings that are worth acting on, worst first. Pure, so every rule is tested. */
export function buildInsights(s: StorageDto): Insight[] {
  const out: Insight[] = [];
  for (const f of s.filesystems) {
    const lvl = fsLevel(f);
    const used = pct(f.usedBytes, f.usedBytes + f.freeBytes);
    if (lvl !== 'ok') out.push({ id: `fs:${f.mount}`, level: lvl, title: tr('storage-lib.full', { mount: f.mount, used: used.toFixed(0) }), detail: tr(f.holdsData ? 'storage-lib.leftOfData' : 'storage-lib.leftOf', { free: formatBytes(f.freeBytes), total: formatBytes(f.usedBytes + f.freeBytes) }) });
    if (f.inodesTotal > 0 && pct(f.inodesUsed, f.inodesTotal) >= 90) out.push({ id: `inodes:${f.mount}`, level: 'bad', title: tr('storage-lib.almostOutFileEntries', { mount: f.mount }), detail: tr('storage-lib.itsInodesUsedMillions', { pct: pct(f.inodesUsed, f.inodesTotal).toFixed(0) }) });
  }

  const d = s.docker;
  if (d) {
    if (d.danglingImageBytes >= 50 * MiB) out.push({ id: 'docker-dangling', level: 'info', title: tr('storage-lib.dockerKeepsUntaggedImages'), detail: tr('storage-lib.leftBehindUpdatedImages'), bytes: d.danglingImageBytes, action: 'prune-images' });
    if (d.buildCacheReclaimable >= 100 * MiB) out.push({ id: 'docker-cache', level: 'info', title: tr('storage-lib.dockerKeepsUnusedBuild'), detail: tr('storage-lib.onlySpeedsUpBuilding'), bytes: d.buildCacheReclaimable, action: 'prune-buildcache' });
    const unusedTagged = d.unusedImageBytes - d.danglingImageBytes;
    if (unusedTagged >= GiB) out.push({ id: 'docker-unused', level: 'info', title: tr('storage-lib.dockerImagesNoContainer'), detail: tr('storage-lib.upMuchWouldFreed'), bytes: unusedTagged });
  }

  const res = s.scan.result;
  const dr = res?.dataRoot;
  if (dr) {
    const orphanServers = dr.servers.filter((x) => x.orphan);
    if (orphanServers.length) out.push({ id: 'orphan-servers', level: 'warn', title: trn('storage-lib.orphanServers', orphanServers.length), detail: tr('storage-lib.leftOverFromDeleted'), bytes: sum(orphanServers) });
    const orphanBackups = dr.backups.filter((x) => x.orphan);
    if (orphanBackups.length) out.push({ id: 'orphan-backups', level: 'warn', title: trn('storage-lib.orphanBackups', orphanBackups.length), detail: tr('storage-lib.theirArchivesSitBackups', { path: dr.path }), bytes: sum(orphanBackups) });
    const backups = sum(dr.backups);
    if (backups >= 5 * GiB && backups >= dr.physical * 0.3) out.push({ id: 'backups', level: 'warn', title: tr('storage-lib.backupsLargePartEnderite'), detail: tr('storage-lib.archivesKeepFewerPer', { formatBytes: formatBytes(backups), reduce: dr.backups.reduce((a, b) => a + (b.count ?? 0), 0) }), bytes: backups });
    const wasteful = dr.servers.filter((x) => x.mounted && (x.imageBytes ?? 0) - x.bytes >= GiB);
    if (wasteful.length) out.push({ id: 'quota-images', level: 'info', title: trn('storage-lib.wastefulImages', wasteful.length), detail: tr('storage-lib.serverHardDiskLimit'), bytes: wasteful.reduce((a, x) => a + ((x.imageBytes ?? 0) - x.bytes), 0) });
    if (dr.console.bytes >= 512 * MiB) out.push({ id: 'console', level: 'info', title: tr('storage-lib.consoleHistoryTakesLot'), detail: tr('storage-lib.archivedConsoleOutputAll'), bytes: dr.console.bytes });
    if (dr.import && dr.import.bytes >= 100 * MiB) out.push({ id: 'import', level: 'info', title: tr('storage-lib.importInboxStillHolds'), detail: tr('storage-lib.copiesExistingServersWaiting', { path: dr.path }), bytes: dr.import.bytes });
  }
  if (s.panelDatabase && s.panelDatabase.bytes >= 2 * GiB) out.push({ id: 'panel-db', level: 'info', title: tr('storage-lib.panelSOwnDatabase'), detail: tr('storage-lib.usuallyAuditLogMetrics'), bytes: s.panelDatabase.bytes });

  if (res?.host) {
    for (const c of res.host.children ?? []) hostFindings(c, 1, out);
    const fs = dataFilesystem(s);
    if (fs && !res.partial && res.host.unreadable) {
      const seen = res.host.bytes;
      const gap = fs.usedBytes - seen - dockerTotal(s.docker) - (s.panelDatabase?.bytes ?? 0);
      if (gap >= Math.max(GiB, fs.usedBytes * 0.1)) out.push({ id: 'unreadable', level: 'info', title: tr('storage-lib.largePartDiskReadable'), detail: tr('storage-lib.aboutLiesFoldersEnderite', { formatBytes: formatBytes(gap) }), bytes: gap });
    }
  }
  if (res?.partial) out.push({ id: 'partial', level: 'info', title: tr('storage-lib.scanStoppedEarly'), detail: tr('storage-lib.hitItsTimeFile') });

  const rank = { bad: 0, warn: 1, info: 2 } as const;
  return out.sort((a, b) => rank[a.level] - rank[b.level] || (b.bytes ?? 0) - (a.bytes ?? 0));
}

const HOST_LIMITS: Array<[string, number]> = [['/var/log', GiB], ['/var/cache', GiB], ['/tmp', GiB], ['/var/tmp', 512 * MiB], ['/var/lib/snapd', 2 * GiB], ['/var/backups', 2 * GiB], ['/usr/src', GiB], ['/root', 2 * GiB], ['/home', 2 * GiB]];

function hostFindings(n: StorageNodeEntryDto, depth: number, out: Insight[]) {
  for (const [p, limit] of HOST_LIMITS) {
    if (n.path === p && n.bytes >= limit) {
      const note = describePath(p);
      out.push({ id: `host:${p}`, level: 'info', title: tr('storage-lib.pathHolds', { path: p, size: formatBytes(n.bytes) }), detail: `${note?.what ?? ''}${note?.advice ? `. ${note.advice}` : ''}`.replace(/^\. /, ''), bytes: n.bytes });
    }
  }
  if (depth < 2) for (const c of n.children ?? []) hostFindings(c, depth + 1, out);
}

const SEGMENT_KEY: Record<Segment['id'], MessageKey> = {
  enderite: 'storage-lib.enderiteDataServersBackups',
  docker: 'storage-lib.dockerImagesContainersVolumes2',
  database: 'storage-lib.panelDatabase',
  host: 'storage-lib.everythingElseEnderiteCould',
  unknown: 'storage-lib.readableEnderite',
  free: 'storage-lib.free',
};
/** The name of a part of the disk bar, in the language of the page. */
export const segmentLabel = (id: Segment['id']) => tr(SEGMENT_KEY[id]);
