export interface NoteRow { id: string; event: string; title: string; text: string; serverId: string | null; nodeId: string | null; createdAt: Date }
export interface Viewer { servers: 'all' | ReadonlySet<string>; canViewServers: boolean; canViewNodes: boolean }

/** What an administrator may see in the bell: events of servers they can see, and system events (nodes, updates) only with node or alert rights. */
export function visibleNotes<T extends Pick<NoteRow, 'serverId'>>(rows: readonly T[], v: Viewer): T[] {
  return rows.filter((r) => (r.serverId ? v.canViewServers && (v.servers === 'all' || v.servers.has(r.serverId)) : v.canViewNodes));
}

/** In-app entries repeat at most this often per event and target, whatever the delivery channels use. */
export const NOTE_MIN_REPEAT_MS = 30 * 60_000;
export const NOTE_RETENTION_DAYS = 14;
export const noteKey = (event: string, m: { key: string }) => `${event}:${m.key}`;

/** Repeats of the same event on the same target within this window are shown as one entry ("Lobby-1 crashed ×4"). */
export const NOTE_GROUP_WINDOW_MS = 6 * 3600_000;
export interface NoteGroup<T extends NoteRow> { row: T; ids: string[]; count: number; firstAt: Date }

/** Groups rows (newest first) that share event and target; a group stays open while each older row is within the window of the group's oldest. */
export function groupNotes<T extends NoteRow>(rows: readonly T[], windowMs = NOTE_GROUP_WINDOW_MS): NoteGroup<T>[] {
  const out: NoteGroup<T>[] = [];
  const open = new Map<string, NoteGroup<T>>();
  for (const r of rows) {
    const k = `${r.event}|${r.serverId ?? ''}|${r.nodeId ?? ''}`;
    const g = open.get(k);
    if (g && g.firstAt.getTime() - r.createdAt.getTime() <= windowMs) { g.ids.push(r.id); g.count++; g.firstAt = r.createdAt; continue; }
    const ng: NoteGroup<T> = { row: r, ids: [r.id], count: 1, firstAt: r.createdAt };
    open.set(k, ng); out.push(ng);
  }
  return out;
}

export interface NoteState { readAt: Date | null; deletedAt: Date | null }
/** Unread: newer than the administrator's "mark all read" moment and not read one by one. */
export const isUnread = (r: Pick<NoteRow, 'createdAt'>, seenAt: Date, st: NoteState | undefined): boolean => r.createdAt.getTime() > seenAt.getTime() && !st?.readAt;
