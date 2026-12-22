import { BadGatewayException, BadRequestException, ConflictException, Inject, Injectable, Logger, NotFoundException } from '@nestjs/common';
import type { Response } from 'express';
import { randomUUID } from 'node:crypto';
import type { Backup, BackupDestination } from '@prisma/client';
import { AlertsService } from '../alerts/alerts.service';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { CryptoService } from '../common/crypto.service';
import { NodesService } from '../nodes/nodes.service';
import { DaemonError } from '../nodes/daemon.client';
import { ServersService } from '../servers/servers.service';
import { ServerEventsService } from '../servers/server-events';
import { ENV, Env } from '../config/env';
import { CreateBackupDto, CreateDestinationDto, RestoreBackupDto, UpdateBackupDto, UpdateDestinationDto } from './backups.dto';

interface DaemonJob { status: 'running' | 'succeeded' | 'failed'; progress: number; log: string[]; error?: string; sha256?: string; size?: number }
interface S3Config { endpoint: string; region: string; bucket: string; accessKey: string; secretKey: string; pathStyle: boolean }
interface DestConfig { endpoint?: string; region: string; bucket: string; prefix?: string; pathStyle?: boolean }

const ACTIVE = ['PENDING', 'RUNNING', 'RESTORING'] as const;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const MIB = 1024 * 1024;

@Injectable()
export class BackupsService {
  private readonly log = new Logger(BackupsService.name);
  private polling = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly nodes: NodesService,
    private readonly servers: ServersService,
    private readonly audit: AuditService,
    private readonly alerts: AlertsService,
    private readonly crypto: CryptoService,
    private readonly events: ServerEventsService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  // ───────────── destinations ─────────────
  private destConfig(d: BackupDestination): DestConfig { return d.config as unknown as DestConfig; }

  publicDestination(d: BackupDestination) {
    const c = this.destConfig(d);
    return { id: d.id, name: d.name, type: d.type, endpoint: c.endpoint ?? '', region: c.region, bucket: c.bucket, prefix: c.prefix ?? '', pathStyle: c.pathStyle ?? !!c.endpoint, hasCredentials: !!d.credentialsEnc, createdAt: d.createdAt };
  }

  private s3Of(d: BackupDestination): S3Config {
    const c = this.destConfig(d);
    const cred = JSON.parse(this.crypto.decrypt(d.credentialsEnc ?? '')) as { accessKey: string; secretKey: string };
    return { endpoint: c.endpoint ?? '', region: c.region, bucket: c.bucket, accessKey: cred.accessKey, secretKey: cred.secretKey, pathStyle: c.pathStyle ?? !!c.endpoint };
  }

  private prefixOf(d: BackupDestination): string {
    const p = (this.destConfig(d).prefix ?? '').replace(/^\/+|\/+$/g, '');
    return p ? `${p}/` : '';
  }

  async listDestinations() {
    return (await this.prisma.backupDestination.findMany({ orderBy: { createdAt: 'asc' } })).map((d) => this.publicDestination(d));
  }

  private async destination(id: string) {
    const d = await this.prisma.backupDestination.findUnique({ where: { id } });
    if (!d) throw new NotFoundException('Backup destination not found');
    return d;
  }

  private cleanEndpoint(e?: string): string | undefined {
    const v = e?.trim().replace(/\/+$/, '');
    if (!v) return undefined;
    try { const u = new URL(v); if (u.pathname !== '/' && u.pathname !== '') throw new Error(); } catch { throw new BadRequestException('endpoint must look like https://host[:port]'); }
    return v;
  }

  /** Connection test performed by a node's daemon (the node is the one that will talk to S3). */
  async testS3(cfg: S3Config, prefix: string, nodeId?: string): Promise<{ ok: boolean; error?: string; tested: boolean }> {
    const node = nodeId ? await this.nodes.get(nodeId) : await this.prisma.node.findFirst({ where: { status: 'ONLINE' }, orderBy: { createdAt: 'asc' } });
    if (!node) return { ok: true, tested: false };
    try {
      const r = await this.nodes.client(node).request<{ ok: boolean; error?: string }>('POST', '/v1/s3/test', { s3: cfg, prefix });
      return { ...r, tested: true };
    } catch (e) { return { ok: false, error: (e as Error).message, tested: true }; }
  }

  async createDestination(dto: CreateDestinationDto, adminId: string, ip: string | null) {
    const config: DestConfig = { endpoint: this.cleanEndpoint(dto.endpoint), region: dto.region, bucket: dto.bucket, prefix: dto.prefix ?? '', pathStyle: dto.pathStyle ?? !!dto.endpoint?.trim() };
    if (!dto.skipTest) {
      const t = await this.testS3({ endpoint: config.endpoint ?? '', region: config.region, bucket: config.bucket, accessKey: dto.accessKey, secretKey: dto.secretKey, pathStyle: config.pathStyle! }, config.prefix ?? '');
      if (t.tested && !t.ok) throw new BadRequestException(`Could not use this bucket: ${t.error}`);
    }
    const d = await this.prisma.backupDestination.create({
      data: { name: dto.name, type: 's3', config: config as object, credentialsEnc: this.crypto.encrypt(JSON.stringify({ accessKey: dto.accessKey, secretKey: dto.secretKey })) },
    });
    await this.audit.record({ adminId, action: 'backup_destination.create', targetType: 'backup_destination', targetId: d.id, ip, metadata: { name: d.name, bucket: dto.bucket } });
    return this.publicDestination(d);
  }

  async updateDestination(id: string, dto: UpdateDestinationDto, adminId: string, ip: string | null) {
    const d = await this.destination(id);
    if ((dto.accessKey === undefined) !== (dto.secretKey === undefined)) throw new BadRequestException('Give both accessKey and secretKey to replace the credentials');
    const old = this.destConfig(d);
    const config: DestConfig = {
      endpoint: dto.endpoint !== undefined ? this.cleanEndpoint(dto.endpoint) : old.endpoint, region: dto.region ?? old.region, bucket: dto.bucket ?? old.bucket,
      prefix: dto.prefix ?? old.prefix, pathStyle: dto.pathStyle ?? old.pathStyle,
    };
    const moved = config.bucket !== old.bucket || (config.prefix ?? '') !== (old.prefix ?? '') || config.endpoint !== old.endpoint;
    if (moved && await this.prisma.backup.count({ where: { destinationId: id } })) throw new ConflictException('This destination already holds backups; changing its bucket, prefix or endpoint would orphan them. Create a new destination instead.');
    const updated = await this.prisma.backupDestination.update({
      where: { id },
      data: { name: dto.name ?? d.name, config: config as object, ...(dto.accessKey ? { credentialsEnc: this.crypto.encrypt(JSON.stringify({ accessKey: dto.accessKey, secretKey: dto.secretKey })) } : {}) },
    });
    await this.audit.record({ adminId, action: 'backup_destination.update', targetType: 'backup_destination', targetId: id, ip });
    return this.publicDestination(updated);
  }

  async deleteDestination(id: string, adminId: string, ip: string | null) {
    await this.destination(id);
    const n = await this.prisma.backup.count({ where: { destinationId: id } });
    if (n) throw new ConflictException(n === 1 ? 'One backup is stored in this destination. Delete it first, or its archive would become unreachable.' : `${n} backups are stored in this destination. Delete them first, or their archives would become unreachable.`);
    await this.prisma.backupDestination.delete({ where: { id } });
    await this.audit.record({ adminId, action: 'backup_destination.delete', targetType: 'backup_destination', targetId: id, ip });
  }

  async testDestination(id: string, nodeId?: string) {
    const d = await this.destination(id);
    const t = await this.testS3(this.s3Of(d), this.prefixOf(d), nodeId);
    if (!t.tested) throw new ConflictException('No online node is available to run the test');
    return { ok: t.ok, error: t.error };
  }

  // ───────────── backups ─────────────
  dto(b: Backup & { destination?: BackupDestination | null }) {
    return {
      id: b.id, serverId: b.serverId, name: b.name, status: b.status, trigger: b.trigger, sizeBytes: b.sizeBytes === null ? null : Number(b.sizeBytes), sha256: b.sha256,
      locked: b.locked, destinationId: b.destinationId, destinationName: b.destination?.name ?? null, localPresent: b.localPresent, remote: !!b.remoteKey,
      error: b.error, progress: b.progress, exclude: b.exclude, createdAt: b.createdAt, finishedAt: b.finishedAt,
    };
  }

  async list(serverId: string) {
    await this.servers.getFull(serverId);
    const rows = await this.prisma.backup.findMany({ where: { serverId }, include: { destination: true }, orderBy: { createdAt: 'desc' } });
    const s = await this.prisma.server.findUniqueOrThrow({ where: { id: serverId }, select: { backupRetainCount: true, backupRetainDays: true } });
    return { backups: rows.map((b) => this.dto(b)), retention: s };
  }

  private async command(node: Parameters<NodesService['client']>[0], serverId: string, command: string) {
    await this.nodes.client(node).request('POST', `/v1/servers/${serverId}/command`, { command });
  }

  /** Starts a backup and returns at once; `poll()` follows the daemon job. */
  async create(serverId: string, dto: CreateBackupDto, adminId: string | null, ip: string | null, trigger = 'manual') {
    const s = await this.servers.getFull(serverId);
    if (s.state === 'INSTALLING') throw new ConflictException('The server is still installing');
    await this.nodes.assertProtocol(s.node);
    if (await this.prisma.backup.findFirst({ where: { serverId, status: { in: [...ACTIVE] } } })) throw new ConflictException('Another backup operation is already running for this server');
    const dest = dto.destinationId ? await this.destination(dto.destinationId) : null;
    const id = randomUUID();
    const exclude = (dto.exclude ?? []).map((x) => x.trim()).filter(Boolean);
    const remoteKey = dest ? `${this.prefixOf(dest)}${serverId}/${id}.tar.gz` : null;
    const keepLocal = !dest || !!dto.keepLocal;
    const name = dto.name?.trim() || `${trigger === 'manual' ? 'backup' : trigger}-${new Date().toISOString().slice(0, 16).replace('T', ' ')}`;
    const row = await this.prisma.backup.create({
      data: { id, serverId, destinationId: dest?.id ?? null, name, status: 'RUNNING', trigger, exclude, remoteKey, localPresent: keepLocal, locked: dto.locked ?? false },
    });

    // A running server keeps writing: ask it to flush and pause world saving while the archive is read.
    let saveOff = false;
    if (s.state === 'RUNNING' && s.software !== 'VELOCITY') {
      try {
        // recorded first: if the panel stops right after this, the recovery at the next start knows saving must be turned back on
        await this.prisma.backup.update({ where: { id }, data: { saveOff: true } });
        await this.command(s.node, serverId, 'save-off');
        await this.command(s.node, serverId, 'save-all flush');
        await sleep(2500);
        saveOff = true;
      } catch (e) {
        this.log.warn(`could not pause saving on ${serverId}: ${(e as Error).message}`);
        await this.command(s.node, serverId, 'save-on').catch(() => undefined); // "save-off" may have gone through before the failure
        await this.prisma.backup.update({ where: { id }, data: { saveOff: false } }).catch(() => undefined);
      }
    }
    try {
      const r = await this.nodes.client(s.node).request<{ jobId: string }>('POST', `/v1/servers/${serverId}/backups`, {
        backupId: id, exclude, keepLocal, ...(dest ? { s3: this.s3Of(dest), key: remoteKey } : {}),
      });
      const u = await this.prisma.backup.update({ where: { id }, data: { daemonJobId: r.jobId, saveOff }, include: { destination: true } });
      await this.audit.record({ adminId, action: 'backup.create', targetType: 'server', targetId: serverId, ip, metadata: { backupId: id, trigger, destination: dest?.name ?? 'node' } });
      return this.dto(u);
    } catch (e) {
      if (saveOff) await this.command(s.node, serverId, 'save-on').catch(() => undefined);
      await this.prisma.backup.update({ where: { id }, data: { status: 'FAILED', error: (e as Error).message, finishedAt: new Date() } });
      if (trigger !== 'manual') this.alerts.emit('backup.failed', { key: `backup:${serverId}`, serverId, title: 'A scheduled backup could not start', text: (e as Error).message });
      this.events.emit({ type: 'BACKUP_FAILED', serverId });
      throw this.mapError(e);
    }
  }

  /**
   * Backups and restores that were being handed to a node when the panel stopped have no job to follow: without this they
   * would show as running forever, block every later backup of the server, keep it from starting (a restore) and could
   * leave world saving switched off. Called once when the API starts.
   */
  async recoverInterrupted(olderThanMs = 60_000) {
    const cutoff = new Date(Date.now() - olderThanMs);
    const stuck = await this.prisma.backup.findMany({ where: { daemonJobId: null, OR: [{ status: 'RUNNING', createdAt: { lt: cutoff } }, { status: 'RESTORING' }, { status: 'PENDING', createdAt: { lt: cutoff } }] }, include: { server: { include: { node: true } } } });
    for (const b of stuck) {
      if (b.status === 'RESTORING') {
        await this.prisma.backup.update({ where: { id: b.id }, data: { status: 'SUCCEEDED', error: 'Last restore was interrupted: the panel restarted before the node took the job. The server files were not touched.' } });
      } else {
        await this.prisma.backup.update({ where: { id: b.id }, data: { status: 'FAILED', saveOff: false, finishedAt: new Date(), error: 'Interrupted: the panel restarted before the node took the job' } });
        if (b.saveOff) await this.command(b.server.node, b.serverId, 'save-on').catch((e) => this.log.warn(`could not turn saving back on for ${b.serverId}: ${(e as Error).message}`));
      }
      await this.audit.record({ action: b.status === 'RESTORING' ? 'backup.restore' : 'backup.finish', targetType: 'server', targetId: b.serverId, success: false, metadata: { backupId: b.id, error: 'interrupted by a panel restart' } });
    }
    return stuck.length;
  }
  async onApplicationBootstrap() {
    await this.recoverInterrupted().catch((e) => this.log.error(`backup recovery failed: ${(e as Error).stack ?? e}`));
  }

  private mapError(e: unknown) {
    if (e instanceof DaemonError) {
      if (e.statusCode === 409) return new ConflictException(e.message);
      if (e.statusCode === 400) return new BadRequestException(e.message);
      return new BadGatewayException(e.message);
    }
    return e as Error;
  }

  /** Follows running daemon jobs (backup creation and restores). Called from the sync loop. */
  async poll() {
    if (this.polling) return;
    this.polling = true;
    try {
      const rows = await this.prisma.backup.findMany({ where: { status: { in: ['RUNNING', 'RESTORING'] }, daemonJobId: { not: null } }, include: { server: { include: { node: true } }, destination: true } });
      await Promise.all(rows.map((b) => this.pollOne(b).catch((e) => this.log.error(`backup poll failed: ${(e as Error).stack ?? e}`))));
    } finally { this.polling = false; }
  }

  private async pollOne(b: Backup & { server: { id: string; node: import('@prisma/client').Node }; destination: BackupDestination | null }) {
    const node = b.server.node;
    let job: DaemonJob;
    try { job = await this.nodes.client(node).request<DaemonJob>('GET', `/v1/jobs/${b.daemonJobId}`); }
    catch (e) {
      if ((e as { statusCode?: number }).statusCode === 404) return this.finish(b, { status: 'failed', progress: 0, log: [], error: 'The node lost track of this job (it may have restarted)' });
      return; // node unreachable: keep waiting
    }
    if (job.status === 'running') {
      if (job.progress !== b.progress) await this.prisma.backup.update({ where: { id: b.id }, data: { progress: job.progress } });
      return;
    }
    await this.finish(b, job);
  }

  private async finish(b: Backup & { server: { id: string; node: import('@prisma/client').Node } }, job: DaemonJob) {
    const node = b.server.node;
    const restoring = b.status === 'RESTORING';
    const ok = job.status === 'succeeded';
    if (restoring) {
      await this.prisma.backup.update({ where: { id: b.id }, data: { status: 'SUCCEEDED', daemonJobId: null, progress: 100, error: ok ? null : `Last restore failed: ${job.error ?? 'unknown error'}` } });
      await this.audit.record({ action: 'backup.restore', targetType: 'server', targetId: b.serverId, success: ok, metadata: { backupId: b.id, ...(ok ? {} : { error: job.error }) } });
      if (ok) await this.servers.ensureContainer(b.serverId).catch((e) => this.log.warn(`container refresh after restore failed: ${(e as Error).message}`));
      return;
    }
    if (b.saveOff) await this.command(node, b.serverId, 'save-on').catch((e) => this.log.warn(`save-on failed for ${b.serverId}: ${(e as Error).message}`));
    await this.prisma.backup.update({
      where: { id: b.id },
      data: ok
        ? { status: 'SUCCEEDED', sizeBytes: BigInt(job.size ?? 0), sha256: job.sha256 ?? null, progress: 100, finishedAt: new Date(), saveOff: false, daemonJobId: null, error: null }
        : { status: 'FAILED', error: job.error ?? 'unknown error', finishedAt: new Date(), saveOff: false, daemonJobId: null },
    });
    if (!ok) this.alerts.emit('backup.failed', { key: `backup:${b.serverId}`, serverId: b.serverId, title: 'A backup failed', text: `${job.error ?? 'unknown error'}${node?.name ? ` (node ${node.name})` : ''}` });
    await this.audit.record({ action: 'backup.finish', targetType: 'server', targetId: b.serverId, success: ok, metadata: { backupId: b.id, ...(ok ? { size: job.size } : { error: job.error }) } });
    if (ok) await this.applyRetention(b.serverId).catch((e) => this.log.warn(`retention failed: ${(e as Error).message}`));
    this.events.emit({ type: ok ? 'BACKUP_SUCCEEDED' : 'BACKUP_FAILED', serverId: b.serverId });
  }

  async waitFor(id: string, timeoutMs = 15 * 60_000, signal?: AbortSignal) {
    const end = Date.now() + timeoutMs;
    while (Date.now() < end) {
      signal?.throwIfAborted();
      await this.poll();
      const b = await this.prisma.backup.findUniqueOrThrow({ where: { id } });
      if (b.status === 'SUCCEEDED') return b;
      if (b.status === 'FAILED') throw new BadGatewayException(`The backup failed: ${b.error}`);
      await sleep(1000);
    }
    throw new BadGatewayException('Timed out waiting for the backup');
  }

  /** Creates a backup and waits for it (used before updates and restores). */
  async createAndWait(serverId: string, dto: CreateBackupDto, adminId: string | null, ip: string | null, trigger: string) {
    const b = await this.create(serverId, dto, adminId, ip, trigger);
    return this.dto({ ...(await this.waitFor(b.id)), destination: null });
  }

  async update(serverId: string, backupId: string, dto: UpdateBackupDto, adminId: string, ip: string | null) {
    const b = await this.owned(serverId, backupId);
    const u = await this.prisma.backup.update({ where: { id: b.id }, data: { locked: dto.locked ?? b.locked, name: dto.name ?? b.name }, include: { destination: true } });
    await this.audit.record({ adminId, action: 'backup.update', targetType: 'server', targetId: serverId, ip, metadata: { backupId, ...dto } });
    return this.dto(u);
  }

  private async owned(serverId: string, backupId: string) {
    const b = await this.prisma.backup.findFirst({ where: { id: backupId, serverId }, include: { destination: true } });
    if (!b) throw new NotFoundException('Backup not found');
    return b;
  }

  async restore(serverId: string, backupId: string, dto: RestoreBackupDto, adminId: string, ip: string | null) {
    const s = await this.servers.getFull(serverId);
    const b = await this.owned(serverId, backupId);
    if (b.status !== 'SUCCEEDED' || !b.sha256) throw new ConflictException('Only a finished, successful backup can be restored');
    if (!['OFFLINE', 'CRASHED', 'ERROR'].includes(s.state) || this.servers.isBusy(serverId)) throw new ConflictException('Stop the server before restoring a backup');
    if (!b.localPresent && !b.destination) throw new ConflictException('This backup is no longer stored anywhere');
    if (await this.prisma.backup.findFirst({ where: { serverId, status: { in: [...ACTIVE] } } })) throw new ConflictException('Another backup operation is already running for this server');
    await this.nodes.assertProtocol(s.node);

    let snapshot: { id: string } | null = null;
    if (dto.snapshotFirst !== false) {
      snapshot = await this.createAndWait(serverId, { name: `before-restore-${new Date().toISOString().slice(0, 16).replace('T', ' ')}` }, adminId, ip, 'pre-restore');
    }
    await this.prisma.backup.update({ where: { id: b.id }, data: { status: 'RESTORING', progress: 0, error: null } });
    try {
      const r = await this.nodes.client(s.node).request<{ jobId: string }>('POST', `/v1/servers/${serverId}/backups/${b.id}/restore`, {
        sha256: b.sha256, maxBytes: s.diskMb * MIB * 2 + 1024 * MIB, diskMb: s.diskMb, ...(b.destination && b.remoteKey ? { s3: this.s3Of(b.destination), key: b.remoteKey } : {}),
      });
      await this.prisma.backup.update({ where: { id: b.id }, data: { daemonJobId: r.jobId } });
    } catch (e) {
      await this.prisma.backup.update({ where: { id: b.id }, data: { status: 'SUCCEEDED', error: `Last restore failed: ${(e as Error).message}` } });
      throw this.mapError(e);
    }
    await this.audit.record({ adminId, action: 'backup.restore_start', targetType: 'server', targetId: serverId, ip, metadata: { backupId, snapshot: snapshot?.id } });
    return { backup: this.dto(await this.owned(serverId, backupId)), safetyBackupId: snapshot?.id ?? null };
  }

  async download(serverId: string, backupId: string, res: Response, adminId: string, ip: string | null) {
    const s = await this.servers.getFull(serverId);
    const b = await this.owned(serverId, backupId);
    if (b.status !== 'SUCCEEDED') throw new ConflictException('The backup is not finished');
    if (!b.localPresent) throw new ConflictException('This backup is stored only in S3. Download it from your bucket, or restore it.');
    const fileName = `${s.name.replace(/[^\w.-]+/g, '_')}-${b.createdAt.toISOString().slice(0, 16).replace(/[T:]/g, '-')}.tar.gz`;
    await this.nodes.client(s.node).stream('GET', `/v1/servers/${serverId}/backups/${b.id}/download`, async (up) => {
      res.status(200).set({ 'Content-Type': 'application/gzip', 'Content-Length': up.headers['content-length'] ?? '', 'Content-Disposition': `attachment; filename="${fileName}"` });
      await new Promise<void>((resolve) => { up.pipe(res); up.on('end', resolve); up.on('error', resolve); res.on('close', resolve); });
    }).catch((e) => { throw this.mapError(e); });
    await this.audit.record({ adminId, action: 'backup.download', targetType: 'server', targetId: serverId, ip, metadata: { backupId } });
  }

  async remove(serverId: string, backupId: string, adminId: string | null, ip: string | null, force = false) {
    const s = await this.servers.getFull(serverId);
    const b = await this.owned(serverId, backupId);
    if (b.locked) throw new ConflictException('This backup is locked. Unlock it first.');
    if (b.status === 'RUNNING' || b.status === 'RESTORING' || b.status === 'PENDING') throw new ConflictException('This backup is in use');
    try {
      await this.nodes.client(s.node).request('POST', `/v1/servers/${serverId}/backups/${b.id}/delete`, { ...(b.destination && b.remoteKey ? { s3: this.s3Of(b.destination), key: b.remoteKey } : {}) });
    } catch (e) {
      if (!force) throw new BadGatewayException(`Could not delete the stored archive (${(e as Error).message}). Try again, or force the removal of the record.`);
      this.log.warn(`forced removal of backup ${backupId}: ${(e as Error).message}`);
    }
    await this.prisma.backup.delete({ where: { id: b.id } });
    await this.audit.record({ adminId, action: 'backup.delete', targetType: 'server', targetId: serverId, ip, metadata: { backupId, name: b.name, forced: force } });
  }

  async setRetention(serverId: string, count: number, days: number, adminId: string, ip: string | null) {
    await this.servers.getFull(serverId);
    await this.prisma.server.update({ where: { id: serverId }, data: { backupRetainCount: count, backupRetainDays: days } });
    await this.audit.record({ adminId, action: 'backup.retention', targetType: 'server', targetId: serverId, ip, metadata: { count, days } });
    await this.applyRetention(serverId);
    return { backupRetainCount: count, backupRetainDays: days };
  }

  /** Deletes the oldest unlocked backups beyond the count/age limits. The newest successful backup is never removed. */
  async applyRetention(serverId: string) {
    const s = await this.prisma.server.findUnique({ where: { id: serverId }, select: { backupRetainCount: true, backupRetainDays: true } });
    if (!s) return;
    const ok = await this.prisma.backup.findMany({ where: { serverId, status: 'SUCCEEDED' }, orderBy: { createdAt: 'desc' } });
    const unlocked = ok.filter((b) => !b.locked);
    const doomed = new Set<string>();
    if (s.backupRetainCount > 0) unlocked.slice(s.backupRetainCount).forEach((b) => doomed.add(b.id));
    if (s.backupRetainDays > 0) {
      const cutoff = Date.now() - s.backupRetainDays * 86_400_000;
      unlocked.forEach((b) => { if (b.createdAt.getTime() < cutoff) doomed.add(b.id); });
    }
    if (ok[0]) doomed.delete(ok[0].id);
    for (const id of doomed) {
      await this.remove(serverId, id, null, null, false).catch((e) => this.log.warn(`retention could not delete ${id}: ${(e as Error).message}`));
    }
  }
}
