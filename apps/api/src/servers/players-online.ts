import { PingResult, serverListPing } from './slp';

export interface PingSubject { id: string; state: string; nodeFqdn: string; nodePublicAddress: string | null; port: { hostPort: number | null; scope: string; bindIp: string | null } | null }
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '::1']);

/** Where the panel can ask a server who is online, or null when it cannot reach it (a port that is not published stays out of reach). */
export function pingTarget(s: PingSubject): { host: string; port: number } | null {
  if (s.state !== 'RUNNING' || !s.port?.hostPort) return null;
  if (s.port.scope === 'INTERNAL') return null;
  if (s.port.scope === 'HOST_LOCAL') return LOOPBACK.has(s.nodeFqdn) ? { host: '127.0.0.1', port: s.port.hostPort } : null; // only the node itself can reach it
  const host = s.port.bindIp && s.port.bindIp !== '0.0.0.0' ? s.port.bindIp : s.nodePublicAddress ?? s.nodeFqdn;
  return { host, port: s.port.hostPort };
}

/** Player counts for many servers: asks a few at a time and remembers an answer for a short while. A server that cannot be asked has no entry. */
export class PlayerCounter {
  private readonly cache = new Map<string, { at: number; value: PingResult | null }>();
  constructor(private readonly ttlMs = 15_000, private readonly parallel = 8, private readonly ping: typeof serverListPing = serverListPing) {}

  async counts(subjects: PingSubject[], now = Date.now()): Promise<Record<string, PingResult>> {
    const out: Record<string, PingResult> = {};
    const todo: Array<{ id: string; host: string; port: number }> = [];
    for (const s of subjects) {
      const t = pingTarget(s);
      if (!t) { this.cache.delete(s.id); continue; }
      const c = this.cache.get(s.id);
      if (c && now - c.at < this.ttlMs) { if (c.value) out[s.id] = c.value; continue; }
      todo.push({ id: s.id, ...t });
    }
    for (let i = 0; i < todo.length; i += this.parallel) {
      await Promise.all(todo.slice(i, i + this.parallel).map(async (t) => {
        const value = await this.ping(t.host, t.port);
        this.cache.set(t.id, { at: now, value });
        if (value) out[t.id] = value;
      }));
    }
    if (this.cache.size > 2000) for (const k of [...this.cache.keys()].slice(0, 500)) this.cache.delete(k);
    return out;
  }
}
