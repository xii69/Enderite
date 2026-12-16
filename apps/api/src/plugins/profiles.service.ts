import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { AuditService } from '../audit/audit.service';
import { PrismaService } from '../prisma/prisma.service';
import { ServersService } from '../servers/servers.service';
import { PluginsService } from './plugins.service';
import { ProfileItem, itemsFromInstalled, profileFits } from './profiles';

export interface ApplyResult { name: string; status: 'installed' | 'present' | 'skipped' | 'failed'; message: string | null }

@Injectable()
export class PluginProfilesService {
  constructor(private readonly prisma: PrismaService, private readonly servers: ServersService, private readonly plugins: PluginsService, private readonly audit: AuditService) {}

  async list() {
    const rows = await this.prisma.pluginProfile.findMany({ orderBy: { name: 'asc' } });
    return rows.map((r) => ({ id: r.id, name: r.name, software: r.software, items: r.items as unknown as ProfileItem[], createdAt: r.createdAt }));
  }

  async saveFromServer(serverId: string, name: string, adminId: string, ip: string | null) {
    const s = await this.servers.getFull(serverId);
    const rows = await this.prisma.installedPlugin.findMany({ where: { serverId }, select: { source: true, externalId: true, name: true, isDependency: true } });
    const items = itemsFromInstalled(rows);
    if (items.length === 0) throw new BadRequestException('This server has no plugins installed through Enderite to save. Jars you uploaded by hand are not included because Enderite cannot tell where to get them again.');
    try {
      const p = await this.prisma.pluginProfile.create({ data: { name: name.trim(), software: s.software, items: items as unknown as Prisma.InputJsonValue } });
      await this.audit.record({ adminId, action: 'plugin.profile.save', targetType: 'server', targetId: serverId, ip, metadata: { name: p.name, count: items.length } });
      return { id: p.id, name: p.name, software: p.software, items, createdAt: p.createdAt };
    } catch (e) {
      if ((e as { code?: string }).code === 'P2002') throw new ConflictException(`A profile named "${name.trim()}" already exists`);
      throw e;
    }
  }

  async remove(id: string, adminId: string, ip: string | null) {
    const p = await this.prisma.pluginProfile.findUnique({ where: { id } });
    if (!p) throw new NotFoundException('Profile not found');
    await this.prisma.pluginProfile.delete({ where: { id } });
    await this.audit.record({ adminId, action: 'plugin.profile.delete', targetType: 'plugin-profile', targetId: id, ip, metadata: { name: p.name } });
    return { ok: true };
  }

  /** Installs the newest compatible release of each plugin in the profile, one after the other. One failing plugin does not stop the rest. */
  async apply(serverId: string, profileId: string, acknowledgeUnverified: boolean, adminId: string, ip: string | null): Promise<{ results: ApplyResult[]; restartRequired: boolean }> {
    const p = await this.prisma.pluginProfile.findUnique({ where: { id: profileId } });
    if (!p) throw new NotFoundException('Profile not found');
    const s = await this.servers.getFull(serverId);
    const problem = profileFits(p.software, s.software);
    if (problem) throw new ConflictException(problem);
    const items = p.items as unknown as ProfileItem[];
    const have = await this.prisma.installedPlugin.findMany({ where: { serverId }, select: { source: true, externalId: true } });
    const results: ApplyResult[] = [];
    let restartRequired = false;
    for (const it of items) {
      if (have.some((h) => h.source === it.source && h.externalId === it.externalId)) { results.push({ name: it.name, status: 'present', message: 'Already installed; left as it is' }); continue; }
      if (it.source === 'spigot' && !acknowledgeUnverified) { results.push({ name: it.name, status: 'skipped', message: 'SpigotMC downloads cannot be checked against a published checksum; apply again with the confirmation to include it' }); continue; }
      try {
        const r = await this.plugins.install(serverId, { source: it.source, externalId: it.externalId, acknowledgeUnverified: it.source === 'spigot' ? true : undefined }, adminId, ip);
        restartRequired ||= r.restartRequired;
        results.push({ name: it.name, status: 'installed', message: null });
      } catch (e) { results.push({ name: it.name, status: 'failed', message: (e as Error).message }); }
    }
    await this.audit.record({ adminId, action: 'plugin.profile.apply', targetType: 'server', targetId: serverId, ip, metadata: { profile: p.name, installed: results.filter((r) => r.status === 'installed').length, failed: results.filter((r) => r.status === 'failed').length } });
    return { results, restartRequired };
  }
}
