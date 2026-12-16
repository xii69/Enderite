import type { PowerState } from '@prisma/client';

export interface DaemonStatus {
  exists: boolean;
  status: string;
  running: boolean;
  ready: boolean;
  exitCode: number;
  oomKilled: boolean;
  startedAt?: string;
  finishedAt?: string;
  diskUsedBytes: number;
  /** The daemon stops a server whose data outgrows its disk limit and reports it here until space is freed. */
  diskExceeded?: boolean;
  /** The limit is enforced by the filesystem (writes fail at the limit), not just checked. */
  diskHard?: boolean;
  /** The server has a disk image that is not mounted: its folder looks empty, and the daemon refuses file access and backups (protocol 25). */
  diskDetached?: boolean;
  stats?: { cpuPercent: number; memoryBytes: number; memoryLimitBytes: number; netRxBytes: number; netTxBytes: number; pids: number; anonBytes?: number; fileBytes?: number; shmemBytes?: number; kernelBytes?: number; peakBytes?: number; cpuPeriods?: number; cpuThrottledPeriods?: number };
}

export interface Reconciled { state: PowerState; desiredRunning: boolean; crashed: boolean; error?: string; diskExceeded?: boolean }

/**
 * Decides the panel-side state from what the administrator asked for (`desiredRunning`) and what Docker reports.
 * The key distinction: a process that exits while we wanted it running is a crash (or a self-stop if exit code 0);
 * one that exits after we asked it to stop is a normal stop, whatever its exit code (143/137 are expected there).
 */
export function reconcile(current: PowerState, desiredRunning: boolean, d: DaemonStatus): Reconciled {
  if (!d.exists) return { state: current === 'ERROR' ? 'ERROR' : 'OFFLINE', desiredRunning: false, crashed: false };

  if (d.running) {
    if (current === 'STOPPING') return { state: 'STOPPING', desiredRunning: false, crashed: false };
    return { state: d.ready ? 'RUNNING' : 'STARTING', desiredRunning: true, crashed: false };
  }

  // Not running.
  if (current === 'STOPPING' || !desiredRunning) {
    // A recorded crash/error stays visible until the administrator acts.
    if (current === 'CRASHED' || current === 'ERROR') return { state: current, desiredRunning: false, crashed: false };
    return { state: 'OFFLINE', desiredRunning: false, crashed: false };
  }
  if (current === 'STARTING' || current === 'RUNNING') {
    if (d.diskExceeded) return { state: 'ERROR', desiredRunning: false, crashed: false, diskExceeded: true, error: 'Stopped: the server\'s files exceed its disk limit. Free up space or raise the limit in Settings, then start it again.' };
    if (d.exitCode === 0 && !d.oomKilled) return { state: 'OFFLINE', desiredRunning: false, crashed: false }; // stopped itself (e.g. /stop)
    return {
      state: 'CRASHED', desiredRunning, crashed: true,
      error: d.oomKilled ? 'Killed by the kernel: out of memory (see the crash details for the likely cause and a suggested limit)' : `Exited unexpectedly with code ${d.exitCode}`,
    };
  }
  return { state: current === 'CRASHED' ? 'CRASHED' : 'OFFLINE', desiredRunning, crashed: false };
}
