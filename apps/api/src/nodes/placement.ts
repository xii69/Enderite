/**
 * Automatic placement: which node should get a new server? Only nodes that are online, not cordoned, below their
 * server cap and with room for the requested memory/disk are eligible; among those, the one with the most free
 * memory (as a share of its limit, or of its real RAM when no limit is set) wins, ties go to fewer servers, then name.
 */
export interface PlacementCandidate {
  id: string; name: string; status: 'ONLINE' | 'OFFLINE' | 'UNKNOWN'; cordoned: boolean; maxServers: number | null;
  memoryLimitMb: number | null; diskLimitMb: number | null; allocatedMemoryMb: number; allocatedDiskMb: number; serverCount: number;
  /** Real total memory from the last health sample, used only when memoryLimitMb is null */
  memTotalMb: number | null;
}
export interface PlacementRequest { memoryMb: number; diskMb: number }

/** Why a node cannot take the server, or null when it can. */
export function placementBlocker(n: PlacementCandidate, r: PlacementRequest): string | null {
  if (n.status !== 'ONLINE') return `node "${n.name}" is ${n.status.toLowerCase()}`;
  if (n.cordoned) return `node "${n.name}" is cordoned (no new servers)`;
  if (n.maxServers != null && n.serverCount >= n.maxServers) return `node "${n.name}" already has its maximum of ${n.maxServers} servers`;
  if (n.memoryLimitMb != null && n.allocatedMemoryMb + r.memoryMb > n.memoryLimitMb) return `node "${n.name}" has no ${r.memoryMb} MiB of its ${n.memoryLimitMb} MiB memory allocation left`;
  if (n.diskLimitMb != null && n.allocatedDiskMb + r.diskMb > n.diskLimitMb) return `node "${n.name}" has no ${r.diskMb} MiB of its ${n.diskLimitMb} MiB disk allocation left`;
  return null;
}

function freeShare(n: PlacementCandidate): number {
  const total = n.memoryLimitMb ?? n.memTotalMb;
  return total && total > 0 ? (total - n.allocatedMemoryMb) / total : 0;
}

export function pickNode(nodes: PlacementCandidate[], r: PlacementRequest): { node: PlacementCandidate } | { error: string } {
  if (nodes.length === 0) return { error: 'No node is registered' };
  const ok = nodes.filter((n) => placementBlocker(n, r) === null);
  if (ok.length === 0) return { error: `No node can take this server: ${nodes.map((n) => placementBlocker(n, r)).join('; ')}` };
  ok.sort((a, b) => freeShare(b) - freeShare(a) || a.serverCount - b.serverCount || a.name.localeCompare(b.name));
  return { node: ok[0] as PlacementCandidate };
}

/** Status shown for a node: a single failed poll does not flip it. */
export function nextNodeHealth(prevFailures: number, prevStatus: 'ONLINE' | 'OFFLINE' | 'UNKNOWN', ok: boolean): { failures: number; status: 'ONLINE' | 'OFFLINE' | 'UNKNOWN' } {
  if (ok) return { failures: 0, status: 'ONLINE' };
  const failures = prevFailures + 1;
  return { failures, status: failures >= 2 ? 'OFFLINE' : prevStatus };
}

/**
 * Docker memory limits are caps, not reservations: if the servers' limits add up to more than the machine has, the host
 * can run out of RAM and the kernel kills something. Says so in plain words, or returns null when it fits comfortably.
 */
export function memoryNote(allocatedMb: number, totalMb: number | null): string | null {
  if (!totalMb || totalMb <= 0 || allocatedMb <= 0) return null;
  const pct = Math.round((allocatedMb / totalMb) * 100);
  if (allocatedMb > totalMb) return `Server limits add up to ${allocatedMb} MiB but the machine has ${totalMb} MiB (${pct}%). If they all fill up, the host runs out of memory and the kernel stops something.`;
  if (pct >= 85) return `Server limits add up to ${allocatedMb} of ${totalMb} MiB (${pct}%). Leave room for the system, the panel and the page cache.`;
  return null;
}
