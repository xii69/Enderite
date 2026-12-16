import type { TimelineActorDto, TimelineRunDto } from '@enderite/shared';
import { tr } from '@/lib/i18n';

/** 3725 → "1 h 2 min", 45 → "45 s", 90061 → "1 d 1 h". Two units at most. */
export function formatSeconds(s: number): string {
  const n = Math.max(0, Math.round(s));
  if (n < 60) return `${n} s`;
  const d = Math.floor(n / 86400), h = Math.floor((n % 86400) / 3600), m = Math.floor((n % 3600) / 60);
  if (d) return h ? `${d} d ${h} h` : `${d} d`;
  if (h) return m ? `${h} h ${m} min` : `${h} h`;
  return `${m} min`;
}

export function actorLabel(a: TimelineActorDto): string {
  switch (a.kind) {
    case 'admin': return a.name ?? tr('timeline.administrator');
    case 'schedule': return a.name ? tr('timeline.schedule', { name: a.name }) : tr('timeline.schedule2');
    case 'recovery': return tr('timeline.automaticRecovery');
    default: return tr('timeline.enderite');
  }
}

export function runEnd(r: TimelineRunDto): string {
  switch (r.end) {
    case 'running': return tr('timeline.stillRunning');
    case 'crashed': return tr('timeline.endedCrash');
    case 'killed': return tr('timeline.endedKill');
    case 'restarted': return tr('timeline.endedRestart');
    case 'stopped': return tr('timeline.stoppedNormally');
    default: return tr('timeline.endRecorded');
  }
}

/** Groups events (newest first) by the local calendar day, keeping their order. */
export function byDay<T extends { at: string }>(items: T[], locale?: string): Array<{ day: string; items: T[] }> {
  const out: Array<{ day: string; items: T[] }> = [];
  for (const it of items) {
    const day = new Date(it.at).toLocaleDateString(locale, { weekday: 'short', year: 'numeric', month: 'short', day: 'numeric' });
    const last = out[out.length - 1];
    if (last && last.day === day) last.items.push(it); else out.push({ day, items: [it] });
  }
  return out;
}
