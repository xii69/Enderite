import { BlockList, isIP } from 'node:net';
import dns from 'node:dns';

/**
 * Outbound-request guard for alert channels. A webhook or SMTP host must not be able to reach loopback, private,
 * link-local or other internal addresses unless an administrator has listed that host (or IP / CIDR) explicitly.
 * The check runs on the *resolved* addresses, and the connection is pinned to an address that passed it, so a DNS
 * answer that changes between the check and the connection (rebinding) cannot reach an internal address.
 */

const blocked = new BlockList();
for (const [net, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24],
  ['224.0.0.0', 4], ['240.0.0.0', 4],
] as const) blocked.addSubnet(net, prefix, 'ipv4');
for (const [net, prefix] of [['::', 128], ['::1', 128], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8], ['2001:db8::', 32], ['64:ff9b::', 96]] as const) blocked.addSubnet(net, prefix, 'ipv6');

export class BlockedAddressError extends Error { constructor(message: string, readonly internal = false) { super(message); } }

/** Extracts the IPv4 address embedded in an IPv4-mapped IPv6 address such as ::ffff:127.0.0.1 or ::ffff:7f00:1. */
function mappedV4(addr: string): string | null {
  const a = addr.toLowerCase();
  const dotted = /^(?:0{0,4}:){0,5}:?ffff:(\d{1,3}(?:\.\d{1,3}){3})$/.exec(a);
  if (dotted) return dotted[1] ?? null;
  const hex = /^(?:0{0,4}:){0,5}:?ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(a);
  if (hex) { const n = (parseInt(hex[1] ?? '0', 16) << 16) | parseInt(hex[2] ?? '0', 16); return [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join('.'); }
  return null;
}

export function isInternalAddress(addr: string): boolean {
  const v4 = mappedV4(addr);
  if (v4) return blocked.check(v4, 'ipv4');
  const fam = isIP(addr);
  if (fam === 0) return true; // unparseable: refuse
  return blocked.check(addr, fam === 4 ? 'ipv4' : 'ipv6');
}

export interface AllowEntry { raw: string; host?: string; cidr?: { net: string; prefix: number; family: 'ipv4' | 'ipv6' } }

/** Parses the administrator's allow-list: host names, single IPs or CIDR blocks. Returns an error text for a bad entry. */
export function parseAllowList(entries: readonly string[]): { ok: AllowEntry[]; error?: string } {
  const ok: AllowEntry[] = [];
  for (const raw0 of entries) {
    const raw = raw0.trim().toLowerCase();
    if (!raw) continue;
    const [a = '', p] = raw.split('/');
    const fam = isIP(a);
    if (fam) {
      const max = fam === 4 ? 32 : 128;
      const prefix = p === undefined ? max : Number(p);
      if (!Number.isInteger(prefix) || prefix < 0 || prefix > max) return { ok, error: `"${raw0}" is not a valid CIDR block` };
      ok.push({ raw, cidr: { net: a, prefix, family: fam === 4 ? 'ipv4' : 'ipv6' } });
    } else if (p === undefined && /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$/.test(raw)) {
      ok.push({ raw, host: raw });
    } else return { ok, error: `"${raw0}" is not a host name, IP address or CIDR block` };
  }
  return { ok };
}

function allowedAddress(addr: string, host: string, allow: readonly AllowEntry[]): boolean {
  const h = host.toLowerCase();
  const v4 = mappedV4(addr);
  const a = v4 ?? addr;
  const fam = isIP(a) === 4 ? 'ipv4' : 'ipv6';
  for (const e of allow) {
    if (e.host && e.host === h) return true;
    if (e.cidr && e.cidr.family === fam) {
      const bl = new BlockList();
      bl.addSubnet(e.cidr.net, e.cidr.prefix, e.cidr.family);
      if (bl.check(a, fam)) return true;
    }
  }
  return false;
}

export type Resolver = (host: string) => Promise<string[]>;
export const systemResolver: Resolver = async (host) => (await dns.promises.lookup(host, { all: true, verbatim: true })).map((r) => r.address);

/**
 * Resolves `host` and returns an address that is safe to connect to. Throws BlockedAddressError with an administrator-
 * readable message when any answer is internal and not allow-listed (all answers must pass, so a mixed answer cannot
 * smuggle one internal record in).
 */
export async function resolveSafe(host: string, allow: readonly AllowEntry[], resolver: Resolver = systemResolver): Promise<string> {
  const bare = host.replace(/^\[|\]$/g, '');
  let addrs: string[];
  if (isIP(bare)) addrs = [bare];
  else {
    try { addrs = await resolver(bare); } catch { throw new BlockedAddressError(`could not resolve "${bare}"`); }
  }
  if (!addrs.length) throw new BlockedAddressError(`could not resolve "${bare}"`);
  for (const a of addrs) {
    if (isInternalAddress(a) && !allowedAddress(a, bare, allow)) {
      throw new BlockedAddressError(`"${bare}" points to an internal address (${a}). Internal destinations are blocked; add the host to the allow-list under Alerts → Network policy if you really want this.`, true);
    }
  }
  return addrs[0] as string;
}
