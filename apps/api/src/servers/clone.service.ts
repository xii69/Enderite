import { ConflictException, Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { FilesService } from './files.service';
import { ServersService } from './servers.service';
import { MANAGED_PROPERTY_KEYS, parseProperties } from '../templates/templates.service';
import type { CloneServerDto } from './servers.dto';

/** Names of the form "Lobby copy", "Lobby copy 2", … that are not taken yet. */
export function copyName(base: string, taken: ReadonlySet<string>): string {
  const lower = new Set([...taken].map((n) => n.toLowerCase()));
  const root = base.replace(/ copy( \d+)?$/i, '');
  for (let i = 1; i < 1000; i++) {
    const n = (i === 1 ? `${root} copy` : `${root} copy ${i}`).slice(0, 64);
    if (!lower.has(n.toLowerCase())) return n;
  }
  return `${root.slice(0, 50)} ${Date.now()}`;
}

/**
 * Makes a new server with the settings of an existing one: software and version, resources, Java, JVM flags, variables, tags, crash policy
 * and the non-network server.properties. Files (worlds, plugins, configs) are NOT copied: the new server installs its software fresh.
 */
@Injectable()
export class CloneService {
  constructor(private readonly prisma: PrismaService, private readonly servers: ServersService, private readonly files: FilesService, private readonly audit: AuditService) {}

  async defaultName(sourceId: string) {
    const s = await this.servers.getFull(sourceId);
    const names = new Set((await this.prisma.server.findMany({ select: { name: true } })).map((x) => x.name));
    return { name: copyName(s.name, names) };
  }

  async clone(sourceId: string, dto: CloneServerDto, adminId: string, ip: string | null) {
    const s = await this.servers.getFull(sourceId);
    if (await this.prisma.server.findFirst({ where: { name: { equals: dto.name, mode: 'insensitive' } }, select: { id: true } })) throw new ConflictException(`A server called "${dto.name}" already exists`);
    let properties: Record<string, string> = {};
    try { const f = await this.files.read(sourceId, 'server.properties'); if (!f.binary) properties = parseProperties(f.content); } catch { /* never started, or a proxy: nothing to carry over */ }
    for (const k of Object.keys(properties)) if (MANAGED_PROPERTY_KEYS.has(k)) delete properties[k];
    const downloaded = (await this.prisma.installation.count({ where: { serverId: sourceId, status: 'SUCCEEDED', kind: { in: ['download', 'update'] } } })) > 0;
    const sameNode = !dto.nodeId || dto.nodeId === s.nodeId;
    const created = await this.servers.create({
      name: dto.name, description: s.description ?? undefined, nodeId: dto.nodeId ?? s.nodeId, software: s.software, mcVersion: s.mcVersion || undefined, buildId: s.buildId ?? undefined,
      ...(s.javaRuntimeId && sameNode ? { javaRuntimeId: s.javaRuntimeId } : { javaVersion: s.javaVersion }),
      programArgs: s.programArgs, memoryMb: s.memoryMb, cpuPercent: s.cpuPercent, diskMb: s.diskMb, swapMb: s.swapMb, jvmFlags: s.jvmFlags,
      envVars: (s.envVars ?? {}) as Record<string, string>, tags: s.tags, heapMode: s.heapMode, heapValue: s.heapValue, flagPreset: s.flagPreset,
      port: dto.port, properties, eulaAccepted: dto.eulaAccepted, manualJar: !downloaded && s.software !== 'APP' ? true : undefined,
    } as never, adminId, ip);
    // settings that creation does not take
    await this.prisma.server.update({ where: { id: created.id }, data: {
      crashPolicy: s.crashPolicy, crashMaxRetries: s.crashMaxRetries, crashBackoffBaseSec: s.crashBackoffBaseSec, crashBackoffMaxSec: s.crashBackoffMaxSec,
      backupRetainCount: s.backupRetainCount, backupRetainDays: s.backupRetainDays, readyPattern: s.readyPattern,
      ...(!downloaded && s.jarFileName ? { jarFileName: s.jarFileName } : {}),
    } });
    await this.audit.record({ adminId, action: 'server.clone', targetType: 'server', targetId: created.id, ip, metadata: { from: sourceId, fromName: s.name, name: dto.name } });
    return this.servers.get(created.id);
  }
}
