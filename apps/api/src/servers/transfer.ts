/** Pure helpers for moving a server between nodes (no I/O, unit-tested). */

export interface TransferPortIn { id: string; scope: 'INTERNAL' | 'SHARED_NETWORK' | 'HOST_LOCAL' | 'LAN' | 'PUBLIC'; protocol: 'TCP' | 'UDP'; hostPort: number | null; bindIp: string | null; label: string | null; isPrimary: boolean }

/**
 * What happens to each port when the server lands on another node: INTERNAL keeps nothing published; HOST_LOCAL stays
 * on loopback; LAN/PUBLIC bind the target node's default address (an address picked for the old machine means nothing
 * on the new one). The administrator is told whenever a custom address was dropped.
 */
export function planPorts(ports: TransferPortIn[], targetDefaultBindIp: string, nodeDefaultOfSource: string): { id: string; scope: TransferPortIn['scope']; bindIp: string | null; wantHostPort: number | null; note?: string }[] {
  return ports.map((p) => {
    if (p.scope === 'INTERNAL' || p.scope === 'SHARED_NETWORK') return { id: p.id, scope: p.scope, bindIp: null, wantHostPort: null };
    if (p.scope === 'HOST_LOCAL') return { id: p.id, scope: p.scope, bindIp: '127.0.0.1', wantHostPort: p.hostPort };
    const custom = p.bindIp !== null && p.bindIp !== nodeDefaultOfSource && p.bindIp !== targetDefaultBindIp;
    return { id: p.id, scope: p.scope, bindIp: targetDefaultBindIp, wantHostPort: p.hostPort, ...(custom ? { note: `${p.label ?? 'port'} was bound to ${p.bindIp}; it now uses the target node's default address ${targetDefaultBindIp}` } : {}) };
  });
}

export interface TransferStatus {
  state: 'running' | 'succeeded' | 'failed';
  step: 'checking' | 'archiving' | 'downloading' | 'preparing' | 'uploading' | 'restoring' | 'starting-container' | 'switching' | 'cleaning-up' | 'done';
  /** 0-100 within the current step, when known */
  percent: number | null;
  fromNode: string; toNode: string;
  startedAt: string; finishedAt?: string;
  bytes?: number;
  error?: string;
  /** things that changed or could not be cleaned up; shown to the administrator */
  notes: string[];
}

export const STEP_LABEL: Record<TransferStatus['step'], string> = {
  checking: 'Checking', archiving: 'Archiving files on the old node', downloading: 'Copying to the panel host', preparing: 'Preparing the new node',
  uploading: 'Sending to the new node', restoring: 'Unpacking on the new node', 'starting-container': 'Creating the container', switching: 'Switching over',
  'cleaning-up': 'Cleaning up the old node', done: 'Done',
};

/** Free space needed on the panel host for the archive plus a safety margin. */
export const transferSpaceNeeded = (archiveBytes: number) => archiveBytes + 256 * 1024 * 1024;
