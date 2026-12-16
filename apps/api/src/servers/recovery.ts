import type { CrashPolicy } from '@prisma/client';

export interface RecoveryInput {
  policy: CrashPolicy;
  maxRetries: number;
  backoffBaseSec: number;
  backoffMaxSec: number;
  /** Crashes inside the observation window, including the one being decided on. */
  crashesInWindow: number;
}
export interface RecoveryDecision { restart: boolean; attempt: number; delaySec: number; reason: string }

/** Length of the window in which crashes count as one crash loop. A server that runs stably for longer starts afresh. */
export const CRASH_WINDOW_SEC = 30 * 60;

/**
 * Decides whether a crashed server is restarted automatically and after how long. Exponential back-off
 * (base, 2·base, 4·base … capped at max) is the crash-loop protection; RETRY_N and ONCE give up for good
 * and leave the server CRASHED for the administrator.
 */
export function decideRecovery(i: RecoveryInput): RecoveryDecision {
  const attempt = Math.max(1, i.crashesInWindow);
  const delaySec = Math.min(i.backoffMaxSec, i.backoffBaseSec * 2 ** (attempt - 1));
  switch (i.policy) {
    case 'NEVER': return { restart: false, attempt, delaySec: 0, reason: 'Automatic restart is disabled for this server' };
    case 'ONCE':
      return attempt <= 1 ? { restart: true, attempt, delaySec, reason: 'Restarting once after a crash' }
        : { restart: false, attempt, delaySec: 0, reason: 'It crashed again after its one automatic restart; giving up' };
    case 'RETRY_N':
      return attempt <= i.maxRetries ? { restart: true, attempt, delaySec, reason: `Automatic restart ${attempt} of ${i.maxRetries}` }
        : { restart: false, attempt, delaySec: 0, reason: `Crashed ${attempt} times within ${CRASH_WINDOW_SEC / 60} minutes; giving up after ${i.maxRetries} automatic restarts` };
    case 'CONTINUOUS': return { restart: true, attempt, delaySec, reason: `Automatic restart (attempt ${attempt}, waiting ${delaySec}s)` };
  }
}
