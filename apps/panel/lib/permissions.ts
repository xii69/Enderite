import type { Permission } from '@enderite/shared';

/** serverPermissions: on the servers listed there, these apply instead of the account's own. */
type Holder = { isOwner: boolean; permissions: readonly Permission[]; serverPermissions?: Record<string, readonly Permission[]> } | null;

/** Everything held somewhere: on the account or on at least one server. */
export const allPermissionsOf = (me: Holder): Permission[] => (me ? [...new Set([...me.permissions, ...Object.values(me.serverPermissions ?? {}).flat()])] : []);

/** What applies on one server. */
export const permissionsOn = (me: Holder, serverId: string): readonly Permission[] => (me ? me.serverPermissions?.[serverId] ?? me.permissions : []);

/** True when the administrator holds at least one of the permissions somewhere (the owner holds all). The API enforces this independently. */
export const hasPermission = (me: Holder, perms: readonly Permission[]) => !!me && (me.isOwner || perms.some((p) => allPermissionsOf(me).includes(p)));

/** The same for one server. */
export const hasPermissionOn = (me: Holder, serverId: string, perms: readonly Permission[]) => !!me && (me.isOwner || perms.some((p) => permissionsOn(me, serverId).includes(p)));
