import type { Permission } from '@enderite/shared';

/**
 * Which permission each HTTP route needs. This table is the single place access is decided; a route that is not listed
 * here is reachable by the owner only (deny by default).
 *  - `any`    any signed-in administrator
 *  - `owner`  the owner only
 *  - perms    the administrator needs at least one of them
 * `server` names the path parameter that holds a server id: administrators limited to some servers can only reach those.
 */
export type Requirement = 'any' | 'owner' | { perms: Permission[]; server?: 'id' | 'serverId' };

const S = (...perms: Permission[]): Requirement => ({ perms, server: 'id' });
const G = (...perms: Permission[]): Requirement => ({ perms });

/**
 * What a limited API key may do with a route, decided per route. No entry means: a read-only key is refused, and a key
 * limited to some servers is refused unless the path names one of its servers (deny by default).
 *  - `read`    a read-only key may call it: it changes nothing and returns no password
 *  - `list`    covers several servers, but the answer only holds the key's own servers, or nothing about servers at all
 *  - `person`  never with an API key, whoever it belongs to
 *  - `newServer`  makes a server the key would not cover, so a key limited to some servers is refused
 */
export interface KeyRule { read?: true; list?: true; person?: true; newServer?: true }
const READ: KeyRule = { read: true };
const READ_LIST: KeyRule = { read: true, list: true };
const NEW_SERVER: KeyRule = { newServer: true };
const PERSON: KeyRule = { person: true };

/** [METHOD, path relative to /api/v1, requirement, what a limited API key may do] */
export const ROUTES: Array<[string, string, Requirement, KeyRule?]> = [
  ['GET', '/health/panel', G('servers.view', 'nodes.view', 'nodes.manage'), READ],
  // who may reach the panel: the owner only
  ['GET', '/settings/ip-policy', 'owner', READ],
  ['PUT', '/settings/ip-policy', 'owner'],
  ['GET', '/settings/ip-policy/check', 'owner', READ],
  ['PUT', '/settings/appearance', 'owner'],
  // servers
  ['GET', '/servers', G('servers.view'), READ_LIST],
  ['PUT', '/servers/order', G('servers.view')],
  ['GET', '/servers/preferences', G('servers.view'), READ_LIST],
  ['PUT', '/servers/views', G('servers.view')],
  ['PUT', '/servers/quick-commands', G('servers.console.command')],
  ['GET', '/servers/trends', G('servers.view'), READ_LIST],
  ['GET', '/servers/players-online', G('servers.view'), READ_LIST],
  ['PUT', '/servers/favorites/:id', S('servers.view')],
  ['DELETE', '/servers/favorites/:id', S('servers.view')],
  ['POST', '/servers', G('servers.create')],
  ['GET', '/servers/:id/clone', S('servers.view'), READ],
  ['POST', '/servers/:id/clone', S('servers.create'), NEW_SERVER],
  ['GET', '/servers/:id', S('servers.view'), READ],
  ['PATCH', '/servers/:id', S('servers.settings')],
  ['DELETE', '/servers/:id', S('servers.delete')],
  ['POST', '/servers/:id/power', S('servers.power', 'servers.kill')],
  ['POST', '/servers/:id/transfer', S('servers.transfer')],
  ['GET', '/servers/:id/transfer', S('servers.view'), READ],
  ['POST', '/servers/:id/install', S('servers.software')],
  ['POST', '/servers/:id/install/upload', S('servers.software')],
  ['POST', '/servers/:id/install/rollback', S('servers.software')],
  ['GET', '/servers/:id/software-update', S('servers.view'), READ],
  ['GET', '/servers/:id/sftp', S('servers.sftp'), READ],
  ['PUT', '/servers/:id/sftp', S('servers.sftp')],
  ['POST', '/servers/:id/sftp/password', S('servers.sftp')],
  ['DELETE', '/servers/:id/sftp', S('servers.sftp')],
  ['GET', '/servers/:id/installations', S('servers.view'), READ],
  ['GET', '/servers/:id/activity', S('servers.view'), READ],
  ['GET', '/servers/:id/timeline', S('servers.view'), READ],
  ['GET', '/servers/:id/crashes', S('servers.view'), READ],
  ['GET', '/servers/:id/diagnostics', S('servers.view'), READ],
  ['POST', '/servers/:id/performance/measure', S('servers.console.command')],
  ['GET', '/servers/:id/memory-advice', S('servers.view'), READ],
  ['GET', '/servers/:id/profiler', S('servers.console'), READ],
  ['POST', '/servers/:id/profiler/start', S('servers.console.command')],
  ['POST', '/servers/:id/profiler/stop', S('servers.console.command')],
  ['GET', '/servers/:id/players', S('servers.console'), READ],
  ['POST', '/servers/:id/players/:list', S('servers.players')],
  ['POST', '/servers/:id/players/:list/remove', S('servers.players')],
  ['POST', '/servers/:id/reachability', S('servers.view'), READ],
  ['GET', '/servers/:id/disk', S('servers.files'), READ],
  ['POST', '/servers/:id/command', S('servers.console.command')],
  ['GET', '/servers/:id/logs', S('servers.console'), READ],
  ['POST', '/servers/:id/logs/share', S('servers.console.command')],
  ['GET', '/servers/:id/logs/files', S('servers.console', 'servers.files'), READ],
  ['GET', '/servers/:id/logs/files/:name', S('servers.console', 'servers.files'), READ],
  ['GET', '/servers/:id/metrics', S('servers.view'), READ],
  ['GET', '/servers/:id/files', S('servers.files'), READ],
  ['GET', '/servers/:id/files/content', S('servers.files'), READ],
  ['PUT', '/servers/:id/files/content', S('servers.files.edit')],
  ['POST', '/servers/:id/files/mkdir', S('servers.files.edit')],
  ['POST', '/servers/:id/files/rename', S('servers.files.edit')],
  ['DELETE', '/servers/:id/files', S('servers.files.delete')],
  ['POST', '/servers/:id/files/upload', S('servers.files.edit')],
  ['GET', '/servers/:id/files/search', S('servers.files'), READ],
  ['GET', '/servers/:id/files/grep', S('servers.files'), READ],
  ['GET', '/servers/:id/files/copies', S('servers.files'), READ],
  ['GET', '/servers/:id/files/copies/:copyId', S('servers.files'), READ],
  ['POST', '/servers/:id/files/copies/:copyId/restore', S('servers.files.edit')],
  ['DELETE', '/servers/:id/files/copies/:copyId', S('servers.files.delete')],
  ['GET', '/servers/:id/files/versions', S('servers.files'), READ],
  ['GET', '/servers/:id/files/versions/:versionId', S('servers.files'), READ],
  ['POST', '/servers/:id/files/delete', S('servers.files.delete')],
  ['POST', '/servers/:id/files/move', S('servers.files.edit')],
  ['POST', '/servers/:id/files/copy', S('servers.files.edit')],
  ['POST', '/servers/:id/files/zip', S('servers.files.edit')],
  ['POST', '/servers/:id/files/extract', S('servers.files.edit')],
  ['POST', '/servers/:id/shell', S('servers.shell')],
  ['GET', '/servers/:id/shell/jobs/:jobId', S('servers.shell'), READ],
  ['GET', '/servers/:id/import', S('servers.import'), READ],
  ['POST', '/servers/:id/import/inspect', S('servers.import'), READ],
  ['POST', '/servers/:id/import', S('servers.import')],
  ['GET', '/servers/:id/import/jobs/:jobId', S('servers.import'), READ],
  ['DELETE', '/servers/:id/import/:name', S('servers.import')],
  ['GET', '/servers/:id/files/jobs/:jobId', S('servers.files'), READ],
  ['GET', '/servers/:id/files/download-zip', S('servers.files'), READ],
  ['GET', '/servers/:id/files/download', S('servers.files'), READ],
  // backups
  ['GET', '/backup-destinations', G('backups.destinations', 'servers.backups'), READ_LIST],
  ['POST', '/backup-destinations', G('backups.destinations')],
  ['PATCH', '/backup-destinations/:id', G('backups.destinations')],
  ['DELETE', '/backup-destinations/:id', G('backups.destinations')],
  ['POST', '/backup-destinations/:id/test', G('backups.destinations')],
  ['GET', '/servers/:id/backups', S('servers.backups'), READ],
  ['POST', '/servers/:id/backups', S('servers.backups')],
  ['PUT', '/servers/:id/backup-retention', S('servers.backups.delete')],
  ['PATCH', '/servers/:id/backups/:backupId', S('servers.backups.delete')],
  ['POST', '/servers/:id/backups/:backupId/restore', S('servers.backups.restore')],
  ['GET', '/servers/:id/backups/:backupId/download', S('servers.backups.download'), READ],
  ['DELETE', '/servers/:id/backups/:backupId', S('servers.backups.delete')],
  // networking
  ['GET', '/servers/:id/ports', S('servers.view'), READ],
  ['GET', '/servers/:id/ports/detected', S('servers.view'), READ],
  ['POST', '/servers/:id/ports', S('servers.network')],
  ['PATCH', '/servers/:id/ports/:portId', S('servers.network')],
  ['DELETE', '/servers/:id/ports/:portId', S('servers.network')],
  ['GET', '/servers/:id/networks', S('servers.view'), READ],
  ['PUT', '/servers/:id/networks', S('servers.network')],
  ['GET', '/ports', G('networks.manage', 'servers.settings', 'servers.network'), READ],
  ['GET', '/ports/check', G('networks.manage', 'servers.settings', 'servers.network'), READ],
  ['GET', '/networks', G('networks.manage', 'servers.settings', 'servers.network'), READ],
  ['POST', '/networks', G('networks.manage')],
  ['DELETE', '/networks/:id', G('networks.manage')],
  // databases (MariaDB)
  ['GET', '/databases', G('databases.manage', 'databases.query'), READ],
  ['POST', '/databases', G('databases.manage')],
  ['POST', '/databases/probe', G('databases.manage')],
  ['GET', '/databases/:id', G('databases.manage', 'databases.query'), READ],
  ['PATCH', '/databases/:id', G('databases.manage')],
  ['DELETE', '/databases/:id', G('databases.manage')],
  ['POST', '/databases/:id/power', G('databases.manage')],
  ['GET', '/databases/:id/logs', G('databases.manage'), READ],
  ['GET', '/databases/:id/connection', G('databases.manage', 'databases.query'), READ],
  ['GET', '/databases/:id/admin-credentials', G('databases.manage')],
  ['GET', '/databases/:id/databases', G('databases.manage', 'databases.query'), READ],
  ['GET', '/databases/:id/collations', G('databases.manage', 'databases.query'), READ],
  ['POST', '/databases/:id/databases', G('databases.manage')],
  ['DELETE', '/databases/:id/databases', G('databases.manage')],
  ['GET', '/databases/:id/users', G('databases.manage'), READ],
  ['POST', '/databases/:id/users', G('databases.manage')],
  ['POST', '/databases/:id/users/password', G('databases.manage')],
  ['GET', '/databases/:id/users/password', G('databases.manage')],
  ['POST', '/databases/:id/users/grant', G('databases.manage')],
  ['POST', '/databases/:id/users/drop', G('databases.manage')],
  ['GET', '/databases/:id/tables', G('databases.query'), READ],
  ['GET', '/databases/:id/table', G('databases.query'), READ],
  ['POST', '/databases/:id/rows/browse', G('databases.query'), READ],
  ['POST', '/databases/:id/rows', G('databases.edit')],
  ['PUT', '/databases/:id/rows', G('databases.edit')],
  ['POST', '/databases/:id/rows/delete', G('databases.edit')],
  ['POST', '/databases/:id/sql', G('databases.edit')],
  ['POST', '/databases/:id/import/live', G('databases.manage')],
  ['POST', '/databases/:id/import/file', G('databases.manage')],
  ['GET', '/databases/:id/export', G('databases.manage')],
  ['GET', '/databases/:id/tasks', G('databases.manage'), READ],
  ['GET', '/databases/:id/tasks/:taskId', G('databases.manage'), READ],
  ['POST', '/databases/:id/tasks/:taskId/cancel', G('databases.manage')],
  ['GET', '/databases/:id/backups', G('databases.manage'), READ],
  ['POST', '/databases/:id/backups', G('databases.manage')],
  ['POST', '/databases/:id/backups/restore', G('databases.manage')],
  ['GET', '/databases/:id/backups/:backupId/download', G('databases.manage')],
  ['PATCH', '/databases/:id/backups/:backupId', G('databases.manage')],
  ['DELETE', '/databases/:id/backups/:backupId', G('databases.manage')],
  ['GET', '/databases/:id/schedules', G('databases.manage'), READ],
  ['POST', '/databases/:id/schedules', G('databases.manage')],
  ['PUT', '/databases/:id/schedules/:scheduleId', G('databases.manage')],
  ['DELETE', '/databases/:id/schedules/:scheduleId', G('databases.manage')],
  // redis
  ['GET', '/redis', G('redis.manage', 'redis.query'), READ],
  ['POST', '/redis', G('redis.manage')],
  ['POST', '/redis/probe', G('redis.manage')],
  ['GET', '/redis/:id', G('redis.manage', 'redis.query'), READ],
  ['PATCH', '/redis/:id', G('redis.manage')],
  ['DELETE', '/redis/:id', G('redis.manage')],
  ['POST', '/redis/:id/power', G('redis.manage')],
  ['GET', '/redis/:id/logs', G('redis.manage'), READ],
  ['GET', '/redis/:id/connection', G('redis.manage', 'redis.query'), READ],
  ['GET', '/redis/:id/admin-credentials', G('redis.manage')],
  ['GET', '/redis/:id/info', G('redis.manage', 'redis.query'), READ],
  ['GET', '/redis/:id/keys', G('redis.query'), READ],
  ['GET', '/redis/:id/key', G('redis.query'), READ],
  ['POST', '/redis/:id/keys', G('redis.edit')],
  ['POST', '/redis/:id/keys/delete', G('redis.edit')],
  ['POST', '/redis/:id/keys/ttl', G('redis.edit')],
  ['POST', '/redis/:id/keys/rename', G('redis.edit')],
  ['POST', '/redis/:id/flush', G('redis.edit')],
  ['POST', '/redis/:id/command', G('redis.edit')],
  ['POST', '/redis/:id/import/live', G('redis.manage')],
  ['POST', '/redis/:id/import/file', G('redis.manage')],
  ['GET', '/redis/:id/export', G('redis.manage')],
  ['GET', '/redis/:id/tasks', G('redis.manage'), READ],
  ['GET', '/redis/:id/tasks/:taskId', G('redis.manage'), READ],
  ['POST', '/redis/:id/tasks/:taskId/cancel', G('redis.manage')],
  ['GET', '/redis/:id/backups', G('redis.manage'), READ],
  ['POST', '/redis/:id/backups', G('redis.manage')],
  ['POST', '/redis/:id/backups/restore', G('redis.manage')],
  ['GET', '/redis/:id/backups/:backupId/download', G('redis.manage')],
  ['PATCH', '/redis/:id/backups/:backupId', G('redis.manage')],
  ['DELETE', '/redis/:id/backups/:backupId', G('redis.manage')],
  ['GET', '/redis/:id/schedules', G('redis.manage'), READ],
  ['POST', '/redis/:id/schedules', G('redis.manage')],
  ['PUT', '/redis/:id/schedules/:scheduleId', G('redis.manage')],
  ['DELETE', '/redis/:id/schedules/:scheduleId', G('redis.manage')],
  // java runtimes
  ['GET', '/java', G('java.manage', 'servers.settings', 'servers.software', 'servers.create'), READ_LIST],
  ['POST', '/java', G('java.manage')],
  ['POST', '/java/:id/update', G('java.manage')],
  ['DELETE', '/java/:id', G('java.manage')],
  // plugins
  ['GET', '/servers/:id/plugins', S('servers.plugins'), READ],
  ['GET', '/servers/:id/plugins/search', S('servers.plugins'), READ],
  ['GET', '/servers/:id/plugins/repo/:source/:externalId/versions', S('servers.plugins'), READ],
  ['GET', '/servers/:id/plugins/updates', S('servers.plugins'), READ],
  ['POST', '/servers/:id/plugins', S('servers.plugins.manage')],
  ['POST', '/servers/:id/plugins/detect', S('servers.plugins.manage')],
  ['POST', '/servers/:id/plugins/link', S('servers.plugins.manage')],
  ['DELETE', '/servers/:id/plugins/:fileName/link', S('servers.plugins.manage')],
  ['PATCH', '/servers/:id/plugins/:fileName', S('servers.plugins.manage')],
  ['DELETE', '/servers/:id/plugins/:fileName', S('servers.plugins.manage')],
  ['GET', '/notifications', G('servers.view', 'nodes.view', 'nodes.manage', 'alerts.manage'), READ_LIST],
  ['POST', '/notifications/read', G('servers.view', 'nodes.view', 'nodes.manage', 'alerts.manage')],
  ['POST', '/notifications/delete', G('servers.view', 'nodes.view', 'nodes.manage', 'alerts.manage')],
  ['GET', '/notifications/push', G('servers.view', 'nodes.view', 'nodes.manage', 'alerts.manage'), READ],
  ['POST', '/notifications/push/subscribe', G('servers.view', 'nodes.view', 'nodes.manage', 'alerts.manage')],
  ['POST', '/notifications/push/unsubscribe', G('servers.view', 'nodes.view', 'nodes.manage', 'alerts.manage')],
  ['GET', '/plugin-profiles', G('servers.plugins'), READ],
  ['DELETE', '/plugin-profiles/:pid', G('servers.plugins.manage')],
  ['POST', '/servers/:id/plugin-profiles', S('servers.plugins.manage')],
  ['POST', '/servers/:id/plugin-profiles/:pid/apply', S('servers.plugins.manage')],
  ['GET', '/servers/:id/modpack', S('servers.plugins'), READ],
  ['GET', '/servers/:id/modpack/search', S('servers.plugins'), READ],
  ['GET', '/servers/:id/modpack/projects/:projectId/versions', S('servers.plugins'), READ],
  ['POST', '/servers/:id/modpack', S('servers.plugins.manage')],
  // scheduler
  ['GET', '/servers/:id/tasks', S('servers.schedules'), READ],
  ['POST', '/servers/:id/tasks', S('servers.schedules.edit')],
  ['PATCH', '/servers/:id/tasks/:taskId', S('servers.schedules.edit')],
  ['DELETE', '/servers/:id/tasks/:taskId', S('servers.schedules.edit')],
  ['POST', '/servers/:id/tasks/:taskId/run', S('servers.schedules.edit')],
  ['POST', '/servers/:id/tasks/:taskId/cancel', S('servers.schedules.edit')],
  ['GET', '/servers/:id/tasks/:taskId/history', S('servers.schedules'), READ],
  // catalogue and templates
  ['GET', '/software', G('servers.create', 'servers.settings', 'servers.software'), READ_LIST],
  ['GET', '/software/:type/versions', G('servers.create', 'servers.settings', 'servers.software'), READ_LIST],
  ['GET', '/software/:type/versions/:version/builds', G('servers.create', 'servers.settings', 'servers.software'), READ_LIST],
  ['GET', '/software/:type/versions/:version/java', G('servers.create', 'servers.settings', 'servers.software'), READ_LIST],
  ['GET', '/templates', G('templates.manage', 'servers.create'), READ],
  ['POST', '/templates', G('templates.manage')],
  ['POST', '/templates/from-server/:serverId', { perms: ['templates.manage'], server: 'serverId' }],
  ['PATCH', '/templates/:id', G('templates.manage')],
  ['DELETE', '/templates/:id', G('templates.manage')],
  ['POST', '/templates/:id/create-server', G('servers.create')],
  // nodes
  ['GET', '/nodes', G('nodes.view', 'nodes.manage', 'servers.create'), READ],
  ['GET', '/nodes/:id', G('nodes.view', 'nodes.manage', 'servers.create'), READ],
  ['GET', '/nodes/:id/system', G('nodes.view', 'nodes.manage'), READ],
  ['GET', '/nodes/:id/metrics', G('nodes.view', 'nodes.manage'), READ],
  ['GET', '/nodes/:id/storage', G('nodes.view', 'nodes.manage'), READ],
  ['POST', '/nodes/:id/storage/scan', G('nodes.manage')],
  ['POST', '/nodes/:id/storage/docker/prune', G('nodes.manage')],
  ['DELETE', '/nodes/:id/storage/leftover/:serverId', G('nodes.manage')],
  ['POST', '/nodes', G('nodes.manage')],
  ['PATCH', '/nodes/:id', G('nodes.manage')],
  ['DELETE', '/nodes/:id', G('nodes.manage')],
  ['POST', '/nodes/:id/rotate-secret', G('nodes.manage')],
  ['POST', '/nodes/:id/rotate-secret/manual', G('nodes.manage')],
  ['POST', '/nodes/enrollments', G('nodes.manage')],
  // audit, updates
  ['GET', '/audit-logs', G('audit.view'), READ],
  ['GET', '/audit-logs/facets', G('audit.view'), READ],
  ['GET', '/audit-logs/export', G('audit.view'), READ],
  ['GET', '/updates', G('updates.manage'), READ],
  ['POST', '/updates/check', G('updates.manage')],
  ['POST', '/updates/apply', G('updates.manage')],
  ['POST', '/updates/nodes/:nodeId/daemon', G('updates.manage')],
  // administrators and alerts
  ['GET', '/admins', G('admins.manage'), READ],
  ['GET', '/admins/databases', G('admins.manage'), READ],
  ['POST', '/admins', G('admins.manage'), PERSON],
  ['PATCH', '/admins/:id', G('admins.manage'), PERSON],
  ['DELETE', '/admins/:id', G('admins.manage'), PERSON],
  ['GET', '/roles', G('admins.manage'), READ],
  ['POST', '/roles', G('admins.manage'), PERSON],
  ['PATCH', '/roles/:id', G('admins.manage'), PERSON],
  ['DELETE', '/roles/:id', G('admins.manage'), PERSON],
  ['GET', '/alerts/channels', G('alerts.manage'), READ],
  ['POST', '/alerts/channels', G('alerts.manage')],
  ['PATCH', '/alerts/channels/:id', G('alerts.manage')],
  ['DELETE', '/alerts/channels/:id', G('alerts.manage')],
  ['POST', '/alerts/channels/:id/test', G('alerts.manage')],
  ['GET', '/alerts/events', G('alerts.manage'), READ],
  ['GET', '/alerts/network-policy', G('alerts.manage'), READ],
  ['PUT', '/alerts/network-policy', G('alerts.manage')],
];

const TABLE = new Map(ROUTES.map(([m, p, r, k]) => [`${m} ${p}`, { need: r, key: k ?? {} }]));

export interface RouteRule { need: Requirement; key: KeyRule }

/** Routes under /auth are about the caller's own account and handle their own checks; everything else is looked up. */
export function ruleFor(method: string, path: string): RouteRule {
  if (path.startsWith('/auth/') || path === '/auth') return { need: 'any', key: {} };
  return TABLE.get(`${method.toUpperCase()} ${path}`) ?? { need: 'owner', key: {} };
}
export const requirementFor = (method: string, path: string): Requirement => ruleFor(method, path).need;

/** Why a limited API key may not call this route, or null when its limits allow it (permissions are checked separately). */
export function keyRefusal(rule: RouteRule, key: { narrowed: boolean; readOnly: boolean; serverIds: ReadonlySet<string> | null }): string | null {
  if (rule.key.person) return 'API keys cannot create, change or delete administrators and roles; do this in the panel';
  if (rule.need === 'any' && key.narrowed) return 'A limited API key cannot use the account of its administrator';
  if (key.readOnly && !rule.key.read) return 'This API key is read-only';
  if (key.serverIds) {
    const named = typeof rule.need === 'object' && !!rule.need.server;
    if (rule.key.newServer || (!named && !rule.key.list)) return 'This API key is limited to chosen servers, so it cannot do that';
  }
  return null;
}

export const hasRoute = (method: string, path: string) => path.startsWith('/auth/') || TABLE.has(`${method.toUpperCase()} ${path}`);
