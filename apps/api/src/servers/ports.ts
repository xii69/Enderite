import { isIP } from 'node:net';

const ANY = new Set(['0.0.0.0', '::']);

/** Two host bindings collide if they are identical or either listens on every address. */
export function bindingsOverlap(a: string | null, b: string | null): boolean {
  if (!a || !b) return false;
  return a === b || ANY.has(a) || ANY.has(b);
}

export type Scope = 'INTERNAL' | 'HOST_LOCAL' | 'LAN' | 'PUBLIC';

/** Maps an exposure scope to the host IP Docker should bind. INTERNAL publishes nothing. */
export function resolveBindIp(scope: Scope, nodeDefault: string, custom?: string): string | null {
  if (scope === 'INTERNAL') return null;
  if (scope === 'HOST_LOCAL') return '127.0.0.1';
  if (custom !== undefined) {
    if (!isIP(custom)) throw new Error(`"${custom}" is not an IP address`);
    return custom;
  }
  return nodeDefault;
}

/** Well-known ports used by Minecraft plugins, so a detected port can be offered with a useful name and exposure. */
const KNOWN: Record<string, { label: string; scope: Scope }> = {
  'tcp/8123': { label: 'Dynmap', scope: 'PUBLIC' },
  'tcp/8100': { label: 'BlueMap', scope: 'PUBLIC' },
  'tcp/8804': { label: 'squaremap', scope: 'PUBLIC' },
  'udp/24454': { label: 'Simple Voice Chat', scope: 'PUBLIC' },
  'udp/19132': { label: 'Geyser (Bedrock)', scope: 'PUBLIC' },
  'tcp/25575': { label: 'RCON', scope: 'HOST_LOCAL' },
  'udp/25565': { label: 'Query', scope: 'HOST_LOCAL' },
  'tcp/9100': { label: 'Metrics', scope: 'HOST_LOCAL' },
  'tcp/9225': { label: 'Prometheus exporter', scope: 'HOST_LOCAL' },
  'tcp/4567': { label: 'Plan web server', scope: 'PUBLIC' },
  'tcp/8080': { label: 'Web interface', scope: 'HOST_LOCAL' },
};

/** Suggested label and exposure for a port found open in a server. Unknown ports get a neutral label and the safe default, this host only. */
export function suggestForPort(protocol: 'TCP' | 'UDP', port: number): { label: string; scope: Scope } {
  return KNOWN[`${protocol.toLowerCase()}/${port}`] ?? { label: `${protocol} ${port}`, scope: 'HOST_LOCAL' };
}
