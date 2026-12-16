import type { ServerDto } from '@enderite/shared';
import { tr } from '@/lib/i18n';

const isState = (state: ServerDto['state']) => tr('bulk.itIs', { state: tr(`state.${state}`).toLowerCase() });

export type BulkAction = 'start' | 'stop' | 'restart';
const STARTABLE = new Set(['OFFLINE', 'CRASHED', 'ERROR']);
const STOPPABLE = new Set(['RUNNING', 'STARTING']);

/** Which of the selected servers an action applies to, and why the others are left out. Nothing is attempted on a server in the wrong state. */
export function bulkPlan(action: BulkAction, servers: readonly Pick<ServerDto, 'id' | 'name' | 'state' | 'node'>[]): { run: string[]; skipped: Array<{ name: string; reason: string }> } {
  const run: string[] = []; const skipped: Array<{ name: string; reason: string }> = [];
  for (const s of servers) {
    const state = s.state.toLowerCase();
    if (s.node.status === 'OFFLINE') { skipped.push({ name: s.name, reason: tr('bulk.nodeUnreachable') }); continue; }
    const ok = action === 'start' ? STARTABLE.has(s.state) : action === 'stop' ? STOPPABLE.has(s.state) : s.state === 'RUNNING';
    if (ok) run.push(s.id); else skipped.push({ name: s.name, reason: isState(s.state) });
  }
  return { run, skipped };
}

/** Servers a console command can go to: running ones on a reachable node. */
export function commandPlan(servers: readonly Pick<ServerDto, 'id' | 'name' | 'state' | 'node'>[]): { run: string[]; skipped: Array<{ name: string; reason: string }> } {
  const run: string[] = []; const skipped: Array<{ name: string; reason: string }> = [];
  for (const s of servers) {
    if (s.node.status === 'OFFLINE') skipped.push({ name: s.name, reason: tr('bulk.nodeUnreachable') });
    else if (s.state !== 'RUNNING' && s.state !== 'STARTING') skipped.push({ name: s.name, reason: isState(s.state) });
    else run.push(s.id);
  }
  return { run, skipped };
}
/** Servers a file can be uploaded to: any server on a reachable node, except while it is being installed. */
export function uploadPlan(servers: readonly Pick<ServerDto, 'id' | 'name' | 'state' | 'node'>[]): { run: string[]; skipped: Array<{ name: string; reason: string }> } {
  const run: string[] = []; const skipped: Array<{ name: string; reason: string }> = [];
  for (const s of servers) {
    if (s.node.status === 'OFFLINE') skipped.push({ name: s.name, reason: tr('bulk.nodeUnreachable') });
    else if (s.state === 'INSTALLING') skipped.push({ name: s.name, reason: tr('bulk.beingInstalled') });
    else run.push(s.id);
  }
  return { run, skipped };
}

/** A folder inside the server, written the way the API wants it: no leading slash, no "..", no empty parts. Returns null when it is not usable. */
export function cleanFolder(raw: string): string | null {
  const parts = raw.trim().replace(/\\/g, '/').split('/').filter((p) => p !== '' && p !== '.');
  if (parts.some((p) => p === '..' || /[\u0000-\u001f]/.test(p))) return null;
  return parts.join('/');
}
/** The uploaded file's path inside a server. */
export function uploadPath(folder: string, fileName: string): string | null {
  const f = cleanFolder(folder); const n = fileName.trim();
  if (f === null || !n || n.includes('/') || n.includes('\\') || n === '..' || n === '.') return null;
  return f ? `${f}/${n}` : n;
}
