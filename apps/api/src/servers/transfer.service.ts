import { SftpService } from './sftp.service';
import { BadGatewayException, ConflictException, Inject, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import { createWriteStream } from 'node:fs';
import { mkdir, rm, stat, statfs } from 'node:fs/promises';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import type { Node } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { NodesService } from '../nodes/nodes.service';
import { PROTOCOL_MODS_TRANSFER } from '../nodes/daemon.client';
import { AuditService } from '../audit/audit.service';
import { ENV, type Env } from '../config/env';
import { ServersService } from './servers.service';
import { resolveBindIp } from './ports';
import { STEP_LABEL, TransferStatus, planPorts, transferSpaceNeeded } from './transfer';
import type { TransferDto } from './servers.dto';

interface DaemonJob { status: 'running' | 'succeeded' | 'failed'; progress: number; error?: string; sha256?: string; size?: number }
const MIB = 1024 * 1024;
const JOB_TIMEOUT_MS = 6 * 3600_000;
const STOPPED = ['OFFLINE', 'CRASHED', 'ERROR'];

class TransferFailure extends Error {}

@Injectable()
export class TransferService {
  private readonly log = new Logger(TransferService.name);
  private readonly status = new Map<string, TransferStatus>();

  constructor(
    private readonly prisma: PrismaService, private readonly nodes: NodesService, private readonly servers: ServersService,
    private readonly audit: AuditService, @Inject(ENV) private readonly env: Env, private readonly sftp: SftpService,
  ) {}

  get(serverId: string): TransferStatus | null { return this.status.get(serverId) ?? null; }

  /** Validates everything that can be validated up front, then moves the server in the background. */
  async start(serverId: string, dto: TransferDto, adminId: string, ip: string | null): Promise<TransferStatus> {
    const s = await this.servers.getFull(serverId);
    const target = await this.nodes.get(dto.targetNodeId).catch(() => { throw new NotFoundException('Target node not found'); });
    if (target.id === s.nodeId) throw new ConflictException('The server is already on that node');
    if (!STOPPED.includes(s.state)) throw new ConflictException('Stop the server before moving it');
    if (this.status.get(serverId)?.state === 'running') throw new ConflictException('This server is already being moved');
    await this.nodes.assertProtocol(s.node, PROTOCOL_MODS_TRANSFER, 'moving servers between nodes');
    await this.nodes.assertProtocol(target, PROTOCOL_MODS_TRANSFER, 'moving servers between nodes');
    await this.nodes.assertAccepts(target, { memoryMb: s.memoryMb, diskMb: s.diskMb });
    if (s.javaRuntime && !(await this.equivalentRuntime(s.javaRuntime, target.id))) {
      throw new ConflictException(`This server runs on ${s.javaRuntime.name} (Java ${s.javaRuntime.major}), which is not installed on ${target.name}. Install the same vendor and Java version there first (Java page), or switch the server to a stock Java.`);
    }
    if (s.node.status !== 'ONLINE') throw new ConflictException(`The current node "${s.node.name}" is ${s.node.status.toLowerCase()}; the server's files must be readable to move them`);
    if (await this.prisma.backup.count({ where: { serverId, status: { in: ['PENDING', 'RUNNING', 'RESTORING'] } } })) throw new ConflictException('A backup is running or being restored for this server; wait for it to finish');
    if (await this.prisma.installation.count({ where: { serverId, status: { in: ['PENDING', 'RUNNING'] } } })) throw new ConflictException('The server is still installing');
    if (!s.jarFileName || !(await this.servers.serialize(s)).hasJar) throw new ConflictException('This server has no JAR yet; finish its installation first');

    const lostBackups = await this.prisma.backup.findMany({ where: { serverId, localPresent: true, remoteKey: null, status: 'SUCCEEDED' }, select: { id: true, name: true } });
    if (lostBackups.length && !dto.discardLocalBackups) {
      throw new ConflictException(`${lostBackups.length} backup${lostBackups.length === 1 ? ' is' : 's are'} stored only on the old node (${lostBackups.slice(0, 3).map((b) => b.name).join(', ')}${lostBackups.length > 3 ? ', …' : ''}) and would be lost. Download them, or confirm with discardLocalBackups.`);
    }
    if (s.networks.length && !dto.dropNetworks) {
      throw new ConflictException(`Docker networks only exist on one node; this server would leave ${s.networks.length} network${s.networks.length === 1 ? '' : 's'} behind. Confirm with dropNetworks.`);
    }

    const st: TransferStatus = { state: 'running', step: 'checking', percent: null, fromNode: s.node.name, toNode: target.name, startedAt: new Date().toISOString(), notes: [] };
    const release = this.servers.holdBusy(serverId);
    this.status.set(serverId, st);
    await this.audit.record({ adminId, action: 'server.transfer.start', targetType: 'server', targetId: serverId, ip, metadata: { from: s.node.name, to: target.name } });
    void this.run(serverId, s.node, target, dto, st, adminId, ip).finally(release);
    return st;
  }

  /** The runtime a server moves onto: same vendor and Java major, ready on the target node. */
  private equivalentRuntime(rt: { vendor: string; major: number }, nodeId: string) {
    return this.prisma.javaRuntime.findFirst({ where: { nodeId, vendor: rt.vendor, major: rt.major, status: 'READY' }, orderBy: { createdAt: 'asc' } });
  }

  /** Test hook: runs when a step begins (used to inject failures). Undefined in production. */
  testHook?: (step: TransferStatus['step']) => Promise<void>;
  private async step(st: TransferStatus, step: TransferStatus['step'], percent: number | null = null) { st.step = step; st.percent = percent; await this.testHook?.(step); }

  private async waitJob(node: Node, jobId: string, st: TransferStatus): Promise<DaemonJob> {
    const client = this.nodes.client(node);
    const end = Date.now() + JOB_TIMEOUT_MS;
    for (;;) {
      const j = await client.request<DaemonJob>('GET', `/v1/jobs/${jobId}`, undefined, { timeoutMs: 20_000 });
      st.percent = j.progress ?? null;
      if (j.status === 'succeeded') return j;
      if (j.status === 'failed') throw new TransferFailure(j.error ?? 'the node reported a failure');
      if (Date.now() > end) throw new TransferFailure('timed out waiting for the node');
      await new Promise((r) => setTimeout(r, 1500));
    }
  }

  private async run(serverId: string, from: Node, to: Node, dto: TransferDto, st: TransferStatus, adminId: string, ip: string | null) {
    const bid = randomUUID();
    const dir = join(this.env.transferDir, `enderite-transfer-${serverId}`);
    const file = join(dir, `${bid}.tar.gz`);
    const src = this.nodes.client(from), dst = this.nodes.client(to);
    let createdOnTarget = false, archiveOnSource = false, archiveOnTarget = false;
    const t0 = Date.now();
    try {
      const s = await this.servers.getFull(serverId);

      // 1. archive on the old node
      await this.step(st, 'archiving');
      const job = await src.request<{ jobId: string }>('POST', `/v1/servers/${serverId}/backups`, { backupId: bid, exclude: [], keepLocal: true }, { timeoutMs: 60_000 });
      archiveOnSource = true;
      const made = await this.waitJob(from, job.jobId, st);
      const sha = made.sha256;
      if (!sha || sha.length !== 64) throw new TransferFailure('the old node did not report a checksum for the archive');
      const size = Number(made.size ?? 0);
      st.bytes = size;

      // 2. copy to the panel host (space checked first)
      await mkdir(dir, { recursive: true, mode: 0o700 });
      const free = await statfs(dir);
      if (free.bavail * free.bsize < transferSpaceNeeded(size)) throw new TransferFailure(`the panel host needs about ${Math.ceil(transferSpaceNeeded(size) / MIB)} MiB free in ${this.env.transferDir} to carry the archive (set ENDERITE_TRANSFER_DIR to a larger disk)`);
      await this.step(st, 'downloading', 0);
      const h = createHash('sha256');
      let got = 0;
      // stream() resolves as soon as the response closes, which can be before the file is flushed: wait for the write itself.
      let written: Promise<void> | null = null;
      await src.stream('GET', `/v1/servers/${serverId}/backups/${bid}/download`, (res) => {
        res.on('data', (c: Buffer) => { h.update(c); got += c.length; st.percent = size ? Math.min(99, Math.floor((got / size) * 100)) : null; });
        written = pipeline(res, createWriteStream(file, { mode: 0o600 }));
        written.catch(() => undefined);
        return written;
      }, { connectTimeoutMs: 60_000 });
      if (!written) throw new TransferFailure('the old node did not send the archive');
      await written;
      if (h.digest('hex') !== sha || (await stat(file)).size !== size) throw new TransferFailure('the archive was damaged on the way to the panel host (checksum mismatch)');

      // 3. new node: make sure the Java image exists (the install job pulls it)
      await this.step(st, 'preparing');
      const prep = await dst.request<{ jobId: string }>('POST', `/v1/servers/${serverId}/install`, { kind: 'prepare', image: s.javaImage, fileName: s.jarFileName, eula: s.eulaAccepted, properties: {} }, { timeoutMs: 60_000 });
      createdOnTarget = true;
      await this.waitJob(to, prep.jobId, st);

      // 4. send the archive
      await this.step(st, 'uploading', null);
      archiveOnTarget = true;
      await dst.request('PUT', `/v1/servers/${serverId}/backups/${bid}/upload`, undefined, { timeoutMs: JOB_TIMEOUT_MS, stream: { path: file, size, sha256: sha } });

      // 5. unpack there
      await this.step(st, 'restoring', 0);
      const rj = await dst.request<{ jobId: string }>('POST', `/v1/servers/${serverId}/backups/${bid}/restore`, { sha256: sha, maxBytes: s.diskMb * MIB * 2 + 1024 * MIB, diskMb: s.diskMb }, { timeoutMs: 60_000 });
      await this.waitJob(to, rj.jobId, st);

      // 6. plan ports, create the container on the new node
      await this.step(st, 'starting-container');
      const oldPorts = s.ports.map((p) => ({ id: p.id, scope: p.scope, protocol: p.protocol, hostPort: p.hostPort, bindIp: p.bindIp, label: p.label, isPrimary: p.isPrimary }));
      const plan = planPorts(oldPorts, to.defaultBindIp, from.defaultBindIp);
      for (const p of plan) if (p.note) st.notes.push(p.note);
      // The ports the container will publish. A free host port is searched on the new node (the old number is kept when it is free).
      const oldLocalFiles = (await this.prisma.backup.findMany({ where: { serverId, localPresent: true }, select: { id: true } })).map((b) => b.id);
      const chosen = await this.prisma.$transaction(async (tx) => {
        const out: { id: string; hostPort: number | null; bindIp: string | null }[] = [];
        for (const p of plan) {
          const row = s.ports.find((x) => x.id === p.id)!;
          if (!p.bindIp) { out.push({ id: p.id, hostPort: null, bindIp: null }); continue; }
          let hp: number;
          try { hp = await this.servers.allocatePort(tx, to, p.bindIp, p.wantHostPort ?? undefined, row.protocol); }
          catch { hp = await this.servers.allocatePort(tx, to, p.bindIp, undefined, row.protocol); if (p.wantHostPort) st.notes.push(`${row.label ?? 'port'} ${p.wantHostPort}/${row.protocol.toLowerCase()} is taken on ${to.name}; it now uses ${hp}`); }
          out.push({ id: p.id, hostPort: hp, bindIp: p.bindIp });
        }
        return out;
      }, { timeout: 120_000 });
      const specPorts = s.ports.map((p) => { const c = chosen.find((x) => x.id === p.id)!; return { protocol: p.protocol, containerPort: p.containerPort, hostPort: c.hostPort, bindIp: c.bindIp }; });
      const targetRuntime = s.javaRuntime ? await this.equivalentRuntime(s.javaRuntime, to.id) : null;
      if (s.javaRuntime && !targetRuntime) throw new TransferFailure(`${s.javaRuntime.name} is no longer installed on ${to.name}`);
      await dst.request('PUT', `/v1/servers/${serverId}`, this.servers.buildSpec({ ...s, javaRuntimeId: targetRuntime?.id ?? null }, to, specPorts, []), { timeoutMs: 120_000 });

      // 7. switch the database over in one transaction
      await this.step(st, 'switching');
      await this.prisma.$transaction(async (tx) => {
        for (const c of chosen) {
          const row = s.ports.find((x) => x.id === c.id)!;
          if (c.hostPort !== null && c.bindIp !== null) await this.servers.allocatePort(tx, to, c.bindIp, c.hostPort, row.protocol, c.id); // re-checks that nobody took it meanwhile
          await tx.portAllocation.update({ where: { id: c.id }, data: { nodeId: to.id, hostPort: c.hostPort, bindIp: c.bindIp, scope: plan.find((p) => p.id === c.id)!.scope } });
        }
        await tx.serverNetwork.deleteMany({ where: { serverId } });
        if (dto.discardLocalBackups) await tx.backup.deleteMany({ where: { serverId, localPresent: true, remoteKey: null } });
        await tx.backup.updateMany({ where: { serverId, localPresent: true, remoteKey: { not: null } }, data: { localPresent: false } });
        await tx.server.update({ where: { id: serverId }, data: { nodeId: to.id, javaRuntimeId: targetRuntime?.id ?? null, state: 'OFFLINE', desiredRunning: false, lastError: null } });
      }, { timeout: 120_000 });
      this.servers.live.delete(serverId);
      createdOnTarget = false; // the target is now the real home: failures below must not remove it
      const sftpNote = await this.sftp.syncTo(serverId, to).catch((e) => `the SFTP account could not be moved: ${(e as Error).message}`);
      if (sftpNote) st.notes.push(sftpNote);

      // 8. clean up (failures here are reported, not fatal: the server already lives on the new node)
      await this.step(st, 'cleaning-up');
      await dst.request('POST', `/v1/servers/${serverId}/backups/${bid}/delete`, {}, { timeoutMs: 120_000 }).catch((e) => st.notes.push(`could not remove the transfer archive on ${to.name}: ${(e as Error).message}`));
      archiveOnTarget = false;
      await src.request('POST', `/v1/servers/${serverId}/backups/${bid}/delete`, {}, { timeoutMs: 120_000 }).catch((e) => st.notes.push(`could not remove the transfer archive on ${from.name}: ${(e as Error).message}`));
      archiveOnSource = false;
      // the node-local backup files stay behind on the old node (their rows were discarded or now point at S3 only)
      for (const old of oldLocalFiles) await src.request('POST', `/v1/servers/${serverId}/backups/${old}/delete`, {}, { timeoutMs: 120_000 }).catch((e) => st.notes.push(`could not remove a backup file on ${from.name}: ${(e as Error).message}`));
      await src.request('DELETE', `/v1/servers/${serverId}?purge=1`, undefined, { timeoutMs: 300_000 }).catch((e) => st.notes.push(`the old copy on ${from.name} could not be removed (${(e as Error).message}); delete the leftover directory by hand`));
      await rm(dir, { recursive: true, force: true });

      st.state = 'succeeded'; await this.step(st, 'done'); st.percent = 100; st.finishedAt = new Date().toISOString();
      await this.audit.record({ adminId, action: 'server.transfer', targetType: 'server', targetId: serverId, ip, metadata: { from: from.name, to: to.name, bytes: size, seconds: Math.round((Date.now() - t0) / 1000), notes: st.notes } });
    } catch (e) {
      const msg = e instanceof TransferFailure ? e.message : e instanceof BadGatewayException ? e.message : (e as Error).message;
      this.log.warn(`transfer of ${serverId} failed in step ${st.step}: ${msg}`);
      st.state = 'failed'; st.error = `${STEP_LABEL[st.step]} failed: ${msg}`; st.finishedAt = new Date().toISOString(); st.percent = null;
      // Undo what the target received; the server itself never left the old node.
      if (createdOnTarget) await dst.request('DELETE', `/v1/servers/${serverId}?purge=1`, undefined, { timeoutMs: 300_000 }).catch((x) => st.notes.push(`could not remove the partial copy on ${to.name}: ${(x as Error).message}`));
      if (archiveOnTarget && !createdOnTarget) await dst.request('POST', `/v1/servers/${serverId}/backups/${bid}/delete`, {}, { timeoutMs: 120_000 }).catch(() => undefined);
      if (archiveOnSource) await src.request('POST', `/v1/servers/${serverId}/backups/${bid}/delete`, {}, { timeoutMs: 120_000 }).catch((x) => st.notes.push(`could not remove the transfer archive on ${from.name}: ${(x as Error).message}`));
      await rm(dir, { recursive: true, force: true }).catch(() => undefined);
      await this.audit.record({ adminId, action: 'server.transfer', targetType: 'server', targetId: serverId, ip, success: false, metadata: { from: from.name, to: to.name, step: st.step, error: msg } });
    }
  }
}
