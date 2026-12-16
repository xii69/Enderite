import { ALERT_EVENTS } from '@enderite/shared';
import { tr, type MessageKey } from '@/lib/i18n';
export { noteHref } from '@enderite/shared';

/** One entry of the notification list: repeats of the same event on the same target arrive folded together. */
export interface Note {
  id: string; ids: string[]; count: number;
  event: string; title: string; text: string;
  serverId: string | null; nodeId: string | null;
  createdAt: string; firstAt: string; unread: boolean;
}
export interface NoteList { items: Note[]; total: number; unread: number; events: string[] }

/** The badge on the bell: 9+ above nine, nothing at zero. */
export const badge = (unread: number): string => (unread <= 0 ? '' : unread > 9 ? '9+' : String(unread));

const KNOWN_EVENTS = new Set<string>(ALERT_EVENTS.map(([k]) => k));

/** A readable name for an event type ("server.crashed" → "Server crashed"), in the panel language for the known ones. */
export const eventLabel = (event: string): string => {
  if (KNOWN_EVENTS.has(event)) return tr(`alert-events.${event}` as MessageKey);
  const s = event.replace(/[._]/g, ' ').trim(); return s ? s[0]!.toUpperCase() + s.slice(1) : event;
};

/** What an alert event means, in the panel language (the alert channel form lists these). */
export const eventDescription = (event: string): string => tr(`alert-events.desc.${event}` as MessageKey);
