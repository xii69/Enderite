import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import type { Template } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { ServersService } from '../servers/servers.service';
import { FilesService } from '../servers/files.service';
import { CreateFromTemplateDto, CreateTemplateDto, FromServerDto, UpdateTemplateDto } from './templates.dto';

/** server.properties keys that belong to the host/network layout of one server and must not travel in a template. */
export const MANAGED_PROPERTY_KEYS = new Set(['server-port', 'server-ip', 'query.port', 'rcon.port', 'rcon.password', 'enable-rcon', 'enable-query']);

export function parseProperties(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const i = line.indexOf('=');
    if (i <= 0) continue;
    const k = line.slice(0, i).trim();
    if (MANAGED_PROPERTY_KEYS.has(k) || !/^[A-Za-z0-9._-]{1,64}$/.test(k)) continue;
    const v = line.slice(i + 1).trim();
    if (v.length <= 400) out[k] = v;
  }
  return out;
}

@Injectable()
export class TemplatesService {
  constructor(private readonly prisma: PrismaService, private readonly servers: ServersService, private readonly files: FilesService, private readonly audit: AuditService) {}

  dto(t: Template) {
    return { id: t.id, name: t.name, description: t.description, software: t.software, mcVersion: t.mcVersion, memoryMb: t.memoryMb, cpuPercent: t.cpuPercent, diskMb: t.diskMb, javaVersion: t.javaVersion, jvmFlags: t.jvmFlags, properties: t.properties as Record<string, string>, createdAt: t.createdAt, updatedAt: t.updatedAt };
  }

  async list() { return (await this.prisma.template.findMany({ orderBy: { name: 'asc' } })).map((t) => this.dto(t)); }

  private async get(id: string) {
    const t = await this.prisma.template.findUnique({ where: { id } });
    if (!t) throw new NotFoundException('Template not found');
    return t;
  }

  async create(dto: CreateTemplateDto, adminId: string, ip: string | null) {
    const t = await this.prisma.template.create({ data: { name: dto.name, description: dto.description, software: dto.software as Template['software'], mcVersion: dto.mcVersion, memoryMb: dto.memoryMb, cpuPercent: dto.cpuPercent, diskMb: dto.diskMb, javaVersion: dto.javaVersion, jvmFlags: dto.jvmFlags ?? [], properties: this.cleanProps(dto.properties) } });
    await this.audit.record({ adminId, action: 'template.create', targetType: 'template', targetId: t.id, ip, metadata: { name: t.name } });
    return this.dto(t);
  }

  private cleanProps(p?: Record<string, string>) {
    const out: Record<string, string> = {};
    for (const [k, v] of Object.entries(p ?? {})) {
      if (!/^[A-Za-z0-9._-]{1,64}$/.test(k)) throw new BadRequestException(`Invalid server property name "${k}"`);
      if (MANAGED_PROPERTY_KEYS.has(k)) continue;
      out[k] = String(v).slice(0, 400);
    }
    return out;
  }

  async fromServer(serverId: string, dto: FromServerDto, adminId: string, ip: string | null, withFlags = true) {
    const s = await this.servers.getFull(serverId);
    let properties: Record<string, string> = {};
    try { const f = await this.files.read(serverId, 'server.properties'); if (!f.binary) properties = parseProperties(f.content); } catch { /* proxy or never started: no server.properties */ }
    const t = await this.prisma.template.create({ data: { name: dto.name, description: dto.description, software: s.software, mcVersion: s.mcVersion, memoryMb: s.memoryMb, cpuPercent: s.cpuPercent, diskMb: s.diskMb, javaVersion: s.javaVersion, jvmFlags: withFlags ? s.jvmFlags : [], properties } });
    await this.audit.record({ adminId, action: 'template.create', targetType: 'template', targetId: t.id, ip, metadata: { name: t.name, fromServer: serverId } });
    return this.dto(t);
  }

  async update(id: string, dto: UpdateTemplateDto, adminId: string, ip: string | null) {
    await this.get(id);
    const t = await this.prisma.template.update({ where: { id }, data: { name: dto.name, description: dto.description, memoryMb: dto.memoryMb, cpuPercent: dto.cpuPercent, diskMb: dto.diskMb, jvmFlags: dto.jvmFlags, ...(dto.properties ? { properties: this.cleanProps(dto.properties) } : {}) } });
    await this.audit.record({ adminId, action: 'template.update', targetType: 'template', targetId: id, ip });
    return this.dto(t);
  }

  async remove(id: string, adminId: string, ip: string | null) {
    const t = await this.get(id);
    await this.prisma.template.delete({ where: { id } });
    await this.audit.record({ adminId, action: 'template.delete', targetType: 'template', targetId: id, ip, metadata: { name: t.name } });
  }

  async createServer(id: string, dto: CreateFromTemplateDto, adminId: string, ip: string | null) {
    const t = await this.get(id);
    const mcVersion = dto.mcVersion ?? t.mcVersion;
    if (!mcVersion) throw new ConflictException('This template has no Minecraft version; pass mcVersion');
    const s = await this.servers.create({
      name: dto.name, nodeId: dto.nodeId, software: t.software, mcVersion, memoryMb: dto.memoryMb ?? t.memoryMb, cpuPercent: t.cpuPercent, diskMb: t.diskMb,
      javaVersion: t.javaVersion ?? undefined, jvmFlags: t.jvmFlags, port: dto.port, eulaAccepted: dto.eulaAccepted,
      properties: { ...(t.properties as Record<string, string>), ...(dto.properties ?? {}) },
    } as never, adminId, ip);
    await this.prisma.server.update({ where: { id: s.id }, data: { templateId: t.id } }).catch(() => undefined);
    return s;
  }
}
