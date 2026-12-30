import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import type { AdminAccountDto, Permission } from '@enderite/shared';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { AuthService } from '../auth/auth.service';
import { Access, AccessService } from './access.service';
import { CreateAdminDto, UpdateAdminDto } from './admins.dto';

type Row = { id: string; username: string; isOwner: boolean; disabled: boolean; totpEnabled: boolean; permissions: string[]; roleId: string | null; allServers: boolean; allDatabases: boolean; createdAt: Date; serverAccess: { serverId: string }[]; dbAccess: { instanceId: string }[] };
const dto = (a: Row): AdminAccountDto => ({ id: a.id, username: a.username, isOwner: a.isOwner, disabled: a.disabled, totpEnabled: a.totpEnabled, permissions: a.permissions as Permission[], roleId: a.roleId, allServers: a.allServers, serverIds: a.serverAccess.map((s) => s.serverId), allDatabases: a.isOwner || a.allDatabases, databaseIds: a.dbAccess.map((d) => d.instanceId), createdAt: a.createdAt.toISOString() });

const ACCESS = { serverAccess: true, dbAccess: true } as const;

@Injectable()
export class AdminsService {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService, private readonly auth: AuthService, private readonly access: AccessService) {}

  async list(): Promise<AdminAccountDto[]> {
    return (await this.prisma.admin.findMany({ orderBy: { createdAt: 'asc' }, include: ACCESS })).map(dto);
  }

  /** The databases the caller can assign to somebody: the ones they may use themselves. */
  async grantableDatabases(actor: Access) {
    const mine = await this.access.visibleDatabaseIds(actor);
    return this.prisma.dbInstance.findMany({ where: mine ? { id: { in: mine } } : {}, select: { id: true, name: true, kind: true }, orderBy: [{ kind: 'asc' }, { name: 'asc' }] });
  }

  /** Nobody can hand out more than they have: permissions, servers and databases must be within the actor's own. */
  private async assertGrantable(actor: Access, permissions: string[], allServers: boolean, serverIds: string[], allDatabases = false, databaseIds: string[] = []) {
    if (!actor.isOwner) {
      const extra = permissions.filter((p) => !actor.permissions.has(p as Permission));
      if (extra.length) throw new ForbiddenException(`You cannot grant permissions you do not have: ${extra.join(', ')}`);
      if (allServers && !actor.allServers) throw new ForbiddenException('You cannot grant access to servers you cannot reach yourself');
      if (!actor.allServers) {
        const mine = new Set((await this.access.visibleServerIds(actor)) ?? []);
        if (serverIds.some((s) => !mine.has(s))) throw new ForbiddenException('You cannot grant access to servers you cannot reach yourself');
      }
      if (!actor.allDatabases) {
        const mine = new Set((await this.access.visibleDatabaseIds(actor)) ?? []);
        if (allDatabases || databaseIds.some((d) => !mine.has(d))) throw new ForbiddenException('You cannot grant access to databases you cannot use yourself');
      }
    }
    if (databaseIds.length) {
      const found = await this.prisma.dbInstance.count({ where: { id: { in: databaseIds } } });
      if (found !== new Set(databaseIds).size) throw new BadRequestException('Some of the selected databases do not exist');
    }
    if (serverIds.length) {
      const found = await this.prisma.server.count({ where: { id: { in: serverIds } } });
      if (found !== new Set(serverIds).size) throw new BadRequestException('Some of the selected servers do not exist');
    }
  }

  /**
   * Nobody can manage an account that can do more than they can: otherwise resetting its password, disabling it or
   * deleting it would be a way around their own limits. The owner manages everyone.
   */
  async assertManageable(actor: Access, target: { id: string; isOwner: boolean; permissions: string[]; allServers: boolean; serverAccess: { serverId: string }[]; allDatabases: boolean; dbAccess: { instanceId: string }[] }) {
    if (actor.isOwner || target.id === actor.adminId) return;
    if (target.isOwner) throw new ForbiddenException('Only the owner can change the owner account');
    const beyond = target.permissions.some((p) => !actor.permissions.has(p as Permission));
    let wider = target.allServers && !actor.allServers;
    if (!wider && !actor.allServers && !target.allServers) {
      const mine = new Set((await this.access.visibleServerIds(actor)) ?? []);
      wider = target.serverAccess.some((s) => !mine.has(s.serverId));
    }
    if (!wider && !actor.allDatabases) {
      const mine = new Set((await this.access.visibleDatabaseIds(actor)) ?? []);
      wider = target.allDatabases || target.dbAccess.some((d) => !mine.has(d.instanceId));
    }
    if (beyond || wider) throw new ForbiddenException('This administrator has permissions, servers or databases you do not have, so you cannot change, disable or delete the account');
  }

  /**
   * The permissions of a role, read and locked inside the transaction that gives it to somebody: a change of the role at the
   * same moment waits, and then reaches the new member too.
   */
  private async roleFor(tx: Prisma.TransactionClient, roleId: string, actor: Access): Promise<string[]> {
    const [r] = await tx.$queryRaw<{ permissions: string[] }[]>`SELECT "permissions" FROM "Role" WHERE "id" = ${roleId} FOR SHARE`;
    if (!r) throw new BadRequestException('That role does not exist');
    await this.assertGrantable(actor, r.permissions, false, []);
    return r.permissions;
  }

  async create(d: CreateAdminDto, actor: Access, ip: string | null) {
    this.auth.assertPasswordPolicy(d.password);
    const serverIds = [...new Set(d.serverIds ?? [])];
    if (!d.permissions === !d.roleId) throw new BadRequestException('Give either a role or permissions');
    const allDatabases = d.allDatabases ?? actor.allDatabases;
    const databaseIds = allDatabases ? [] : [...new Set(d.databaseIds ?? [])];
    await this.assertGrantable(actor, d.permissions ?? [], d.allServers, serverIds, allDatabases, databaseIds);
    if (await this.prisma.admin.findUnique({ where: { username: d.username.toLowerCase() } })) throw new ConflictException('That username is taken');
    const passwordHash = await this.auth.hashPassword(d.password);
    const row = await this.prisma.$transaction(async (tx) => tx.admin.create({
      data: { username: d.username.toLowerCase(), passwordHash, permissions: d.roleId ? await this.roleFor(tx, d.roleId, actor) : [...new Set(d.permissions)], roleId: d.roleId ?? null, allServers: d.allServers, serverAccess: { create: d.allServers ? [] : serverIds.map((serverId) => ({ serverId })) }, allDatabases, dbAccess: { create: databaseIds.map((instanceId) => ({ instanceId })) } },
      include: ACCESS,
    }));
    await this.audit.record({ adminId: actor.adminId, action: 'admin.create', targetType: 'admin', targetId: row.id, ip, metadata: { username: row.username, permissions: row.permissions, ...(d.roleId ? { roleId: d.roleId } : {}), allServers: d.allServers, servers: serverIds.length, allDatabases, databases: databaseIds.length } });
    return dto(row);
  }

  async update(id: string, d: UpdateAdminDto, actor: Access, ip: string | null) {
    const target = await this.prisma.admin.findUnique({ where: { id }, include: ACCESS });
    if (!target) throw new NotFoundException('Administrator not found');
    if (target.isOwner && !actor.isOwner) throw new ForbiddenException('Only the owner can change the owner account');
    await this.assertManageable(actor, target);
    if (d.newPassword && id === actor.adminId) throw new BadRequestException('Change your own password in Settings, under Security: it asks for the current one');
    if (d.permissions && d.roleId) throw new BadRequestException('Give either a role or permissions');
    if (target.isOwner && (d.permissions || d.roleId !== undefined || d.allServers !== undefined || d.serverIds || d.allDatabases !== undefined || d.databaseIds || d.disabled)) throw new BadRequestException('The owner always has every permission and cannot be restricted or disabled');
    if (id === actor.adminId && !actor.isOwner && (d.permissions || d.roleId !== undefined || d.allServers !== undefined || d.serverIds || d.allDatabases !== undefined || d.databaseIds || d.disabled !== undefined)) throw new ForbiddenException('You cannot change your own permissions');
    const permissions = d.permissions ? [...new Set(d.permissions)] : undefined;
    const allServers = d.allServers ?? target.allServers;
    const serverIds = d.serverIds ? [...new Set(d.serverIds)] : target.serverAccess.map((s) => s.serverId);
    const allDatabases = d.allDatabases ?? target.allDatabases;
    const databaseIds = d.databaseIds ? [...new Set(d.databaseIds)] : target.dbAccess.map((x) => x.instanceId);
    const databasesChange = d.allDatabases !== undefined || !!d.databaseIds;
    if (permissions || d.allServers !== undefined || d.serverIds || databasesChange) await this.assertGrantable(actor, permissions ?? [], allServers, d.serverIds ? serverIds : [], allDatabases, d.databaseIds && !allDatabases ? databaseIds : []);
    if (d.newPassword) this.auth.assertPasswordPolicy(d.newPassword);
    const row = await this.prisma.$transaction(async (tx) => {
      if (d.serverIds || d.allServers !== undefined) {
        await tx.adminServerAccess.deleteMany({ where: { adminId: id } });
        if (!allServers && serverIds.length) await tx.adminServerAccess.createMany({ data: serverIds.map((serverId) => ({ adminId: id, serverId })) });
      }
      if (databasesChange) {
        await tx.adminDbAccess.deleteMany({ where: { adminId: id } });
        if (!allDatabases && databaseIds.length) await tx.adminDbAccess.createMany({ data: databaseIds.map((instanceId) => ({ adminId: id, instanceId })) });
      }
      // permissions chosen by hand and a role exclude each other: otherwise the next change of the role would undo the choice
      const granted = d.roleId ? { permissions: await this.roleFor(tx, d.roleId, actor), roleId: d.roleId } : permissions ? { permissions, roleId: null } : d.roleId === null ? { roleId: null } : {};
      return tx.admin.update({
        where: { id },
        data: { ...granted, ...(d.allServers !== undefined ? { allServers } : {}), ...(d.allDatabases !== undefined ? { allDatabases } : {}), ...(d.disabled !== undefined ? { disabled: d.disabled } : {}), ...(d.newPassword ? { passwordHash: await this.auth.hashPassword(d.newPassword), failedLogins: 0, lockedUntil: null } : {}) },
        include: ACCESS,
      });
    });
    if (d.disabled || d.newPassword) {
      await this.prisma.session.updateMany({ where: { adminId: id, revokedAt: null }, data: { revokedAt: new Date() } });
      // A password is reset by someone else when the account may be in the wrong hands: its API tokens and passkeys go too.
      if (d.newPassword) await this.prisma.apiToken.updateMany({ where: { adminId: id, revokedAt: null }, data: { revokedAt: new Date() } });
      if (d.newPassword) await this.prisma.passkey.deleteMany({ where: { adminId: id } });
    }
    await this.audit.record({ adminId: actor.adminId, action: 'admin.update', targetType: 'admin', targetId: id, ip, metadata: { permissions, roleId: d.roleId, allServers: d.allServers, servers: d.serverIds?.length, allDatabases: d.allDatabases, databases: d.databaseIds?.length, disabled: d.disabled, passwordReset: !!d.newPassword } });
    return dto(row);
  }

  async remove(id: string, actor: Access, ip: string | null) {
    const target = await this.prisma.admin.findUnique({ where: { id }, include: ACCESS });
    if (!target) throw new NotFoundException('Administrator not found');
    if (target.isOwner) throw new BadRequestException('The owner account cannot be deleted');
    if (id === actor.adminId) throw new BadRequestException('You cannot delete your own account');
    await this.assertManageable(actor, target);
    await this.prisma.$transaction([
      this.prisma.session.deleteMany({ where: { adminId: id } }),
      this.prisma.apiToken.deleteMany({ where: { adminId: id } }),
      this.prisma.admin.delete({ where: { id } }),
    ]);
    await this.audit.record({ adminId: actor.adminId, action: 'admin.delete', targetType: 'admin', targetId: id, ip, metadata: { username: target.username } });
  }
}
