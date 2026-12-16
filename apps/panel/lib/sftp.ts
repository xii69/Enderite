import { getLocale, relativeTime, tr } from '@/lib/i18n';

/** Helpers for showing how to connect to a server's SFTP account. */

const needsBrackets = (host: string) => host.includes(':') && !host.startsWith('[');

/** The one-line command for OpenSSH's sftp client. */
export function sftpCommand(host: string, port: number, username: string): string {
  return `sftp -P ${port} ${username}@${host}`;
}

/** A URL that FileZilla, WinSCP, Cyberduck and most file managers understand (no password in it). */
export function sftpUrl(host: string, port: number, username: string): string {
  return `sftp://${encodeURIComponent(username)}@${needsBrackets(host) ? `[${host}]` : host}:${port}/`;
}

/** What to say about the last sign-in. */
export function lastLoginText(at: string | null, ip: string | null, now = Date.now()): string {
  if (!at) return tr('sftp-card.nobodyHasSignedYet');
  const s = Math.max(0, (now - new Date(at).getTime()) / 1000);
  const ago = getLocale() !== 'en' ? relativeTime(at, getLocale(), now)
    : s < 60 ? 'just now' : s < 3600 ? `${Math.floor(s / 60)} min ago` : s < 86400 ? `${Math.floor(s / 3600)} h ago` : `${Math.floor(s / 86400)} d ago`;
  return ip ? tr('sftp-card.agoFrom', { ago, ip }) : ago;
}

/** null when the password may be sent, otherwise what is wrong (the same rules as the API). */
export function passwordProblem(pw: string): string | null {
  if (pw.length < 12) return tr('sftp-card.useLeast12Characters');
  if (pw.length > 128) return tr('sftp-card.useMost128Characters');
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(pw)) return tr('sftp-card.noControlCharactersPlease');
  if (new Set(pw).size < 4) return tr('sftp-card.passwordTooRepetitive');
  return null;
}
