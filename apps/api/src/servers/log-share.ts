import { isIP } from 'node:net';

/** What mclo.gs takes at most; it would cut off the end, which is the interesting part, so older lines are left out here instead. */
export const SHARE_MAX_LINES = 25_000;
export const SHARE_MAX_BYTES = 10 * 1024 * 1024;

const HIDDEN = '[hidden]';
// eslint-disable-next-line no-control-regex
const ANSI = /\u001b\[[0-9;?]*[A-Za-z]/g;
const IPV4 = /(?<![\d.])(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)(?![\d.])/g;
const IPV6 = /(?<![0-9A-Za-z:.])(?:[0-9a-fA-F]{0,4}:){2,7}[0-9a-fA-F]{0,4}(?![0-9A-Za-z:])/g;
const LOCAL = /^(?:127\.|0\.0\.0\.0$|::1?$)/;
const SECRET_KEY = String.raw`[\w.-]*(?:password|passwd|passphrase|secret|api[_-]?key|access[_-]?key|private[_-]?key|token|credential)[\w.-]*`;

/**
 * Takes out what should not be in public: addresses of players, passwords and keys. It works by pattern, so it cannot promise to
 * find everything a plugin may print; the panel says so before a log is shared.
 */
export function redactLine(raw: string): string {
  return raw.replace(ANSI, '')
    // what players type at login plugins: "Steve issued server command: /login hunter2"
    .replace(/(issued server command: \/(?:[\w-]+:)?(?:login|log|l|register|reg|changepassword|changepass|cp|unregister|2fa|totp)\b).*/i, `$1 ${HIDDEN}`)
    .replace(/(\b(?:Bearer|Basic)\s+)[\w.~+/=-]{8,}/gi, `$1${HIDDEN}`)
    .replace(/(\b[a-z][a-z0-9+.-]*:\/\/[^\s:/@]*):[^\s@/]+@/gi, `$1:${HIDDEN}@`) // user:password@ in an address
    .replace(new RegExp(String.raw`(["']?\b${SECRET_KEY}["']?\s*[=:]\s*)("[^"]*"|'[^']*'|[^\s,;&}\]]+)`, 'gi'), `$1${HIDDEN}`)
    .replace(IPV4, (ip) => (LOCAL.test(ip) ? ip : '[ip hidden]'))
    .replace(IPV6, (ip) => (isIP(ip) === 6 && !LOCAL.test(ip) ? '[ip hidden]' : ip));
}

/** The newest lines that fit, redacted. */
export function shareText(lines: readonly string[]): { text: string; lines: number; leftOut: number } {
  const out: string[] = [];
  let bytes = 0;
  for (let i = lines.length - 1; i >= 0 && out.length < SHARE_MAX_LINES; i--) {
    const l = redactLine(lines[i]!);
    bytes += Buffer.byteLength(l) + 1;
    if (bytes > SHARE_MAX_BYTES - 1024) break;
    out.push(l);
  }
  return { text: out.reverse().join('\n'), lines: out.length, leftOut: lines.length - out.length };
}
