/**
 * server.properties settings that would make a server unreachable from other containers or from Docker's published port.
 * `server-ip` must be empty: any address (even 127.0.0.1) makes the server listen on that address only, and Docker's port
 * publishing and other containers (a Velocity proxy, for example) get "connection refused".
 */
export interface PropertyFix { key: string; was: string; now: string }

/** Returns the file with `server-ip` emptied, and what changed. The text is returned unchanged when nothing needs fixing. */
export function fixServerIp(content: string): { content: string; fixes: PropertyFix[] } {
  const fixes: PropertyFix[] = [];
  const eol = content.includes('\r\n') ? '\r\n' : '\n';
  const lines = content.split(/\r?\n/).map((raw) => {
    const t = raw.trim();
    if (!t || t.startsWith('#') || t.startsWith('!')) return raw;
    const i = t.indexOf('=');
    if (i <= 0 || t.slice(0, i).trim() !== 'server-ip') return raw;
    const was = t.slice(i + 1).trim();
    if (was === '') return raw;
    fixes.push({ key: 'server-ip', was, now: '' });
    return 'server-ip=';
  });
  return fixes.length ? { content: lines.join(eol), fixes } : { content, fixes };
}
