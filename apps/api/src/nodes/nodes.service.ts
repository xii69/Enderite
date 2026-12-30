import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException, OnModuleDestroy, OnModuleInit, BadGatewayException } from '@nestjs/common';
import type { Node } from '@prisma/client';
import { randomBytes } from 'node:crypto';
import type { NodeSystemInfo } from '@enderite/shared';
import { AlertsService } from '../alerts/alerts.service';
import { PrismaService } from '../prisma/prisma.service';
import { CryptoService } from '../common/crypto.service';
import { AuditService } from '../audit/audit.service';
import { DaemonClient, DaemonError, MIN_DAEMON_PROTOCOL, protocolProblem, resetDaemonAgents } from './daemon.client';
import { CreateEnrollmentDto, CreateNodeDto, EnrollDto, UpdateNodeDto } from './nodes.dto';
import { NODE_ARCHES, NODE_FILES, readNodeFile, type NodeArch, type NodeFile } from './node-files';
import { memoryNote, nextNodeHealth, pickNode, placementBlocker, type PlacementCandidate, type PlacementRequest } from './placement';

const POLL_INTERVAL_MS = 30_000;
const METRIC_RETENTION_DAYS = 7;

interface DaemonSystem extends NodeSystemInfo { cpuPercent: number; netRxBytes: number; netTxBytes: number }

/**
 * The newest sample of each node, one indexed lookup per node. (Prisma's `distinct` would read every stored sample of these
 * nodes, 30 days of them, and throw all but one away.)
 */
export async function latestNodeSamples(prisma: PrismaService, nodeIds: string[]) {
  const rows = await Promise.all(nodeIds.map((nodeId) => prisma.nodeMetricSample.findFirst({ where: { nodeId }, orderBy: { at: 'desc' } })));
  return rows.filter((r): r is NonNullable<typeof r> => r !== null);
}

@Injectable()
export class NodesService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger(NodesService.name);
  private timer?: NodeJS.Timeout;
  private polling = false;
  private lastPrune = 0;

  constructor(private readonly prisma: PrismaService, private readonly crypto: CryptoService, private readonly audit: AuditService, private readonly alerts: AlertsService) {}

  onModuleInit() {
    if (process.env.ENDERITE_DISABLE_POLLER === 'true') return;
    this.timer = setInterval(() => void this.pollAll(), POLL_INTERVAL_MS);
    this.timer.unref();
  }
  onModuleDestroy() { if (this.timer) clearInterval(this.timer); }

  /** Never return secrets. */
  public(n: Node) {
    const { secretEnc: _s, pendingSecretEnc: _p, ...rest } = n;
    return { ...rest, secretRotationPending: !!_p };
  }

  private protocolOk = new Map<string, number>();
  /** Refuses to orchestrate servers on a daemon that is too old (or too old for a given feature). Cached per node for 60 s. */
  async assertProtocol(n: Node, min = MIN_DAEMON_PROTOCOL, feature?: string): Promise<void> {
    const key = `${n.id}:${min}`;
    if ((this.protocolOk.get(key) ?? 0) > Date.now()) return;
    let health: { protocol?: unknown };
    try { health = await this.client(n).request<{ protocol?: unknown }>('GET', '/v1/health'); }
    catch (e) { throw new BadGatewayException(e instanceof DaemonError ? e.message : 'Daemon unreachable'); }
    const problem = protocolProblem(health, min, feature);
    if (problem) throw new ConflictException(problem);
    this.protocolOk.set(key, Date.now() + 60_000);
  }

  client(n: Node): DaemonClient {
    return new DaemonClient(n, this.crypto.decrypt(n.secretEnc));
  }

  /** Candidates for automatic placement, with what is already allocated on each node. */
  async placementCandidates(): Promise<PlacementCandidate[]> {
    const nodes = await this.prisma.node.findMany();
    const agg = await this.prisma.server.groupBy({ by: ['nodeId'], _sum: { memoryMb: true, diskMb: true }, _count: { _all: true } });
    const last = await latestNodeSamples(this.prisma, nodes.map((n) => n.id));
    return nodes.map((n) => {
      const a = agg.find((x) => x.nodeId === n.id), m = last.find((x) => x.nodeId === n.id);
      return { id: n.id, name: n.name, status: n.status, cordoned: n.cordoned, maxServers: n.maxServers, memoryLimitMb: n.memoryLimitMb, diskLimitMb: n.diskLimitMb, allocatedMemoryMb: a?._sum.memoryMb ?? 0, allocatedDiskMb: a?._sum.diskMb ?? 0, serverCount: a?._count._all ?? 0, memTotalMb: m ? Math.floor(Number(m.memTotalBytes) / 1048576) : null };
    });
  }

  /** Picks the best node for a new server, or explains in one sentence why none can take it. */
  async place(req: PlacementRequest): Promise<Node> {
    // A node that is not known to be online (fresh install, or one that was offline a moment ago) gets a live check first,
    // so automatic placement does not wait for the next 30 s poll.
    const stale = await this.prisma.node.findMany({ where: { status: { not: 'ONLINE' } } });
    await Promise.all(stale.map(async (n) => {
      try { const h = await new DaemonClient(n, this.crypto.decrypt(n.secretEnc), 3000).request<{ version?: string }>('GET', '/v1/health'); await this.markOnline(n.id, h.version ?? n.daemonVersion ?? 'unknown'); } catch { /* stays as it is */ }
    }));
    const r = pickNode(await this.placementCandidates(), req);
    if ('error' in r) throw new ConflictException(r.error);
    return this.get(r.node.id);
  }

  /** A node chosen explicitly must still be open for new servers (online-ness is checked by the daemon call itself). */
  async assertAccepts(n: Node, req: PlacementRequest): Promise<void> {
    const c = (await this.placementCandidates()).find((x) => x.id === n.id);
    const why = c && placementBlocker({ ...c, status: 'ONLINE' }, req);
    if (why) throw new ConflictException(`Cannot place the server: ${why}`);
  }

  async get(id: string): Promise<Node> {
    const n = await this.prisma.node.findUnique({ where: { id } });
    if (!n) throw new NotFoundException('Node not found');
    return n;
  }

  /** A node as the panel sees it: without secrets, with what is allocated on it against its real RAM. */
  async withUsage(nodes: Node[]) {
    const ids = nodes.map((n) => n.id);
    const agg = await this.prisma.server.groupBy({ by: ['nodeId'], where: { nodeId: { in: ids } }, _sum: { memoryMb: true } });
    const last = await latestNodeSamples(this.prisma, ids);
    return nodes.map((n) => {
      const allocatedMemoryMb = agg.find((a) => a.nodeId === n.id)?._sum.memoryMb ?? 0;
      const m = last.find((x) => x.nodeId === n.id);
      const memTotalMb = m ? Math.floor(Number(m.memTotalBytes) / 1048576) : null;
      return { ...this.public(n), allocatedMemoryMb, memTotalMb, memoryNote: memoryNote(allocatedMemoryMb, memTotalMb) };
    });
  }

  async list() {
    return this.withUsage(await this.prisma.node.findMany({ orderBy: { createdAt: 'asc' } }));
  }

  async create(dto: CreateNodeDto, adminId: string | null, ip: string | null) {
    const start = dto.portRangeStart ?? 25565;
    const end = dto.portRangeEnd ?? 25665;
    if (start > end) throw new BadRequestException('portRangeStart must be <= portRangeEnd');
    if (await this.prisma.node.findUnique({ where: { name: dto.name } })) throw new ConflictException('A node with that name already exists');
    const secret = randomBytes(32).toString('hex');
    const node = await this.prisma.node.create({
      data: {
        name: dto.name, fqdn: dto.fqdn, port: dto.port ?? 8443, scheme: dto.scheme ?? 'https', isLocal: dto.isLocal ?? false,
        tlsFingerprint: dto.tlsFingerprint?.replace(/:/g, '').toLowerCase(), publicAddress: dto.publicAddress,
        portRangeStart: start, portRangeEnd: end, secretEnc: this.crypto.encrypt(secret),
        maxServers: dto.maxServers, memoryLimitMb: dto.memoryLimitMb, diskLimitMb: dto.diskLimitMb,
      },
    });
    await this.audit.record({ adminId, action: 'node.create', targetType: 'node', targetId: node.id, ip, metadata: { name: node.name } });
    // The secret is shown exactly once; it must be placed in the daemon's config.
    return { node: this.public(node), daemonConfig: { nodeId: node.id, secret } };
  }

  async update(id: string, dto: UpdateNodeDto, adminId: string, ip: string | null) {
    await this.get(id);
    const node = await this.prisma.node.update({
      where: { id },
      data: { ...dto, tlsFingerprint: dto.tlsFingerprint?.replace(/:/g, '').toLowerCase() },
    });
    resetDaemonAgents();
    await this.audit.record({ adminId, action: 'node.update', targetType: 'node', targetId: id, ip, metadata: { fields: Object.keys(dto) } });
    return this.public(node);
  }

  /**
   * Two-phase rotation: the new secret is stored as "pending", the daemon is told to switch (signed with the OLD secret), and
   * only then does it become the current one. If the answer is lost (network partition) the pending secret is kept and the
   * poller promotes it as soon as the daemon answers to it, or drops it if the daemon never switched.
   */
  async rotateSecret(id: string, adminId: string, ip: string | null) {
    const node = await this.get(id);
    await this.reconcileSecret(node);
    const fresh = await this.get(id);
    const secret = randomBytes(32).toString('hex');
    await this.prisma.node.update({ where: { id }, data: { pendingSecretEnc: this.crypto.encrypt(secret) } });
    let outcome: 'rotated' | 'pending';
    try {
      await this.client(fresh).request('POST', '/v1/secret', { secret });
      await this.promote(id);
      outcome = 'rotated';
    } catch (e) {
      const status = (e as { statusCode?: number }).statusCode;
      if (status !== undefined && status >= 400 && status < 500) {
        await this.prisma.node.update({ where: { id }, data: { pendingSecretEnc: null } });
        throw new ConflictException(`The daemon refused the rotation (${(e as Error).message}). Its secret was not changed. For a daemon without rotation support use the manual rotation.`);
      }
      outcome = 'pending'; // outcome unknown: keep the pending secret for the poller to resolve
    }
    await this.audit.record({ adminId, action: 'node.rotate_secret', targetType: 'node', targetId: id, ip, metadata: { outcome } });
    return { nodeId: id, outcome };
  }

  /** Old behaviour for daemons that cannot rotate: the secret changes in the panel at once and must be copied into daemon.json. */
  async rotateSecretManual(id: string, adminId: string, ip: string | null) {
    await this.get(id);
    const secret = randomBytes(32).toString('hex');
    await this.prisma.node.update({ where: { id }, data: { secretEnc: this.crypto.encrypt(secret), pendingSecretEnc: null, status: 'UNKNOWN' } });
    resetDaemonAgents();
    await this.audit.record({ adminId, action: 'node.rotate_secret', targetType: 'node', targetId: id, ip, metadata: { outcome: 'manual' } });
    return { nodeId: id, secret };
  }

  private async promote(id: string) {
    const n = await this.get(id);
    if (!n.pendingSecretEnc) return;
    await this.prisma.node.update({ where: { id }, data: { secretEnc: n.pendingSecretEnc, pendingSecretEnc: null } });
    resetDaemonAgents();
  }

  /** Resolves a rotation whose outcome was unknown: promote the pending secret if the daemon accepts it, drop it if the daemon still uses the old one. */
  async reconcileSecret(n: Node): Promise<void> {
    if (!n.pendingSecretEnc) return;
    const probe = async (enc: string) => { try { await new DaemonClient(n, this.crypto.decrypt(enc)).request('GET', '/v1/health'); return true; } catch { return false; } };
    if (await probe(n.pendingSecretEnc)) { await this.promote(n.id); this.log.log(`Node ${n.name}: the rotated secret is active`); return; }
    if (await probe(n.secretEnc)) { await this.prisma.node.update({ where: { id: n.id }, data: { pendingSecretEnc: null } }); this.log.warn(`Node ${n.name}: the rotation never reached the daemon; the old secret stays`); }
  }

  // ── enrolment of remote daemons ──
  private readonly enrollAttempts = new Map<string, number[]>();

  async createEnrollment(dto: CreateEnrollmentDto, adminId: string, ip: string | null) {
    if (await this.prisma.node.findUnique({ where: { name: dto.name } })) throw new ConflictException('A node with that name already exists');
    const token = this.crypto.token(32);
    const e = await this.prisma.nodeEnrollment.create({ data: { name: dto.name, tokenHash: this.crypto.sha256(token), expiresAt: new Date(Date.now() + 60 * 60_000) } });
    await this.audit.record({ adminId, action: 'node.enrollment.create', targetType: 'node_enrollment', targetId: e.id, ip, metadata: { name: dto.name } });
    return { id: e.id, name: e.name, token, expiresAt: e.expiresAt };
  }

  private readonly fileAttempts = new Map<string, number[]>();

  /** The files a new machine needs, for someone holding a valid (unused, unexpired) enrolment token. The token is not consumed: `enderite-daemon enroll` does that later. */
  async nodeFile(token: string, file: string, arch: string, ip: string | null) {
    const now = Date.now(), recent = (this.fileAttempts.get(ip ?? '?') ?? []).filter((t) => now - t < 60_000);
    if (recent.length >= 40) throw new ConflictException('Too many downloads; wait a minute');
    recent.push(now); this.fileAttempts.set(ip ?? '?', recent);
    if (this.fileAttempts.size > 5000) for (const [k, v] of this.fileAttempts) if (!v.some((t) => now - t < 60_000)) this.fileAttempts.delete(k);
    if (typeof token !== 'string' || token.length < 20 || token.length > 200) throw new BadRequestException('This enrolment token is invalid, expired or already used');
    const e = await this.prisma.nodeEnrollment.findFirst({ where: { tokenHash: this.crypto.sha256(token), usedAt: null, expiresAt: { gt: new Date() } } });
    if (!e) throw new BadRequestException('This enrolment token is invalid, expired or already used');
    if (!(NODE_FILES as readonly string[]).includes(file)) throw new BadRequestException('Unknown file');
    if (!(NODE_ARCHES as readonly string[]).includes(arch)) throw new BadRequestException('arch must be amd64 or arm64');
    try { return await readNodeFile(file as NodeFile, arch as NodeArch); } catch (err) { throw new NotFoundException((err as Error).message); }
  }

  /** Called by `enderite-daemon enroll` (no session: the one-time token is the credential). The daemon chose its own secret. */
  async enroll(dto: EnrollDto, ip: string | null) {
    const now = Date.now(), recent = (this.enrollAttempts.get(ip ?? '?') ?? []).filter((t) => now - t < 60_000);
    if (recent.length >= 10) throw new ConflictException('Too many enrolment attempts; wait a minute');
    recent.push(now); this.enrollAttempts.set(ip ?? '?', recent);
    if (this.enrollAttempts.size > 5000) for (const [k, v] of this.enrollAttempts) if (!v.some((t) => now - t < 60_000)) this.enrollAttempts.delete(k);
    const hash = this.crypto.sha256(dto.token);
    // claim the token atomically: a second use (or an expired token) updates zero rows
    const claimed = await this.prisma.nodeEnrollment.updateMany({ where: { tokenHash: hash, usedAt: null, expiresAt: { gt: new Date() } }, data: { usedAt: new Date() } });
    if (claimed.count !== 1) throw new BadRequestException('This enrolment token is invalid, expired or already used');
    const e = await this.prisma.nodeEnrollment.findUniqueOrThrow({ where: { tokenHash: hash } });
    const name = dto.name || e.name;
    try {
      const node = await this.prisma.node.create({ data: { name, fqdn: dto.address, port: dto.port, scheme: 'https', tlsFingerprint: dto.tlsFingerprint.replace(/:/g, '').toLowerCase(), secretEnc: this.crypto.encrypt(dto.secret), daemonVersion: dto.version || null } });
      await this.prisma.nodeEnrollment.update({ where: { id: e.id }, data: { nodeId: node.id } });
      await this.audit.record({ action: 'node.enroll', targetType: 'node', targetId: node.id, ip, metadata: { name, address: dto.address, arch: dto.arch ?? null } });
      return { nodeId: node.id, name: node.name };
    } catch (err) {
      await this.prisma.nodeEnrollment.update({ where: { id: e.id }, data: { usedAt: null } }); // let the admin retry with the same token
      if ((err as { code?: string }).code === 'P2002') throw new ConflictException(`A node named "${name}" already exists`);
      throw err;
    }
  }

  async remove(id: string, adminId: string, ip: string | null) {
    await this.get(id);
    if ((await this.prisma.server.count({ where: { nodeId: id } })) > 0) {
      throw new ConflictException('Delete or move this node\'s servers before removing it');
    }
    await this.prisma.node.delete({ where: { id } });
    await this.audit.record({ adminId, action: 'node.delete', targetType: 'node', targetId: id, ip });
  }

  /** Live query of the daemon; also refreshes the stored status. Throws 502 if unreachable. */
  async system(id: string): Promise<DaemonSystem> {
    const node = await this.get(id);
    try {
      const sys = await this.client(node).request<DaemonSystem>('GET', '/v1/system');
      await this.markOnline(node.id, sys.daemonVersion);
      await this.recordProtocol(node);
      return sys;
    } catch (e) {
      await this.markOffline(node.id);
      throw new BadGatewayException(e instanceof DaemonError ? e.message : 'Daemon unreachable');
    }
  }

  /** The node with `daemonProtocol` filled in: asks the daemon when the panel does not know it yet (new node, fresh API start). */
  async withProtocol(n: Node): Promise<Node> {
    if (n.daemonProtocol != null) return n;
    await this.recordProtocol(n);
    return (await this.prisma.node.findUnique({ where: { id: n.id } })) ?? n;
  }

  /** Remembers which protocol the daemon speaks: it decides which container features (an executable, sized /tmp) the API may use. */
  private async recordProtocol(n: Node) {
    try {
      const h = await new DaemonClient(n, this.crypto.decrypt(n.secretEnc), 3000).request<{ protocol?: unknown }>('GET', '/v1/health');
      if (typeof h.protocol === 'number' && h.protocol !== n.daemonProtocol) await this.prisma.node.update({ where: { id: n.id }, data: { daemonProtocol: h.protocol } });
    } catch { /* the next poll tries again */ }
  }

  private async markOnline(id: string, version: string) {
    const before = await this.prisma.node.findUnique({ where: { id }, select: { status: true, name: true } });
    const n = await this.prisma.node.update({ where: { id }, data: { status: 'ONLINE', lastSeenAt: new Date(), daemonVersion: version, consecutiveFailures: 0 } });
    if (before?.status === 'OFFLINE') this.alerts.emit('node.online', { key: `online:${id}`, nodeId: id, cooldownMs: 60_000, title: `Node "${before.name}" is back online`, text: 'The panel can reach the daemon again.' });
    return n;
  }
  private markOffline(id: string) {
    return this.prisma.node.update({ where: { id }, data: { status: 'OFFLINE', consecutiveFailures: { increment: 1 } } }).catch((e) => this.log.error(`markOffline failed: ${e.message}`));
  }

  /** Samples every node's real metrics, stores them for the historical graphs, and prunes old rows hourly. */
  async pollAll() {
    if (this.polling) return;
    this.polling = true;
    try {
      const nodes = await this.prisma.node.findMany();
      await Promise.all(nodes.map(async (n) => {
        try {
          const s = await this.client(n).request<DaemonSystem>('GET', '/v1/system');
          await this.markOnline(n.id, s.daemonVersion);
          await this.recordProtocol(n);
          if (s.diskTotalBytes > 0 && s.diskUsedBytes / s.diskTotalBytes >= 0.9) this.alerts.emit('node.disk_low', { key: `disk:${n.id}`, nodeId: n.id, cooldownMs: 6 * 3600_000, title: `Node "${n.name}" is low on disk space`, text: `${Math.round((s.diskUsedBytes / s.diskTotalBytes) * 100)}% of the disk is used (${Math.round((s.diskTotalBytes - s.diskUsedBytes) / 1048576)} MiB free).` });
          await this.prisma.nodeMetricSample.create({
            data: {
              nodeId: n.id, cpuPercent: s.cpuPercent, memUsedBytes: s.memoryUsedBytes, memTotalBytes: s.memoryTotalBytes,
              diskUsedBytes: s.diskUsedBytes, diskTotalBytes: s.diskTotalBytes, netRxBytes: s.netRxBytes, netTxBytes: s.netTxBytes,
            },
          });
        } catch (e) {
          if (n.pendingSecretEnc) { await this.reconcileSecret(n).catch(() => undefined); }
          const h = nextNodeHealth(n.consecutiveFailures, n.status, false);
          if (h.status === 'OFFLINE' && n.status !== 'OFFLINE') {
            this.log.warn(`Node ${n.name} is unreachable: ${(e as Error).message}`);
            this.alerts.emit('node.offline', { key: `offline:${n.id}`, nodeId: n.id, cooldownMs: 60_000, title: `Node "${n.name}" is unreachable`, text: `The panel could not reach the daemon: ${(e as Error).message}. Servers on this node keep running, but cannot be managed until it is back.` });
          }
          await this.prisma.node.update({ where: { id: n.id }, data: { status: h.status, consecutiveFailures: h.failures } }).catch(() => undefined);
        }
      }));
      if (Date.now() - this.lastPrune > 3600_000) {
        this.lastPrune = Date.now();
        await this.prisma.nodeMetricSample.deleteMany({ where: { at: { lt: new Date(Date.now() - METRIC_RETENTION_DAYS * 86400_000) } } });
      }
    } catch (e) {
      this.log.error(`Node poll failed: ${(e as Error).message}`);
    } finally {
      this.polling = false;
    }
  }

  async history(id: string, minutes: number) {
    await this.get(id);
    const rows = await this.prisma.nodeMetricSample.findMany({
      where: { nodeId: id, at: { gte: new Date(Date.now() - minutes * 60_000) } }, orderBy: { at: 'asc' }, take: 2000,
    });
    return rows.map((r) => ({
      at: r.at, cpuPercent: r.cpuPercent, memUsedBytes: Number(r.memUsedBytes), memTotalBytes: Number(r.memTotalBytes),
      diskUsedBytes: Number(r.diskUsedBytes), diskTotalBytes: Number(r.diskTotalBytes), netRxBytes: Number(r.netRxBytes), netTxBytes: Number(r.netTxBytes),
    }));
  }
}
