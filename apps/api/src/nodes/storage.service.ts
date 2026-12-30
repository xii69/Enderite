import { BadGatewayException, BadRequestException, ConflictException, Injectable } from '@nestjs/common';
import type { StorageDataRootDto, StorageDockerDto, StorageDto, StorageFilesystemDto, StorageItemDto, StorageNodeEntryDto, StorageScanDto, StorageScanResultDto } from '@enderite/shared';
import { AuditService } from '../audit/audit.service';
import { PrismaService } from '../prisma/prisma.service';
import { DaemonError, PROTOCOL_STORAGE, PROTOCOL_STORAGE_CLEANUP } from './daemon.client';
import { NodesService } from './nodes.service';

/** What the daemon answers (protocol 22); the API adds names and decides what is leftover. */
interface RawItem { id: string; bytes: number; files: number; count?: number; mounted?: boolean; imageBytes?: number; unreadable?: number }
interface RawDataRoot {
  path: string; servers: RawItem[] | null; backups: RawItem[] | null; services: RawItem[] | null; java: RawItem[] | null;
  console: { bytes: number; files: number }; import: StorageNodeEntryDto | null; quota: { bytes: number; files: number };
  other: { bytes: number; files: number; count: number }; physical: number;
}
interface RawScan {
  status: StorageScanDto['status']; phase?: string; seen: number; startedAt?: string; finishedAt?: string; error?: string;
  result?: { startedAt: string; finishedAt: string; partial: boolean; dataRoot: RawDataRoot | null; host?: StorageNodeEntryDto | null } | null;
}
interface RawStorage { dataRoot: string; filesystems: StorageFilesystemDto[] | null; docker?: StorageDockerDto; dockerError?: string; scan: RawScan }

/** Shapes the daemon's lists: names for known servers, "orphan" for folders no server of this panel owns. Pure, so it is tested alone. */
export function labelItems(items: RawItem[] | null, names: Map<string, string>, visible: Set<string> | null, opts: { orphans: boolean }): StorageItemDto[] {
  return (items ?? []).map((it) => {
    const known = names.has(it.id);
    const mayName = known && (visible === null || visible.has(it.id));
    return {
      ...it,
      name: mayName ? names.get(it.id)! : null,
      orphan: opts.orphans && !known,
    };
  });
}

export function shapeDataRoot(raw: RawDataRoot, names: Map<string, string>, visible: Set<string> | null, serviceNames: Map<string, string>, javaNames: Map<string, string>, visibleServices: Set<string> | null = null): StorageDataRootDto {
  return {
    path: raw.path,
    servers: labelItems(raw.servers, names, visible, { orphans: true }),
    backups: labelItems(raw.backups, names, visible, { orphans: true }),
    services: (raw.services ?? []).map((s) => ({ ...s, name: !visibleServices || visibleServices.has(s.id) ? serviceNames.get(s.id) ?? null : null, orphan: !serviceNames.has(s.id) })),
    java: (raw.java ?? []).map((s) => ({ ...s, name: javaNames.get(s.id) ?? null, orphan: !javaNames.has(s.id) })),
    console: raw.console, import: raw.import, quota: raw.quota, other: raw.other, physical: raw.physical,
  };
}

@Injectable()
export class StorageService {
  constructor(private readonly nodes: NodesService, private readonly prisma: PrismaService, private readonly audit: AuditService) {}

  private async daemon(nodeId: string) {
    const node = await this.nodes.get(nodeId);
    await this.nodes.assertProtocol(node, PROTOCOL_STORAGE, 'the storage analysis');
    return { node, client: this.nodes.client(node) };
  }

  private wrap(e: unknown): never {
    throw new BadGatewayException(e instanceof DaemonError ? e.message : 'The node did not answer');
  }

  /** visible: ids of the servers the administrator may see by name; null means all of them. */
  async get(nodeId: string, visible: string[] | null, visibleDbs: string[] | null): Promise<StorageDto> {
    const { node, client } = await this.daemon(nodeId);
    let raw: RawStorage;
    try { raw = await client.request<RawStorage>('GET', '/v1/storage', undefined, { timeoutMs: 40_000 }); } catch (e) { this.wrap(e); }
    const [servers, dbs, runtimes] = await Promise.all([
      this.prisma.server.findMany({ where: { nodeId }, select: { id: true, name: true } }),
      this.prisma.dbInstance.findMany({ where: { nodeId, hosting: 'MANAGED' }, select: { id: true, name: true } }),
      this.prisma.javaRuntime.findMany({ where: { nodeId }, select: { id: true, name: true } }),
    ]);
    const names = new Map(servers.map((s) => [s.id, s.name]));
    const vis = visible === null ? null : new Set(visible);
    const result: StorageScanResultDto | null = raw.scan.result
      ? { startedAt: raw.scan.result.startedAt, finishedAt: raw.scan.result.finishedAt, partial: raw.scan.result.partial, host: raw.scan.result.host ?? null,
          dataRoot: raw.scan.result.dataRoot ? shapeDataRoot(raw.scan.result.dataRoot, names, vis, new Map(dbs.map((d) => [d.id, d.name])), new Map(runtimes.map((r) => [r.id, r.name])), visibleDbs && new Set(visibleDbs)) : null }
      : null;
    return {
      nodeId, nodeName: node.name, dataRoot: raw.dataRoot, filesystems: raw.filesystems ?? [],
      docker: raw.docker ?? null, dockerError: raw.dockerError,
      scan: { status: raw.scan.status, phase: raw.scan.phase, seen: raw.scan.seen, startedAt: raw.scan.startedAt, finishedAt: raw.scan.finishedAt, error: raw.scan.error, result },
      panelDatabase: node.isLocal ? await this.panelDb() : null,
    };
  }

  private async panelDb(): Promise<{ name: string; bytes: number } | null> {
    try {
      const rows = await this.prisma.$queryRaw<{ name: string; bytes: bigint }[]>`select current_database() as name, pg_database_size(current_database()) as bytes`;
      return rows[0] ? { name: rows[0].name, bytes: Number(rows[0].bytes) } : null;
    } catch { return null; }
  }

  async scan(nodeId: string, host: boolean, adminId: string, ip: string | null): Promise<{ started: boolean }> {
    const { client } = await this.daemon(nodeId);
    let r: { started: boolean };
    try { r = await client.request<{ started: boolean }>('POST', '/v1/storage/scan', { host }, { timeoutMs: 15_000 }); } catch (e) { this.wrap(e); }
    if (r.started) await this.audit.record({ adminId, action: 'storage.scan', targetType: 'node', targetId: nodeId, ip, metadata: { host } });
    return r;
  }

  async prune(nodeId: string, what: 'images' | 'buildcache', adminId: string, ip: string | null): Promise<{ reclaimedBytes: number }> {
    if (what !== 'images' && what !== 'buildcache') throw new BadRequestException('what must be images or buildcache');
    const { client } = await this.daemon(nodeId);
    let r: { reclaimedBytes: number };
    try { r = await client.request<{ reclaimedBytes: number }>('POST', '/v1/storage/docker/prune', { what }, { timeoutMs: 200_000 }); } catch (e) { this.wrap(e); }
    await this.audit.record({ adminId, action: `storage.prune_${what}`, targetType: 'node', targetId: nodeId, ip, metadata: { reclaimedBytes: r.reclaimedBytes } });
    return r;
  }

  /**
   * Removes what is left of a server this panel does not have: its folder (and hard disk limit image) and its backups.
   * The panel is the one that knows: any server row with this id, on any node, stops it. The daemon gets the same
   * calls that deleting a server with its data makes, plus one that only removes backups of a server whose folder is gone.
   */
  async removeLeftover(nodeId: string, serverId: string, adminId: string, ip: string | null): Promise<{ removed: true; freedBackupBytes: number }> {
    const node = await this.nodes.get(nodeId);
    await this.nodes.assertProtocol(node, PROTOCOL_STORAGE_CLEANUP, 'deleting leftovers');
    const known = await this.prisma.server.findUnique({ where: { id: serverId }, select: { id: true } });
    if (known) throw new ConflictException('A server of this panel uses this id, so it is not a leftover. Delete the server from its own page if you want it gone.');
    const client = this.nodes.client(node);
    let freed: { freedBytes: number };
    try {
      await client.request('DELETE', `/v1/servers/${serverId}?purge=1`, undefined, { timeoutMs: 120_000 });
      freed = await client.request<{ freedBytes: number }>('DELETE', `/v1/storage/backups/${serverId}`, undefined, { timeoutMs: 120_000 });
    } catch (e) { this.wrap(e); }
    await this.audit.record({ adminId, action: 'storage.remove_leftover', targetType: 'node', targetId: nodeId, ip, metadata: { serverId, freedBackupBytes: freed.freedBytes } });
    return { removed: true, freedBackupBytes: freed.freedBytes };
  }
}
