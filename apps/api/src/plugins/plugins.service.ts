import { BadGatewayException, BadRequestException, ConflictException, GatewayTimeoutException, Inject, Injectable, Logger, NotFoundException } from '@nestjs/common';
import type { Server } from '@prisma/client';
import { AuditService } from '../audit/audit.service';
import { ENV, Env } from '../config/env';
import { NodesService } from '../nodes/nodes.service';
import { PROTOCOL_MODS_TRANSFER, PROTOCOL_PLUGIN_INSPECT } from '../nodes/daemon.client';
import { PrismaService } from '../prisma/prisma.service';
import { FilesService, mapDaemonError } from '../servers/files.service';
import { ServersService } from '../servers/servers.service';
import { TtlCache } from '../software/http';
import { UpstreamError } from '../software/types';
import { HangarRepo } from './hangar';
import { ModrinthRepo } from './modrinth';
import { SpigetRepo, sameMinor } from './spiget';
import type { InstallPluginDto, LinkPluginDto } from './plugins.dto';
import { Candidate, exactVersion, InspectedJar, rankCandidates, sameVersionLabel } from './detect';
import { PluginHit, PluginRepo, PluginSource, PluginVersion, SearchContext } from './types';

type Target = { loaders: string[]; platform: 'PAPER' | 'VELOCITY'; dir: 'plugins' | 'mods'; sources: PluginSource[] };

const ALL_SOURCES: PluginSource[] = ['modrinth', 'hangar', 'spigot'];

/** Which plugin (or mod) ecosystems a server software can load. Vanilla has no plugin system. */
export function targetFor(software: Server['software']): Target | null {
  switch (software) {
    case 'PAPER': return { loaders: ['paper', 'spigot', 'bukkit'], platform: 'PAPER', dir: 'plugins', sources: ALL_SOURCES };
    case 'PURPUR': return { loaders: ['purpur', 'paper', 'spigot', 'bukkit'], platform: 'PAPER', dir: 'plugins', sources: ALL_SOURCES };
    case 'LEAF': return { loaders: ['paper', 'spigot', 'bukkit', 'purpur'], platform: 'PAPER', dir: 'plugins', sources: ALL_SOURCES };
    case 'FOLIA': return { loaders: ['folia'], platform: 'PAPER', dir: 'plugins', sources: ALL_SOURCES };
    case 'SPIGOT': return { loaders: ['spigot', 'bukkit'], platform: 'PAPER', dir: 'plugins', sources: ALL_SOURCES };
    case 'VELOCITY': return { loaders: ['velocity'], platform: 'VELOCITY', dir: 'plugins', sources: ALL_SOURCES };
    // Mod loaders: only Modrinth lists mods by loader, and the jars go into mods/
    case 'FABRIC': return { loaders: ['fabric'], platform: 'PAPER', dir: 'mods', sources: ['modrinth'] };
    case 'FORGE': return { loaders: ['forge'], platform: 'PAPER', dir: 'mods', sources: ['modrinth'] };
    case 'NEOFORGE': return { loaders: ['neoforge'], platform: 'PAPER', dir: 'mods', sources: ['modrinth'] };
    default: return null;
  }
}

/** Turns a repository-supplied file name into one the daemon accepts, without changing names that are already fine. */
export function sanitizeJarName(name: string): string {
  const stem = name.replace(/^.*[\\/]/, '').replace(/\.jar$/i, '');
  const n = stem.replace(/[^A-Za-z0-9._+() -]+/g, '_').replace(/\.{2,}/g, '.').replace(/^[^A-Za-z0-9]+/, '').slice(0, 110);
  return `${n || 'plugin'}.jar`;
}

interface DaemonJob { status: 'running' | 'succeeded' | 'failed'; error?: string; sha256?: string; verified: boolean }
const JOB_TIMEOUT_MS = 180_000;
const ENTRY = /^(.+\.jar)(\.disabled)?$/i;

export interface InstalledDep { externalId: string; name: string; action: 'installed' | 'present' }
type InstallResult = { plugin: { name: string }; verified: boolean; restartRequired: boolean; dependencies: InstalledDep[]; unresolvedDependencies: { name: string; required: boolean }[] };

@Injectable()
export class PluginsService {
  private readonly log = new Logger(PluginsService.name);
  private readonly repos: Record<PluginSource, PluginRepo>;
  private readonly cache = new TtlCache(2 * 60_000);

  constructor(
    private readonly prisma: PrismaService, private readonly servers: ServersService, private readonly nodes: NodesService,
    private readonly files: FilesService, private readonly audit: AuditService, @Inject(ENV) env: Env,
  ) {
    this.repos = { modrinth: new ModrinthRepo(env.upstream.modrinthApi), hangar: new HangarRepo(env.upstream.hangarApi), spigot: new SpigetRepo(env.upstream.spigetApi) };
  }

  private async upstream<T>(f: () => Promise<T>): Promise<T> {
    try { return await f(); } catch (e) { if (e instanceof UpstreamError) throw new BadGatewayException(e.message); throw e; }
  }

  private async ctx(serverId: string) {
    const s = await this.servers.getFull(serverId);
    const t = targetFor(s.software);
    if (!t) throw new BadRequestException('Vanilla servers cannot load plugins or mods. Use Paper, Spigot, Folia, Velocity, Fabric, Forge or NeoForge.');
    return { s, t };
  }

  private assertSource(t: Target, source: PluginSource) {
    if (!t.sources.includes(source)) throw new BadRequestException(`${t.dir === 'mods' ? 'Mods' : 'Plugins'} for this server come from ${t.sources.join(', ')}; ${source} cannot be used here`);
  }

  private async dirOf(serverId: string): Promise<'plugins' | 'mods'> { return targetFor((await this.servers.getFull(serverId)).software)?.dir ?? 'plugins'; }

  // ───────────── repositories ─────────────
  async search(serverId: string, source: PluginSource, q: string, offset: number, includeIncompatible: boolean) {
    const { s, t } = await this.ctx(serverId);
    this.assertSource(t, source);
    if (source === 'spigot' && t.platform !== 'PAPER') throw new BadRequestException('SpigotMC resources are Bukkit-family plugins and cannot run on a proxy');
    const ctx: SearchContext = { ...t, ...(t.dir === 'mods' ? { projectType: 'mod' as const } : {}), mcVersion: includeIncompatible || s.software === 'VELOCITY' ? undefined : s.mcVersion, limit: 20, offset };
    const r = await this.upstream(() => this.cache.get(`s:${source}:${q}:${offset}:${ctx.mcVersion}:${t.loaders}:${t.dir}`, () => this.repos[source].search(q, ctx)));
    const installed = await this.prisma.installedPlugin.findMany({ where: { serverId, source }, select: { externalId: true } });
    const have = new Set(installed.map((i) => i.externalId));
    return { source, query: q, offset, total: r.total, minecraftVersion: s.mcVersion, hits: r.hits.map((h: PluginHit) => ({ ...h, installed: have.has(h.externalId) })) };
  }

  private compatible(source: PluginSource, v: PluginVersion, mc: string): boolean {
    // Modrinth/Hangar filter server-side (membership in the filtered list); Spiget only reports tested minors.
    return source === 'spigot' ? !v.gameVersions.length || v.gameVersions.some((g) => sameMinor(g, mc)) : true;
  }

  async versions(serverId: string, source: PluginSource, externalId: string, all: boolean) {
    const { s, t } = await this.ctx(serverId);
    this.assertSource(t, source);
    if (source === 'spigot' && t.platform !== 'PAPER') throw new BadRequestException('SpigotMC resources cannot run on a proxy');
    const mc = s.software === 'VELOCITY' ? undefined : s.mcVersion;
    const repo = this.repos[source];
    const filtered = await this.upstream(() => this.cache.get(`v:${source}:${externalId}:${mc}:${t.loaders}`, () => repo.versions(externalId, { ...t, mcVersion: mc })));
    const okIds = new Set(filtered.filter((v) => !mc || this.compatible(source, v, mc)).map((v) => v.versionId));
    let list = filtered;
    if (all && mc) list = await this.upstream(() => this.cache.get(`v:${source}:${externalId}:*:${t.loaders}`, () => repo.versions(externalId, { ...t, mcVersion: undefined })));
    return list
      .map((v) => ({ ...v, compatible: !mc || okIds.has(v.versionId) }))
      .filter((v) => all || v.compatible);
  }

  // ───────────── installed plugins ─────────────
  /** Jars in plugins/ (enabled = *.jar, disabled = *.jar.disabled) joined with what Enderite installed. Rows for vanished files are pruned. */
  async list(serverId: string) {
    const { s, t } = await this.ctx(serverId);
    const dir = await this.files.list(serverId, t.dir).catch((e) => { if (e instanceof NotFoundException) return { entries: [] as { name: string; type: string; size: number; modified: string }[] }; throw e; });
    const rows = await this.prisma.installedPlugin.findMany({ where: { serverId } });
    const byFile = new Map(rows.map((r) => [r.fileName, r]));
    const seen = new Set<string>();
    const out = dir.entries.filter((e) => e.type === 'file').flatMap((e) => {
      const m = ENTRY.exec(e.name);
      if (!m || !m[1]) return [];
      const base = m[1];
      seen.add(base);
      const r = byFile.get(base);
      return [{
        fileName: base, enabled: !m[2], size: e.size, modified: e.modified, managed: !!r,
        isDependency: r?.isDependency ?? false, source: r?.source ?? 'manual', externalId: r?.externalId ?? null, name: r?.name ?? base.replace(/\.jar$/i, ''), versionId: r?.versionId ?? null,
        versionName: r?.versionName ?? null, verified: r?.verified ?? false, sha256: r?.sha256 ?? null, installedAt: r?.installedAt ?? null,
      }];
    });
    const gone = rows.filter((r) => !seen.has(r.fileName));
    if (gone.length) await this.prisma.installedPlugin.deleteMany({ where: { id: { in: gone.map((g) => g.id) } } });
    return { restartRequired: !['OFFLINE', 'CRASHED', 'ERROR', 'INSTALLING'].includes(s.state), plugins: out.sort((a, b) => a.name.localeCompare(b.name)) };
  }

  async install(serverId: string, dto: InstallPluginDto, adminId: string, ip: string | null, dep: { depth: number; seen: Set<string> } | null = null): Promise<InstallResult> {
    const { s, t } = await this.ctx(serverId);
    if (s.state === 'INSTALLING') throw new ConflictException('The server is still installing');
    await this.nodes.assertProtocol(s.node, t.dir === 'mods' ? PROTOCOL_MODS_TRANSFER : undefined, 'installing mods');
    this.assertSource(t, dto.source);
    if (dto.source === 'spigot' && t.platform !== 'PAPER') throw new BadRequestException('SpigotMC resources cannot run on a proxy');
    const mc = s.software === 'VELOCITY' ? undefined : s.mcVersion;
    const repo = this.repos[dto.source];

    const filtered = await this.upstream(() => repo.versions(dto.externalId, { ...t, mcVersion: mc }));
    const compat = filtered.filter((v) => !mc || this.compatible(dto.source, v, mc));
    let v: PluginVersion | undefined;
    if (dto.versionId) {
      v = compat.find((x) => x.versionId === dto.versionId);
      if (!v) {
        const all = await this.upstream(() => repo.versions(dto.externalId, { ...t, mcVersion: undefined }));
        v = all.find((x) => x.versionId === dto.versionId);
        if (!v) throw new NotFoundException(`Version ${dto.versionId} does not exist for this project`);
        if (!dto.allowIncompatible) throw new ConflictException(`${v.versionName} is not listed as compatible with Minecraft ${mc}. Pass allowIncompatible to install it anyway.`);
      }
    } else {
      v = compat.find((x) => x.channel === 'release' && x.file) ?? compat.find((x) => x.file);
      if (!v && compat.length) throw new ConflictException(`${compat[0]!.versionName} cannot be installed: ${compat[0]!.unavailableReason ?? 'no downloadable file'}`);
      if (!v) throw new NotFoundException(`No version is listed for Minecraft ${mc ?? 'this proxy'}`);
    }
    if (!v.file) throw new ConflictException(`${v.versionName} cannot be installed: ${v.unavailableReason ?? 'no downloadable file'}`);
    if (!v.file.algo && !dto.acknowledgeUnverified) throw new ConflictException('This repository publishes no checksum, so the jar cannot be verified. Set acknowledgeUnverified to install it anyway.');

    // Required dependencies first (Modrinth names them by project id). One level of nesting is followed up to depth 3;
    // anything that cannot be installed automatically is reported, never silently skipped.
    const depsInstalled: InstalledDep[] = [];
    const unresolved: { name: string; required: boolean }[] = [];
    const seen = dep?.seen ?? new Set<string>();
    seen.add(`${dto.source}:${dto.externalId}`);
    for (const d of v.dependencies ?? []) {
      if (dto.installDependencies === false) break;
      if (!d.externalId) { unresolved.push({ name: d.name ?? 'unknown', required: d.required }); continue; }
      if (!d.required) continue;
      const key = `${dto.source}:${d.externalId}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const have = await this.prisma.installedPlugin.findFirst({ where: { serverId, source: dto.source, externalId: d.externalId } });
      if (have) { depsInstalled.push({ externalId: d.externalId, name: have.name, action: 'present' }); continue; }
      if ((dep?.depth ?? 0) >= 3) { unresolved.push({ name: d.externalId, required: true }); continue; }
      try {
        const r = await this.install(serverId, { source: dto.source, externalId: d.externalId, installDependencies: true }, adminId, ip, { depth: (dep?.depth ?? 0) + 1, seen });
        await this.prisma.installedPlugin.updateMany({ where: { serverId, source: dto.source, externalId: d.externalId }, data: { isDependency: true } });
        depsInstalled.push({ externalId: d.externalId, name: r.plugin.name, action: 'installed' }, ...r.dependencies);
      } catch (e) {
        throw new ConflictException(`${v.versionName} needs the plugin ${d.externalId}, which could not be installed automatically (${(e as Error).message}). Nothing was changed. Install it first, or pass installDependencies=false to skip dependencies.`);
      }
    }

    const fileName = sanitizeJarName(v.file.name);
    const previous = await this.prisma.installedPlugin.findFirst({ where: { serverId, source: dto.source, externalId: dto.externalId } });
    const listing = await this.files.list(serverId, t.dir).catch(() => ({ entries: [] as { name: string }[] }));
    const present = new Set(listing.entries.map((e) => e.name.replace(/\.disabled$/, '')));
    if (present.has(fileName) && previous?.fileName !== fileName) throw new ConflictException(`A different plugin file named ${fileName} already exists on this server`);
    const wasDisabled = !!previous && listing.entries.some((e) => e.name === `${previous.fileName}.disabled`);

    const client = this.nodes.client(s.node);
    const started = await client.request<{ jobId: string }>('POST', `/v1/servers/${serverId}/plugins`, { url: v.file.url, algo: v.file.algo, hash: v.file.hash, fileName, dir: t.dir }, { timeoutMs: 20_000 }).catch((e) => { throw mapDaemonError(e); });
    const job = await this.waitJob(client, started.jobId);
    if (job.status !== 'succeeded') {
      await this.audit.record({ adminId, action: 'plugin.install', targetType: 'server', targetId: serverId, ip, success: false, metadata: { source: dto.source, externalId: dto.externalId, error: job.error } });
      throw new BadGatewayException(`Plugin install failed: ${job.error ?? 'unknown error'}`);
    }

    const name = (await this.lookupName(dto, previous?.name)) ?? fileName.replace(/\.jar$/i, '');
    const data = { source: dto.source, externalId: dto.externalId, slug: dto.externalId, name, versionId: v.versionId, versionName: v.versionName, fileName, sha256: job.sha256 ?? null, verified: job.verified, gameVersions: v.gameVersions, loaders: v.loaders };
    const row = previous ? await this.prisma.installedPlugin.update({ where: { id: previous.id }, data }) : await this.prisma.installedPlugin.upsert({ where: { serverId_fileName: { serverId, fileName } }, create: { serverId, ...data }, update: data });

    // Replacing an older file name (an update): drop the old jar, and keep the "disabled" state the administrator chose.
    if (previous && previous.fileName !== fileName) {
      await client.request('DELETE', `/v1/servers/${serverId}/files?path=${encodeURIComponent(`${t.dir}/${previous.fileName}${wasDisabled ? '.disabled' : ''}`)}`).catch((e) => this.log.warn(`could not remove old plugin jar ${previous.fileName}: ${(e as Error).message}`));
    }
    if (wasDisabled) await client.request('POST', `/v1/servers/${serverId}/files/rename`, { from: `${t.dir}/${fileName}`, to: `${t.dir}/${fileName}.disabled` }).catch((e) => this.log.warn(`could not keep ${fileName} disabled: ${(e as Error).message}`));
    await this.audit.record({ adminId, action: previous ? 'plugin.update' : 'plugin.install', targetType: 'server', targetId: serverId, ip, metadata: { source: dto.source, externalId: dto.externalId, version: v.versionName, fileName, verified: job.verified } });
    return { plugin: row, verified: job.verified, restartRequired: !['OFFLINE', 'CRASHED', 'ERROR'].includes(s.state), dependencies: depsInstalled, unresolvedDependencies: unresolved };
  }

  private async lookupName(dto: InstallPluginDto, known?: string): Promise<string | null> {
    if (known) return known;
    try {
      const hit = (await this.repos[dto.source].search(dto.externalId, { loaders: [], platform: 'PAPER', limit: 5, offset: 0 })).hits.find((h) => h.externalId === dto.externalId);
      return hit?.name ?? null;
    } catch { return null; }
  }

  private async waitJob(client: ReturnType<NodesService['client']>, jobId: string): Promise<DaemonJob> {
    const end = Date.now() + JOB_TIMEOUT_MS;
    while (Date.now() < end) {
      const j = await client.request<DaemonJob>('GET', `/v1/jobs/${jobId}`).catch((e) => { throw mapDaemonError(e); });
      if (j.status !== 'running') return j;
      await new Promise((r) => setTimeout(r, 400));
    }
    throw new GatewayTimeoutException('The plugin download is taking too long; it may still finish in the background');
  }

  async toggle(serverId: string, fileName: string, enabled: boolean, adminId: string, ip: string | null) {
    const dir = await this.dirOf(serverId);
    const listing = await this.files.list(serverId, dir);
    const hasOn = listing.entries.some((e) => e.name === fileName), hasOff = listing.entries.some((e) => e.name === `${fileName}.disabled`);
    if (!hasOn && !hasOff) throw new NotFoundException('Plugin file not found');
    if (hasOn && hasOff) throw new ConflictException('Both an enabled and a disabled copy exist; remove one first');
    if (enabled !== hasOff) return { fileName, enabled }; // already in the requested state
    await this.files.rename(serverId, enabled ? `${dir}/${fileName}.disabled` : `${dir}/${fileName}`, enabled ? `${dir}/${fileName}` : `${dir}/${fileName}.disabled`, adminId, ip);
    await this.audit.record({ adminId, action: enabled ? 'plugin.enable' : 'plugin.disable', targetType: 'server', targetId: serverId, ip, metadata: { fileName } });
    return { fileName, enabled };
  }

  /** Deletes the jar only. The plugin's data folder (plugins/<Name>/) is left alone; remove it in the file manager if wanted. */
  async remove(serverId: string, fileName: string, adminId: string, ip: string | null) {
    const dir = await this.dirOf(serverId);
    const listing = await this.files.list(serverId, dir);
    const names = [fileName, `${fileName}.disabled`].filter((n) => listing.entries.some((e) => e.name === n));
    if (!names.length) throw new NotFoundException('Plugin file not found');
    for (const n of names) await this.files.remove(serverId, `${dir}/${n}`, adminId, ip);
    await this.prisma.installedPlugin.deleteMany({ where: { serverId, fileName } });
    await this.audit.record({ adminId, action: 'plugin.remove', targetType: 'server', targetId: serverId, ip, metadata: { fileName } });
    return { ok: true };
  }

  // ───────────── recognising jars that were not installed from a repository ─────────────
  private async inspect(s: Server & { node: Parameters<NodesService['client']>[0] }, dir: string, files: string[]): Promise<InspectedJar[]> {
    const out: InspectedJar[] = [];
    for (let i = 0; i < files.length; i += 100) {
      const r = await this.nodes.client(s.node).request<{ jars: InspectedJar[] }>('POST', `/v1/servers/${s.id}/plugins/inspect`, { dir, files: files.slice(i, i + 100) }, { timeoutMs: 120_000 }).catch((e) => { throw mapDaemonError(e); });
      out.push(...r.jars);
    }
    return out;
  }

  /** The jar files in plugins/ or mods/ that Enderite does not know the origin of (enabled or disabled), by their enabled name. */
  private async unknownJars(serverId: string, dir: string): Promise<{ file: string; disabled: boolean }[]> {
    const listing = await this.files.list(serverId, dir).catch((e) => { if (e instanceof NotFoundException) return { entries: [] as { name: string; type: string }[] }; throw e; });
    const rows = await this.prisma.installedPlugin.findMany({ where: { serverId, source: { not: 'manual' } }, select: { fileName: true } });
    const known = new Set(rows.map((r) => r.fileName));
    return listing.entries.flatMap((e) => {
      const m = e.type === 'file' ? ENTRY.exec(e.name) : null;
      return m?.[1] && !known.has(m[1]) ? [{ file: e.name, disabled: !!m[2] }] : [];
    });
  }

  /**
   * Looks at the jars Enderite did not install. A jar whose checksum equals a file Modrinth published is certainly that
   * Modrinth project and version, so it is recorded (and from then on gets update checks). Every other jar is only
   * described, with repository projects that might be it: nothing uncertain is ever recorded; use link() for those.
   */
  async detect(serverId: string, adminId: string, ip: string | null) {
    const { s, t } = await this.ctx(serverId);
    await this.nodes.assertProtocol(s.node, PROTOCOL_PLUGIN_INSPECT, 'recognising plugins');
    const jars = (await this.unknownJars(serverId, t.dir)).slice(0, 300);
    if (!jars.length) return { checked: 0, linked: [] as { fileName: string; name: string; versionName: string }[], unidentified: [] as unknown[], note: 'Every jar is already tracked.' };
    const info = await this.inspect(s as never, t.dir, jars.map((j) => j.file));
    const readable = info.filter((i) => !i.error && i.sha512);
    const linked: { fileName: string; name: string; versionName: string }[] = [];
    const found = new Set<string>();
    if (t.sources.includes('modrinth')) {
      const mr = this.repos.modrinth as ModrinthRepo;
      const byHash = await this.upstream(() => mr.byHashes(readable.map((i) => i.sha512!)));
      const names = await this.upstream(() => mr.projectNames([...new Set([...byHash.values()].map((v) => v.projectId))]));
      for (const j of readable) {
        const v = byHash.get(j.sha512!.toLowerCase());
        if (!v) continue;
        const base = ENTRY.exec(j.file)![1]!;
        const p = names.get(v.projectId);
        const data = { source: 'modrinth', externalId: v.projectId, slug: p?.slug ?? v.projectId, name: p?.name ?? base.replace(/\.jar$/i, ''), versionId: v.versionId, versionName: v.versionName, sha256: j.sha256 ?? null, verified: true, gameVersions: v.gameVersions, loaders: v.loaders };
        await this.prisma.installedPlugin.upsert({ where: { serverId_fileName: { serverId, fileName: base } }, create: { serverId, fileName: base, ...data }, update: data });
        found.add(j.file); linked.push({ fileName: base, name: data.name, versionName: v.versionName });
      }
    }
    // the rest: describe, and suggest (never record)
    const rest = info.filter((i) => !found.has(i.file));
    const unidentified: { fileName: string; enabled: boolean; size: number; meta: InspectedJar['meta'] | null; error: string | null; candidates: Candidate[] }[] = [];
    let searched = 0;
    for (const j of rest) {
      const base = ENTRY.exec(j.file)![1]!;
      let candidates: Candidate[] = [];
      if (!j.error && searched < 25) {
        searched++;
        const query = j.meta?.name ?? j.meta?.id ?? base.replace(/[-_ ]?v?\d[\w.+-]*\.jar$/i, '').replace(/\.jar$/i, '');
        const lists = await Promise.all(t.sources.filter((src) => !(src === 'spigot' && t.platform !== 'PAPER')).map((src) =>
          this.upstream(() => this.cache.get(`d:${src}:${query}:${t.loaders}:${t.dir}`, () => this.repos[src].search(query, { ...t, ...(t.dir === 'mods' ? { projectType: 'mod' as const } : {}), limit: 8, offset: 0 }))).then((r) => r.hits).catch(() => [] as PluginHit[])));
        candidates = rankCandidates(j.meta, base, lists.flat());
      }
      unidentified.push({ fileName: base, enabled: !j.file.endsWith('.disabled'), size: j.size, meta: j.meta ?? null, error: j.error ?? null, candidates });
    }
    if (linked.length) await this.audit.record({ adminId, action: 'plugin.detect', targetType: 'server', targetId: serverId, ip, metadata: { linked: linked.map((l) => l.fileName), unidentified: unidentified.length } });
    return { checked: info.length, linked, unidentified, note: searched < rest.filter((r) => !r.error).length ? 'Suggestions were only looked up for the first 25 unidentified jars.' : null };
  }

  /**
   * The administrator says which repository project a jar is. The exact version is found by checksum when the
   * repository publishes one (then the record is verified), else by the version number the jar reports, else it stays
   * "version unknown" (no updates are announced for it).
   */
  async link(serverId: string, dto: LinkPluginDto, adminId: string, ip: string | null) {
    const { s, t } = await this.ctx(serverId);
    this.assertSource(t, dto.source);
    await this.nodes.assertProtocol(s.node, PROTOCOL_PLUGIN_INSPECT, 'recognising plugins');
    const unknown = await this.unknownJars(serverId, t.dir);
    const target = unknown.find((j) => ENTRY.exec(j.file)![1] === dto.fileName);
    const tracked = !target ? await this.prisma.installedPlugin.findUnique({ where: { serverId_fileName: { serverId, fileName: dto.fileName } } }) : null;
    if (!target && !tracked) throw new NotFoundException('Plugin file not found');
    const file = target?.file ?? dto.fileName;
    const [jar] = await this.inspect(s as never, t.dir, [file]);
    if (!jar || jar.error) throw new ConflictException(`The jar could not be read: ${jar?.error ?? 'unknown error'}`);
    const all = await this.upstream(() => this.repos[dto.source].versions(dto.externalId, { ...t, mcVersion: undefined }));
    if (!all.length) throw new NotFoundException('That project has no versions for this kind of server');
    const exact = exactVersion(jar, all);
    const byLabel = exact ? null : all.find((v) => sameVersionLabel(jar.meta?.version, v.versionName)) ?? null;
    const v = exact ?? byLabel;
    const name = (await this.lookupName({ source: dto.source, externalId: dto.externalId } as InstallPluginDto)) ?? jar.meta?.name ?? dto.fileName.replace(/\.jar$/i, '');
    const data = { source: dto.source, externalId: dto.externalId, slug: dto.externalId, name, versionId: v?.versionId ?? null, versionName: v?.versionName ?? jar.meta?.version ?? null, sha256: jar.sha256 ?? null, verified: !!exact, gameVersions: v?.gameVersions ?? [], loaders: v?.loaders ?? [] };
    await this.prisma.installedPlugin.upsert({ where: { serverId_fileName: { serverId, fileName: dto.fileName } }, create: { serverId, fileName: dto.fileName, ...data }, update: data });
    await this.audit.record({ adminId, action: 'plugin.link', targetType: 'server', targetId: serverId, ip, metadata: { fileName: dto.fileName, source: dto.source, externalId: dto.externalId, exact: !!exact } });
    return { fileName: dto.fileName, name, exact: !!exact, versionName: data.versionName, versionKnown: !!v };
  }

  /** Forgets a recorded origin (a wrong link): the jar stays, the record goes. */
  async unlink(serverId: string, fileName: string, adminId: string, ip: string | null) {
    const r = await this.prisma.installedPlugin.deleteMany({ where: { serverId, fileName } });
    if (!r.count) throw new NotFoundException('That plugin is not tracked');
    await this.audit.record({ adminId, action: 'plugin.unlink', targetType: 'server', targetId: serverId, ip, metadata: { fileName } });
    return { ok: true };
  }

  /** Compares each Enderite-installed plugin with the newest compatible release. Per-plugin failures are reported, not thrown. */
  async updates(serverId: string) {
    const { s, t } = await this.ctx(serverId);
    const mc = s.software === 'VELOCITY' ? undefined : s.mcVersion;
    const rows = await this.prisma.installedPlugin.findMany({ where: { serverId, source: { in: ['modrinth', 'hangar', 'spigot'] }, externalId: { not: null } } });
    const out = await Promise.all(rows.map(async (r) => {
      try {
        const vs = await this.upstream(() => this.repos[r.source as PluginSource].versions(r.externalId!, { ...t, mcVersion: mc }));
        const newest = vs.filter((v) => v.file && (!mc || this.compatible(r.source as PluginSource, v, mc))).find((v) => v.channel === 'release') ?? null;
        return { fileName: r.fileName, name: r.name, installedVersion: r.versionName, installedVersionId: r.versionId, latestVersion: newest?.versionName ?? null, latestVersionId: newest?.versionId ?? null, updateAvailable: !!newest && (r.versionId ? newest.versionId !== r.versionId : !!r.versionName && !sameVersionLabel(r.versionName, newest.versionName)), versionKnown: !!r.versionId, error: null as string | null };
      } catch (e) {
        return { fileName: r.fileName, name: r.name, installedVersion: r.versionName, installedVersionId: r.versionId, latestVersion: null, latestVersionId: null, updateAvailable: false, error: (e as Error).message };
      }
    }));
    return { checkedAt: new Date().toISOString(), plugins: out };
  }
}
