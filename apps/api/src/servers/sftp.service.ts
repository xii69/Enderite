import { ConflictException, Injectable } from '@nestjs/common';
import type { Node } from '@prisma/client';
import type { SftpDto, SftpResultDto } from '@enderite/shared';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { PROTOCOL_SFTP } from '../nodes/daemon.client';
import { NodesService } from '../nodes/nodes.service';
import { ServersService } from './servers.service';
import { mapDaemonError } from './files.service';
import { SftpNodeStatus, Verifier, generateSftpPassword, makeVerifier, sftpHost, sftpPasswordProblem, sftpUnavailableReason, sftpUsername } from './sftp';
import { BadRequestException } from '@nestjs/common';

interface DaemonAccount { configured: boolean; username?: string; readOnly?: boolean; lastLoginAt?: string; lastLoginIp?: string }

/** The built-in SFTP account of a server: kept here as a password verifier, mirrored to the node that serves it. */
@Injectable()
export class SftpService {
  constructor(private readonly prisma: PrismaService, private readonly servers: ServersService, private readonly nodes: NodesService, private readonly audit: AuditService) {}

  /** Asks the node itself (not the last poll): what protocol it speaks and whether it serves SFTP. */
  private async probe(node: Node): Promise<{ protocol: number | null; status: SftpNodeStatus | null; reason: string | null }> {
    const c = this.nodes.client(node);
    let protocol: number | null = null;
    try { const h = await c.request<{ protocol?: unknown }>('GET', '/v1/health', undefined, { timeoutMs: 5_000 }); protocol = typeof h.protocol === 'number' ? h.protocol : 0; } catch { /* unreachable */ }
    let status: SftpNodeStatus | null = null;
    if (protocol !== null && protocol >= PROTOCOL_SFTP) { try { status = await c.request<SftpNodeStatus>('GET', '/v1/sftp', undefined, { timeoutMs: 5_000 }); } catch { /* treated as unreachable */ } }
    return { protocol, status, reason: sftpUnavailableReason(protocol, status, PROTOCOL_SFTP) };
  }

  private push(node: Node, serverId: string, username: string, readOnly: boolean, v: Verifier) {
    return this.nodes.client(node).request('PUT', `/v1/servers/${serverId}/sftp`, { username, readOnly, iterations: v.iterations, salt: v.salt, hash: v.hash }, { timeoutMs: 10_000 }).catch((e) => { throw mapDaemonError(e); });
  }

  private dropOnNode(node: Node, serverId: string) {
    return this.nodes.client(node).request('DELETE', `/v1/servers/${serverId}/sftp`, undefined, { timeoutMs: 10_000 }).catch((e) => { throw mapDaemonError(e); });
  }

  async get(id: string, requestHost: string | null): Promise<SftpDto> {
    const s = await this.servers.getFull(id);
    const row = await this.prisma.serverSftp.findUnique({ where: { serverId: id } });
    const { status, reason } = await this.probe(s.node);
    let seen: DaemonAccount | null = null;
    if (row?.enabled && !reason) seen = await this.nodes.client(s.node).request<DaemonAccount>('GET', `/v1/servers/${id}/sftp`, undefined, { timeoutMs: 5_000 }).catch(() => null);
    return {
      available: reason === null, unavailableReason: reason,
      enabled: !!row?.enabled, readOnly: row?.readOnly ?? false, username: row?.username ?? null,
      host: reason === null ? sftpHost(s.node, requestHost) : null, port: status?.listening ? status.port : null,
      hostKeyFingerprint: status?.listening ? status.hostKeyFingerprint : null,
      passwordSetAt: row?.passwordSetAt.toISOString() ?? null,
      lastLoginAt: seen?.configured && seen.lastLoginAt ? seen.lastLoginAt : null, lastLoginIp: seen?.configured && seen.lastLoginIp ? seen.lastLoginIp : null,
    };
  }

  private async result(id: string, requestHost: string | null, password: string | null): Promise<SftpResultDto> { return { ...(await this.get(id, requestHost)), password }; }

  private async requireAvailable(node: Node) {
    const { reason } = await this.probe(node);
    if (reason) throw new ConflictException(reason);
  }

  /** Turn the account on or off, or switch it between read-write and read-only. Turning it on the first time makes the password. */
  async configure(id: string, dto: { enabled: boolean; readOnly?: boolean }, adminId: string, ip: string | null, requestHost: string | null): Promise<SftpResultDto> {
    const s = await this.servers.getFull(id);
    const row = await this.prisma.serverSftp.findUnique({ where: { serverId: id } });
    if (!dto.enabled) {
      if (row?.enabled) {
        await this.dropOnNode(s.node, id);
        await this.prisma.serverSftp.update({ where: { serverId: id }, data: { enabled: false } });
        await this.audit.record({ adminId, action: 'sftp.disable', targetType: 'server', targetId: id, ip, metadata: { name: s.name } });
      }
      return this.result(id, requestHost, null);
    }
    await this.requireAvailable(s.node);
    const readOnly = dto.readOnly ?? row?.readOnly ?? false;
    if (!row) {
      let username = '';
      for (let attempt = 0; attempt < 6; attempt++) {
        username = sftpUsername(s.name, id, attempt);
        if (!(await this.prisma.serverSftp.findUnique({ where: { username } }))) break;
        if (attempt === 5) throw new ConflictException('Could not find a free SFTP user name for this server');
      }
      const password = generateSftpPassword();
      const v = await makeVerifier(password);
      await this.push(s.node, id, username, readOnly, v);
      await this.prisma.serverSftp.create({ data: { serverId: id, username, readOnly, ...v } });
      await this.audit.record({ adminId, action: 'sftp.enable', targetType: 'server', targetId: id, ip, metadata: { name: s.name, readOnly } });
      return this.result(id, requestHost, password);
    }
    if (row.enabled && row.readOnly === readOnly) return this.result(id, requestHost, null);
    await this.push(s.node, id, row.username, readOnly, row);
    await this.prisma.serverSftp.update({ where: { serverId: id }, data: { enabled: true, readOnly } });
    await this.audit.record({ adminId, action: row.enabled ? 'sftp.mode' : 'sftp.enable', targetType: 'server', targetId: id, ip, metadata: { name: s.name, readOnly } });
    return this.result(id, requestHost, null);
  }

  /** A new password: the one given, or a generated one that is returned (once). */
  async setPassword(id: string, password: string | undefined, adminId: string, ip: string | null, requestHost: string | null): Promise<SftpResultDto> {
    const s = await this.servers.getFull(id);
    const row = await this.prisma.serverSftp.findUnique({ where: { serverId: id } });
    if (!row?.enabled) throw new ConflictException('Turn SFTP on for this server first');
    if (password !== undefined) { const problem = sftpPasswordProblem(password); if (problem) throw new BadRequestException(problem); }
    await this.requireAvailable(s.node);
    const pw = password ?? generateSftpPassword();
    const v = await makeVerifier(pw);
    await this.push(s.node, id, row.username, row.readOnly, v);
    await this.prisma.serverSftp.update({ where: { serverId: id }, data: { ...v, passwordSetAt: new Date() } });
    await this.audit.record({ adminId, action: 'sftp.password', targetType: 'server', targetId: id, ip, metadata: { name: s.name, generated: password === undefined } });
    return this.result(id, requestHost, password === undefined ? pw : null);
  }

  /** Remove the account altogether (a new one gets a new password). */
  async remove(id: string, adminId: string, ip: string | null) {
    const s = await this.servers.getFull(id);
    const row = await this.prisma.serverSftp.findUnique({ where: { serverId: id } });
    if (!row) return { ok: true };
    if (row.enabled) await this.dropOnNode(s.node, id);
    await this.prisma.serverSftp.delete({ where: { serverId: id } });
    await this.audit.record({ adminId, action: 'sftp.remove', targetType: 'server', targetId: id, ip, metadata: { name: s.name } });
    return { ok: true };
  }

  /** After a server moved: give the new node the account (the old node dropped it when the old copy was deleted). Returns a note when it could not. */
  async syncTo(serverId: string, node: Node): Promise<string | null> {
    const row = await this.prisma.serverSftp.findUnique({ where: { serverId } });
    if (!row?.enabled) return null;
    const { reason } = await this.probe(node);
    if (reason) {
      await this.prisma.serverSftp.update({ where: { serverId }, data: { enabled: false } });
      return `SFTP was turned off for this server because ${node.name} cannot serve it: ${reason}`;
    }
    try { await this.push(node, serverId, row.username, row.readOnly, row); return null; } catch (e) {
      await this.prisma.serverSftp.update({ where: { serverId }, data: { enabled: false } });
      return `SFTP was turned off for this server: ${node.name} did not accept the account (${(e as Error).message})`;
    }
  }
}
