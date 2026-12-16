import { BadRequestException, ConflictException, Inject, Injectable, Logger, NotFoundException } from '@nestjs/common';
import type { JavaCatalogDto, JavaRuntimeDto, JavaVendor } from '@enderite/shared';
import type { JavaRuntime, Node } from '@prisma/client';
import { ENV, Env } from '../config/env';
import { PrismaService } from '../prisma/prisma.service';
import { NodesService } from '../nodes/nodes.service';
import { AuditService } from '../audit/audit.service';
import { PROTOCOL_JAVA } from '../nodes/daemon.client';
import { mapDaemonError } from '../servers/files.service';
import { JAVA_VENDORS } from '../software/java';
import type { InstallJavaDto } from './java.dto';

interface DaemonJob { status: 'running' | 'succeeded' | 'failed'; progress: number; error?: string; detail?: string; sha256?: string; size?: number }
interface Probed { major: number; version: string; versionText: string; sizeBytes: number; sha256: string; source: string }

const STOPPED = ['OFFLINE', 'CRASHED', 'ERROR'];
const JOB_TIMEOUT_MS = 45 * 60_000;
type Row = JavaRuntime & { node: Node; servers: { id: string; name: string; state: string }[] };

@Injectable()
export class JavaService {
  private readonly log = new Logger('Java');
  private readonly watching = new Set<string>();
  /** Test hook: poll interval of the job watcher. */
  pollMs = 1500;

  constructor(private readonly prisma: PrismaService, private readonly nodes: NodesService, private readonly audit: AuditService, @Inject(ENV) private readonly env: Env) {}

  catalog(): JavaCatalogDto {
    return { vendors: JAVA_VENDORS.map((v) => ({ id: v.id as JavaVendor, label: v.label, majors: [...v.majors], custom: v.custom })), baseImage: this.env.javaRuntimeBaseImage };
  }

  private dto(r: Row): JavaRuntimeDto {
    return {
      id: r.id, nodeId: r.nodeId, nodeName: r.node.name, vendor: r.vendor as JavaVendor, name: r.name, major: r.major, version: r.version, versionText: r.versionText,
      sourceUrl: r.sourceUrl, sha256: r.sha256, sizeBytes: r.sizeBytes === null ? null : Number(r.sizeBytes), status: r.status, progress: r.progress, error: r.error,
      usedBy: r.servers.map((s) => ({ id: s.id, name: s.name })), createdAt: r.createdAt.toISOString(),
    };
  }

  private readonly include = { node: true, servers: { select: { id: true, name: true, state: true } } } as const;

  async list(nodeId?: string): Promise<JavaRuntimeDto[]> {
    const rows = await this.prisma.javaRuntime.findMany({ where: nodeId ? { nodeId } : {}, orderBy: [{ createdAt: 'asc' }], include: this.include });
    for (const r of rows) if (r.status === 'INSTALLING' && !this.watching.has(r.id)) void this.watch(r.id); // picks up installs that were running when the API restarted
    return rows.map((r) => this.dto(r));
  }

  private async row(id: string): Promise<Row> {
    const r = await this.prisma.javaRuntime.findUnique({ where: { id }, include: this.include });
    if (!r) throw new NotFoundException('Java runtime not found');
    return r;
  }

  /** A READY runtime on the given node (used when a server chooses one). */
  async usable(id: string, nodeId: string): Promise<JavaRuntime> {
    const r = await this.prisma.javaRuntime.findUnique({ where: { id } });
    if (!r) throw new BadRequestException('That Java runtime does not exist');
    if (r.nodeId !== nodeId) throw new BadRequestException('That Java runtime is installed on a different node than this server');
    if (r.status !== 'READY' || !r.major) throw new ConflictException(`The Java runtime "${r.name}" is ${r.status === 'INSTALLING' ? 'still being installed' : 'not usable (installation failed)'}`);
    return r;
  }

  async install(dto: InstallJavaDto, adminId: string, ip: string | null): Promise<JavaRuntimeDto> {
    const node = await this.nodes.get(dto.nodeId).catch(() => { throw new NotFoundException('Node not found'); });
    await this.nodes.assertProtocol(node, PROTOCOL_JAVA, 'managed Java runtimes');
    const vendor = JAVA_VENDORS.find((v) => v.id === dto.vendor)!;
    const major = dto.vendor === 'CUSTOM' ? 0 : dto.major!;
    if (dto.vendor !== 'CUSTOM') {
      const dup = await this.prisma.javaRuntime.findFirst({ where: { nodeId: node.id, vendor: dto.vendor, major, status: { in: ['INSTALLING', 'READY'] } } });
      if (dup) throw new ConflictException(`${vendor.label} ${major} is already ${dup.status === 'READY' ? 'installed' : 'being installed'} on ${node.name}${dup.status === 'READY' ? '; use "Update" to fetch the newest release' : ''}`);
    }
    const name = dto.name ?? (dto.vendor === 'CUSTOM' ? new URL(dto.url!).hostname : `${vendor.label} ${major}`);
    const row = await this.prisma.javaRuntime.create({ data: { nodeId: node.id, vendor: dto.vendor, name, major, sourceUrl: dto.vendor === 'CUSTOM' ? dto.url! : null, sha256: dto.vendor === 'CUSTOM' ? dto.sha256!.toLowerCase() : null, status: 'INSTALLING' } });
    try { await this.begin(row, node); }
    catch (e) { await this.prisma.javaRuntime.delete({ where: { id: row.id } }).catch(() => undefined); throw e; }
    await this.audit.record({ adminId, action: 'java.install', targetType: 'java', targetId: row.id, ip, metadata: { node: node.name, vendor: dto.vendor, major: dto.major, url: dto.url } });
    return this.dto(await this.row(row.id));
  }

  /** Re-downloads the newest release (presets) or the same URL with the same checksum (custom), replacing the files. */
  async reinstall(id: string, adminId: string, ip: string | null): Promise<JavaRuntimeDto> {
    const r = await this.row(id);
    if (r.status === 'INSTALLING') throw new ConflictException('This runtime is already being installed');
    const running = r.servers.filter((s) => !STOPPED.includes(s.state));
    if (running.length) throw new ConflictException(`Stop ${running.map((s) => s.name).join(', ')} first: the runtime is replaced on disk`);
    await this.nodes.assertProtocol(r.node, PROTOCOL_JAVA, 'managed Java runtimes');
    await this.prisma.javaRuntime.update({ where: { id }, data: { status: 'INSTALLING', progress: 0, error: null } });
    try { await this.begin(r, r.node); }
    catch (e) { await this.prisma.javaRuntime.update({ where: { id }, data: { status: r.status, error: r.error } }); throw e; }
    await this.audit.record({ adminId, action: 'java.update', targetType: 'java', targetId: id, ip, metadata: { node: r.node.name, name: r.name } });
    return this.dto(await this.row(id));
  }

  async remove(id: string, adminId: string, ip: string | null): Promise<void> {
    const r = await this.row(id);
    if (r.status === 'INSTALLING') throw new ConflictException('This runtime is being installed; wait for it to finish');
    if (r.servers.length) throw new ConflictException(`Used by ${r.servers.map((s) => s.name).join(', ')}: switch those servers to another Java first`);
    try { await this.nodes.client(r.node).request('DELETE', `/v1/java/${id}`, undefined, { timeoutMs: 60_000 }); }
    catch (e) { if (r.status === 'READY') throw mapDaemonError(e); /* a failed install left nothing worth waiting for */ }
    await this.prisma.javaRuntime.delete({ where: { id } });
    await this.audit.record({ adminId, action: 'java.remove', targetType: 'java', targetId: id, ip, metadata: { node: r.node.name, name: r.name } });
  }

  private async begin(r: JavaRuntime, node: Node) {
    const body = { vendor: r.vendor.toLowerCase(), major: r.major, image: this.env.javaRuntimeBaseImage, url: r.vendor === 'CUSTOM' ? r.sourceUrl : undefined, sha256: r.vendor === 'CUSTOM' ? r.sha256 : undefined };
    const { jobId } = await this.nodes.client(node).request<{ jobId: string }>('PUT', `/v1/java/${r.id}`, body, { timeoutMs: 30_000 }).catch((e) => { throw mapDaemonError(e); });
    await this.prisma.javaRuntime.update({ where: { id: r.id }, data: { daemonJobId: jobId } });
    void this.watch(r.id);
  }

  private async fail(id: string, message: string) {
    await this.prisma.javaRuntime.update({ where: { id }, data: { status: 'FAILED', error: message } }).catch(() => undefined);
    await this.audit.record({ action: 'java.install', targetType: 'java', targetId: id, success: false, metadata: { error: message } });
  }

  private async watch(id: string) {
    if (this.watching.has(id)) return;
    this.watching.add(id);
    try {
      const end = Date.now() + JOB_TIMEOUT_MS;
      let lastProgress = -1;
      for (;;) {
        const r = await this.prisma.javaRuntime.findUnique({ where: { id }, include: { node: true } });
        if (!r || r.status !== 'INSTALLING' || !r.daemonJobId) return;
        let j: DaemonJob | null = null;
        try { j = await this.nodes.client(r.node).request<DaemonJob>('GET', `/v1/jobs/${r.daemonJobId}`, undefined, { timeoutMs: 20_000 }); }
        catch (e) {
          const code = (e as { statusCode?: number }).statusCode;
          if (code === 404) { await this.fail(id, 'The node lost track of this download (it was probably restarted). Try again.'); return; }
          // an unreachable node is retried until the time is up
        }
        if (j) {
          if (j.progress !== lastProgress) { lastProgress = j.progress; await this.prisma.javaRuntime.update({ where: { id }, data: { progress: j.progress } }); }
          if (j.status === 'failed') { await this.fail(id, j.error ?? 'The node reported a failure'); return; }
          if (j.status === 'succeeded') { await this.finish(id, j); return; }
        }
        if (Date.now() > end) { await this.fail(id, 'The download is taking too long; giving up'); return; }
        await new Promise((res) => setTimeout(res, this.pollMs));
      }
    } catch (e) { this.log.warn(`watching Java runtime ${id}: ${(e as Error).message}`); }
    finally { this.watching.delete(id); }
  }

  private async finish(id: string, j: DaemonJob) {
    let p: Probed;
    try {
      const d = JSON.parse(j.detail ?? '') as { major: number; version: string; versionText: string; sizeBytes: number; sha256: string; source: string };
      if (!Number.isInteger(d.major) || d.major < 6 || !d.version) throw new Error('incomplete');
      p = d;
    } catch { await this.fail(id, 'The node finished the download but did not report which Java it is'); return; }
    const r = await this.prisma.javaRuntime.findUnique({ where: { id } });
    if (!r) return;
    await this.prisma.javaRuntime.update({
      where: { id },
      data: { status: 'READY', progress: 100, error: null, major: p.major, version: p.version, versionText: p.versionText, sizeBytes: BigInt(p.sizeBytes), sha256: p.sha256, sourceUrl: p.source, ...(r.vendor === 'CUSTOM' && r.name === new URL(r.sourceUrl ?? 'https://x').hostname ? { name: `Java ${p.version}` } : {}) },
    });
    await this.audit.record({ action: 'java.install', targetType: 'java', targetId: id, metadata: { version: p.version, major: p.major } });
  }
}
