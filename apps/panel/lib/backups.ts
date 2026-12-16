import { tr, trn, type MessageKey } from '@/lib/i18n';

export interface BackupDto {
  id: string; name: string; status: 'PENDING' | 'RUNNING' | 'SUCCEEDED' | 'FAILED' | 'RESTORING'; trigger: string; sizeBytes: number | null; sha256: string | null;
  locked: boolean; destinationId: string | null; destinationName: string | null; localPresent: boolean; remote: boolean; error: string | null; progress: number;
  exclude: string[]; createdAt: string; finishedAt: string | null;
}
export interface DestinationDto { id: string; name: string; endpoint: string; region: string; bucket: string; prefix: string; pathStyle: boolean; hasCredentials: boolean }

export const isActive = (b: Pick<BackupDto, 'status'>) => b.status === 'RUNNING' || b.status === 'PENDING' || b.status === 'RESTORING';

/** Where the archive can be found, in words. */
export function locationLabel(b: Pick<BackupDto, 'localPresent' | 'remote' | 'destinationName'>): string {
  const name = b.destinationName ?? tr('backups.loc.bucket');
  if (b.remote && b.localPresent) return tr('backups.loc.both', { name });
  if (b.remote) return tr('backups.loc.s3', { name });
  return tr('backups.loc.node');
}

/** What the UI offers for one backup; the API enforces the same rules. */
export function backupActions(b: BackupDto, serverStopped: boolean, anyActive: boolean) {
  const ok = b.status === 'SUCCEEDED';
  return {
    restore: ok && serverStopped && !anyActive,
    download: ok && b.localPresent,
    lock: ok,
    remove: !isActive(b) && !b.locked,
  };
}

const TRIGGER_KEY: Record<string, MessageKey> = { manual: 'backups.trigger.manual', scheduled: 'backups.trigger.scheduled', 'pre-update': 'backups.trigger.preUpdate', 'pre-restore': 'backups.trigger.preRestore' };
/** What started a backup, in words (an unknown trigger is shown as it is). */
export const triggerLabel = (trigger: string) => (TRIGGER_KEY[trigger] ? tr(TRIGGER_KEY[trigger]) : trigger);
const STATUS_KEY: Record<BackupDto['status'], MessageKey> = { PENDING: 'backups.status.PENDING', RUNNING: 'backups.status.RUNNING', SUCCEEDED: 'backups.status.SUCCEEDED', FAILED: 'backups.status.FAILED', RESTORING: 'backups.status.RESTORING' };
export const statusLabel = (status: BackupDto['status']) => (STATUS_KEY[status] ? tr(STATUS_KEY[status]) : String(status).toLowerCase());

/** One pattern per line or comma-separated; blanks dropped; mirrors the API's limits (100 patterns of at most 200 chars). */
export function parseExcludes(text: string): { patterns: string[]; error?: string } {
  const patterns = text.split(/[\n,]/).map((x) => x.trim()).filter(Boolean);
  if (patterns.length > 100) return { patterns, error: tr('backups.err.tooMany') };
  if (patterns.some((p) => p.length > 200)) return { patterns, error: tr('backups.err.tooLong') };
  return { patterns };
}

export function retentionSummary(count: number, days: number): string {
  if (!count && !days) return tr('backups.ret.all');
  const newest = count ? trn('backups.ret.newest', count) : '';
  const younger = days ? trn('backups.ret.younger', days) : '';
  return tr('backups.ret.keeps', { rules: newest && younger ? tr('backups.ret.and', { first: newest, second: younger }) : newest || younger });
}
