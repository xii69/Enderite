import { isIP } from 'node:net';

/** IPv4 and IPv6 addresses and ranges as BigInt intervals, and the panel's access policy built on them. No dependencies. */
export type Family = 4 | 6;
export interface Addr { family: Family; value: bigint }
export interface Range { family: Family; start: bigint; end: bigint }

const BITS: Record<Family, number> = { 4: 32, 6: 128 };

export function parseIp(input: string): Addr | null {
  const s = input.trim();
  if (!s || s.includes('%')) return null; // a zone id ("fe80::1%eth0") names a local interface, not an address we can match
  const kind = isIP(s);
  if (kind === 4) return { family: 4, value: v4(s) };
  if (kind !== 6) return null;
  const a = v6(s);
  // ::ffff:1.2.3.4 is the IPv4 address 1.2.3.4 seen through a dual-stack socket
  if (a >> 32n === 0xffffn) return { family: 4, value: a & 0xffffffffn };
  return { family: 6, value: a };
}
const v4 = (s: string): bigint => s.split('.').reduce((n, p) => (n << 8n) | BigInt(Number(p)), 0n);
function v6(s: string): bigint {
  let head = s, tail = '';
  const dc = s.indexOf('::');
  if (dc >= 0) { head = s.slice(0, dc); tail = s.slice(dc + 2); }
  const groups = (t: string): string[] => {
    if (!t) return [];
    const parts = t.split(':');
    const last = parts[parts.length - 1]!;
    if (last.includes('.')) { const n = v4(last); parts.splice(parts.length - 1, 1, ((n >> 16n) & 0xffffn).toString(16), (n & 0xffffn).toString(16)); }
    return parts;
  };
  const h = groups(head), t = groups(tail);
  const fill = dc >= 0 ? new Array<string>(8 - h.length - t.length).fill('0') : [];
  return [...h, ...fill, ...t].reduce((n, g) => (n << 16n) | BigInt(parseInt(g, 16)), 0n);
}

/** "203.0.113.7", "203.0.113.0/24", "2001:db8::/32". A host address is a range of one. Bits after the prefix are ignored. */
export function parseRange(input: string): Range | null {
  const s = input.trim();
  const slash = s.indexOf('/');
  const addr = parseIp(slash >= 0 ? s.slice(0, slash) : s);
  if (!addr) return null;
  // an IPv4-mapped IPv6 prefix cannot be expressed as an IPv4 one: only plain host addresses are mapped
  if (slash >= 0 && s.slice(0, slash).toLowerCase().includes('::ffff:')) return null;
  const bits = BITS[addr.family];
  let prefix = bits;
  if (slash >= 0) {
    const p = s.slice(slash + 1);
    if (!/^\d{1,3}$/.test(p)) return null;
    prefix = Number(p);
    if (prefix > bits) return null;
  }
  const host = BigInt(bits - prefix);
  const mask = ((1n << BigInt(bits)) - 1n) ^ ((1n << host) - 1n);
  const start = addr.value & mask;
  return { family: addr.family, start, end: start | ((1n << host) - 1n) };
}

/** A set of ranges that answers "is this address inside" in O(log n). */
export class RangeSet {
  private ranges: Record<Family, Range[]> = { 4: [], 6: [] };
  private sealed = false;
  get size() { return this.ranges[4].length + this.ranges[6].length; }
  add(r: Range) { this.ranges[r.family].push(r); this.sealed = false; }
  private seal() {
    if (this.sealed) return;
    for (const f of [4, 6] as Family[]) {
      const sorted = this.ranges[f].sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : 0));
      const merged: Range[] = [];
      for (const r of sorted) {
        const last = merged[merged.length - 1];
        if (last && r.start <= last.end + 1n) { if (r.end > last.end) last.end = r.end; } else merged.push({ ...r });
      }
      this.ranges[f] = merged;
    }
    this.sealed = true;
  }
  has(a: Addr): boolean {
    this.seal();
    const list = this.ranges[a.family];
    let lo = 0, hi = list.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const r = list[mid]!;
      if (a.value < r.start) hi = mid - 1; else if (a.value > r.end) lo = mid + 1; else return true;
    }
    return false;
  }
}

export interface CountryRanges { code: string; v4: string[]; v6: string[]; fetchedAt: string; /** IPv6 ranges could not be fetched: IPv6 visitors from this country are not covered */ v6Missing?: boolean }
export interface IpPolicy { mode: 'all' | 'restricted'; /** addresses and ranges that are always allowed */ allow: string[]; countries: CountryRanges[] }
export const OPEN_POLICY: IpPolicy = { mode: 'all', allow: [], countries: [] };

export interface Compiled { mode: IpPolicy['mode']; listed: RangeSet; countries: Array<{ code: string; set: RangeSet }> }
export function compilePolicy(p: IpPolicy): Compiled {
  const listed = new RangeSet();
  for (const e of p.allow) { const r = parseRange(e); if (r) listed.add(r); }
  const countries = p.countries.map((c) => {
    const set = new RangeSet();
    for (const e of [...c.v4, ...c.v6]) { const r = parseRange(e); if (r) set.add(r); }
    return { code: c.code, set };
  });
  return { mode: p.mode, listed, countries };
}

export type Decision = { allowed: true; why: 'open' | 'loopback' | 'listed' | `country:${string}` } | { allowed: false; why: 'denied' | 'unreadable' };
const LOOPBACK = [parseRange('127.0.0.0/8')!, parseRange('::1')!];

/**
 * Loopback is always allowed: it can only be reached from the machine itself (ssh, console), which is also the way back in
 * after a mistake. Everything else needs to be listed or inside a chosen country when the policy is restricted.
 */
export function decide(c: Compiled, ip: string | undefined | null): Decision {
  if (c.mode === 'all') return { allowed: true, why: 'open' };
  const a = ip ? parseIp(ip) : null;
  if (!a) return { allowed: false, why: 'unreadable' };
  if (LOOPBACK.some((r) => r.family === a.family && a.value >= r.start && a.value <= r.end)) return { allowed: true, why: 'loopback' };
  if (c.listed.has(a)) return { allowed: true, why: 'listed' };
  for (const k of c.countries) if (k.set.has(a)) return { allowed: true, why: `country:${k.code}` };
  return { allowed: false, why: 'denied' };
}

/** Cleans the typed list: trims, drops blanks and repeats, returns the first thing that is not an address or range. */
export function cleanEntries(raw: string[]): { entries: string[]; bad: string | null } {
  const seen = new Set<string>(); const entries: string[] = [];
  for (const r of raw) {
    const e = r.trim();
    if (!e) continue;
    if (!parseRange(e)) return { entries: [], bad: e };
    if (!seen.has(e.toLowerCase())) { seen.add(e.toLowerCase()); entries.push(e); }
  }
  return { entries, bad: null };
}
