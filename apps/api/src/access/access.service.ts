import { ForbiddenException, Injectable } from '@nestjs/common';
import { ALL_PERMISSIONS, SERVER_PERMISSIONS, type Permission } from '@enderite/shared';
import { PrismaService } from '../prisma/prisma.service';

/** What an API key is limited to. It can only take away from what its administrator may do, never add. */
export interface KeyLimits {
  id: string;
  name: string;
  /** null: everything the administrator may do */
  permissions: ReadonlySet<string> | null;
  /** null: every server the administrator may see */
  serverIds: ReadonlySet<string> | null;
  readOnly: boolean;
  /** true when any of the limits above is set */
  narrowed: boolean;
}

export interface Access {
  adminId: string;
  isOwner: boolean;
  /** the account's own permissions; on a server listed in serverPermissions the ones there apply instead */
  permissions: ReadonlySet<Permission>;
  serverPermissions: ReadonlyMap<string, ReadonlySet<Permission>>;
  allServers: boolean;
  /** the administrator may see every server, even when the API key in use may not */
  adminAllServers: boolean;
  /** the administrator may use every database; otherwise only the ones assigned to them */
  allDatabases: boolean;
  /** set when the caller uses an API key */
  key: KeyLimits | null;
}

const KNOWN = new Set<string>(ALL_PERMISSIONS);

@Injectable()
export class AccessService {
  constructor(private readonly prisma: PrismaService) {}

  /** Loads what an administrator may do, or what their API key may do. Disabled administrators get nothing. */
  async load(adminId: string, key: KeyLimits | null = null): Promise<Access | null> {
    const a = await this.prisma.admin.findUnique({ where: { id: adminId }, select: { id: true, isOwner: true, permissions: true, allServers: true, allDatabases: true, disabled: true, serverAccess: { where: { custom: true }, select: { serverId: true, permissions: true } } } });
    if (!a || a.disabled) return null;
    const own = a.isOwner ? ALL_PERMISSIONS : a.permissions.filter((p): p is Permission => KNOWN.has(p));
    const limit = (list: readonly Permission[]) => new Set<Permission>(key?.permissions ? list.filter((p) => key.permissions!.has(p)) : list);
    const permissions = limit(own);
    // per-server permissions only exist for an administrator who is limited to chosen servers
    const serverPermissions = new Map<string, ReadonlySet<Permission>>(a.isOwner || a.allServers ? [] : a.serverAccess.map((s) => [s.serverId, limit(SERVER_PERMISSIONS.filter((p) => s.permissions.includes(p)))]));
    // an owner's key with chosen permissions or servers is not "the owner": the owner's rights go past the permission list
    const isOwner = a.isOwner && !key?.permissions && !key?.serverIds;
    const adminAllServers = a.isOwner || a.allServers;
    return { adminId: a.id, isOwner, permissions, serverPermissions, adminAllServers, allServers: adminAllServers && !key?.serverIds, allDatabases: a.isOwner || a.allDatabases, key };
  }

  /** Holds one of these somewhere: on the account, or on at least one server. For a particular server use hasOn. */
  has(access: Access, perms: readonly Permission[]): boolean {
    return access.isOwner || perms.some((p) => access.permissions.has(p) || [...access.serverPermissions.values()].some((s) => s.has(p)));
  }

  /** What applies on this server (whether the server is reachable at all is canServer's question). */
  permissionsOn(access: Access, serverId: string): ReadonlySet<Permission> {
    return access.serverPermissions.get(serverId) ?? access.permissions;
  }

  hasOn(access: Access, serverId: string, perms: readonly Permission[]): boolean {
    if (access.isOwner) return true;
    const own = this.permissionsOn(access, serverId);
    // a permission that is not about one server (templates, creating) is always the account's
    return perms.some((p) => (SERVER_PERMISSIONS.includes(p) ? own : access.permissions).has(p));
  }

  async canServer(access: Access, serverId: string): Promise<boolean> {
    if (access.allServers) return true;
    if (access.key?.serverIds && !access.key.serverIds.has(serverId)) return false;
    if (access.adminAllServers) return true;
    return (await this.prisma.adminServerAccess.count({ where: { adminId: access.adminId, serverId } })) > 0;
  }

  /** null = every server; otherwise the ids this administrator may see. */
  async visibleServerIds(access: Access): Promise<string[] | null> {
    if (access.allServers) return null;
    const chosen = access.key?.serverIds;
    if (chosen && access.adminAllServers) return [...chosen];
    const own = (await this.prisma.adminServerAccess.findMany({ where: { adminId: access.adminId }, select: { serverId: true } })).map((r) => r.serverId);
    const granted = chosen ? own.filter((id) => chosen.has(id)) : own;
    // seeing servers may be given for some of them only
    return access.isOwner || access.permissions.has('servers.view') || !access.serverPermissions.size ? granted : granted.filter((id) => this.hasOn(access, id, ['servers.view']));
  }

  async canDatabase(access: Access, instanceId: string): Promise<boolean> {
    if (access.allDatabases) return true;
    return (await this.prisma.adminDbAccess.count({ where: { adminId: access.adminId, instanceId } })) > 0;
  }

  /** null = every database; otherwise the instance ids this administrator may use. */
  async visibleDatabaseIds(access: Access): Promise<string[] | null> {
    if (access.allDatabases) return null;
    return (await this.prisma.adminDbAccess.findMany({ where: { adminId: access.adminId }, select: { instanceId: true } })).map((r) => r.instanceId);
  }

  async assertServer(access: Access, serverId: string, perms: readonly Permission[]) {
    if (!this.hasOn(access, serverId, perms) || !(await this.canServer(access, serverId))) throw new ForbiddenException('You do not have permission to do that');
  }
}
