import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import type { Permission, RoleDto } from '@enderite/shared';
import { Prisma, type Role } from '@prisma/client';
import { AuditService } from '../audit/audit.service';
import { PrismaService } from '../prisma/prisma.service';
import type { Access } from './access.service';
import { AdminsService } from './admins.service';
import type { CreateRoleDto, UpdateRoleDto } from './roles.dto';

const MAX_ROLES = 50;
const dto = (r: Role & { _count: { admins: number } }): RoleDto => ({ id: r.id, name: r.name, description: r.description, permissions: r.permissions as Permission[], members: r._count.admins, createdAt: r.createdAt.toISOString() });
const COUNT = { _count: { select: { admins: true } } } as const;

/**
 * Roles are named sets of permissions. What an administrator may do is still read from the administrator alone: a role is copied
 * into its members whenever it changes, in the same transaction, so the two can never disagree.
 */
@Injectable()
export class RolesService {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService, private readonly admins: AdminsService) {}

  async list(): Promise<RoleDto[]> { return (await this.prisma.role.findMany({ orderBy: { name: 'asc' }, include: COUNT })).map(dto); }

  private assertHolds(actor: Access, permissions: readonly string[], what: string) {
    if (actor.isOwner) return;
    const extra = permissions.filter((p) => !actor.permissions.has(p as Permission));
    if (extra.length) throw new ForbiddenException(`${what}: ${extra.join(', ')}`);
  }

  private async named(name: string, except?: string): Promise<string> {
    const n = name.trim();
    if (!n) throw new BadRequestException('The name cannot be empty');
    if (await this.prisma.role.findFirst({ where: { name: { equals: n.replace(/[\\%_]/g, '\\$&'), mode: 'insensitive' }, ...(except ? { id: { not: except } } : {}) } })) throw new ConflictException('There is already a role with that name');
    return n;
  }
  /** Two people creating the same name at the same moment: the index decides. */
  private taken(e: unknown): never { throw e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002' ? new ConflictException('There is already a role with that name') : e; }

  async create(d: CreateRoleDto, actor: Access, ip: string | null) {
    const permissions = [...new Set(d.permissions)];
    this.assertHolds(actor, permissions, 'You cannot grant permissions you do not have');
    if (await this.prisma.role.count() >= MAX_ROLES) throw new BadRequestException(`At most ${MAX_ROLES} roles`);
    const name = await this.named(d.name);
    const r = await this.prisma.role.create({ data: { name, description: d.description?.trim() ?? '', permissions }, include: COUNT }).catch((e) => this.taken(e));
    await this.audit.record({ adminId: actor.adminId, action: 'role.create', targetType: 'role', targetId: r.id, ip, metadata: { name, permissions } });
    return dto(r);
  }

  /** Changing a role changes its members, so it needs the same rights as changing each of them. */
  private async assertChangeable(role: Role, actor: Access) {
    this.assertHolds(actor, role.permissions, 'This role has permissions you do not have, so you cannot change it');
    const members = await this.prisma.admin.findMany({ where: { roleId: role.id }, include: { serverAccess: true, dbAccess: true } });
    if (!actor.isOwner && members.some((m) => m.id === actor.adminId)) throw new ForbiddenException('This is your own role. You cannot change your own permissions');
    for (const m of members) await this.admins.assertManageable(actor, m);
  }

  async update(id: string, d: UpdateRoleDto, actor: Access, ip: string | null) {
    const role = await this.get(id);
    await this.assertChangeable(role, actor);
    const permissions = d.permissions && [...new Set(d.permissions)];
    if (permissions) {
      this.assertHolds(actor, permissions, 'You cannot grant permissions you do not have');
      const members = await this.prisma.admin.findMany({ where: { roleId: id, isOwner: false }, include: { serverAccess: true } });
      // on servers with their own permissions the role does not apply, so only the others count
      for (const m of members) await this.admins.assertWithinPerServer(actor, permissions, m.serverAccess.filter((s) => !s.custom).map((s) => s.serverId), {});
    }
    const name = d.name === undefined ? undefined : await this.named(d.name, id);
    const r = await this.prisma.$transaction(async (tx) => {
      const u = await tx.role.update({ where: { id }, data: { name, description: d.description?.trim(), permissions } }); // locks the role, so joining it waits
      if (permissions) await tx.admin.updateMany({ where: { roleId: id, isOwner: false }, data: { permissions } });
      return { ...u, _count: { admins: await tx.admin.count({ where: { roleId: id } }) } };
    }).catch((e) => this.taken(e));
    await this.audit.record({ adminId: actor.adminId, action: 'role.update', targetType: 'role', targetId: id, ip, metadata: { name: r.name, ...(permissions ? { permissions } : {}), members: r._count.admins } });
    return dto(r);
  }

  async remove(id: string, actor: Access, ip: string | null) {
    const role = await this.get(id);
    await this.assertChangeable(role, actor);
    await this.prisma.role.delete({ where: { id } });
    await this.audit.record({ adminId: actor.adminId, action: 'role.delete', targetType: 'role', targetId: id, ip, metadata: { name: role.name } });
  }

  private async get(id: string) {
    const r = await this.prisma.role.findUnique({ where: { id } });
    if (!r) throw new NotFoundException('Role not found');
    return r;
  }
}
