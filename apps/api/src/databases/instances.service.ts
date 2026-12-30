import { BadRequestException, ConflictException, Inject, Injectable, Logger, NotFoundException, OnApplicationBootstrap } from '@nestjs/common';
import { randomBytes, randomInt } from 'node:crypto';
import { open as openRedis } from './redis/engine';
import type { DbHosting, DbInstanceDto, DbKind, DbRunState } from '@enderite/shared';
import type { DbInstance, DockerNetwork, Node } from '@prisma/client';
import { ENV, Env } from '../config/env';
import { CryptoService } from '../common/crypto.service';
import { PrismaService } from '../prisma/prisma.service';
import { NodesService } from '../nodes/nodes.service';
import { AuditService } from '../audit/audit.service';
import { PROTOCOL_DB_MAX_CONNECTIONS, PROTOCOL_SERVICES } from '../nodes/daemon.client';
import { mapDaemonError } from '../servers/files.service';
import { connect, cleanError, scalar, type Target } from './sql/mysql';
import type { CreateInstanceDto, UpdateInstanceDto } from './databases.dto';

interface DaemonJob { status: 'running' | 'succeeded' | 'failed'; progress: number; error?: string }
interface DaemonSvc { exists: boolean; status: string; running: boolean; exitCode: number; oomKilled: boolean; image?: string }
export type Instance = DbInstance & { node: Node | null; network: DockerNetwork | null };

const JOB_TIMEOUT_MS = 20 * 60_000;
const PROBE_TTL_MS = 4000;
export const SHARED_NETWORK = 'databases';
/** What a new managed MariaDB gets: MariaDB's own 151 is easily used up by a few plugins that each keep a pool open. */
export const DEFAULT_MAX_CONNECTIONS = 500;
const KIND_PREFIX: Record<DbKind, string> = { MARIADB: 'mariadb', REDIS: 'redis' };

export const randomPassword = (len = 24): string => {
  const abc = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';
  let s = '';
  for (let i = 0; i < len; i++) s += abc[randomInt(abc.length)];
  return s;
};

@Injectable()
export class InstancesService implements OnApplicationBootstrap {
  private readonly log = new Logger('Databases');
  private readonly watching = new Set<string>();
  private readonly probes = new Map<string, { at: number; state: DbRunState; version: string | null; error: string | null }>();
  /** Test hook: poll interval of the job watcher. */
  pollMs = 1000;

  constructor(
    private readonly prisma: PrismaService, private readonly nodes: NodesService, private readonly crypto: CryptoService,
    private readonly audit: AuditService, @Inject(ENV) private readonly env: Env,
  ) {}

  async onApplicationBootstrap() {
    // Instances that were being created when the API stopped: pick the daemon job up again (or fail them honestly).
    const rows = await this.prisma.dbInstance.findMany({ where: { status: 'CREATING' }, select: { id: true } }).catch(() => []);
    for (const r of rows) void this.watch(r.id);
  }

  // ───────── reading ─────────
  private readonly include = { node: true, network: true } as const;

  async row(id: string, kind?: DbKind): Promise<Instance> {
    const r = await this.prisma.dbInstance.findUnique({ where: { id }, include: this.include });
    if (!r || (kind && r.kind !== kind)) throw new NotFoundException('Database instance not found');
    return r;
  }

  /** Where the panel connects to administer an instance. */
  target(r: Instance): Target & { db?: number } {
    const password = this.crypto.decrypt(r.adminPasswordEnc);
    if (r.hosting === 'MANAGED') return { host: '127.0.0.1', port: r.port!, user: r.adminUser, password };
    return { host: r.host!, port: r.port!, user: r.adminUser, password };
  }

  /** Name other servers use to reach it, and the port there. */
  address(r: Instance): { host: string; port: number } | null {
    if (r.hosting === 'MANAGED') return r.alias ? { host: r.alias, port: r.kind === 'MARIADB' ? 3306 : 6379 } : null;
    return r.host && r.port ? { host: r.host, port: r.port } : null;
  }

  async probe(r: Instance, fresh = false): Promise<{ state: DbRunState; version: string | null; error: string | null }> {
    const hit = this.probes.get(r.id);
    if (hit && !fresh && Date.now() - hit.at < PROBE_TTL_MS) return hit;
    const res = await this.probeUncached(r);
    this.probes.set(r.id, { at: Date.now(), ...res });
    return res;
  }

  private async probeUncached(r: Instance): Promise<{ state: DbRunState; version: string | null; error: string | null }> {
    if (r.status === 'CREATING') return { state: 'CREATING', version: null, error: null };
    if (r.status === 'FAILED') return { state: 'ERROR', version: null, error: r.lastError };
    const managed = r.hosting === 'MANAGED';
    if (managed) {
      try {
        const st = await this.nodes.client(r.node!).request<DaemonSvc>('GET', `/v1/services/${r.id}`, undefined, { timeoutMs: 5000 });
        if (!st.exists) return { state: 'ERROR', version: null, error: 'The container no longer exists on the node' };
        if (!st.running) return { state: 'STOPPED', version: null, error: st.oomKilled ? 'It ran out of memory and stopped; raise the memory limit' : st.exitCode ? `It stopped (exit code ${st.exitCode}); see the logs` : null };
      } catch (e) { return { state: 'ERROR', version: null, error: `The node did not answer: ${(e as Error).message}` }; }
    }
    try {
      const v = await this.version(r);
      return { state: 'RUNNING', version: v, error: null };
    } catch (e) { return { state: managed ? 'STARTING' : 'UNREACHABLE', version: null, error: managed ? null : cleanError(e) }; }
  }

  private async version(r: Instance): Promise<string> {
    const t = this.target(r);
    if (r.kind === 'MARIADB') {
      const c = await connect(t, 2000);
      try { return String(await scalar(c, 'SELECT VERSION()')); } finally { await c.end().catch(() => undefined); }
    }
    const redis = await openRedis(t, 0, { connectTimeout: 2000, commandTimeout: 3000 });
    try {
      const info = await redis.info('server');
      return /redis_version:(\S+)/.exec(info)?.[1] ?? /valkey_version:(\S+)/.exec(info)?.[1] ?? 'unknown';
    } finally { redis.disconnect(); }
  }

  async dto(r: Instance, fresh = false): Promise<DbInstanceDto> {
    const p = await this.probe(r, fresh);
    const a = this.address(r);
    return {
      id: r.id, kind: r.kind, hosting: r.hosting as DbHosting, name: r.name, state: p.state, lastError: p.error ?? r.lastError,
      node: r.node ? { id: r.node.id, name: r.node.name } : null, network: r.network ? { id: r.network.id, name: r.network.name } : null,
      image: r.image, version: p.version, memoryMb: r.memoryMb, cpuPercent: r.cpuPercent, maxConnections: r.maxConnections, host: a?.host ?? null, port: a?.port ?? null, alias: r.alias,
      adminUser: r.adminUser, maxMemoryPolicy: r.maxMemoryPolicy, appendOnly: r.appendOnly, createdAt: r.createdAt.toISOString(),
    };
  }

  /** `visible`: the instances the caller may use (null: all). */
  async list(kind: DbKind, visible: string[] | null = null): Promise<DbInstanceDto[]> {
    const rows = await this.prisma.dbInstance.findMany({ where: { kind, ...(visible ? { id: { in: visible } } : {}) }, orderBy: { createdAt: 'asc' }, include: this.include });
    return Promise.all(rows.map((r) => this.dto(r)));
  }

  defaults(kind: DbKind) {
    return { image: kind === 'MARIADB' ? this.env.databases.mariadbImage : this.env.databases.redisImage, memoryMb: kind === 'MARIADB' ? 1024 : 256, maxConnections: kind === 'MARIADB' ? DEFAULT_MAX_CONNECTIONS : null };
  }

  /** What a plugin needs to reach it: the name on the shared network, the loopback port for tools on the host, and who is already on that network. */
  async connection(id: string, kind: DbKind, visible: string[] | null) {
    const r = await this.row(id, kind);
    const a = this.address(r);
    return {
      hosting: r.hosting as DbHosting,
      internal: r.hosting === 'MANAGED' && a ? { host: a.host, port: a.port, network: r.network?.name ?? null, networkId: r.networkId } : null,
      local: r.hosting === 'MANAGED' && r.port ? { host: '127.0.0.1', port: r.port } : null,
      external: r.hosting === 'EXTERNAL' && a ? a : null,
      servers: (await this.connectedServers(r)).filter((s) => !visible || visible.includes(s.id)),
      nodeId: r.nodeId,
    };
  }

  async adminCredentials(id: string, kind: DbKind, adminId: string, ip: string | null) {
    const r = await this.row(id, kind);
    await this.audit.record({ adminId, action: `${KIND_PREFIX[kind]}.admin.reveal`, targetType: 'database', targetId: id, ip, metadata: { name: r.name } });
    return this.revealAdmin(r);
  }

  async get(id: string, kind: DbKind): Promise<DbInstanceDto> { return this.dto(await this.row(id, kind), true); }

  /** The instance, only if it is reachable now (editor and admin calls need a live server). */
  async live(id: string, kind: DbKind): Promise<{ row: Instance; target: Target }> {
    const row = await this.row(id, kind);
    const p = await this.probe(row, true);
    if (p.state !== 'RUNNING') throw new ConflictException(this.notRunning(row, p));
    return { row, target: this.target(row) };
  }

  private notRunning(r: Instance, p: { state: DbRunState; error: string | null }): string {
    switch (p.state) {
      case 'CREATING': return `${r.name} is still being created`;
      case 'STOPPED': return `${r.name} is stopped: start it first`;
      case 'STARTING': return `${r.name} is still starting; try again in a moment`;
      case 'UNREACHABLE': return `${r.name} cannot be reached${p.error ? `: ${p.error}` : ''}`;
      default: return `${r.name} is not available${p.error ? `: ${p.error}` : ''}`;
    }
  }

  // ───────── creating ─────────
  async create(kind: DbKind, dto: CreateInstanceDto, adminId: string, ip: string | null): Promise<DbInstanceDto> {
    if (await this.prisma.dbInstance.findUnique({ where: { kind_name: { kind, name: dto.name } } })) throw new ConflictException(`A ${kind === 'MARIADB' ? 'MariaDB' : 'Redis'} instance named "${dto.name}" already exists`);
    return dto.hosting === 'EXTERNAL' ? this.createExternal(kind, dto, adminId, ip) : this.createManaged(kind, dto, adminId, ip);
  }

  private async createExternal(kind: DbKind, dto: CreateInstanceDto, adminId: string, ip: string | null): Promise<DbInstanceDto> {
    if (!dto.host || !dto.port) throw new BadRequestException('Enter the host and port of the server');
    const user = dto.adminUser ?? (kind === 'MARIADB' ? 'root' : 'default');
    const password = dto.adminPassword ?? '';
    if (kind === 'MARIADB' && !password) throw new BadRequestException('Enter the password of the administrator user');
    const draft = { kind, hosting: 'EXTERNAL', host: dto.host, port: dto.port, adminUser: user, adminPasswordEnc: this.crypto.encrypt(password) } as Instance;
    try { await this.version(draft); } catch (e) { throw new BadRequestException(`Could not connect: ${cleanError(e)}`); }
    const row = await this.prisma.dbInstance.create({ data: { kind, hosting: 'EXTERNAL', name: dto.name, host: dto.host, port: dto.port, adminUser: user, adminPasswordEnc: draft.adminPasswordEnc, status: 'READY', desiredRunning: true } });
    await this.audit.record({ adminId, action: `${KIND_PREFIX[kind]}.connect`, targetType: 'database', targetId: row.id, ip, metadata: { name: dto.name, host: dto.host, port: dto.port } });
    return this.dto(await this.row(row.id), true);
  }

  private async createManaged(kind: DbKind, dto: CreateInstanceDto, adminId: string, ip: string | null): Promise<DbInstanceDto> {
    if (!dto.nodeId) throw new BadRequestException('Choose the node that runs it');
    const node = await this.nodes.get(dto.nodeId).catch(() => { throw new NotFoundException('Node not found'); });
    if (!node.isLocal) throw new BadRequestException('Managed databases can only run on the node the panel itself runs on (the panel talks to them over 127.0.0.1). Use "Connect existing" for a database on another machine.');
    await this.nodes.assertProtocol(node, PROTOCOL_SERVICES, 'database containers');
    const image = dto.image ?? (kind === 'MARIADB' ? this.env.databases.mariadbImage : this.env.databases.redisImage);
    const network = await this.sharedNetwork(node, adminId, ip);
    const port = await this.allocatePort(node);
    const password = randomPassword();
    const memoryMb = dto.memoryMb ?? (kind === 'MARIADB' ? 1024 : 256);
    if (dto.maxConnections !== undefined && kind !== 'MARIADB') throw new BadRequestException('The connection limit only applies to MariaDB');
    let maxConnections: number | null = null;
    if (kind === 'MARIADB') {
      if (dto.maxConnections !== undefined) { await this.nodes.assertProtocol(node, PROTOCOL_DB_MAX_CONNECTIONS, 'the connection limit'); maxConnections = dto.maxConnections; }
      else if (await this.supportsMaxConnections(node)) maxConnections = DEFAULT_MAX_CONNECTIONS; // an older daemon keeps MariaDB's own default
    }
    const alias = `${KIND_PREFIX[kind]}-${dto.name}`;
    const row = await this.prisma.dbInstance.create({
      data: {
        kind, hosting: 'MANAGED', name: dto.name, nodeId: node.id, networkId: network.id, image, port, alias, adminUser: kind === 'MARIADB' ? 'root' : 'default', adminPasswordEnc: this.crypto.encrypt(password),
        memoryMb, maxConnections, cpuPercent: dto.cpuPercent ?? 100, maxMemoryPolicy: kind === 'REDIS' ? dto.maxMemoryPolicy ?? 'noeviction' : null, appendOnly: dto.appendOnly ?? true, desiredRunning: true, status: 'CREATING',
      },
    });
    try { await this.begin(await this.row(row.id)); }
    catch (e) { await this.prisma.dbInstance.delete({ where: { id: row.id } }).catch(() => undefined); throw e; }
    await this.audit.record({ adminId, action: `${KIND_PREFIX[kind]}.create`, targetType: 'database', targetId: row.id, ip, metadata: { name: dto.name, node: node.name, image } });
    return this.dto(await this.row(row.id), true);
  }

  private async sharedNetwork(node: Node, adminId: string, ip: string | null): Promise<DockerNetwork> {
    const existing = await this.prisma.dockerNetwork.findUnique({ where: { nodeId_name: { nodeId: node.id, name: SHARED_NETWORK } } });
    if (existing) return existing;
    const { randomUUID } = await import('node:crypto');
    const id = randomUUID();
    const r = await this.nodes.client(node).request<{ networkId: string }>('PUT', `/v1/networks/${id}`, { internal: false, subnet: '' }, { timeoutMs: 30_000 }).catch((e) => { throw mapDaemonError(e); });
    try {
      const created = await this.prisma.dockerNetwork.create({ data: { id, nodeId: node.id, name: SHARED_NETWORK, dockerId: r.networkId, kind: 'SHARED', internal: false, description: 'Shared by Enderite databases and the servers that use them' } });
      await this.audit.record({ adminId, action: 'network.create', targetType: 'network', targetId: id, ip, metadata: { name: SHARED_NETWORK, node: node.name, kind: 'SHARED' } });
      return created;
    } catch (e) {
      await this.nodes.client(node).request('DELETE', `/v1/networks/${id}`).catch(() => undefined);
      const again = await this.prisma.dockerNetwork.findUnique({ where: { nodeId_name: { nodeId: node.id, name: SHARED_NETWORK } } });
      if (again) return again; // someone created it at the same moment
      throw e;
    }
  }

  private async allocatePort(node: Node): Promise<number> {
    const { portStart, portEnd } = this.env.databases;
    const used = new Set((await this.prisma.dbInstance.findMany({ where: { nodeId: node.id, port: { not: null } }, select: { port: true } })).map((x) => x.port));
    for (let i = 0; i < 40; i++) {
      const p = portStart + randomInt(portEnd - portStart + 1);
      if (used.has(p)) continue;
      const r = await this.nodes.client(node).request<{ available: boolean }>('POST', '/v1/ports/check', { hostIp: '127.0.0.1', port: p, protocol: 'tcp' }).catch((e) => { throw mapDaemonError(e); });
      if (r.available) return p;
    }
    throw new ConflictException(`No free port between ${portStart} and ${portEnd} on ${node.name}`);
  }

  /** True when the node's daemon can take the connection limit (protocol 24). A node that cannot answer is an error, not "no". */
  private async supportsMaxConnections(node: Node): Promise<boolean> {
    try { await this.nodes.assertProtocol(node, PROTOCOL_DB_MAX_CONNECTIONS, 'the connection limit'); return true; }
    catch (e) { if (e instanceof ConflictException) return false; throw e; }
  }

  private spec(r: Instance) {
    return {
      kind: r.kind === 'MARIADB' ? 'mariadb' : 'redis', image: r.image, password: this.crypto.decrypt(r.adminPasswordEnc), memoryMb: r.memoryMb ?? 0, cpuPercent: r.cpuPercent ?? 0,
      ...(r.kind === 'MARIADB' && r.maxConnections ? { maxConnections: r.maxConnections } : {}), hostPort: r.port, networks: r.network ? [{ id: r.network.id, aliases: r.alias ? [r.alias] : [] }] : [], maxMemoryPolicy: r.maxMemoryPolicy ?? '', appendOnly: r.appendOnly,
    };
  }

  /** Creates (or recreates after a settings change) the container on the node. It is left stopped; `start` runs it. */
  private async begin(r: Instance) {
    const { jobId } = await this.nodes.client(r.node!).request<{ jobId: string }>('PUT', `/v1/services/${r.id}`, this.spec(r), { timeoutMs: 30_000 }).catch((e) => { throw mapDaemonError(e); });
    await this.prisma.dbInstance.update({ where: { id: r.id }, data: { daemonJobId: jobId, status: 'CREATING', lastError: null } });
    this.probes.delete(r.id);
    void this.watch(r.id);
  }

  private async fail(id: string, message: string) {
    await this.prisma.dbInstance.update({ where: { id }, data: { status: 'FAILED', lastError: message } }).catch(() => undefined);
    this.probes.delete(id);
    await this.audit.record({ action: 'database.create', targetType: 'database', targetId: id, success: false, metadata: { error: message } });
  }

  private async watch(id: string) {
    if (this.watching.has(id)) return;
    this.watching.add(id);
    try {
      const end = Date.now() + JOB_TIMEOUT_MS;
      for (;;) {
        const r = await this.prisma.dbInstance.findUnique({ where: { id }, include: this.include });
        if (!r || r.status !== 'CREATING' || !r.daemonJobId || !r.node) return;
        let j: DaemonJob | null = null;
        try { j = await this.nodes.client(r.node).request<DaemonJob>('GET', `/v1/jobs/${r.daemonJobId}`, undefined, { timeoutMs: 20_000 }); }
        catch (e) {
          if ((e as { statusCode?: number }).statusCode === 404) { await this.fail(id, 'The node lost track of this operation (it was probably restarted). Delete the instance and create it again.'); return; }
        }
        if (j?.status === 'failed') { await this.fail(id, j.error ?? 'The node reported a failure'); return; }
        if (j?.status === 'succeeded') {
          try {
            if (r.desiredRunning) await this.nodes.client(r.node).request('POST', `/v1/services/${id}/power`, { action: 'start' }, { timeoutMs: 60_000 });
            await this.prisma.dbInstance.update({ where: { id }, data: { status: 'READY', lastError: null } });
            this.probes.delete(id);
          } catch (e) { await this.fail(id, `Created, but could not start: ${(e as Error).message}`); }
          return;
        }
        if (Date.now() > end) { await this.fail(id, 'This is taking too long; giving up'); return; }
        await new Promise((res) => setTimeout(res, this.pollMs));
      }
    } catch (e) { this.log.warn(`watching database ${id}: ${(e as Error).message}`); }
    finally { this.watching.delete(id); }
  }

  /** Waits until a created instance has settled (test and API helper). */
  async settled(id: string, timeoutMs = 120_000): Promise<Instance> {
    const end = Date.now() + timeoutMs;
    for (;;) {
      const r = await this.row(id);
      if (r.status !== 'CREATING') return r;
      if (Date.now() > end) throw new ConflictException('Still being created');
      await new Promise((res) => setTimeout(res, 300));
    }
  }

  // ───────── changing ─────────
  async update(id: string, kind: DbKind, dto: UpdateInstanceDto, adminId: string, ip: string | null): Promise<DbInstanceDto> {
    const r = await this.row(id, kind);
    const data: Record<string, unknown> = {};
    if (dto.name !== undefined && dto.name !== r.name) {
      if (await this.prisma.dbInstance.findUnique({ where: { kind_name: { kind, name: dto.name } } })) throw new ConflictException(`A ${kind === 'MARIADB' ? 'MariaDB' : 'Redis'} instance named "${dto.name}" already exists`);
      data.name = dto.name; // the container alias stays: servers already point at it
    }
    if (r.hosting === 'EXTERNAL') {
      if (dto.memoryMb !== undefined || dto.cpuPercent !== undefined || dto.maxConnections !== undefined || dto.maxMemoryPolicy !== undefined || dto.appendOnly !== undefined) throw new BadRequestException('Resource settings only apply to managed instances');
      const next = { ...r, host: dto.host ?? r.host, port: dto.port ?? r.port, adminUser: dto.adminUser ?? r.adminUser, adminPasswordEnc: dto.adminPassword !== undefined ? this.crypto.encrypt(dto.adminPassword) : r.adminPasswordEnc } as Instance;
      if (dto.host !== undefined || dto.port !== undefined || dto.adminUser !== undefined || dto.adminPassword !== undefined) {
        try { await this.version(next); } catch (e) { throw new BadRequestException(`Could not connect with the new settings: ${cleanError(e)}`); }
        Object.assign(data, { host: next.host, port: next.port, adminUser: next.adminUser, adminPasswordEnc: next.adminPasswordEnc });
      }
    } else {
      if (dto.host !== undefined || dto.port !== undefined || dto.adminUser !== undefined || dto.adminPassword !== undefined) throw new BadRequestException('A managed instance\'s address and administrator password are managed by Enderite');
      if (dto.maxConnections !== undefined && kind !== 'MARIADB') throw new BadRequestException('The connection limit only applies to MariaDB');
      const resource = { memoryMb: dto.memoryMb, cpuPercent: dto.cpuPercent, maxConnections: dto.maxConnections, maxMemoryPolicy: kind === 'REDIS' ? dto.maxMemoryPolicy : undefined, appendOnly: kind === 'REDIS' ? dto.appendOnly : undefined };
      const changed = Object.entries(resource).filter(([k, v]) => v !== undefined && v !== (r as unknown as Record<string, unknown>)[k]);
      if (changed.length) {
        if (r.status === 'CREATING') throw new ConflictException('Wait until it has been created');
        if (changed.some(([k]) => k === 'maxConnections')) await this.nodes.assertProtocol(r.node!, PROTOCOL_DB_MAX_CONNECTIONS, 'the connection limit');
        const p = await this.probe(r, true);
        if (p.state === 'RUNNING' || p.state === 'STARTING') throw new ConflictException('Stop it first: the container is rebuilt with the new limits');
        for (const [k, v] of changed) data[k] = v;
        const next = { ...r, ...Object.fromEntries(changed) } as Instance;
        await this.prisma.dbInstance.update({ where: { id }, data });
        await this.begin(next); // recreates the container; its data directory is kept
        await this.audit.record({ adminId, action: `${KIND_PREFIX[kind]}.update`, targetType: 'database', targetId: id, ip, metadata: { changed: Object.keys(data) } });
        return this.dto(await this.row(id), true);
      }
    }
    if (Object.keys(data).length) await this.prisma.dbInstance.update({ where: { id }, data });
    this.probes.delete(id);
    await this.audit.record({ adminId, action: `${KIND_PREFIX[kind]}.update`, targetType: 'database', targetId: id, ip, metadata: { changed: Object.keys(data).filter((k) => k !== 'adminPasswordEnc') } });
    return this.dto(await this.row(id), true);
  }

  async power(id: string, kind: DbKind, action: 'start' | 'stop' | 'restart' | 'kill', adminId: string, ip: string | null): Promise<DbInstanceDto> {
    const r = await this.row(id, kind);
    if (r.hosting !== 'MANAGED') throw new BadRequestException('Enderite does not run this database; it can only be started or stopped where it lives');
    if (r.status !== 'READY') throw new ConflictException(r.status === 'CREATING' ? 'Wait until it has been created' : 'It could not be created: delete it and try again');
    await this.nodes.client(r.node!).request('POST', `/v1/services/${id}/power`, { action }, { timeoutMs: 90_000 }).catch((e) => { throw mapDaemonError(e); });
    await this.prisma.dbInstance.update({ where: { id }, data: { desiredRunning: action === 'start' || action === 'restart' } });
    this.probes.delete(id);
    await this.audit.record({ adminId, action: `${KIND_PREFIX[kind]}.${action}`, targetType: 'database', targetId: id, ip, metadata: { name: r.name } });
    return this.dto(await this.row(id), true);
  }

  async logs(id: string, kind: DbKind, tail = 200): Promise<{ lines: string[] }> {
    const r = await this.row(id, kind);
    if (r.hosting !== 'MANAGED') throw new BadRequestException('Logs are only available for instances Enderite runs');
    return this.nodes.client(r.node!).request<{ lines: string[] }>('GET', `/v1/services/${id}/logs?tail=${Math.min(Math.max(tail, 1), 2000)}`, undefined, { timeoutMs: 20_000 }).catch((e) => { throw mapDaemonError(e); });
  }

  /** Servers that are attached to the instance's Docker network (and so can reach it by name). */
  async connectedServers(r: Instance): Promise<{ id: string; name: string; state: string }[]> {
    if (!r.networkId) return [];
    const m = await this.prisma.serverNetwork.findMany({ where: { networkId: r.networkId }, include: { server: { select: { id: true, name: true, state: true } } } });
    return m.map((x) => x.server);
  }

  async remove(id: string, kind: DbKind, purge: boolean, confirm: string | undefined, adminId: string, ip: string | null): Promise<void> {
    const r = await this.row(id, kind);
    if (confirm !== r.name) throw new BadRequestException(`Type the name "${r.name}" to confirm`);
    if (r.hosting === 'MANAGED') {
      await this.nodes.client(r.node!).request('DELETE', `/v1/services/${id}${purge ? '?purge=1' : ''}`, undefined, { timeoutMs: 120_000 }).catch((e) => { if ((e as { statusCode?: number }).statusCode !== 404) throw mapDaemonError(e); });
    }
    await this.prisma.dbInstance.delete({ where: { id } });
    this.probes.delete(id);
    await this.audit.record({ adminId, action: `${KIND_PREFIX[kind]}.delete`, targetType: 'database', targetId: id, ip, metadata: { name: r.name, hosting: r.hosting, dataDeleted: r.hosting === 'MANAGED' && purge } });
  }

  /** The administrator password of a managed instance, for people who connect with their own tools. */
  revealAdmin(r: Instance): { user: string; password: string } { return { user: r.adminUser, password: this.crypto.decrypt(r.adminPasswordEnc) }; }

  newToken(): string { return randomBytes(8).toString('hex'); }
}
