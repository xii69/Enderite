import { ForbiddenException, Injectable } from '@nestjs/common';
import { ALL_PERMISSIONS, type Permission } from '@enderite/shared';
import { PrismaService } from '../prisma/prisma.service';

export interface Access {
  adminId: string;
  isOwner: boolean;
  permissions: ReadonlySet<Permission>;
  allServers: boolean;
}

const KNOWN = new Set<string>(ALL_PERMISSIONS);

@Injectable()
export class AccessService {
  constructor(private readonly prisma: PrismaService) {}

  /** Loads what an administrator may do. Disabled administrators get nothing. */
  async load(adminId: string): Promise<Access | null> {
    const a = await this.prisma.admin.findUnique({ where: { id: adminId }, select: { id: true, isOwner: true, permissions: true, allServers: true, disabled: true } });
    if (!a || a.disabled) return null;
    const permissions = a.isOwner ? new Set<Permission>(ALL_PERMISSIONS) : new Set(a.permissions.filter((p): p is Permission => KNOWN.has(p)));
    return { adminId: a.id, isOwner: a.isOwner, permissions, allServers: a.isOwner || a.allServers };
  }

  has(access: Access, perms: readonly Permission[]): boolean {
    return access.isOwner || perms.some((p) => access.permissions.has(p));
  }

  async canServer(access: Access, serverId: string): Promise<boolean> {
    if (access.allServers) return true;
    return (await this.prisma.adminServerAccess.count({ where: { adminId: access.adminId, serverId } })) > 0;
  }

  /** null = every server; otherwise the ids this administrator may see. */
  async visibleServerIds(access: Access): Promise<string[] | null> {
    if (access.allServers) return null;
    return (await this.prisma.adminServerAccess.findMany({ where: { adminId: access.adminId }, select: { serverId: true } })).map((r) => r.serverId);
  }

  async assertServer(access: Access, serverId: string, perms: readonly Permission[]) {
    if (!this.has(access, perms) || !(await this.canServer(access, serverId))) throw new ForbiddenException('You do not have permission to do that');
  }
}
