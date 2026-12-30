import type { ServerPreferences, ServerTrend, ServerView } from '@enderite/shared';
import { cleanFavorites, cleanQuick, cleanViews } from './views';
import { buildTrends, TREND_MINUTES } from './trends';
import { PlayerCounter, pingTarget, type PingSubject } from './players-online';
import { serverListPing } from './slp';
import { parseListCount } from './player-lines';
import { ServerEventsService } from './server-events';
import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException, BadGatewayException } from '@nestjs/common';
import { Prisma, PowerState } from '@prisma/client';
import type { Node, Server } from '@prisma/client';
import { randomUUID, createHash } from 'node:crypto';
import { createWriteStream, promises as fsp } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Request } from 'express';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { buildTimeline, TIMELINE_ACTIONS } from './timeline';
import { NodesService } from '../nodes/nodes.service';
import { readyPatternError } from './ready-pattern';
import { DaemonError, PROTOCOL_APP_ARGS, PROTOCOL_FONTS, PROTOCOL_MD5_CHECKSUM, PROTOCOL_MEMORY, PROTOCOL_MODS_TRANSFER, PROTOCOL_READY, PROTOCOL_REMOTE_FILES } from '../nodes/daemon.client';
import { SoftwareService, SOFTWARE_META } from '../software/software.service';
import { ResolvedArtifact } from '../software/types';
import type { FlagPreset, HeapMode } from '@enderite/shared';
import { validateEnvVars, isPortOption, validateJvmFlags, validateProgramArgs } from '../software/jvm-flags';
import { normalizeTags } from './tags';
import { diagnose } from './diagnostics';
import { jvmArgs, memoryError, planFor } from './memory-plan';
import { javaCompatError, javaImage, imageMajorFor, runtimeCompatError } from '../software/java';
import { PROTOCOL_JAVA } from '../nodes/daemon.client';
import { Inject } from '@nestjs/common';
import { ENV, Env } from '../config/env';
import { bindingsOverlap, resolveBindIp } from './ports';
import { DaemonStatus } from './reconcile';
import { isArgFile, launchArgs } from './launch';
import { fixServerIp } from './managed-properties';
import { CreateServerDto, InstallDto, ServerListQuery, UpdateServerDto } from './servers.dto';

export const MAX_UPLOAD_BYTES = 512 * 1024 * 1024;
const PROP_KEY = /^[a-z0-9][a-z0-9.-]{0,63}$/;

type ServerFull = Prisma.ServerGetPayload<{ include: { node: true; container: true; javaRuntime: true; ports: true; networks: { include: { network: { select: { name: true } } } }; installations: { orderBy: { createdAt: 'desc' }; take: 1 } } }>;
export interface LiveStats {
  at: number; cpuPercent: number; memoryBytes: number; memoryLimitBytes: number; netRxBytes: number; netTxBytes: number; diskUsedBytes: number; diskHard?: boolean;
  anonBytes?: number; shmemBytes?: number; fileBytes?: number; kernelBytes?: number; peakMemoryBytes?: number;
  /** Share (0-100) of the last minute's scheduler periods in which the CPU limit held the container back; null until measurable */
  throttlePercent?: number | null;
}

/**
 * The administrator's order first; servers that are not in it (new ones) come before them, newest first, so a freshly
 * created server is the first thing the owner sees. With no saved order this is simply "newest first".
 */
export function sortByOrder(rows: Array<{ id: string; createdAt: Date }>, order: readonly string[]): string[] {
  const rank = new Map(order.map((id, i) => [id, i]));
  const unlisted = rows.filter((r) => !rank.has(r.id)).sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || a.id.localeCompare(b.id));
  const listed = rows.filter((r) => rank.has(r.id)).sort((a, b) => (rank.get(a.id) as number) - (rank.get(b.id) as number));
  return [...unlisted, ...listed].map((r) => r.id);
}

type StartSettings = { envVars: Record<string, string>; jvmFlags: string[]; programArgs: string[]; launchCommand: string[]; launchEnv: Record<string, string>; startSettingsHidden: boolean };
/**
 * Environment variables and the start command often hold passwords and keys, so only people who may change the server's settings
 * get them. For everyone else they are empty and `startSettingsHidden` says why.
 */
export function forViewer<T extends StartSettings>(dto: T, maySeeSettings: boolean): T {
  return maySeeSettings ? dto : { ...dto, envVars: {}, jvmFlags: [], programArgs: [], launchCommand: [], launchEnv: {}, startSettingsHidden: true };
}

@Injectable()
export class ServersService {
  private readonly log = new Logger(ServersService.name);
  /** Servers with a power operation in flight; the reconciler leaves them alone. (Single API instance.) */
  private readonly busy = new Set<string>();
  readonly live = new Map<string, LiveStats>();
  /** Highest working set sampled per server since it started (sampled, so a spike between two samples is not seen). */
  readonly peaks = new Map<string, number>();
  /** Recent CPU-throttling counters per server, for the rolling percentage */
  readonly throttle = new Map<string, import('./performance').ThrottleSample[]>();
  /** Sustained-high-memory tracking per server */
  readonly high = new Map<string, import('./performance').HighState>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly nodes: NodesService,
    private readonly software: SoftwareService,
    private readonly audit: AuditService,
    private readonly events: ServerEventsService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  isBusy(id: string) { return this.busy.has(id); }
  /** Marks a server as having a long operation in flight (the reconciler and power actions leave it alone). Returns the release function. */
  holdBusy(id: string): () => void {
    if (this.busy.has(id)) throw new ConflictException('Another operation is already in progress on this server');
    this.busy.add(id);
    return () => { this.busy.delete(id); };
  }

  // ───────────── reads ─────────────
  private include = { node: true, container: true, javaRuntime: true, ports: true, networks: { include: { network: { select: { name: true } } } }, installations: { orderBy: { createdAt: 'desc' as const }, take: 1 } };

  async serialize(s: ServerFull) {
    const primary = s.ports.find((p) => p.isPrimary) ?? null;
    const addr = s.node.publicAddress ?? s.node.fqdn;
    let address: string | null = null;
    let addressNote: string | null = null;
    if (primary?.hostPort) {
      if (primary.scope === 'HOST_LOCAL') { address = `localhost:${primary.hostPort}`; addressNote = 'Reachable from the node itself only'; }
      else { address = `${primary.bindIp && primary.bindIp !== '0.0.0.0' ? primary.bindIp : addr}:${primary.hostPort}`; }
    } else { addressNote = 'Not published on the host (internal only)'; }
    const inst = s.installations[0] ?? null;
    const hasJar = (await this.prisma.installation.count({ where: { serverId: s.id, status: 'SUCCEEDED', kind: { in: ['download', 'upload', 'update', 'select'] } } })) > 0;
    const live = this.live.get(s.id);
    return {
      id: s.id, name: s.name, description: s.description, software: s.software, mcVersion: s.mcVersion, buildId: s.buildId,
      javaRuntimeId: s.javaRuntimeId, javaRuntime: s.javaRuntime && { id: s.javaRuntime.id, name: s.javaRuntime.name, major: s.javaRuntime.major, version: s.javaRuntime.version }, jarFileName: s.jarFileName, programArgs: s.programArgs, readyPattern: s.readyPattern, readyPatternSupported: (s.node.daemonProtocol ?? 0) >= PROTOCOL_READY,
      javaVersion: s.javaVersion, javaImage: s.javaImage, memoryMb: s.memoryMb, cpuPercent: s.cpuPercent, diskMb: s.diskMb, swapMb: s.swapMb, jvmFlags: s.jvmFlags,
      envVars: (s.envVars ?? {}) as Record<string, string>, tags: s.tags ?? [], icon: s.icon, iconColor: s.iconColor, iconSlot: s.iconSlot, networks: (s.networks ?? []).map((n) => ({ id: n.networkId, name: n.network.name })),
      launchCommand: this.buildSpec(s, s.node, [], []).cmd, launchEnv: this.envOf(s), startSettingsHidden: false,
      fonts: { supported: (s.node.daemonProtocol ?? 0) >= PROTOCOL_FONTS, ok: s.container?.fontsOk ?? null, note: s.container?.fontsNote ?? null },
      daemonProtocol: s.node.daemonProtocol,
      heapMode: s.heapMode as HeapMode, heapValue: s.heapValue, flagPreset: s.flagPreset as FlagPreset,
      memoryPlan: planFor(s, s.node.daemonProtocol), nativeLibsOk: (s.node.daemonProtocol ?? 0) >= PROTOCOL_MEMORY,
      crashPolicy: s.crashPolicy, crashMaxRetries: s.crashMaxRetries, crashBackoffBaseSec: s.crashBackoffBaseSec, crashBackoffMaxSec: s.crashBackoffMaxSec, backupRetainCount: s.backupRetainCount, backupRetainDays: s.backupRetainDays,
      state: s.state, desiredRunning: s.desiredRunning, lastError: s.lastError, eulaAcceptedAt: s.eulaAcceptedAt, hasJar,
      createdAt: s.createdAt, node: { id: s.node.id, name: s.node.name, status: s.node.status },
      primaryPort: primary && { containerPort: primary.containerPort, hostPort: primary.hostPort, bindIp: primary.bindIp, scope: primary.scope, protocol: primary.protocol },
      address, addressNote,
      installation: inst && { id: inst.id, kind: inst.kind, status: inst.status, progress: inst.progress, error: inst.error, mcVersion: inst.mcVersion, verified: inst.verified },
      live: live && Date.now() - live.at < 30_000 && s.state !== 'OFFLINE' ? live : null,
    };
  }

  async list(q: ServerListQuery, visible: string[] | null = null, adminId: string | null = null) {
    const where: Prisma.ServerWhereInput = {
      ...(visible ? { id: { in: visible } } : {}),
      ...(q.q ? { name: { contains: q.q, mode: 'insensitive' } } : {}),
      ...(q.state ? { state: q.state as PowerState } : {}),
      ...(q.software ? { software: q.software as Server['software'] } : {}),
      ...(q.nodeId ? { nodeId: q.nodeId } : {}),
      ...(q.tag ? { tags: { has: q.tag } } : {}),
    };
    const [heads, order] = await Promise.all([
      this.prisma.server.findMany({ where, select: { id: true, createdAt: true } }),
      adminId ? this.prisma.admin.findUnique({ where: { id: adminId }, select: { serverOrder: true } }).then((a) => a?.serverOrder ?? []) : [],
    ]);
    const ids = sortByOrder(heads, order).slice((q.page - 1) * q.pageSize, q.page * q.pageSize);
    const rows = await this.prisma.server.findMany({ where: { id: { in: ids } }, include: this.include });
    const byId = new Map(rows.map((r) => [r.id, r]));
    const ordered = ids.map((id) => byId.get(id)).filter((r): r is NonNullable<typeof r> => !!r);
    return { items: await Promise.all(ordered.map((r) => this.serialize(r))), page: q.page, pageSize: q.pageSize, total: heads.length };
  }

  /**
   * Saves the administrator's own order of the server list. `ids` is the complete list in the new order; ids of servers
   * that do not exist or that the administrator cannot see are dropped, and servers missing from `ids` keep their
   * place in the previous order after the listed ones.
   */
  async saveOrder(adminId: string, ids: string[], visible: string[] | null) {
    const known = new Set((await this.prisma.server.findMany({ where: visible ? { id: { in: visible } } : {}, select: { id: true } })).map((s) => s.id));
    const wanted = [...new Set(ids)].filter((id) => known.has(id));
    const prev = (await this.prisma.admin.findUnique({ where: { id: adminId }, select: { serverOrder: true } }))?.serverOrder ?? [];
    const listed = new Set(wanted);
    // ids this administrator cannot see stay where they were: they belong to a list we are not shown
    const order = [...wanted, ...prev.filter((id) => !listed.has(id) && (known.has(id) || !visible))].slice(0, 5000);
    await this.prisma.admin.update({ where: { id: adminId }, data: { serverOrder: order } });
    return { ok: true, count: wanted.length };
  }

  /** Pinned servers and saved views of this administrator. Pins of servers that are gone are dropped here, not shown. */
  async preferences(adminId: string, visible: string[] | null): Promise<ServerPreferences> {
    const a = await this.prisma.admin.findUnique({ where: { id: adminId }, select: { favoriteServers: true, serverViews: true, quickCommands: true } });
    const known = new Set((await this.prisma.server.findMany({ where: visible ? { id: { in: visible } } : {}, select: { id: true } })).map((s) => s.id));
    return { favorites: cleanFavorites(a?.favoriteServers ?? [], known), views: (a?.serverViews ?? []) as unknown as ServerView[], quickCommands: a?.quickCommands ?? [] };
  }
  async saveQuick(adminId: string, raw: unknown) {
    const r = cleanQuick(raw);
    if ('error' in r) throw new BadRequestException(r.error);
    await this.prisma.admin.update({ where: { id: adminId }, data: { quickCommands: r.commands } });
    return { commands: r.commands };
  }
  async setFavorite(adminId: string, serverId: string, on: boolean) {
    const a = await this.prisma.admin.findUnique({ where: { id: adminId }, select: { favoriteServers: true } });
    const cur = a?.favoriteServers ?? [];
    const next = on ? [...new Set([...cur, serverId])].slice(-500) : cur.filter((id) => id !== serverId);
    await this.prisma.admin.update({ where: { id: adminId }, data: { favoriteServers: next } });
    return { favorite: on };
  }
  async saveViews(adminId: string, raw: unknown) {
    const r = cleanViews(raw, () => randomUUID().slice(0, 12));
    if ('error' in r) throw new BadRequestException(r.error);
    await this.prisma.admin.update({ where: { id: adminId }, data: { serverViews: r.views as unknown as Prisma.InputJsonValue } });
    return { views: r.views };
  }
  private readonly counter = new PlayerCounter();
  /** Players online right now, for the running servers on the list that publish a port the panel can reach. Others have no entry. */
  async playersOnline(visible: string[] | null): Promise<Record<string, { online: number; max: number }>> {
    const rows = await this.prisma.server.findMany({ where: { state: 'RUNNING', ...(visible ? { id: { in: visible } } : {}) }, include: { node: true, ports: true } });
    return this.counter.counts(rows.map((r) => this.pingSubject(r)));
  }
  private pingSubject(r: Server & { node: Node; ports: { isPrimary: boolean; hostPort: number | null; scope: string; bindIp: string | null }[] }): PingSubject {
    const p = r.ports.find((x) => x.isPrimary) ?? null;
    return { id: r.id, state: r.state, nodeFqdn: r.node.fqdn, nodePublicAddress: r.node.publicAddress, port: p && { hostPort: p.hostPort, scope: p.scope, bindIp: p.bindIp } };
  }

  /**
   * How many players are online at this moment: 0 when the server is not running, null when it cannot be told. Asks the way the
   * multiplayer list does, and when the panel cannot reach the port (or the answer is switched off) with the "list" command.
   */
  async onlineNow(id: string): Promise<number | null> {
    const s = await this.prisma.server.findUnique({ where: { id }, include: { node: true, ports: true } });
    if (!s) return null;
    if (['OFFLINE', 'CRASHED', 'ERROR'].includes(s.state)) return 0;
    if (s.state !== 'RUNNING' || SOFTWARE_META[s.software].isApp) return null;
    const t = pingTarget(this.pingSubject(s));
    const answer = t && await serverListPing(t.host, t.port);
    if (answer) return answer.online;
    if (SOFTWARE_META[s.software].isProxy) return null;
    try {
      await this.nodes.assertProtocol(s.node, PROTOCOL_REMOTE_FILES, 'counting players with a command');
      const r = await this.nodes.client(s.node).request<{ lines?: string[] }>('POST', `/v1/servers/${id}/command`, { command: 'list', waitMs: 1500 }, { timeoutMs: 20_000 });
      return parseListCount(r.lines ?? []);
    } catch { return null; }
  }
  /** CPU and memory of the last half hour for the servers on the list, from the samples the panel already stores. */
  async trends(visible: string[] | null, now = Date.now()): Promise<Record<string, ServerTrend>> {
    const since = new Date(now - TREND_MINUTES * 60_000);
    // naming the servers lets the (serverId, at) index answer this; by time alone the database reads every stored sample
    const serverId = { in: visible ?? (await this.prisma.server.findMany({ select: { id: true } })).map((s) => s.id) };
    const rows = await this.prisma.serverMetricSample.findMany({
      where: { serverId, at: { gte: since } }, orderBy: { at: 'asc' }, take: 50_000,
      select: { serverId: true, at: true, cpuPercent: true, memoryBytes: true, memoryLimitBytes: true },
    });
    return buildTrends(rows.map((r) => ({ serverId: r.serverId, at: r.at.getTime(), cpuPercent: r.cpuPercent, memoryBytes: Number(r.memoryBytes), memoryLimitBytes: Number(r.memoryLimitBytes) })), now);
  }

  async getFull(id: string): Promise<ServerFull> {
    const s = await this.prisma.server.findUnique({ where: { id }, include: this.include });
    if (!s) throw new NotFoundException('Server not found');
    return s;
  }
  async get(id: string) { return this.serialize(await this.getFull(id)); }

  installations(id: string) {
    return this.prisma.installation.findMany({ where: { serverId: id }, orderBy: { createdAt: 'desc' }, take: 20 });
  }
  async activity(id: string, take = 50) {
    await this.getFull(id);
    return this.prisma.auditLog.findMany({ where: { targetType: 'server', targetId: id }, orderBy: { createdAt: 'desc' }, take, include: { admin: { select: { username: true } } } });
  }
  /** Starts, stops, crashes and updates of one server over the last `days` days (at most 500 events), with who did each and how long each run lasted. */
  async timeline(id: string, days = 30) {
    const s = await this.getFull(id);
    const since = new Date(Date.now() - days * 86_400_000);
    const rows = await this.prisma.auditLog.findMany({
      where: { targetType: 'server', targetId: id, createdAt: { gte: since }, action: { in: TIMELINE_ACTIONS } },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 500, include: { admin: { select: { username: true } } },
    });
    return { days, ...buildTimeline(rows, new Date(), s.state === 'RUNNING' || s.state === 'STARTING') };
  }
  /** Problems recognised in the last 500 log lines (also while the server is stopped: the daemon keeps an archive). */
  async diagnostics(id: string) {
    const s = await this.getFull(id);
    // A server that never started has no log (the daemon answers with an error or `null`): nothing to diagnose, not a failure.
    const r = await this.nodes.client(s.node).request<{ lines: string[] | null }>('GET', `/v1/servers/${id}/logs?tail=500`, undefined, { timeoutMs: 15_000 }).catch(() => ({ lines: null }));
    return { hints: diagnose(r.lines ?? []) };
  }

  crashes(id: string) { return this.prisma.crash.findMany({ where: { serverId: id }, orderBy: { createdAt: 'desc' }, take: 20 }); }

  // ───────────── create ─────────────
  private validateProps(p?: Record<string, string>) {
    for (const [k, v] of Object.entries(p ?? {})) {
      if (!PROP_KEY.test(k)) throw new BadRequestException(`Invalid server property name "${k}"`);
      if (typeof v !== 'string' || /[\r\n]/.test(v) || v.length > 1000) throw new BadRequestException(`Invalid value for server property "${k}"`);
    }
  }

  /** A READY runtime on the server's node whose Java is new enough (too new is only a warning in the panel). */
  private async runtimeFor(runtimeId: string, nodeId: string, required: number) {
    const r = await this.prisma.javaRuntime.findUnique({ where: { id: runtimeId } });
    if (!r) throw new BadRequestException('That Java runtime does not exist');
    if (r.nodeId !== nodeId) throw new BadRequestException('That Java runtime is installed on a different node than this server');
    if (r.status !== 'READY' || !r.major) throw new ConflictException(`The Java runtime "${r.name}" is ${r.status === 'INSTALLING' ? 'still being installed' : 'not usable (its installation failed)'}`);
    const err = runtimeCompatError(required, r.major);
    if (err) throw new BadRequestException(err);
    return r;
  }

  private async checkNodeCapacity(node: Node, memoryMb: number, diskMb: number, excludeServerId?: string) {
    if (node.memoryLimitMb == null && node.diskLimitMb == null) return;
    const agg = await this.prisma.server.aggregate({ where: { nodeId: node.id, ...(excludeServerId ? { id: { not: excludeServerId } } : {}) }, _sum: { memoryMb: true, diskMb: true } });
    if (node.memoryLimitMb != null && (agg._sum.memoryMb ?? 0) + memoryMb > node.memoryLimitMb) throw new ConflictException(`Node memory allocation would exceed its ${node.memoryLimitMb} MiB limit`);
    if (node.diskLimitMb != null && (agg._sum.diskMb ?? 0) + diskMb > node.diskLimitMb) throw new ConflictException(`Node disk allocation would exceed its ${node.diskLimitMb} MiB limit`);
  }

  async create(dto: CreateServerDto, adminId: string, ip: string | null) {
    const meta = SOFTWARE_META[dto.software];
    const isApp = meta.isApp === true;
    if (!isApp && !dto.mcVersion) throw new BadRequestException('Choose a version');
    if (meta.needsEula && !dto.eulaAccepted) throw new BadRequestException('You must accept the Minecraft EULA (https://aka.ms/MinecraftEULA) to create this server');
    const minMb = meta.isProxy || isApp ? 256 : 512;
    if (dto.memoryMb < minMb) throw new BadRequestException(`${meta.label} needs at least ${minMb} MiB of memory`);
    const memErr = memoryError({ software: dto.software, memoryMb: dto.memoryMb, heapMode: dto.heapMode ?? 'AUTO', heapValue: dto.heapValue ?? null, flagPreset: dto.flagPreset ?? 'NONE', jvmFlags: [] });
    if (memErr) throw new BadRequestException(memErr);
    const flagErr = validateJvmFlags(dto.jvmFlags ?? []);
    if (flagErr) throw new BadRequestException(flagErr);
    const tagged = normalizeTags(dto.tags ?? []);
    if ('error' in tagged) throw new BadRequestException(tagged.error);
    const envErr = validateEnvVars(dto.envVars ?? {});
    if (envErr) throw new BadRequestException(envErr);
    const argErr = validateProgramArgs(dto.programArgs ?? [], SOFTWARE_META[dto.software].isApp);
    if (argErr) throw new BadRequestException(argErr);
    this.validateProps(dto.properties);
    if (dto.javaRuntimeId && dto.javaVersion !== undefined) throw new BadRequestException('Choose either a Java runtime or a Java version, not both');
    const wanted = dto.javaRuntimeId ? await this.prisma.javaRuntime.findUnique({ where: { id: dto.javaRuntimeId } }) : null;
    if (dto.javaRuntimeId && !wanted) throw new BadRequestException('That Java runtime does not exist');
    if (wanted && dto.nodeId && dto.nodeId !== wanted.nodeId) throw new BadRequestException('That Java runtime is installed on a different node than the one chosen');
    const node = dto.nodeId ? await this.nodes.get(dto.nodeId) : wanted ? await this.nodes.get(wanted.nodeId) : await this.nodes.place({ memoryMb: dto.memoryMb, diskMb: dto.diskMb });
    if (dto.nodeId) await this.nodes.assertAccepts(node, { memoryMb: dto.memoryMb, diskMb: dto.diskMb });
    await this.nodes.assertProtocol(node);
    if (SOFTWARE_META[dto.software].isApp && (dto.programArgs ?? []).some(isPortOption)) await this.nodes.assertProtocol(node, PROTOCOL_APP_ARGS, 'port options in the program arguments');
    await this.checkNodeCapacity(node, dto.memoryMb, dto.diskMb);

    // Resolve against the real upstream first: fail before anything is written.
    let artifact: ResolvedArtifact | null = null;
    let required: number;
    if (isApp) {
      required = 8; // the administrator chooses the Java version; nothing is known about the program
    } else if (dto.manualJar) {
      required = dto.software === 'VELOCITY' ? 17 : await this.software.wrap(() => this.software.mojang.javaMajor(dto.mcVersion!).catch(() => 8));
    } else {
      artifact = await this.software.resolve(dto.software, dto.mcVersion!, dto.buildId);
      required = artifact.javaMajor;
    }
    let javaVersion = dto.javaVersion ?? (isApp ? 21 : imageMajorFor(required));
    let runtime: Awaited<ReturnType<ServersService['runtimeFor']>> | null = null;
    if (dto.javaRuntimeId) {
      await this.nodes.assertProtocol(node, PROTOCOL_JAVA, 'managed Java runtimes');
      runtime = await this.runtimeFor(dto.javaRuntimeId, node.id, required);
      javaVersion = runtime.major;
    } else if (!isApp) { // nothing is known about a Java app's needs: the administrator's choice stands
      const compat = javaCompatError(required, javaVersion);
      if (compat) throw new BadRequestException(compat);
    }
    // Install jobs that need a JVM (BuildTools, mod loader installers) run in the stock image of the nearest LTS line.
    const stockMajor = imageMajorFor(javaVersion);

    const id = randomUUID();
    const containerPort = isApp ? dto.port.containerPort ?? meta.containerPort : meta.containerPort;
    let bindIp: string | null;
    try { bindIp = resolveBindIp(dto.port.scope, node.defaultBindIp, dto.port.bindIp); } catch (e) { throw new BadRequestException((e as Error).message); }
    if (dto.port.bindIp && (dto.port.scope === 'INTERNAL' || dto.port.scope === 'HOST_LOCAL')) throw new BadRequestException('bindIp only applies to LAN/PUBLIC exposure');

    const server = await this.prisma.$transaction(async (tx) => {
      const hostPort = bindIp ? await this.allocatePort(tx, node, bindIp, dto.port.hostPort) : null;
      return tx.server.create({
        data: {
          id, nodeId: node.id, name: dto.name, description: dto.description, software: dto.software, mcVersion: isApp ? '' : dto.mcVersion!, buildId: artifact?.buildId ?? null,
          javaVersion, javaImage: javaImage(this.env.javaImageTemplate, stockMajor), javaRuntimeId: runtime?.id ?? null, programArgs: dto.programArgs ?? [], memoryMb: dto.memoryMb, cpuPercent: dto.cpuPercent, diskMb: dto.diskMb,
          swapMb: dto.swapMb ?? 0, jvmFlags: dto.jvmFlags ?? [], envVars: dto.envVars ?? {}, tags: tagged.tags, heapMode: dto.heapMode ?? 'AUTO', heapValue: dto.heapMode && dto.heapMode !== 'AUTO' ? dto.heapValue ?? null : null, flagPreset: dto.flagPreset ?? 'NONE', state: 'INSTALLING', eulaAcceptedAt: dto.eulaAccepted && !isApp ? new Date() : null, eulaAccepted: !isApp && dto.eulaAccepted === true,
          dataPath: `servers/${id}`,
          configuration: { create: { properties: dto.properties ?? {} } },
          container: { create: { name: `enderite-${id}`, image: runtime ? this.env.javaRuntimeBaseImage : javaImage(this.env.javaImageTemplate, stockMajor) } },
          ports: { create: { nodeId: node.id, protocol: 'TCP', containerPort, hostPort, bindIp, scope: dto.port.scope, isPrimary: true, label: isApp ? 'App' : 'Minecraft' } },
        },
        include: this.include,
      });
    });
    // An administrator limited to some servers keeps access to the ones they create.
    if ((await this.prisma.admin.count({ where: { id: adminId, allServers: false, isOwner: false } })) > 0) await this.prisma.adminServerAccess.create({ data: { adminId, serverId: id } });
    await this.audit.record({ adminId, action: 'server.create', targetType: 'server', targetId: id, ip, metadata: { name: dto.name, software: dto.software, version: dto.mcVersion ?? null, node: node.name } });

    const props: Record<string, string> = isApp ? {} : { ...(dto.properties ?? {}) };
    if (!meta.isProxy && !isApp) { props['server-port'] = String(containerPort); props['query.port'] = String(containerPort); }
    await this.beginInstall(server, artifact, { eula: !isApp && dto.eulaAccepted === true, properties: props, kind: dto.manualJar || isApp ? 'prepare' : 'download' });
    return this.get(id);
  }

  /** Allocates a host port under a per-node advisory lock, checking the DB *and* the host itself. */
  async allocatePort(tx: Prisma.TransactionClient, node: Node, bindIp: string, requested?: number, protocol: 'TCP' | 'UDP' = 'TCP', excludeAllocationId?: string): Promise<number> {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${node.id}))`;
    const used = await tx.portAllocation.findMany({ where: { nodeId: node.id, protocol, hostPort: { not: null }, ...(excludeAllocationId ? { id: { not: excludeAllocationId } } : {}) }, select: { hostPort: true, bindIp: true } });
    const taken = (p: number) => used.some((u) => u.hostPort === p && bindingsOverlap(u.bindIp, bindIp));
    const client = this.nodes.client(node);
    const probe = async (p: number): Promise<string | null> => {
      try {
        const r = await client.request<{ available: boolean; reason?: string }>('POST', '/v1/ports/check', { hostIp: bindIp, port: p, protocol: protocol.toLowerCase() });
        return r.available ? null : (r.reason ?? 'in use on the host');
      } catch (e) { throw new BadGatewayException(`Cannot check port availability on node ${node.name}: ${(e as Error).message}`); }
    };
    if (requested !== undefined) {
      if (taken(requested)) throw new ConflictException(`Port ${requested}/${protocol.toLowerCase()} is already allocated to another server on ${node.name}`);
      const why = await probe(requested);
      if (why) throw new ConflictException(`Port ${requested}/${protocol.toLowerCase()} is not available on ${node.name}: ${why}`);
      return requested;
    }
    for (let p = node.portRangeStart; p <= node.portRangeEnd; p++) {
      if (!taken(p) && !(await probe(p))) return p;
    }
    throw new ConflictException(`No free port in ${node.portRangeStart}-${node.portRangeEnd} on ${node.name}`);
  }

  // ───────────── install orchestration ─────────────
  private async beginInstall(server: ServerFull | Server, artifact: ResolvedArtifact | null, o: { eula: boolean; properties?: Record<string, string>; kind: 'download' | 'prepare' | 'update' | 'reinstall' }) {
    const node = await this.nodes.get(server.nodeId);
    if (artifact?.kind === 'installer') await this.nodes.assertProtocol(node, PROTOCOL_MODS_TRANSFER, 'installing Fabric, Forge or NeoForge');
    if (artifact?.algo === 'md5') await this.nodes.assertProtocol(node, PROTOCOL_MD5_CHECKSUM, 'installing Purpur (it publishes an MD5 checksum)');
    const jdk = artifact?.kind === 'buildtools' ? javaImage(this.env.javaImageTemplate, imageMajorFor(artifact.javaMajor), 'jdk') : undefined;
    const row = await this.prisma.installation.create({
      data: {
        serverId: server.id, software: server.software, mcVersion: artifact?.version ?? server.mcVersion, buildId: artifact?.buildId ?? null,
        kind: o.kind === 'reinstall' ? 'download' : o.kind, sourceUrl: artifact?.url ?? artifact?.buildToolsUrl ?? null, sha256: artifact?.algo === 'sha256' ? artifact.hash : null,
        launchFile: artifact?.fileName ?? null, status: 'PENDING', startedAt: new Date(),
      },
    });
    const body = {
      kind: artifact ? artifact.kind : 'prepare', image: server.javaRuntimeId && (!artifact || artifact.kind === 'download') ? this.env.javaRuntimeBaseImage : server.javaImage, fileName: artifact?.fileName ?? server.jarFileName,
      url: artifact?.url, algo: artifact?.algo ?? '', hash: artifact?.hash ?? '',
      buildToolsUrl: artifact?.buildToolsUrl, rev: artifact?.rev, jdkImage: jdk, installerArgs: artifact?.installerArgs,
      eula: o.eula, properties: o.properties ?? {},
    };
    await this.prisma.server.update({ where: { id: server.id }, data: { state: 'INSTALLING', lastError: null } });
    try {
      const { jobId } = await this.nodes.client(node).request<{ jobId: string }>('POST', `/v1/servers/${server.id}/install`, body);
      await this.prisma.installation.update({ where: { id: row.id }, data: { status: 'RUNNING', daemonJobId: jobId } });
    } catch (e) {
      await this.failInstall(row.id, server.id, (e as Error).message, false);
    }
  }

  /** Marks an install failed. A server that never had a working jar becomes ERROR; one that did goes back to OFFLINE. */
  async failInstall(installationId: string, serverId: string, message: string, hadJar?: boolean) {
    const had = hadJar ?? (await this.prisma.installation.count({ where: { serverId, status: 'SUCCEEDED', kind: { in: ['download', 'upload', 'update', 'select'] } } })) > 0;
    await this.prisma.$transaction([
      this.prisma.installation.update({ where: { id: installationId }, data: { status: 'FAILED', error: message, finishedAt: new Date() } }),
      this.prisma.server.update({ where: { id: serverId }, data: { state: had ? 'OFFLINE' : 'ERROR', lastError: `Install failed: ${message}` } }),
    ]);
    await this.audit.record({ action: 'server.install', targetType: 'server', targetId: serverId, success: false, metadata: { error: message } });
  }

  /** The server process's environment: Enderite's defaults, then the administrator's variables. */
  envOf(s: Pick<Server, 'envVars'>): Record<string, string> {
    // MALLOC_ARENA_MAX keeps glibc from reserving a malloc arena per thread, which inflates native memory use.
    return { MALLOC_ARENA_MAX: '2', ...((s.envVars ?? {}) as Record<string, string>) };
  }

  buildSpec(s: Server, node: Node, ports: { protocol: string; containerPort: number; hostPort: number | null; bindIp: string | null }[], networks: { networkId: string; aliases: string[] }[] = []) {
    const meta = SOFTWARE_META[s.software];
    const plan = planFor(s, node.daemonProtocol);
    return {
      image: s.javaRuntimeId ? this.env.javaRuntimeBaseImage : s.javaImage,
      javaRuntime: s.javaRuntimeId ?? undefined,
      cmd: ['java', ...jvmArgs(s, plan), ...launchArgs(s.jarFileName), ...s.programArgs, ...(meta.isProxy || meta.isApp ? [] : ['nogui'])],
      ...(meta.isApp && (node.daemonProtocol ?? 0) >= PROTOCOL_APP_ARGS ? { app: true } : {}),
      ...(s.readyPattern && !meta.isApp && (node.daemonProtocol ?? 0) >= PROTOCOL_READY ? { readyPattern: s.readyPattern } : {}),
      // MALLOC_ARENA_MAX keeps glibc from reserving a malloc arena per thread, which inflates native memory use.
      env: this.envOf(s), ...((node.daemonProtocol ?? 0) >= PROTOCOL_MEMORY ? { tmpMb: plan.tmpMb } : {}), ...((node.daemonProtocol ?? 0) >= PROTOCOL_FONTS ? { fonts: true } : {}), memoryMb: s.memoryMb, swapMb: s.swapMb, cpuPercent: s.cpuPercent, diskMb: s.diskMb, stopTimeoutSec: 30,
      ports: [...ports].sort((a, b) => a.containerPort - b.containerPort || a.protocol.localeCompare(b.protocol)).filter((p) => p.hostPort && p.bindIp).map((p) => ({ hostIp: p.bindIp, hostPort: p.hostPort, containerPort: p.containerPort, protocol: p.protocol.toLowerCase() })),
      networks: [...networks].sort((a, b) => a.networkId.localeCompare(b.networkId)).map((n) => ({ id: n.networkId, aliases: n.aliases })),
    };
  }

  /**
   * A `server-ip` in server.properties (imported servers often have 127.0.0.1) makes the server listen on one address only, so Docker's
   * published port and other containers (a Velocity proxy) are refused. Clear it before every start and record that we did.
   * Never blocks a start: a missing file (never started, proxies) or a node that cannot be read is simply skipped.
   */
  private async fixListenAddress(s: Server & { node: Node }, adminId: string | null, ip: string | null) {
    if (SOFTWARE_META[s.software].isProxy || SOFTWARE_META[s.software].isApp) return;
    try {
      const client = this.nodes.client(s.node);
      const f = await client.request<{ content: string; binary?: boolean }>('GET', `/v1/servers/${s.id}/files/content?path=server.properties`, undefined, { timeoutMs: 15_000 });
      if (f.binary) return;
      const r = fixServerIp(f.content);
      if (!r.fixes.length) return;
      await client.request('PUT', `/v1/servers/${s.id}/files/content?path=server.properties`, { content: r.content }, { timeoutMs: 15_000 });
      await this.audit.record({ adminId, action: 'server.properties.fixed', targetType: 'server', targetId: s.id, ip, metadata: { fixes: r.fixes.map((x) => ({ key: x.key, was: x.was, now: x.now })) } });
    } catch { /* optional repair */ }
  }

  async ensureContainer(serverId: string): Promise<string> {
    const full = await this.getFull(serverId);
    const s = { ...full, node: await this.nodes.withProtocol(full.node) };
    // The first start on a node may build the fonts image (package download), which takes a while.
    const r = await this.nodes.client(s.node).request<{ containerId: string; fonts?: boolean; warning?: string }>('PUT', `/v1/servers/${serverId}`, this.buildSpec(s, s.node, s.ports, s.networks), { timeoutMs: 330_000 });
    const asked = (s.node.daemonProtocol ?? 0) >= PROTOCOL_FONTS;
    await this.prisma.dockerContainer.update({ where: { serverId }, data: { dockerId: r.containerId, image: s.javaRuntimeId ? this.env.javaRuntimeBaseImage : s.javaImage, fontsOk: asked ? r.fonts === true : null, fontsNote: asked && !r.fonts ? (r.warning || null) : null } });
    return r.containerId;
  }

  async daemonStatus(s: Server & { node: Node }, stats = false): Promise<DaemonStatus> {
    return this.nodes.client(s.node).request<DaemonStatus>('GET', `/v1/servers/${s.id}${stats ? '?stats=1' : ''}`, undefined, { timeoutMs: 20_000 });
  }

  // ───────────── power ─────────────
  private async runBusy(id: string, label: string, adminId: string | null, ip: string | null, f: () => Promise<PowerState>) {
    this.busy.add(id);
    void (async () => {
      try {
        const state = await f();
        await this.prisma.server.update({ where: { id }, data: { state } });
        if (state === 'OFFLINE') this.events.emit({ type: 'SERVER_STOPPED', serverId: id });
      } catch (e) {
        const msg = e instanceof DaemonError ? e.message : (e as Error).message;
        this.log.warn(`${label} failed for ${id}: ${msg}`);
        await this.prisma.server.update({ where: { id }, data: { state: 'OFFLINE', desiredRunning: false, lastError: msg } }).catch((x) => this.log.error(x.message));
        await this.audit.record({ adminId, action: `server.${label}`, targetType: 'server', targetId: id, ip, success: false, metadata: { error: msg } });
      } finally {
        this.busy.delete(id);
      }
    })();
  }

  async power(id: string, action: 'start' | 'stop' | 'restart' | 'kill', adminId: string | null, ip: string | null, via?: { kind: 'schedule' | 'recovery'; label?: string }) {
    const s = await this.getFull(id);
    if ((action === 'start' || action === 'restart') && await this.prisma.backup.count({ where: { serverId: id, status: 'RESTORING' } })) throw new ConflictException('A backup is being restored; wait until it has finished');
    if (this.busy.has(id)) throw new ConflictException('Another power action is already in progress');
    if (s.state === 'INSTALLING') throw new ConflictException('The server is still installing');
    const stoppedLike = ['OFFLINE', 'CRASHED', 'ERROR'].includes(s.state);
    const runningLike = ['STARTING', 'RUNNING', 'STOPPING'].includes(s.state);
    await this.nodes.assertProtocol(s.node);
    const client = this.nodes.client(s.node);

    if (action === 'start' || action === 'restart') {
      if (action === 'start' && !stoppedLike) throw new ConflictException(`Cannot start a server that is ${s.state}`);
      this.peaks.delete(id);
      this.throttle.delete(id);
      this.high.delete(id);
      if (!(await this.serialize(s)).hasJar) throw new ConflictException('This server has no JAR yet: upload one or finish the installation first');
      if (s.javaRuntime && s.javaRuntime.status !== 'READY') throw new ConflictException(`The Java runtime "${s.javaRuntime.name}" is not ready (${s.javaRuntime.status.toLowerCase()}); pick another Java in Settings`);
      if (s.state === 'ERROR' && !s.lastError?.startsWith('Install failed')) { /* a start failure left ERROR; retrying is allowed */ }
    } else if (!runningLike) {
      throw new ConflictException(`Cannot ${action} a server that is ${s.state}`);
    }

    const first = action === 'start' ? 'STARTING' : action === 'restart' ? 'STOPPING' : 'STOPPING';
    await this.prisma.server.update({ where: { id }, data: { state: first, desiredRunning: action === 'start' || action === 'restart', lastError: null } });
    await this.audit.record({ adminId, action: `server.${action}`, targetType: 'server', targetId: id, ip, ...(via ? { metadata: { via: via.kind, ...(via.label ? { label: via.label } : {}) } } : {}) });

    await this.runBusy(id, action, adminId, ip, async () => {
      const call = (a: string, t = 130_000) => client.request('POST', `/v1/servers/${id}/power`, { action: a }, { timeoutMs: t });
      if (action === 'stop' || action === 'kill') { await call(action); return 'OFFLINE'; }
      if (action === 'restart' && s.state !== 'OFFLINE' && s.state !== 'CRASHED' && s.state !== 'ERROR') {
        await call('stop');
        await this.prisma.server.update({ where: { id }, data: { state: 'STARTING' } });
      }
      await this.fixListenAddress(s, adminId, ip);
      await this.ensureContainer(id);
      await call('start', 60_000);
      return 'STARTING';
    });
    return this.get(id);
  }

  // ───────────── settings ─────────────
  async update(id: string, dto: UpdateServerDto, adminId: string, ip: string | null) {
    const s = await this.getFull(id);
    const resourceChange = ['memoryMb', 'cpuPercent', 'diskMb', 'swapMb', 'javaVersion', 'javaRuntimeId', 'jvmFlags', 'programArgs', 'jarFileName', 'heapMode', 'heapValue', 'flagPreset', 'envVars', 'readyPattern'].some((k) => (dto as Record<string, unknown>)[k] !== undefined);
    if (resourceChange && !['OFFLINE', 'CRASHED', 'ERROR'].includes(s.state)) throw new ConflictException('Stop the server before changing resources, Java, the JAR or startup arguments (they apply on the next start)');
    if (dto.jvmFlags) { const e = validateJvmFlags(dto.jvmFlags); if (e) throw new BadRequestException(e); }
    if (dto.envVars) { const e = validateEnvVars(dto.envVars); if (e) throw new BadRequestException(e); }
    let tags: string[] | undefined;
    if (dto.tags) { const t = normalizeTags(dto.tags); if ('error' in t) throw new BadRequestException(t.error); tags = t.tags; }
    if (dto.programArgs) {
      const app = SOFTWARE_META[s.software].isApp;
      const e = validateProgramArgs(dto.programArgs, app); if (e) throw new BadRequestException(e);
      if (app && dto.programArgs.some(isPortOption)) await this.nodes.assertProtocol(s.node, PROTOCOL_APP_ARGS, 'port options in the program arguments');
    }
    const readyPattern = dto.readyPattern === undefined ? undefined : (dto.readyPattern ?? '').trim() || null;
    if (readyPattern) {
      if (SOFTWARE_META[s.software].isApp) throw new BadRequestException('A Java app is running as soon as its process is; it has no ready pattern');
      const e = readyPatternError(readyPattern); if (e) throw new BadRequestException(e);
      await this.nodes.assertProtocol(s.node, PROTOCOL_READY, 'a custom ready pattern');
    }
    if (dto.memoryMb !== undefined || dto.diskMb !== undefined) await this.checkNodeCapacity(s.node, dto.memoryMb ?? s.memoryMb, dto.diskMb ?? s.diskMb, id);
    const memoryTouched = dto.memoryMb !== undefined || dto.heapMode !== undefined || dto.heapValue !== undefined;
    const heapMode = dto.heapMode ?? s.heapMode;
    const heapValue = heapMode === 'AUTO' ? null : dto.heapValue !== undefined ? dto.heapValue : dto.heapMode !== undefined && dto.heapMode !== s.heapMode ? null : s.heapValue;
    if (memoryTouched) {
      if (heapMode !== 'AUTO' && heapValue == null) throw new BadRequestException(heapMode === 'PERCENT' ? 'Enter the heap as a percent of the memory limit' : heapMode === 'MANUAL' ? 'Enter the server memory in MiB' : 'Enter the heap size in MiB');
      const e = memoryError({ software: s.software, memoryMb: dto.memoryMb ?? s.memoryMb, heapMode, heapValue, flagPreset: dto.flagPreset ?? s.flagPreset, jvmFlags: [] });
      if (e) throw new BadRequestException(e);
    }
    const data: Prisma.ServerUpdateInput = { name: dto.name, description: dto.description, memoryMb: dto.memoryMb, cpuPercent: dto.cpuPercent, diskMb: dto.diskMb, swapMb: dto.swapMb, jvmFlags: dto.jvmFlags, programArgs: dto.programArgs, flagPreset: dto.flagPreset, envVars: dto.envVars, tags, readyPattern, icon: dto.icon, iconColor: dto.iconColor };
    if (dto.heapMode !== undefined || dto.heapValue !== undefined) { data.heapMode = heapMode; data.heapValue = heapValue; }
    const versionChanged = dto.mcVersion !== undefined && dto.mcVersion !== s.mcVersion;
    if (versionChanged) data.mcVersion = dto.mcVersion;
    if (dto.memoryMb !== undefined && dto.memoryMb < (SOFTWARE_META[s.software].isProxy || SOFTWARE_META[s.software].isApp ? 256 : 512)) throw new BadRequestException('Memory below the minimum for this software');
    if (dto.javaVersion !== undefined && dto.javaRuntimeId) throw new BadRequestException('Choose either a Java runtime or a Java version, not both');
    if (dto.javaVersion !== undefined || dto.javaRuntimeId !== undefined) {
      const required = s.software === 'VELOCITY' ? 17 : s.software === 'APP' ? 0 : await this.software.mojang.javaMajor(s.mcVersion).catch(() => 0); // 0 = unknown (e.g. your own build's version): no constraint
      if (dto.javaRuntimeId) {
        await this.nodes.assertProtocol(s.node, PROTOCOL_JAVA, 'managed Java runtimes');
        const rt = await this.runtimeFor(dto.javaRuntimeId, s.nodeId, required);
        data.javaRuntime = { connect: { id: rt.id } };
        data.javaVersion = rt.major;
        data.javaImage = javaImage(this.env.javaImageTemplate, imageMajorFor(rt.major));
      } else {
        // back to the stock image: the given LTS line, or the nearest one at or above the runtime's Java
        const v = dto.javaVersion ?? imageMajorFor(s.javaVersion);
        const err = javaCompatError(required, v);
        if (err) throw new BadRequestException(err);
        data.javaVersion = v;
        data.javaImage = javaImage(this.env.javaImageTemplate, v);
        if (s.javaRuntimeId) data.javaRuntime = { disconnect: true };
      }
    }
    let selectedJar: string | null = null;
    if (dto.jarFileName !== undefined && dto.jarFileName !== s.jarFileName) {
      await this.assertLaunchFile(s, dto.jarFileName);
      data.jarFileName = dto.jarFileName;
      selectedJar = dto.jarFileName;
    }
    const rec = dto as Record<string, unknown>;
    for (const k of ['crashPolicy', 'crashMaxRetries', 'crashBackoffBaseSec', 'crashBackoffMaxSec']) if (rec[k] !== undefined) (data as Record<string, unknown>)[k] = rec[k];
    await this.prisma.server.update({ where: { id }, data });
    // A file the administrator picked from the server's own folder counts as its software (copied-in servers have no download record).
    if (selectedJar || versionChanged) await this.prisma.installation.create({ data: { serverId: id, software: s.software, mcVersion: dto.mcVersion ?? s.mcVersion, kind: 'select', launchFile: selectedJar ?? s.jarFileName, status: 'SUCCEEDED', startedAt: new Date(), finishedAt: new Date(), progress: 100, verified: false } });
    await this.audit.record({ adminId, action: 'server.update', targetType: 'server', targetId: id, ip, metadata: { fields: Object.keys(dto) } });
    return this.get(id);
  }

  /** The file a server starts from must be a .jar in its folder or a Forge/NeoForge argument file the installer wrote. */
  private async assertLaunchFile(s: ServerFull, file: string) {
    if (!/^[A-Za-z0-9._-]{1,100}\.jar$/.test(file) && !isArgFile(file)) throw new BadRequestException('The file must be a .jar in the server folder (letters, digits, . _ -)');
    const dir = isArgFile(file) ? file.slice(0, file.lastIndexOf('/')) : '';
    const name = file.slice(file.lastIndexOf('/') + 1);
    const r = await this.nodes.client(s.node).request<{ entries: { name: string; type: string }[] }>('GET', `/v1/servers/${s.id}/files?path=${encodeURIComponent(dir)}`, undefined, { timeoutMs: 20_000 })
      .catch((e: unknown) => { if ((e as { statusCode?: number }).statusCode === 404) return { entries: [] }; throw new BadGatewayException(e instanceof DaemonError ? e.message : 'Could not read the server folder'); });
    if (!r.entries.some((e) => e.name === name && e.type === 'file')) throw new BadRequestException(`${file} is not in the server's folder; upload it in Files first`);
  }

  async remove(id: string, deleteData: boolean, adminId: string, ip: string | null) {
    const s = await this.getFull(id);
    if (!['OFFLINE', 'CRASHED', 'ERROR'].includes(s.state)) throw new ConflictException('Stop the server before deleting it');
    if (this.busy.has(id)) throw new ConflictException('A power action is in progress');
    try {
      await this.nodes.client(s.node).request('DELETE', `/v1/servers/${id}?purge=${deleteData ? 1 : 0}`, undefined, { timeoutMs: 60_000 });
    } catch (e) {
      throw new BadGatewayException(`The node could not remove the server: ${(e as Error).message}`);
    }
    await this.prisma.server.delete({ where: { id } });
    this.live.delete(id); this.peaks.delete(id); this.throttle.delete(id); this.high.delete(id);
    await this.audit.record({ adminId, action: 'server.delete', targetType: 'server', targetId: id, ip, metadata: { name: s.name, dataDeleted: deleteData } });
  }

  // ───────────── install / update / upload ─────────────
  async install(id: string, dto: InstallDto, adminId: string, ip: string | null) {
    const s = await this.getFull(id);
    if (s.software === 'APP') throw new BadRequestException('A Java app has no downloadable software: upload a new JAR in its Files tab instead');
    if (!['OFFLINE', 'CRASHED', 'ERROR'].includes(s.state)) throw new ConflictException('Stop the server before installing software');
    await this.nodes.assertProtocol(s.node);
    const version = dto.action === 'update' ? dto.mcVersion ?? s.mcVersion : s.mcVersion;
    if (dto.action === 'update') {
      if (!dto.mcVersion && !dto.buildId) throw new BadRequestException('Provide the target mcVersion and/or buildId');
      if (!dto.acknowledgeNoBackup) {
        const recent = await this.prisma.backup.findFirst({ where: { serverId: id, status: 'SUCCEEDED', createdAt: { gt: new Date(Date.now() - 24 * 3_600_000) } } });
        if (!recent) throw new BadRequestException('Take a backup first (none in the last 24 hours): create one, or send backupFirst=true to have it taken now, or acknowledgeNoBackup=true to proceed without.');
      }
    }
    const artifact = await this.software.resolve(s.software, version, dto.action === 'update' ? dto.buildId : s.buildId ?? undefined);
    const compat = s.javaRuntime ? runtimeCompatError(artifact.javaMajor, s.javaRuntime.major) : javaCompatError(artifact.javaMajor, s.javaVersion);
    let javaNote: string | undefined;
    if (compat && s.javaRuntime) {
      // The chosen runtime is too old for the target version: fall back to the stock image that fits.
      if (dto.action !== 'update') throw new BadRequestException(compat);
      const nv = imageMajorFor(artifact.javaMajor);
      await this.prisma.server.update({ where: { id }, data: { javaVersion: nv, javaImage: javaImage(this.env.javaImageTemplate, nv), javaRuntime: { disconnect: true } } });
      javaNote = `The Java runtime "${s.javaRuntime.name}" cannot run ${version}; the server now uses Java ${nv}. Pick another runtime in Settings if you prefer.`;
    } else if (compat) {
      // Updating across a Java boundary: move the server to the required image rather than refusing.
      if (dto.action !== 'update') throw new BadRequestException(compat);
      const nv = imageMajorFor(artifact.javaMajor);
      await this.prisma.server.update({ where: { id }, data: { javaVersion: nv, javaImage: javaImage(this.env.javaImageTemplate, nv) } });
      javaNote = `Java was changed from ${s.javaVersion} to ${nv} because ${version} requires it`;
    }
    const fresh = await this.getFull(id);
    await this.audit.record({ adminId, action: `server.${dto.action}`, targetType: 'server', targetId: id, ip, metadata: { from: s.mcVersion, to: artifact.version, build: artifact.buildId, javaNote } });
    await this.beginInstall(fresh, artifact, { eula: !!s.eulaAcceptedAt, kind: dto.action });
    return { ...(await this.get(id)), javaNote };
  }

  /** Streams an administrator-supplied JAR through the API to the node. Never marked "verified": the origin is the admin. */
  async upload(id: string, req: Request, fileName: string, adminId: string, ip: string | null) {
    if (!/^[A-Za-z0-9._-]{1,100}\.jar$/.test(fileName)) throw new BadRequestException('name must be a .jar file name (letters, digits, . _ -)');
    const s = await this.getFull(id);
    if (!['OFFLINE', 'CRASHED', 'ERROR'].includes(s.state)) throw new ConflictException('Stop the server before uploading a JAR');
    const declared = Number(req.headers['content-length']);
    if (!Number.isFinite(declared) || declared <= 0) throw new BadRequestException('The upload has no size (the Content-Length header is missing)');
    if (declared > MAX_UPLOAD_BYTES) throw new BadRequestException(`JAR too large (max ${MAX_UPLOAD_BYTES >> 20} MiB)`);

    const tmp = join(tmpdir(), `enderite-upload-${randomUUID()}.jar`);
    const hash = createHash('sha256');
    let size = 0;
    try {
      await new Promise<void>((resolve, reject) => {
        const out = createWriteStream(tmp, { mode: 0o600 });
        req.on('data', (c: Buffer) => {
          size += c.length; hash.update(c);
          if (size > MAX_UPLOAD_BYTES) { req.destroy(new Error('too large')); out.destroy(); reject(new BadRequestException('JAR too large')); }
        });
        req.on('error', reject); out.on('error', reject); out.on('finish', resolve);
        req.pipe(out);
      });
      const sha256 = hash.digest('hex');
      const res = await this.nodes.client(s.node).request<{ sha256: string; size: number }>('PUT', `/v1/servers/${id}/jar?name=${encodeURIComponent(fileName)}`, undefined,
        { timeoutMs: 30 * 60_000, stream: { path: tmp, size, sha256 } }).catch((e) => { throw new BadRequestException(`The node rejected the upload: ${(e as Error).message}`); });
      await this.prisma.$transaction([
        this.prisma.installation.create({ data: { serverId: id, software: s.software, mcVersion: s.mcVersion, kind: 'upload', status: 'SUCCEEDED', sha256: res.sha256, verified: false, progress: 100, finishedAt: new Date(), startedAt: new Date(), log: `Uploaded ${fileName} (${res.size} bytes, sha256 ${res.sha256}). Not verified against any publisher.` } }),
        this.prisma.server.update({ where: { id }, data: { jarFileName: fileName, buildId: null, state: s.state === 'ERROR' ? 'OFFLINE' : s.state, lastError: null } }),
      ]);
      await this.audit.record({ adminId, action: 'server.upload_jar', targetType: 'server', targetId: id, ip, metadata: { fileName, size, sha256: res.sha256 } });
      return this.get(id);
    } finally {
      await fsp.rm(tmp, { force: true });
    }
  }
  // ───────────── console ─────────────
  /** The newest console lines, also of a stopped server. */
  async logTail(id: string, tail: number): Promise<{ lines: string[] }> {
    const s = await this.getFull(id);
    await this.nodes.assertProtocol(s.node);
    const r = await this.nodes.client(s.node).request<{ lines: string[] | null }>('GET', `/v1/servers/${id}/logs?tail=${tail}`, undefined, { timeoutMs: 20_000 }).catch((e) => { throw new BadGatewayException((e as Error).message); });
    return { lines: r.lines ?? [] };
  }

  /** Sends one console line to a running server. Output comes back through the console stream, or with waitMs also in the answer. */
  async sendCommand(id: string, command: string, adminId: string | null, ip: string | null, waitMs?: number): Promise<{ ok: true; lines?: string[]; truncated?: boolean }> {
    const line = command.trim();
    if (!line || line.length > 1000 || /[\r\n\0]/.test(command)) throw new BadRequestException('A command must be a single non-empty line of at most 1000 characters');
    const s = await this.getFull(id);
    if (s.state !== 'RUNNING' && s.state !== 'STARTING') throw new ConflictException(`The server is ${s.state.toLowerCase()}; commands can only be sent while it is running`);
    await (waitMs ? this.nodes.assertProtocol(s.node, PROTOCOL_REMOTE_FILES, 'waiting for the output of a command') : this.nodes.assertProtocol(s.node));
    // Typing "stop" is a requested stop, not a crash (the process also exits 0, which reconcile treats as such too).
    if (/^(stop|end)$/i.test(line)) await this.prisma.server.update({ where: { id }, data: { desiredRunning: false } });
    let out: { lines?: string[]; truncated?: boolean } = {};
    try { const r = await this.nodes.client(s.node).request<{ lines?: string[]; truncated?: boolean }>('POST', `/v1/servers/${id}/command`, { command: line, ...(waitMs ? { waitMs } : {}) }, { timeoutMs: 20_000 + (waitMs ?? 0) }); if (waitMs) out = { lines: r.lines ?? [], truncated: r.truncated === true }; }
    catch (e) { throw e instanceof DaemonError && e.statusCode === 409 ? new ConflictException(e.message.replace(/^Daemon returned \d+: /, '')) : new BadGatewayException((e as Error).message); }
    await this.audit.record({ adminId, action: 'server.command', targetType: 'server', targetId: id, ip, metadata: { command: line.slice(0, 200) } });
    return { ok: true, ...out };
  }

}
