import type { Permission } from '@enderite/shared';

/** True when the administrator holds at least one of the permissions (the owner holds all). The API enforces this independently. */
export const hasPermission = (me: { isOwner: boolean; permissions: readonly Permission[] } | null, perms: readonly Permission[]) =>
  !!me && (me.isOwner || perms.some((p) => me.permissions.includes(p)));
