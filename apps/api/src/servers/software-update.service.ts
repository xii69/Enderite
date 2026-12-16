import { BadRequestException, ConflictException, Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { SoftwareService } from '../software/software.service';
import { AuditService } from '../audit/audit.service';
import { ServersService } from './servers.service';
import { FilesService } from './files.service';
import { PluginWarning, newerVersions, pluginFits } from './software-update';

const numeric = new Intl.Collator('en', { numeric: true });

export interface SoftwareUpdateInfo {
  supported: boolean; reason: string | null;
  /** The upstream could not be asked, or does not know this version (for example your own build): nothing newer is claimed */
  problem: string | null;
  software: string; mcVersion: string; buildId: string | null;
  /** A newer build of the same Minecraft version, if the upstream has one (stable channel only) */
  newerBuild: { buildId: string; version: string } | null;
  /** Newer releases of the same software, newest first */
  newerVersions: string[];
  /** Set when `target` was asked for: what the update would change */
  target: { version: string; javaRequired: number | null; javaNow: number; javaChange: boolean; plugins: PluginWarning[] } | null;
  lastBackupAt: string | null;
  rollback: { available: boolean; toVersion: string | null; toBuildId: string | null };
}

@Injectable()
export class SoftwareUpdateService {
  constructor(private readonly prisma: PrismaService, private readonly software: SoftwareService, private readonly servers: ServersService, private readonly files: FilesService, private readonly audit: AuditService) {}

  private async previousJar(id: string, jar: string | null): Promise<boolean> {
    if (!jar) return false;
    try { return (await this.files.list(id, '')).entries.some((e) => e.name === `${jar}.previous` && e.type !== 'dir'); } catch { return false; }
  }

  /** The install before the latest one, i.e. what the `.previous` jar is. */
  private async before(id: string) {
    const rows = await this.prisma.installation.findMany({ where: { serverId: id, status: 'SUCCEEDED', kind: { in: ['download', 'update', 'reinstall'] } }, orderBy: { createdAt: 'desc' }, take: 2 });
    return rows[1] ?? null;
  }

  async check(id: string, target?: string): Promise<SoftwareUpdateInfo> {
    const s = await this.servers.getFull(id);
    const base = { software: s.software as string, mcVersion: s.mcVersion, buildId: s.buildId ?? null };
    const last = await this.prisma.backup.findFirst({ where: { serverId: id, status: 'SUCCEEDED' }, orderBy: { createdAt: 'desc' }, select: { createdAt: true } });
    const prev = await this.previousJar(id, s.jarFileName ?? null);
    const b = prev ? await this.before(id) : null;
    const rollback = { available: prev, toVersion: b?.mcVersion ?? null, toBuildId: b?.buildId ?? null };
    if (s.software === 'APP') return { ...base, supported: false, problem: null, reason: 'A Java app has no downloadable software; upload a new JAR in its Files tab.', newerBuild: null, newerVersions: [], target: null, lastBackupAt: last?.createdAt.toISOString() ?? null, rollback };

    let newerBuild: SoftwareUpdateInfo['newerBuild'] = null;
    let versions: Array<{ id: string; kind: 'release' | 'snapshot' | 'other' }> = [];
    let problem: string | null = null;
    try {
      versions = await this.software.versions(s.software);
      if (!versions.some((v) => v.id === s.mcVersion)) {
        problem = `${s.mcVersion} is not a version ${s.software} publishes (your own build?), so there is nothing to compare it with. You can still pick any listed version under "Change version".`;
      } else {
        const latest = await this.software.resolve(s.software, s.mcVersion);
        newerBuild = s.buildId && latest.buildId && latest.buildId !== s.buildId && numeric.compare(latest.buildId, s.buildId) > 0 ? { buildId: latest.buildId, version: latest.version } : null;
      }
    } catch (e) {
      problem = `Could not ask the ${s.software} download service: ${(e as Error).message}`;
    }
    let tgt: SoftwareUpdateInfo['target'] = null;
    if (target) {
      if (!versions.some((v) => v.id === target)) throw new BadRequestException(`${target} is not a version of ${s.software}`);
      const req = await this.software.java(s.software, target).then((j) => j.required).catch(() => null);
      const rows = await this.prisma.installedPlugin.findMany({ where: { serverId: id }, select: { id: true, name: true, fileName: true, source: true, gameVersions: true } });
      tgt = { version: target, javaRequired: req, javaNow: s.javaVersion, javaChange: req !== null && !s.javaRuntime && req > s.javaVersion, plugins: pluginFits(rows, target) };
    }
    return { ...base, supported: true, reason: null, problem, newerBuild, newerVersions: newerVersions(versions, s.mcVersion), target: tgt, lastBackupAt: last?.createdAt.toISOString() ?? null, rollback };
  }

  /** Puts the jar that was replaced by the last update back. Only possible while its `.previous` copy exists, and the server is stopped. */
  async rollback(id: string, adminId: string, ip: string | null) {
    const s = await this.servers.getFull(id);
    if (!['OFFLINE', 'CRASHED', 'ERROR'].includes(s.state)) throw new ConflictException('Stop the server before rolling back');
    const jar = s.jarFileName;
    if (!jar || !(await this.previousJar(id, jar))) throw new BadRequestException('There is no previous jar to go back to: it is kept only for the update that last replaced it.');
    const b = await this.before(id);
    await this.files.remove(id, `${jar}.rolledback`, adminId, ip).catch(() => undefined);
    await this.files.rename(id, jar, `${jar}.rolledback`, adminId, ip);
    await this.files.rename(id, `${jar}.previous`, jar, adminId, ip);
    await this.prisma.$transaction([
      this.prisma.installation.create({ data: { serverId: id, software: b?.software ?? s.software, mcVersion: b?.mcVersion ?? s.mcVersion, buildId: b?.buildId ?? null, kind: 'rollback', status: 'SUCCEEDED', progress: 100, startedAt: new Date(), finishedAt: new Date(), sha256: b?.sha256 ?? null, verified: b?.verified ?? false, log: `Restored the previous jar (${b ? `${b.mcVersion}${b.buildId ? ` build ${b.buildId}` : ''}` : 'version unknown'}); the replaced jar was kept as ${jar}.rolledback` } }),
      this.prisma.server.update({ where: { id }, data: { ...(b ? { mcVersion: b.mcVersion, buildId: b.buildId, software: b.software } : {}), state: s.state === 'ERROR' ? 'OFFLINE' : s.state, lastError: null } }),
    ]);
    await this.audit.record({ adminId, action: 'server.rollback', targetType: 'server', targetId: id, ip, metadata: { from: s.mcVersion, fromBuild: s.buildId, to: b?.mcVersion ?? null, toBuild: b?.buildId ?? null } });
    return { ok: true, mcVersion: b?.mcVersion ?? s.mcVersion, buildId: b?.buildId ?? null, keptAs: `${jar}.rolledback`, versionKnown: !!b };
  }
}
