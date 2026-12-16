import { tr } from '@/lib/i18n';

export interface UpdateRecordDto { id: string; component: string; fromVersion: string; toVersion: string; status: 'RUNNING' | 'SUCCEEDED' | 'FAILED' | 'ROLLED_BACK'; log: string; startedAt: string; finishedAt: string | null }
export interface UpdateStatusDto { current: string; configured: boolean; keysInstalled: number; running: boolean; history: UpdateRecordDto[] }
export interface UpdateCheckDto { current: string; latest: string; available: boolean; channel: string | null; createdAt: string | null; daemonArchitectures: string[] }

/** Why updates cannot be checked right now, or null when they can. */
export function updateBlocker(s: Pick<UpdateStatusDto, 'configured' | 'keysInstalled'>): string | null {
  if (!s.configured) return tr('updates-lib.noUpdateSourceConfigured');
  if (s.keysInstalled === 0) return tr('updates-lib.noReleaseKeyInstalled');
  return null;
}

export function statusLabel(s: UpdateRecordDto['status']): string {
  return { RUNNING: tr('updates-lib.progress'), SUCCEEDED: tr('updates-lib.succeeded'), FAILED: tr('updates-lib.failed'), ROLLED_BACK: tr('updates-lib.rolledBackAutomatically') }[s];
}
