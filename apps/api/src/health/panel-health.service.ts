import { Inject, Injectable } from '@nestjs/common';
import { statfs } from 'node:fs/promises';
import * as tls from 'node:tls';
import { PrismaService } from '../prisma/prisma.service';
import { Env, ENV } from '../config/env';
import { LATEST_DAEMON_PROTOCOL } from '../nodes/daemon.client';
import { backupSection, certSection, CertFact, daemonSection, diskSection, DiskFact, FailedBackup, FailedTask, Section, worst } from './panel-health';

/** The certificate a server presents, read without trusting it (we only want its dates). */
export function readCertificate(host: string, port: number, timeoutMs = 5000): Promise<{ notAfter: Date | null; error: string | null }> {
  return new Promise((resolve) => {
    let done = false;
    const finish = (r: { notAfter: Date | null; error: string | null }) => { if (!done) { done = true; socket.destroy(); resolve(r); } };
    const socket = tls.connect({ host, port, servername: /^[\d.]+$|:/.test(host) ? undefined : host, rejectUnauthorized: false, timeout: timeoutMs }, () => {
      const c = socket.getPeerCertificate();
      const d = c && c.valid_to ? new Date(c.valid_to) : null;
      finish(d && !Number.isNaN(d.getTime()) ? { notAfter: d, error: null } : { notAfter: null, error: 'the server sent no certificate dates' });
    });
    socket.on('timeout', () => finish({ notAfter: null, error: 'timed out' }));
    socket.on('error', (e) => finish({ notAfter: null, error: e.message }));
  });
}

@Injectable()
export class PanelHealthService {
  constructor(private readonly prisma: PrismaService, @Inject(ENV) private readonly env: Env) {}

  private async disks(): Promise<DiskFact[]> {
    const out: DiskFact[] = [];
    const nodes = await this.prisma.node.findMany({ select: { id: true, name: true } });
    const last = await this.prisma.nodeMetricSample.findMany({ where: { nodeId: { in: nodes.map((n) => n.id) } }, orderBy: { at: 'desc' }, distinct: ['nodeId'] });
    for (const n of nodes) {
      const s = last.find((x) => x.nodeId === n.id);
      if (s) out.push({ label: n.name, usedBytes: Number(s.diskUsedBytes), totalBytes: Number(s.diskTotalBytes), ageMin: (Date.now() - s.at.getTime()) / 60_000, href: '/nodes' });
    }
    // the machine the panel itself runs on (its database and backups of databases live here)
    try { const f = await statfs(this.env.databases.backupDir.startsWith('/') ? '/' : '.'); out.push({ label: 'Panel machine', usedBytes: (f.blocks - f.bfree) * f.bsize, totalBytes: f.blocks * f.bsize, ageMin: null }); } catch { /* not readable here: nothing to report */ }
    return out;
  }

  private async backups(visible: string[] | null): Promise<{ failed: FailedBackup[]; tasks: FailedTask[] }> {
    const mine = visible ? { serverId: { in: visible } } : {};
    const since = new Date(Date.now() - 14 * 86_400_000);
    // a server's newest finished backup decides: a failure followed by a success is history, not a problem
    const recent = await this.prisma.backup.findMany({ where: { ...mine, createdAt: { gte: since }, status: { in: ['FAILED', 'SUCCEEDED'] } }, orderBy: { createdAt: 'desc' }, select: { id: true, serverId: true, name: true, status: true, error: true, createdAt: true, finishedAt: true, server: { select: { name: true } } } });
    const seen = new Set<string>(); const failed: FailedBackup[] = [];
    for (const b of recent) { if (seen.has(b.serverId)) continue; seen.add(b.serverId); if (b.status === 'FAILED') failed.push({ serverId: b.serverId, serverName: b.server.name, name: b.name, at: b.finishedAt ?? b.createdAt, error: b.error }); }
    const bad = await this.prisma.scheduledTask.findMany({ where: { ...mine, enabled: true, lastStatus: { in: ['failed'] } }, select: { serverId: true, name: true, lastRunAt: true, lastError: true, server: { select: { name: true } } }, take: 50 });
    return { failed, tasks: bad.map((t) => ({ serverId: t.serverId, serverName: t.server.name, name: t.name, at: t.lastRunAt, error: t.lastError })) };
  }

  private async certs(): Promise<CertFact[]> {
    const todo: Array<{ label: string; host: string; port: number; href?: string }> = [];
    try { const u = new URL(this.env.panelOrigin); if (u.protocol === 'https:') todo.push({ label: 'Panel', host: u.hostname, port: Number(u.port) || 443 }); } catch { /* an unusable origin is not a certificate problem */ }
    for (const n of await this.prisma.node.findMany({ where: { scheme: 'https' }, select: { name: true, fqdn: true, port: true } })) todo.push({ label: `Node ${n.name}`, host: n.fqdn, port: n.port, href: '/nodes' });
    return Promise.all(todo.map(async (t) => ({ label: t.label, host: `${t.host}:${t.port}`, href: t.href, ...(await readCertificate(t.host, t.port)) })));
  }

  /** `visible`: the servers the caller may see (null: all); problems of other servers are left out. */
  async report(visible: string[] | null): Promise<{ generatedAt: string; level: Section['level']; sections: Section[] }> {
    const nodes = await this.prisma.node.findMany({ orderBy: { name: 'asc' } });
    const [disks, b, certs] = await Promise.all([this.disks(), this.backups(visible), this.certs()]);
    const sections = [
      daemonSection(nodes.map((n) => ({ id: n.id, name: n.name, status: n.status, protocol: n.daemonProtocol, version: n.daemonVersion, lastSeenAt: n.lastSeenAt, cordoned: n.cordoned })), LATEST_DAEMON_PROTOCOL),
      diskSection(disks), backupSection(b.failed, b.tasks), certSection(certs, new Date()),
    ];
    return { generatedAt: new Date().toISOString(), level: worst(sections.map((s) => s.level)), sections };
  }
}
