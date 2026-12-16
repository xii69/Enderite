import { parseStyled, Segment } from './console';
import { tr } from '@/lib/i18n';

/** The message of the day as the game shows it: `§` escapes (how server.properties stores colour codes) and `\n` become real characters. */
export function motdSegments(raw: string): Segment[][] {
  const text = raw.replace(/\\u00a7/gi, '§').replace(/\\n/g, '\n');
  return text.split('\n').slice(0, 2).map((l) => parseStyled(l));
}
/** The game shows two lines of at most about 45 characters each; longer text is cut off in the server list. */
export const motdWarning = (raw: string): string | null => {
  const lines = raw.replace(/\\u00a7./gi, '').replace(/§./g, '').split(/\\n|\n/);
  if (lines.length > 2) return tr('identity-card.onlyTwoLinesShown');
  return lines.some((l) => l.length > 59) ? tr('identity-card.lineLongerThanAbout') : null;
};

/** The square to cut out of a w×h picture so it can be scaled to the icon without stretching it. */
export function coverRect(w: number, h: number): { sx: number; sy: number; size: number } {
  const size = Math.min(w, h);
  return { sx: Math.floor((w - size) / 2), sy: Math.floor((h - size) / 2), size };
}
export const ICON_PIXELS = 64;
export const MAX_ICON_SOURCE_BYTES = 8 * 1024 * 1024;
