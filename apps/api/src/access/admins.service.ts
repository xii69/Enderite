import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import type { AdminAccountDto, Permission } from '@enderite/shared';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { AuthService } from '../auth/auth.service';
import { Access, AccessService } from './access.service';
import { CreateAdminDto, UpdateAdminDto } from './admins.dto';

type Row = { id: string; username: string; isOwner: boolean; disabled: boolean; totpEnabled: boolean; permissions: string[]; roleId: string | null; allServers: boolean; createdAt: Date; serverAccess: { serverId: string }[] };
const dto = (a: Row): AdminAccountDto => ({ id: a.id, username: a.username, isOwner: a.isOwner, disabled: a.disabled, totpEnabled: a.totpEnabled, permissions: a.permissions as Permission[], roleId: a.roleId, allServers: a.allServers, serverIds: a.serverAccess.map((s) => s.serverId), createdAt: a.createdAt.toISOString() });

@Injectable()
export class AdminsService {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService, private readonly auth: AuthService, private readonly access: AccessService) {}

  async list(): Promise<AdminAccountDto[]> {
    return (await this.prisma.admin.findMany({ orderBy: { createdAt: 'asc' }, include: { serverAccess: true } })).map(dto);
  }

  /** Nobody can hand out more than they have: permissions and servers must be within the actor's own. */
  private async assertGrantable(actor: Access, permissions: string[], allServers: boolean, serverIds: string[]) {
    if (!actor.isOwner) {
      const extra = permissions.filter((p) => !actor.permissions.has(p as Permission));
      if (extra.length) throw new ForbiddenException(`You cannot grant permissions you do not have: ${extra.join(', ')}`);
      if (allServers && !actor.allServers) throw new ForbiddenException('You cannot grant access to servers you cannot reach yourself');
      if (!actor.allServers) {
        const mine = new Set((await this.access.visibleServerIds(actor)) ?? []);
        if (serverIds.some((s) => !mine.has(s))) throw new ForbiddenException('You cannot grant access to servers you cannot reach yourself');
      }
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
  async assertManageable(actor: Access, target: { id: string; isOwner: boolean; permissions: string[]; allServers: boolean; serverAccess: { serverId: string }[] }) {
    if (actor.isOwner || target.id === actor.adminId) return;
    if (target.isOwner) throw new ForbiddenException('Only the owner can change the owner account');
    const beyond = target.permissions.some((p) => !actor.permissions.has(p as Permission));
    let wider = target.allServers && !actor.allServers;
    if (!wider && !actor.allServers && !target.allServers) {
      const mine = new Set((await this.access.visibleServerIds(actor)) ?? []);
      wider = target.serverAccess.some((s) => !mine.has(s.serverId));
    }
    if (beyond || wider) throw new ForbiddenException('This administrator has permissions or servers you do not have, so you cannot change, disable or delete the account');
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
    await this.assertGrantable(actor, d.permissions ?? [], d.allServers, serverIds);
    if (await this.prisma.admin.findUnique({ where: { username: d.username.toLowerCase() } })) throw new ConflictException('That username is taken');
    const passwordHash = await this.auth.hashPassword(d.password);
    const row = await this.prisma.$transaction(async (tx) => tx.admin.create({
      data: { username: d.username.toLowerCase(), passwordHash, permissions: d.roleId ? await this.roleFor(tx, d.roleId, actor) : [...new Set(d.permissions)], roleId: d.roleId ?? null, allServers: d.allServers, serverAccess: { create: d.allServers ? [] : serverIds.map((serverId) => ({ serverId })) } },
      include: { serverAccess: true },
    }));
    await this.audit.record({ adminId: actor.adminId, action: 'admin.create', targetType: 'admin', targetId: row.id, ip, metadata: { username: row.username, permissions: row.permissions, ...(d.roleId ? { roleId: d.roleId } : {}), allServers: d.allServers, servers: serverIds.length } });
    return dto(row);
  }

  async update(id: string, d: UpdateAdminDto, actor: Access, ip: string | null) {
    const target = await this.prisma.admin.findUnique({ where: { id }, include: { serverAccess: true } });
    if (!target) throw new NotFoundException('Administrator not found');
    if (target.isOwner && !actor.isOwner) throw new ForbiddenException('Only the owner can change the owner account');
    await this.assertManageable(actor, target);
    if (d.newPassword && id === actor.adminId) throw new BadRequestException('Change your own password in Settings, under Security: it asks for the current one');
    if (d.permissions && d.roleId) throw new BadRequestException('Give either a role or permissions');
    if (target.isOwner && (d.permissions || d.roleId !== undefined || d.allServers !== undefined || d.serverIds || d.disabled)) throw new BadRequestException('The owner always has every permission and cannot be restricted or disabled');
    if (id === actor.adminId && !actor.isOwner && (d.permissions || d.roleId !== undefined || d.allServers !== undefined || d.serverIds || d.disabled !== undefined)) throw new ForbiddenException('You cannot change your own permissions');
    const permissions = d.permissions ? [...new Set(d.permissions)] : undefined;
    const allServers = d.allServers ?? target.allServers;
    const serverIds = d.serverIds ? [...new Set(d.serverIds)] : target.serverAccess.map((s) => s.serverId);
    if (permissions || d.allServers !== undefined || d.serverIds) await this.assertGrantable(actor, permissions ?? [], allServers, d.serverIds ? serverIds : []);
    if (d.newPassword) this.auth.assertPasswordPolicy(d.newPassword);
    const row = await this.prisma.$transaction(async (tx) => {
      if (d.serverIds || d.allServers !== undefined) {
        await tx.adminServerAccess.deleteMany({ where: { adminId: id } });
        if (!allServers && serverIds.length) await tx.adminServerAccess.createMany({ data: serverIds.map((serverId) => ({ adminId: id, serverId })) });
      }
      // permissions chosen by hand and a role exclude each other: otherwise the next change of the role would undo the choice
      const granted = d.roleId ? { permissions: await this.roleFor(tx, d.roleId, actor), roleId: d.roleId } : permissions ? { permissions, roleId: null } : d.roleId === null ? { roleId: null } : {};
      return tx.admin.update({
        where: { id },
        data: { ...granted, ...(d.allServers !== undefined ? { allServers } : {}), ...(d.disabled !== undefined ? { disabled: d.disabled } : {}), ...(d.newPassword ? { passwordHash: await this.auth.hashPassword(d.newPassword), failedLogins: 0, lockedUntil: null } : {}) },
        include: { serverAccess: true },
      });
    });
    if (d.disabled || d.newPassword) {
      await this.prisma.session.updateMany({ where: { adminId: id, revokedAt: null }, data: { revokedAt: new Date() } });
      // A password is reset by someone else when the account may be in the wrong hands: its API tokens and passkeys go too.
      if (d.newPassword) await this.prisma.apiToken.updateMany({ where: { adminId: id, revokedAt: null }, data: { revokedAt: new Date() } });
      if (d.newPassword) await this.prisma.passkey.deleteMany({ where: { adminId: id } });
    }
    await this.audit.record({ adminId: actor.adminId, action: 'admin.update', targetType: 'admin', targetId: id, ip, metadata: { permissions, roleId: d.roleId, allServers: d.allServers, servers: d.serverIds?.length, disabled: d.disabled, passwordReset: !!d.newPassword } });
    return dto(row);
  }

  async remove(id: string, actor: Access, ip: string | null) {
    const target = await this.prisma.admin.findUnique({ where: { id }, include: { serverAccess: true } });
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
