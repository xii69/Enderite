import { UpstreamError } from './types';

const UA = 'Enderite/0.2 (+https://github.com/xii69/Enderite)';
const MAX_BYTES = 20 * 1024 * 1024;

/** GET JSON from an upstream repository with timeout, size cap and an identifying User-Agent (PaperMC requires one). */
export async function getJson<T>(url: string, timeoutMs = 15_000): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, { headers: { 'user-agent': UA, accept: 'application/json' }, signal: AbortSignal.timeout(timeoutMs), redirect: 'follow' });
  } catch (e) {
    throw new UpstreamError(`Could not reach ${new URL(url).host}: ${(e as Error).message}`);
  }
  if (!res.ok) throw new UpstreamError(`${new URL(url).host} returned HTTP ${res.status} for ${new URL(url).pathname}`);
  const text = await res.text();
  if (text.length > MAX_BYTES) throw new UpstreamError('Upstream response too large');
  try { return JSON.parse(text) as T; } catch { throw new UpstreamError(`${new URL(url).host} returned invalid JSON`); }
}

/** POST JSON and read JSON back (Modrinth's bulk hash lookup). Same limits as getJson. */
export async function postJson<T>(url: string, body: unknown, timeoutMs = 20_000): Promise<T> {
  let res: Response;
  try {
    res = await fetch(url, { method: 'POST', headers: { 'user-agent': UA, accept: 'application/json', 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs), redirect: 'follow' });
  } catch (e) {
    throw new UpstreamError(`Could not reach ${new URL(url).host}: ${(e as Error).message}`);
  }
  if (!res.ok) throw new UpstreamError(`${new URL(url).host} returned HTTP ${res.status} for ${new URL(url).pathname}`);
  const text = await res.text();
  if (text.length > MAX_BYTES) throw new UpstreamError('Upstream response too large');
  try { return JSON.parse(text) as T; } catch { throw new UpstreamError(`${new URL(url).host} returned invalid JSON`); }
}

/** GET a small text document (a Maven checksum or metadata file). */
export async function getText(url: string, timeoutMs = 15_000): Promise<string> {
  let res: Response;
  try {
    res = await fetch(url, { headers: { 'user-agent': UA }, signal: AbortSignal.timeout(timeoutMs), redirect: 'follow' });
  } catch (e) {
    throw new UpstreamError(`Could not reach ${new URL(url).host}: ${(e as Error).message}`);
  }
  if (!res.ok) throw new UpstreamError(`${new URL(url).host} returned HTTP ${res.status} for ${new URL(url).pathname}`);
  const text = await res.text();
  if (text.length > MAX_BYTES) throw new UpstreamError('Upstream response too large');
  return text;
}

export async function headOk(url: string, timeoutMs = 10_000): Promise<boolean> {
  try {
    const r = await fetch(url, { method: 'GET', headers: { 'user-agent': UA }, signal: AbortSignal.timeout(timeoutMs) });
    await r.arrayBuffer().catch(() => undefined);
    return r.ok;
  } catch { return false; }
}

/** Numeric-aware version comparison: 1.21.10 > 1.21.9 > 1.21 > 1.20.6; non-numeric suffixes sort lower. */
export function compareVersions(a: string, b: string): number {
  const pa = a.split(/[.-]/), pb = b.split(/[.-]/);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i], y = pb[i];
    // One side ran out: a longer numeric tail (1.21.1 vs 1.21) is newer, a non-numeric one (3.4.0-SNAPSHOT vs 3.4.0) is a pre-release.
    if (x === undefined) return /^\d+$/.test(y!) ? -1 : 1;
    if (y === undefined) return /^\d+$/.test(x) ? 1 : -1;
    const nx = /^\d+$/.test(x), ny = /^\d+$/.test(y);
    if (nx && ny) { if (+x !== +y) return +x - +y; }
    else if (nx !== ny) return nx ? 1 : -1;
    else if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
}

export class TtlCache {
  private m = new Map<string, { at: number; v: unknown }>();
  constructor(private ttlMs: number) {}
  async get<T>(key: string, load: () => Promise<T>): Promise<T> {
    const hit = this.m.get(key);
    if (hit && Date.now() - hit.at < this.ttlMs) return hit.v as T;
    const v = await load();
    this.m.set(key, { at: Date.now(), v });
    return v;
  }
  clear() { this.m.clear(); }
}
