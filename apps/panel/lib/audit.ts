import { tr, type MessageKey } from '@/lib/i18n';
export interface AuditFilters { q: string; action: string; admin: string; targetType: string; success: '' | 'true' | 'false'; from: string; to: string }
export const EMPTY_FILTERS: AuditFilters = { q: '', action: '', admin: '', targetType: '', success: '', from: '', to: '' };

/** "2026-03-05" (a date input) → the start of that day in the browser's time zone, as an ISO instant. */
export function dayStartIso(d: string): string | undefined {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(d);
  if (!m) return undefined;
  const t = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 0, 0, 0, 0);
  return Number.isNaN(t.getTime()) ? undefined : t.toISOString();
}
/** The "to" date is inclusive for people, exclusive for the API: use the start of the next day. */
export function dayEndIso(d: string): string | undefined {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(d);
  if (!m) return undefined;
  const t = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + 1, 0, 0, 0, 0);
  return Number.isNaN(t.getTime()) ? undefined : t.toISOString();
}

export function auditQuery(f: AuditFilters, page?: number, pageSize?: number): string {
  const p = new URLSearchParams();
  const put = (k: string, v: string | undefined) => { if (v) p.set(k, v); };
  put('q', f.q.trim()); put('action', f.action); put('admin', f.admin); put('targetType', f.targetType); put('success', f.success);
  put('from', dayStartIso(f.from)); put('to', dayEndIso(f.to));
  if (page && page > 1) p.set('page', String(page));
  if (pageSize) p.set('pageSize', String(pageSize));
  const s = p.toString();
  return s ? `?${s}` : '';
}

export const auditExportPath = (f: AuditFilters) => `/api/v1/audit-logs/export${auditQuery(f)}`;

/** Groups the action names ("server.create") by their first segment for a grouped drop-down. */
export function groupActions(actions: string[]): [string, string[]][] {
  const g = new Map<string, string[]>();
  for (const a of actions) { const k = a.split('.')[0] ?? a; (g.get(k) ?? g.set(k, []).get(k)!).push(a); }
  return [...g.entries()].sort(([a], [b]) => a.localeCompare(b));
}

export function activeFilterCount(f: AuditFilters): number { return Object.values(f).filter((v) => v !== '').length; }

export function summarizeMetadata(m: unknown): string {
  if (m === null || m === undefined) return '';
  if (typeof m !== 'object') return String(m);
  return Object.entries(m as Record<string, unknown>).map(([k, v]) => `${k}: ${typeof v === 'object' ? JSON.stringify(v) : String(v)}`).join(' · ');
}

/** Action names that have their own translated label (audit-lib.<action> in lib/i18n/areas/audit-lib.ts). */
const KNOWN_ACTIONS = new Set<string>([
  'auth.login', 'auth.logout', 'auth.totp', 'auth.password_change', 'auth.2fa_enable', 'auth.2fa_disable', 'auth.passkey_add', 'auth.passkey_remove', 'auth.session_revoke',
  'token.create', 'token.revoke', 'token.ip_denied', 'admin.create', 'admin.update', 'admin.delete', 'role.create', 'role.update', 'role.delete', 'server.create', 'server.update', 'server.delete',
  'server.install', 'server.start', 'server.stop', 'server.restart', 'server.kill', 'server.command', 'server.crash', 'server.auto_restart',
  'server.properties.fixed', 'server.upload_jar', 'server.modpack', 'server.networks', 'server.transfer.start', 'server.transfer',
  'file.write', 'file.upload', 'file.download', 'file.delete', 'file.rename', 'file.move', 'file.copy', 'file.mkdir', 'file.zip',
  'file.extract', 'file.restore_copy', 'file.delete_copy', 'server.import', 'server.import.delete', 'backup.create', 'backup.finish', 'backup.restore_start', 'backup.restore',
  'backup.delete', 'backup.download', 'backup.update', 'backup.retention', 'backup_destination.create', 'backup_destination.update',
  'backup_destination.delete', 'plugin.install', 'plugin.update', 'plugin.remove', 'plugin.enable', 'plugin.disable', 'plugin.profile.save',
  'plugin.profile.apply', 'plugin.profile.delete', 'port.add', 'port.update', 'port.remove', 'network.create', 'network.delete',
  'task.create', 'task.update', 'task.delete', 'task.run', 'task.cancel', 'server.log_share', 'template.create', 'template.update', 'template.delete', 'node.create',
  'node.update', 'node.delete', 'node.enroll', 'node.enrollment.create', 'node.rotate_secret', 'java.install', 'java.update', 'java.remove',
  'alert.channel.create', 'alert.channel.update', 'alert.channel.delete',
  'alert.channel.test', 'alert.network_policy.update', 'audit.export', 'update.apply', 'update.daemon', 'database.create',
  'database.sql.run', 'database.export', 'redis.command', 'redis.flush',
  'access.ip_denied', 'access.ip_policy.reset', 'access.ip_policy.update', 'admin.reset', 'appearance.preferences', 'appearance.site',
  'auth.session_revoke_others', 'database.backup.delete', 'database.backup.start', 'database.import.file.start',
  'database.import.live.start', 'database.restore.start', 'database.row.delete', 'database.row.insert', 'database.row.update',
  'database.schedule.create', 'database.schedule.delete', 'database.schedule.update', 'database.sql.create', 'database.sql.drop',
  'database.sql.grant', 'database.sql.user.create', 'database.sql.user.drop', 'database.sql.user.password', 'database.sql.user.reveal',
  'plugin.detect', 'plugin.link', 'plugin.unlink', 'redis.backup.start', 'redis.import.file.start', 'redis.import.live.start',
  'redis.key.delete', 'redis.key.rename', 'redis.key.ttl', 'redis.restore.start', 'server.clone', 'server.rollback', 'server.shell',
  'sftp.disable', 'sftp.enable', 'sftp.password', 'sftp.remove', 'storage.remove_leftover', 'storage.scan'
]);

/** "server.create" → "Server created". Unknown names become readable words ("database.row.frobnicate" → "Database row frobnicate"). */
export function actionLabel(action: string): string {
  if (KNOWN_ACTIONS.has(action)) return tr(`audit-lib.${action}` as MessageKey);
  const words = action.split(/[._]/).filter(Boolean).join(' ');
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : action;
}
