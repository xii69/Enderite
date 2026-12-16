import { BadGatewayException, BadRequestException, ConflictException, GatewayTimeoutException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { ENV, Env } from '../config/env';
import { AuditService } from '../audit/audit.service';
import { PROTOCOL_MODS_TRANSFER } from '../nodes/daemon.client';
import { NodesService } from '../nodes/nodes.service';
import { FilesService, mapDaemonError } from '../servers/files.service';
import { ServersService } from '../servers/servers.service';
import { TtlCache } from '../software/http';
import { UpstreamError } from '../software/types';
import { ModrinthModpacks, packLoaderFor, packMismatch } from './modpacks';

const STOPPED = ['OFFLINE', 'CRASHED', 'ERROR'];
const JOB_TIMEOUT_MS = 30 * 60_000;
interface DaemonJob { status: 'running' | 'succeeded' | 'failed'; progress: number; error?: string; sha256?: string; verified: boolean }
export interface ModpackRecordDto { projectId: string; versionId: string; name: string; versionName: string; mcVersion: string; loader: string; files: string[]; installedAt: string }

@Injectable()
export class ModpacksService {
  private readonly repo: ModrinthModpacks;
  private readonly cache = new TtlCache(2 * 60_000);
  /** Progress of the install running for a server (in memory; the daemon job is the source of truth). */
  private readonly running = new Map<string, { state: 'running' | 'succeeded' | 'failed'; progress: number; error?: string; name?: string }>();

  constructor(
    private readonly servers: ServersService, private readonly nodes: NodesService, private readonly files: FilesService,
    private readonly audit: AuditService, @Inject(ENV) env: Env,
  ) { this.repo = new ModrinthModpacks(env.upstream.modrinthApi); }

  private async upstream<T>(f: () => Promise<T>): Promise<T> {
    try { return await f(); } catch (e) { if (e instanceof UpstreamError) throw new BadGatewayException(e.message); throw e; }
  }

  private async ctx(serverId: string) {
    const s = await this.servers.getFull(serverId);
    const loader = packLoaderFor(s.software);
    if (!loader) throw new BadRequestException('Modpacks run on Fabric, Forge or NeoForge servers.');
    return { s, loader };
  }

  async search(serverId: string, q: string, offset: number, includeIncompatible: boolean) {
    const { s, loader } = await this.ctx(serverId);
    const mc = includeIncompatible ? undefined : s.mcVersion;
    const r = await this.upstream(() => this.cache.get(`s:${loader}:${mc}:${q}:${offset}`, () => this.repo.search(q, { loader, mcVersion: mc, limit: 20, offset })));
    return { query: q, offset, total: r.total, minecraftVersion: s.mcVersion, loader, hits: r.hits };
  }

  async versions(serverId: string, projectId: string, all: boolean) {
    const { s, loader } = await this.ctx(serverId);
    const list = await this.upstream(() => this.cache.get(`v:${projectId}`, () => this.repo.versions(projectId, {})));
    return list.map((v) => ({ ...v, problem: packMismatch(v, s.software, s.mcVersion) })).filter((v) => all || (v.problem === null && loader));
  }

  /** What the last install placed (read from the record the daemon leaves in the server directory), or null. */
  async current(serverId: string): Promise<ModpackRecordDto | null> {
    await this.ctx(serverId);
    try {
      const r = await this.files.read(serverId, '.enderite-modpack.json');
      const j = JSON.parse(r.content) as ModpackRecordDto;
      return typeof j.projectId === 'string' && Array.isArray(j.files) ? { ...j, files: j.files } : null;
    } catch { return null; }
  }

  status(serverId: string) { return this.running.get(serverId) ?? null; }

  async install(serverId: string, dto: { projectId: string; versionId: string }, adminId: string, ip: string | null) {
    const { s, loader } = await this.ctx(serverId);
    if (!STOPPED.includes(s.state)) throw new ConflictException('Stop the server before installing a modpack');
    if (this.running.get(serverId)?.state === 'running') throw new ConflictException('A modpack is already being installed on this server');
    if (!(await this.servers.serialize(s)).hasJar) throw new ConflictException('Finish installing the server software first');
    await this.nodes.assertProtocol(s.node, PROTOCOL_MODS_TRANSFER, 'installing modpacks');
    const list = await this.upstream(() => this.repo.versions(dto.projectId, {}));
    const v = list.find((x) => x.versionId === dto.versionId);
    if (!v) throw new NotFoundException('That version does not exist for this modpack');
    const problem = packMismatch(v, s.software, s.mcVersion);
    if (problem) throw new ConflictException(problem);
    if (!v.file) throw new ConflictException(`${v.versionName} cannot be installed: ${v.unavailableReason ?? 'no downloadable file'}`);

    const client = this.nodes.client(s.node);
    const started = await client.request<{ jobId: string }>('POST', `/v1/servers/${serverId}/modpack`, {
      url: v.file.url, algo: 'sha512', hash: v.file.sha512, mcVersion: s.mcVersion, loader, projectId: dto.projectId, versionId: v.versionId,
    }, { timeoutMs: 20_000 }).catch((e) => { throw mapDaemonError(e); });
    const st: { state: 'running' | 'succeeded' | 'failed'; progress: number; error?: string; name?: string } = { state: 'running', progress: 0, name: v.versionName };
    this.running.set(serverId, st);
    void this.watch(client, serverId, started.jobId, st, { adminId, ip, projectId: dto.projectId, versionId: v.versionId, name: v.versionName });
    return { started: true, versionName: v.versionName };
  }

  private async watch(client: ReturnType<NodesService['client']>, serverId: string, jobId: string, st: { state: 'running' | 'succeeded' | 'failed'; progress: number; error?: string }, a: { adminId: string; ip: string | null; projectId: string; versionId: string; name: string }) {
    const end = Date.now() + JOB_TIMEOUT_MS;
    try {
      while (Date.now() < end) {
        const j = await client.request<DaemonJob>('GET', `/v1/jobs/${jobId}`);
        st.progress = j.progress;
        if (j.status !== 'running') {
          if (j.status === 'failed') { st.state = 'failed'; st.error = j.error ?? 'unknown error'; } else { st.state = 'succeeded'; st.progress = 100; }
          break;
        }
        await new Promise((r) => setTimeout(r, 1000));
      }
      if (st.state === 'running') { st.state = 'failed'; st.error = new GatewayTimeoutException('The modpack install is taking too long').message; }
    } catch (e) {
      st.state = 'failed'; st.error = `Lost contact with the node: ${(e as Error).message}`;
    }
    await this.audit.record({ adminId: a.adminId, action: 'server.modpack', targetType: 'server', targetId: serverId, ip: a.ip, success: st.state === 'succeeded', metadata: { projectId: a.projectId, versionId: a.versionId, version: a.name, ...(st.error ? { error: st.error } : {}) } });
  }
}
