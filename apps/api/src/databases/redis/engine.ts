import * as net from 'node:net';
import Redis from 'ioredis';
import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import type { Target } from '../sql/mysql';

/** Client for one request: the right database selected, a short command timeout, no retries (an error is reported, not hidden). */
export async function open(t: Target, db = 0, opts: { commandTimeout?: number; connectTimeout?: number } = {}): Promise<Redis> {
  const r = new Redis({
    host: t.host, port: t.port, username: t.user && t.user !== 'default' ? t.user : undefined, password: t.password || undefined, db,
    connectTimeout: opts.connectTimeout ?? 5000, commandTimeout: opts.commandTimeout ?? 15_000, maxRetriesPerRequest: 0, enableOfflineQueue: false, lazyConnect: true, retryStrategy: () => null, enableReadyCheck: true,
  });
  let last: unknown = null;
  r.on('error', (err) => { last = err; }); // ioredis reports "Connection is closed" from connect(); the reason arrives here
  try { await r.connect(); }
  catch (e) {
    r.disconnect();
    const reason = last ?? (/closed/i.test((e as Error).message) ? await tcpReason(t.host, t.port) : null) ?? e;
    throw new BadRequestException(redisError(reason));
  }
  return r;
}

/** ioredis only says "Connection is closed" when it cannot connect; a plain TCP attempt tells why. */
function tcpReason(host: string, port: number): Promise<unknown> {
  return new Promise((resolve) => {
    const sock = net.connect({ host, port });
    sock.setTimeout(3000, () => { sock.destroy(); resolve({ code: 'ETIMEDOUT' }); });
    sock.once('error', (err) => resolve(err));
    sock.once('connect', () => { sock.destroy(); resolve(null); });
  });
}

export async function withRedis<T>(t: Target, db: number, f: (r: Redis) => Promise<T>, opts?: { commandTimeout?: number }): Promise<T> {
  const r = await open(t, db, opts);
  try { return await f(r); } catch (e) { throw wrap(e); } finally { r.disconnect(); }
}

export function redisError(e: unknown): string {
  const err = e as { code?: string; message?: string };
  if (err.code === 'ECONNREFUSED') return 'Connection refused: nothing is listening at that address and port';
  if (err.code === 'ENOTFOUND') return 'The host name could not be resolved';
  if (err.code === 'ETIMEDOUT' || /timed? ?out/i.test(err.message ?? '')) return 'The server did not answer in time';
  const m = (err.message ?? String(e)).replace(/\s+/g, ' ');
  if (/WRONGPASS|invalid password|NOAUTH|AUTH failed|invalid username-password/i.test(m)) return 'Access denied: wrong user name or password';
  return m.slice(0, 300);
}

function wrap(e: unknown): Error {
  if (e && typeof (e as { getStatus?: unknown }).getStatus === 'function') return e as Error;
  return new BadRequestException(redisError(e));
}

// ───────── key names and values ─────────
export const keyBuf = (k: string): Buffer => (k.startsWith('b64:') ? Buffer.from(k.slice(4), 'base64') : Buffer.from(k, 'utf8'));
const isText = (b: Buffer): boolean => { try { new TextDecoder('utf-8', { fatal: true }).decode(b); return !b.includes(0); } catch { return false; } };
export const keyStr = (b: Buffer): string => { const s = b.toString('utf8'); return isText(b) && !s.startsWith('b64:') ? s : `b64:${b.toString('base64')}`; };
const asBuf = (x: unknown): Buffer => (Buffer.isBuffer(x) ? x : Buffer.from(String(x)));
const val = (b: Buffer | null): unknown => (b === null ? null : isText(b) ? b.toString('utf8') : { $binary: true, size: b.length, base64: b.subarray(0, 4096).toString('base64'), truncated: b.length > 4096 });

export const TYPES = ['string', 'hash', 'list', 'set', 'zset', 'stream'] as const;
export type RType = (typeof TYPES)[number];

export interface KeyRow { key: string; type: string; ttl: number | null; size: number | null }

export async function scanKeys(r: Redis, o: { cursor: string; match?: string; type?: string; count: number }): Promise<{ cursor: string; keys: KeyRow[]; total: number }> {
  const args: (string | number)[] = [o.cursor, 'MATCH', o.match && o.match.length ? o.match : '*', 'COUNT', Math.max(10, Math.min(o.count, 1000))];
  if (o.type) args.push('TYPE', o.type);
  const [next, found] = (await r.callBuffer('SCAN', ...args)) as [Buffer, Buffer[]];
  const keys = found.slice(0, 500);
  const typeP = r.pipeline(); const ttlP = r.pipeline(); const sizeP = r.pipeline();
  for (const k of keys) { typeP.type(k); ttlP.pttl(k); sizeP.callBuffer('MEMORY', 'USAGE', k); }
  const [types, ttls, sizes] = await Promise.all([typeP.exec(), ttlP.exec(), sizeP.exec()]);
  const rows = keys.map((k, i) => {
    const ttl = Number(ttls?.[i]?.[1] ?? -1);
    const sz = sizes?.[i]?.[0] ? null : Number(sizes?.[i]?.[1] ?? NaN);
    return { key: keyStr(k), type: String(types?.[i]?.[1] ?? 'none'), ttl: ttl >= 0 ? Math.round(ttl / 1000) : null, size: Number.isFinite(sz) ? sz : null } as KeyRow;
  });
  return { cursor: next.toString(), keys: rows, total: await r.dbsize() };
}

export interface KeyDetail { key: string; type: string; ttl: number | null; size: number | null; encoding: string | null; length: number; editable: boolean; value: unknown; next: string | number | null }

/** One page of a key's contents; `offset` is an element index (list, zset, stream) or a SCAN cursor (hash, set). */
export async function readKey(r: Redis, key: string, offset: string, count: number): Promise<KeyDetail> {
  const k = keyBuf(key);
  const type = await r.type(k);
  if (type === 'none') throw new NotFoundException('That key does not exist (it may have expired)');
  const [pttl, size, enc] = await Promise.all([r.pttl(k), r.callBuffer('MEMORY', 'USAGE', k).then((x) => Number(x), () => null), r.callBuffer('OBJECT', 'ENCODING', k).then((x) => (x ? (x as Buffer).toString() : null), () => null)]);
  const base = { key, type, ttl: pttl >= 0 ? Math.round(pttl / 1000) : null, size, encoding: enc };
  const n = Math.max(1, Math.min(count, 500));
  const start = Math.max(0, Number(offset) || 0);
  switch (type) {
    case 'string': {
      const len = await r.strlen(k);
      const b = await r.getrangeBuffer(k, 0, Math.min(len, 1_048_576) - 1);
      return { ...base, length: len, editable: len <= 1_048_576 && isText(b), value: len > 1_048_576 ? { $binary: true, size: len, base64: '', truncated: true } : val(b), next: null };
    }
    case 'hash': {
      const length = await r.hlen(k);
      const [cur, flat] = (await r.callBuffer('HSCAN', k, offset || '0', 'COUNT', n)) as [Buffer, Buffer[]];
      const rows: [unknown, unknown][] = [];
      for (let i = 0; i < flat.length; i += 2) rows.push([keyStr(flat[i]!), val(flat[i + 1]!)]);
      return { ...base, length, editable: true, value: rows, next: cur.toString() === '0' ? null : cur.toString() };
    }
    case 'list': {
      const length = await r.llen(k);
      const items = await r.lrangeBuffer(k, start, start + n - 1);
      return { ...base, length, editable: true, value: items.map(val), next: start + n < length ? start + n : null };
    }
    case 'set': {
      const length = await r.scard(k);
      const [cur, items] = (await r.callBuffer('SSCAN', k, offset || '0', 'COUNT', n)) as [Buffer, Buffer[]];
      return { ...base, length, editable: true, value: items.map(val), next: cur.toString() === '0' ? null : cur.toString() };
    }
    case 'zset': {
      const length = await r.zcard(k);
      const flat = (await r.zrangeBuffer(k, String(start), String(start + n - 1), 'WITHSCORES')) as Buffer[];
      const rows: [unknown, string][] = [];
      for (let i = 0; i < flat.length; i += 2) rows.push([val(asBuf(flat[i])), asBuf(flat[i + 1]).toString()]);
      return { ...base, length, editable: true, value: rows, next: start + n < length ? start + n : null };
    }
    case 'stream': {
      const length = await r.xlen(k);
      const entries = await r.xrange(k, '-', '+', 'COUNT', n);
      return { ...base, length, editable: false, value: entries.map(([id, fields]) => [id, fields]), next: null };
    }
    default: throw new BadRequestException(`Keys of type "${type}" cannot be shown here`);
  }
}

export interface WriteOp {
  key: string;
  type?: RType; // for a new key
  op?: 'set' | 'hset' | 'hdel' | 'lset' | 'lpush' | 'rpush' | 'lrem' | 'sadd' | 'srem' | 'zadd' | 'zrem';
  field?: string; value?: string; index?: number; score?: number; ttl?: number | null;
}

const need = (c: unknown, what: string): void => { if (c === undefined || c === null || c === '') throw new BadRequestException(`${what} is required`); };

/** Creates a key (type + first value) or changes one element of an existing key. Returns the number of elements changed. */
export async function writeKey(r: Redis, w: WriteOp): Promise<number> {
  const k = keyBuf(w.key);
  if (w.type) { // creating
    if (await r.exists(k)) throw new ConflictException('A key with that name already exists');
    switch (w.type) {
      case 'string': need(w.value, 'Value'); await r.set(k, w.value!); break;
      case 'hash': need(w.field, 'Field'); await r.hset(k, w.field!, w.value ?? ''); break;
      case 'list': need(w.value, 'Value'); await r.rpush(k, w.value!); break;
      case 'set': need(w.value, 'Member'); await r.sadd(k, w.value!); break;
      case 'zset': need(w.value, 'Member'); need(w.score, 'Score'); await r.zadd(k, w.score!, w.value!); break;
      default: throw new BadRequestException(`Cannot create a ${w.type} key here`);
    }
    if (w.ttl) await r.expire(k, w.ttl);
    return 1;
  }
  const type = await r.type(k);
  if (type === 'none') throw new NotFoundException('That key does not exist (it may have expired)');
  const wrongType = (): never => { throw new BadRequestException(`This key is a ${type}; that change does not apply`); };
  switch (w.op) {
    case 'set': if (type !== 'string') wrongType(); need(w.value, 'Value'); { const keep = await r.pttl(k); await r.set(k, w.value!); if (keep > 0) await r.pexpire(k, keep); } return 1;
    case 'hset': if (type !== 'hash') wrongType(); need(w.field, 'Field'); await r.hset(k, w.field!, w.value ?? ''); return 1;
    case 'hdel': if (type !== 'hash') wrongType(); need(w.field, 'Field'); return r.hdel(k, w.field!);
    case 'lset': if (type !== 'list') wrongType(); need(w.index, 'Index'); await r.lset(k, w.index!, w.value ?? ''); return 1;
    case 'lpush': if (type !== 'list') wrongType(); need(w.value, 'Value'); await r.lpush(k, w.value!); return 1;
    case 'rpush': if (type !== 'list') wrongType(); need(w.value, 'Value'); await r.rpush(k, w.value!); return 1;
    case 'lrem': if (type !== 'list') wrongType(); need(w.value, 'Value'); return r.lrem(k, 1, w.value!);
    case 'sadd': if (type !== 'set') wrongType(); need(w.value, 'Member'); return r.sadd(k, w.value!);
    case 'srem': if (type !== 'set') wrongType(); need(w.value, 'Member'); return r.srem(k, w.value!);
    case 'zadd': if (type !== 'zset') wrongType(); need(w.value, 'Member'); need(w.score, 'Score'); await r.zadd(k, w.score!, w.value!); return 1;
    case 'zrem': if (type !== 'zset') wrongType(); need(w.value, 'Member'); return r.zrem(k, w.value!);
    default: throw new BadRequestException('Unknown change');
  }
}

export async function setTtl(r: Redis, key: string, seconds: number | null): Promise<void> {
  const k = keyBuf(key);
  if (!(await r.exists(k))) throw new NotFoundException('That key does not exist (it may have expired)');
  if (seconds === null) await r.persist(k); else await r.expire(k, seconds);
}

export async function renameKey(r: Redis, from: string, to: string, overwrite: boolean): Promise<void> {
  const a = keyBuf(from), b = keyBuf(to);
  if (!(await r.exists(a))) throw new NotFoundException('That key does not exist (it may have expired)');
  if (!overwrite && (await r.exists(b))) throw new ConflictException(`"${to}" already exists`);
  await r.rename(a, b);
}

export const deleteKeys = (r: Redis, keys: string[]): Promise<number> => r.unlink(...keys.map(keyBuf));

// ───────── console ─────────
/** Splits a command line like redis-cli does: whitespace separated, with "double" and 'single' quotes and backslash escapes. */
export function parseCommandLine(line: string): string[] {
  const out: string[] = [];
  let cur = '', has = false, q: '"' | "'" | null = null;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]!;
    if (q) {
      if (ch === '\\' && q === '"' && i + 1 < line.length) {
        const n = line[++i]!;
        const map: Record<string, string> = { n: '\n', r: '\r', t: '\t', '"': '"', '\\': '\\' };
        if (n === 'x' && /^[0-9a-fA-F]{2}$/.test(line.slice(i + 1, i + 3))) { cur += String.fromCharCode(parseInt(line.slice(i + 1, i + 3), 16)); i += 2; } else cur += map[n] ?? n;
      } else if (ch === '\\' && q === "'" && line[i + 1] === "'") { cur += "'"; i++; }
      else if (ch === q) { q = null; if (i + 1 < line.length && !/\s/.test(line[i + 1]!)) throw new BadRequestException('Put a space after a closing quote'); }
      else cur += ch;
    } else if (/\s/.test(ch)) { if (has) { out.push(cur); cur = ''; has = false; } }
    else if (ch === '"' || ch === "'") { q = ch; has = true; }
    else { cur += ch; has = true; }
  }
  if (q) throw new BadRequestException('Unbalanced quotes');
  if (has) out.push(cur);
  return out;
}

/** Commands that would change the server itself, break the panel's view of it, or run arbitrary code. */
const DENIED = new Set([
  'CONFIG', 'SHUTDOWN', 'DEBUG', 'MODULE', 'SLAVEOF', 'REPLICAOF', 'ACL', 'MIGRATE', 'EVAL', 'EVALSHA', 'EVAL_RO', 'EVALSHA_RO', 'SCRIPT', 'FUNCTION', 'FCALL', 'FCALL_RO', 'MONITOR', 'SUBSCRIBE', 'PSUBSCRIBE', 'SSUBSCRIBE',
  'SYNC', 'PSYNC', 'CLIENT', 'SELECT', 'AUTH', 'HELLO', 'MULTI', 'EXEC', 'WATCH', 'BLPOP', 'BRPOP', 'BLMOVE', 'BRPOPLPUSH', 'BZPOPMIN', 'BZPOPMAX', 'BLMPOP', 'BZMPOP', 'XREAD', 'XREADGROUP', 'WAIT', 'WAITAOF', 'FAILOVER', 'CLUSTER', 'SWAPDB', 'RESET', 'LATENCY', 'SLOWLOG', 'BGREWRITEAOF', 'SAVE', 'PUBLISH', 'SPUBLISH',
]);
export const NEEDS_CONFIRM = new Set(['FLUSHALL', 'FLUSHDB']);

export function checkCommand(argv: string[]): void {
  if (!argv.length) throw new BadRequestException('Enter a command');
  const c = argv[0]!.toUpperCase();
  if (DENIED.has(c)) throw new BadRequestException(`${c} is not available in the console: it changes the server itself or does not work over a single request. Use the redis-cli tool on the node if you need it.`);
}

/** A reply made safe for JSON and readable: binary strings are described, big numbers kept exact. */
export function render(v: unknown, depth = 0): unknown {
  if (v === null || v === undefined) return null;
  if (Buffer.isBuffer(v)) return val(v);
  if (typeof v === 'bigint') return v.toString();
  if (Array.isArray(v)) return depth > 8 ? '…' : v.slice(0, 1000).map((x) => render(x, depth + 1));
  if (typeof v === 'object') return JSON.stringify(v);
  return v;
}

export async function runCommand(r: Redis, argv: string[]): Promise<unknown> {
  try { return render(await r.callBuffer(argv[0]!, ...argv.slice(1))); }
  catch (e) { throw new BadRequestException(((e as Error).message ?? String(e)).replace(/\s+/g, ' ').slice(0, 400)); }
}

// ───────── info ─────────
export interface RedisInfo { sections: Record<string, Record<string, string>>; summary: Record<string, string | number | null>; databases: { db: number; keys: number; expires: number }[] }

export async function info(r: Redis): Promise<RedisInfo> {
  const text = await r.info();
  const sections: Record<string, Record<string, string>> = {};
  let cur = '';
  for (const line of text.split(/\r?\n/)) {
    if (line.startsWith('# ')) { cur = line.slice(2).toLowerCase(); sections[cur] = {}; continue; }
    const i = line.indexOf(':');
    if (i > 0 && cur) sections[cur]![line.slice(0, i)] = line.slice(i + 1);
  }
  const g = (s: string, k: string) => sections[s]?.[k] ?? null;
  const num = (s: string, k: string) => { const v = g(s, k); return v === null ? null : Number(v); };
  const hits = num('stats', 'keyspace_hits') ?? 0, miss = num('stats', 'keyspace_misses') ?? 0;
  const databases = Object.entries(sections['keyspace'] ?? {}).map(([k, v]) => {
    const m = /keys=(\d+),expires=(\d+)/.exec(v);
    return { db: Number(k.replace('db', '')), keys: Number(m?.[1] ?? 0), expires: Number(m?.[2] ?? 0) };
  });
  return {
    sections, databases,
    summary: {
      version: g('server', 'redis_version') ?? g('server', 'valkey_version'), mode: g('server', 'redis_mode'), uptimeSeconds: num('server', 'uptime_in_seconds'),
      usedMemory: num('memory', 'used_memory'), maxMemory: num('memory', 'maxmemory'), memoryPolicy: g('memory', 'maxmemory_policy'), peakMemory: num('memory', 'used_memory_peak'),
      clients: num('clients', 'connected_clients'), opsPerSec: num('stats', 'instantaneous_ops_per_sec'), totalCommands: num('stats', 'total_commands_processed'),
      hitRate: hits + miss > 0 ? Math.round((hits / (hits + miss)) * 1000) / 10 : null, evictedKeys: num('stats', 'evicted_keys'), expiredKeys: num('stats', 'expired_keys'),
      role: g('replication', 'role'), aofEnabled: g('persistence', 'aof_enabled'), lastSaveStatus: g('persistence', 'rdb_last_bgsave_status'), lastSave: num('persistence', 'rdb_last_save_time'),
    },
  };
}

// ───────── moving data ─────────
/** Visits every key of the selected database in batches. */
export async function* eachKey(r: Redis, match = '*', batch = 200): AsyncGenerator<Buffer[]> {
  let cursor = '0';
  do {
    const [next, keys] = (await r.callBuffer('SCAN', cursor, 'MATCH', match, 'COUNT', batch)) as [Buffer, Buffer[]];
    cursor = next.toString();
    if (keys.length) yield [...new Set(keys.map((k) => k.toString('base64')))].map((k) => Buffer.from(k, 'base64')); // SCAN may repeat keys
  } while (cursor !== '0');
}

export interface Dumped { key: Buffer; ttl: number; dump: Buffer }
/** DUMP and PTTL for a batch of keys; keys that vanished meanwhile are left out. */
export async function dumpBatch(r: Redis, keys: Buffer[]): Promise<Dumped[]> {
  const p = r.pipeline();
  for (const k of keys) { p.callBuffer('DUMP', k); p.pttl(k); }
  const res = (await p.exec()) ?? [];
  const out: Dumped[] = [];
  for (let i = 0; i < keys.length; i++) {
    const d = res[i * 2]; const t = res[i * 2 + 1];
    if (d?.[0]) throw new Error(`DUMP failed: ${(d[0] as Error).message}`);
    if (d?.[1]) out.push({ key: keys[i]!, dump: d[1] as Buffer, ttl: Math.max(0, Number(t?.[1] ?? 0)) }); // PTTL -1 (no expiry) becomes 0 for RESTORE
  }
  return out;
}

/** RESTORE a batch. Returns how many were written and how many were skipped because the key already existed. */
export async function restoreBatch(r: Redis, items: Dumped[], overwrite: boolean): Promise<{ written: number; skipped: number }> {
  const p = r.pipeline();
  for (const it of items) { if (overwrite) p.callBuffer('RESTORE', it.key, it.ttl, it.dump, 'REPLACE'); else p.callBuffer('RESTORE', it.key, it.ttl, it.dump); }
  const res = (await p.exec()) ?? [];
  let written = 0, skipped = 0;
  for (const [err] of res) {
    if (!err) written++;
    else if (/BUSYKEY/.test((err as Error).message)) skipped++;
    else throw new Error((err as Error).message);
  }
  return { written, skipped };
}
