/** Builds a server's timeline (starts, stops, crashes, updates, and who did them) from its audit rows. */
export interface TimelineRow { id: string; action: string; success: boolean; createdAt: Date; admin: { username: string } | null; metadata: unknown }

export type ActorKind = 'admin' | 'schedule' | 'recovery' | 'system';
export interface TimelineEvent {
  id: string; at: string;
  kind: 'created' | 'start' | 'stop' | 'restart' | 'kill' | 'crash' | 'restart-scheduled' | 'gave-up' | 'install' | 'update' | 'rollback' | 'upload' | 'transfer' | 'import';
  title: string; success: boolean; detail: string | null;
  by: { kind: ActorKind; name: string | null };
}
export interface TimelineRun { startedAt: string; endedAt: string | null; seconds: number | null; end: 'stopped' | 'killed' | 'crashed' | 'restarted' | 'running' | 'unknown'; startedBy: TimelineEvent['by'] }
export interface TimelineSummary { events: number; starts: number; crashes: number; longestRunSeconds: number | null; since: string | null }

type Meta = Record<string, unknown>;
const meta = (m: unknown): Meta => (m && typeof m === 'object' && !Array.isArray(m) ? (m as Meta) : {});
const str = (v: unknown) => (typeof v === 'string' ? v : null);

const KINDS: Record<string, TimelineEvent['kind']> = {
  'server.create': 'created', 'server.start': 'start', 'server.stop': 'stop', 'server.restart': 'restart', 'server.kill': 'kill', 'server.crash': 'crash',
  'server.auto_restart_scheduled': 'restart-scheduled', 'server.crash_giveup': 'gave-up', 'server.install': 'install', 'server.update': 'update', 'server.reinstall': 'install',
  'server.rollback': 'rollback', 'server.upload_jar': 'upload', 'server.transfer': 'transfer', 'server.import': 'import',
};
export const TIMELINE_ACTIONS = [...Object.keys(KINDS), 'server.command', 'server.auto_restart'];

const TITLE: Record<TimelineEvent['kind'], string> = {
  created: 'Server created', start: 'Started', stop: 'Stopped', restart: 'Restarted', kill: 'Killed', crash: 'Crashed', 'restart-scheduled': 'Automatic restart planned',
  'gave-up': 'Automatic restarts gave up', install: 'Software installed', update: 'Software updated', rollback: 'Rolled back to the previous jar', upload: 'JAR uploaded', transfer: 'Moved to another node', import: 'Files imported',
};

function actor(r: TimelineRow, kind: TimelineEvent['kind']): TimelineEvent['by'] {
  const m = meta(r.metadata);
  if (r.admin) return { kind: 'admin', name: r.admin.username };
  if (m.via === 'schedule') return { kind: 'schedule', name: str(m.label) };
  if (m.via === 'recovery' || kind === 'restart-scheduled' || kind === 'gave-up') return { kind: 'recovery', name: null };
  return { kind: 'system', name: null };
}

function detail(kind: TimelineEvent['kind'], r: TimelineRow): string | null {
  const m = meta(r.metadata);
  if (kind === 'crash') {
    const bits = [typeof m.exitCode === 'number' ? `exit code ${m.exitCode}` : null, m.oomKilled ? 'out of memory' : null, str(m.reason)].filter(Boolean);
    return bits.length ? bits.join(', ') : null;
  }
  if (kind === 'restart-scheduled') return typeof m.delaySec === 'number' ? `attempt ${m.attempt ?? '?'}, in ${m.delaySec} s` : null;
  if (kind === 'gave-up') return str(m.reason);
  if (kind === 'update' || kind === 'install') return str(m.to) ? `${str(m.from) ?? '?'} → ${str(m.to)}${m.build ? ` (build ${m.build})` : ''}` : null;
  if (kind === 'rollback') return str(m.to) ? `${str(m.from) ?? '?'} → ${str(m.to)}` : null;
  if (kind === 'upload') return str(m.fileName);
  return null;
}

/** `rows` in any order. A console "stop"/"end" is a stop; other console commands and failed power attempts that changed nothing are left out. */
export function buildTimeline(rows: TimelineRow[], now: Date, runningNow: boolean): { events: TimelineEvent[]; runs: TimelineRun[]; summary: TimelineSummary } {
  const events: TimelineEvent[] = [];
  for (const r of rows) {
    let kind = KINDS[r.action];
    if (r.action === 'server.command') { if (!/^(stop|end)$/i.test(str(meta(r.metadata).command)?.trim() ?? '')) continue; kind = 'stop'; }
    if (r.action === 'server.auto_restart') { kind = r.success ? 'start' : 'gave-up'; }
    if (!kind) continue;
    const by = r.action === 'server.auto_restart' ? { kind: 'recovery' as const, name: null } : actor(r, kind);
    // the power route records a start (with `via: recovery`) too, so the auto_restart row itself would double it
    if (r.action === 'server.auto_restart' && r.success) continue;
    events.push({ id: r.id, at: r.createdAt.toISOString(), kind, title: TITLE[kind], success: r.success, detail: detail(kind, r), by });
  }
  events.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : a.id < b.id ? 1 : -1)); // newest first

  const runs: TimelineRun[] = [];
  let open: { at: string; by: TimelineEvent['by'] } | null = null;
  const close = (at: string | null, end: TimelineRun['end']) => {
    if (!open) return;
    const seconds = at && end !== 'unknown' ? Math.max(0, Math.round((Date.parse(at) - Date.parse(open.at)) / 1000)) : null;
    runs.push({ startedAt: open.at, endedAt: at && end !== 'unknown' ? at : null, seconds, end, startedBy: open.by });
    open = null;
  };
  for (const e of [...events].reverse()) { // oldest first
    if (!e.success && e.kind !== 'crash') continue; // a failed power action changed nothing; a crash is recorded as a failure but ends the run
    if (e.kind === 'start' || e.kind === 'restart') {
      if (open) close(e.at, e.kind === 'restart' ? 'restarted' : 'unknown');
      open = { at: e.at, by: e.by };
    } else if (e.kind === 'stop') close(e.at, 'stopped');
    else if (e.kind === 'kill') close(e.at, 'killed');
    else if (e.kind === 'crash') close(e.at, 'crashed');
    else if (e.kind === 'update' || e.kind === 'install' || e.kind === 'rollback' || e.kind === 'upload' || e.kind === 'created') { if (open) close(null, 'unknown'); }
  }
  return finish(events, runs, open, now, runningNow);
}

function finish(events: TimelineEvent[], runs: TimelineRun[], open: { at: string; by: TimelineEvent['by'] } | null, now: Date, runningNow: boolean) {
  const all = [...runs];
  if (open && runningNow) all.push({ startedAt: open.at, endedAt: null, seconds: Math.max(0, Math.round((now.getTime() - Date.parse(open.at)) / 1000)), end: 'running', startedBy: open.by });
  else if (open) all.push({ startedAt: open.at, endedAt: null, seconds: null, end: 'unknown', startedBy: open.by });
  all.sort((a, b) => (a.startedAt < b.startedAt ? 1 : -1));
  const known = all.filter((r) => r.seconds !== null && r.end !== 'unknown').map((r) => r.seconds as number);
  return {
    events, runs: all,
    summary: {
      events: events.length, starts: events.filter((e) => e.success && (e.kind === 'start' || e.kind === 'restart')).length, crashes: events.filter((e) => e.kind === 'crash').length,
      longestRunSeconds: known.length ? Math.max(...known) : null, since: events.length ? events[events.length - 1]!.at : null,
    } satisfies TimelineSummary,
  };
}
