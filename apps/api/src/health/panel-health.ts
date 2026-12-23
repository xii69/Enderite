/** Turns facts about this installation into a list of things worth a look. Pure: the service gathers the facts. */
export type Level = 'ok' | 'warn' | 'bad';
export interface Finding { level: Level; title: string; detail: string; /** a panel path that helps */ href?: string }
export interface Section { id: 'daemons' | 'disk' | 'backups' | 'certificates'; title: string; level: Level; findings: Finding[] }
export const worst = (l: Level[]): Level => (l.includes('bad') ? 'bad' : l.includes('warn') ? 'warn' : 'ok');
const section = (id: Section['id'], title: string, findings: Finding[], whenEmpty: string): Section => {
  const f = findings.length ? findings : [{ level: 'ok' as const, title: whenEmpty, detail: '' }];
  return { id, title, level: worst(f.map((x) => x.level)), findings: f };
};

export interface NodeFact { id: string; name: string; status: string; protocol: number | null; version: string | null; lastSeenAt: Date | null; cordoned: boolean }
export function daemonSection(nodes: NodeFact[], latest: number): Section {
  const f: Finding[] = [];
  for (const n of nodes) {
    const href = `/nodes`;
    if (n.status === 'OFFLINE') f.push({ level: 'bad', title: `${n.name} is offline`, detail: n.lastSeenAt ? `Last seen ${n.lastSeenAt.toISOString()}. Servers on it cannot be managed until it is back.` : 'It has never answered.', href });
    else if (n.status === 'UNKNOWN') f.push({ level: 'warn', title: `${n.name} has not been checked yet`, detail: 'The first health check has not completed.', href });
    else if (n.protocol === null) f.push({ level: 'warn', title: `${n.name}: version unknown`, detail: 'The daemon did not report its protocol.', href });
    else if (n.protocol < latest) f.push({ level: 'warn', title: `${n.name} runs an older daemon (protocol ${n.protocol}, current ${latest})`, detail: `${n.version ? `Version ${n.version}. ` : ''}It works, but newer features are not available on it until its daemon is updated.`, href: '/settings?tab=updates' });
  }
  return section('daemons', 'Nodes and daemons', f, nodes.length ? 'Every node answers and runs the current daemon protocol' : 'No nodes yet');
}

export interface DiskFact { label: string; usedBytes: number; totalBytes: number; /** age of the reading in minutes */ ageMin: number | null; href?: string }
export function diskSection(disks: DiskFact[]): Section {
  const f: Finding[] = [];
  const gib = (b: number) => `${(b / 2 ** 30).toFixed(1)} GiB`;
  for (const d of disks) {
    if (d.totalBytes <= 0) continue;
    const pct = (d.usedBytes / d.totalBytes) * 100;
    const detail = `${gib(d.usedBytes)} of ${gib(d.totalBytes)} used (${pct.toFixed(0)}%), ${gib(d.totalBytes - d.usedBytes)} free${d.ageMin !== null && d.ageMin > 15 ? `. This reading is ${Math.round(d.ageMin)} minutes old.` : ''}`;
    if (pct >= 95) f.push({ level: 'bad', title: `${d.label}: disk almost full`, detail, href: d.href });
    else if (pct >= 85) f.push({ level: 'warn', title: `${d.label}: disk filling up`, detail, href: d.href });
  }
  return section('disk', 'Disk space', f, disks.length ? 'Disks have room' : 'No disk readings yet');
}

export interface FailedBackup { serverId: string; serverName: string; name: string; at: Date; error: string | null }
export interface FailedTask { serverId: string; serverName: string; name: string; at: Date | null; error: string | null }
export function backupSection(backups: FailedBackup[], tasks: FailedTask[]): Section {
  const f: Finding[] = [
    ...backups.map((b) => ({ level: 'bad' as const, title: `Backup "${b.name}" of ${b.serverName} failed`, detail: `${b.at.toISOString()}${b.error ? `: ${b.error}` : ''}. No newer backup of this server succeeded.`, href: `/servers/${b.serverId}?tab=Backups` })),
    ...tasks.map((t) => ({ level: 'warn' as const, title: `Schedule "${t.name}" of ${t.serverName} failed on its last run`, detail: `${t.at ? t.at.toISOString() : ''}${t.error ? `: ${t.error}` : ''}`, href: `/servers/${t.serverId}?tab=Schedules` })),
  ];
  return section('backups', 'Backups and schedules', f, 'No failing backups or schedules');
}

export interface CertFact { label: string; host: string; notAfter: Date | null; error: string | null; href?: string }
export function certSection(certs: CertFact[], now: Date): Section {
  const f: Finding[] = [];
  for (const c of certs) {
    if (c.error || !c.notAfter) { f.push({ level: 'warn', title: `${c.label}: certificate could not be read`, detail: `${c.host}: ${c.error ?? 'no certificate'}`, href: c.href }); continue; }
    const days = Math.floor((c.notAfter.getTime() - now.getTime()) / 86_400_000);
    const on = c.notAfter.toISOString().slice(0, 10);
    if (days < 0) f.push({ level: 'bad', title: `${c.label}: certificate expired`, detail: `${c.host} expired on ${on}.`, href: c.href });
    else if (days <= 14) f.push({ level: 'bad', title: `${c.label}: certificate expires in ${days} day${days === 1 ? '' : 's'}`, detail: `${c.host} on ${on}.`, href: c.href });
    else if (days <= 30) f.push({ level: 'warn', title: `${c.label}: certificate expires in ${days} days`, detail: `${c.host} on ${on}.`, href: c.href });
  }
  return section('certificates', 'Certificates', f, certs.length ? 'Certificates are valid for more than 30 days' : 'No HTTPS endpoints to check');
}
