import mysql, { type Connection } from 'mysql2/promise';
import { escape as sqlEscape } from 'mysql2';

export interface Target { host: string; port: number; user: string; password: string; database?: string }

export const SYSTEM_DATABASES = ['information_schema', 'mysql', 'performance_schema', 'sys'];
export const isSystemDatabase = (n: string): boolean => SYSTEM_DATABASES.includes(n.toLowerCase());

/** A name that is safe to use as an identifier even without quoting (we quote anyway). */
export const DB_NAME_RE = /^[A-Za-z0-9_$][A-Za-z0-9_$-]{0,63}$/;
export const USER_NAME_RE = /^[A-Za-z0-9_.$-]{1,32}$/;
export const HOST_RE = /^(%|[A-Za-z0-9_.%:-]{1,60})$/;
export const TABLE_NAME_RE = /^[^\0\n\r]{1,64}$/;

export const qi = (name: string): string => '`' + name.replace(/`/g, '``') + '`';
export const qv = (v: unknown): string => sqlEscape(v as string);

export class SqlConnectError extends Error {}

export async function connect(t: Target, timeoutMs = 8000): Promise<Connection> {
  try {
    return await mysql.createConnection({
      host: t.host, port: t.port, user: t.user, password: t.password, database: t.database,
      connectTimeout: timeoutMs, multipleStatements: false, dateStrings: true, supportBigNumbers: true, bigNumberStrings: true,
      charset: 'utf8mb4', decimalNumbers: false, rowsAsArray: false, infileStreamFactory: undefined,
    });
  } catch (e) { throw new SqlConnectError(cleanError(e)); }
}

/** Short, user-facing reason for a driver error (never contains the password). */
export function cleanError(e: unknown): string {
  const err = e as { code?: string; sqlMessage?: string; message?: string; errno?: number };
  if (err.sqlMessage) return err.sqlMessage;
  if (err.code === 'ECONNREFUSED') return 'Connection refused: nothing is listening at that address and port';
  if (err.code === 'ETIMEDOUT' || err.code === 'EHOSTUNREACH') return 'Could not reach the server (timed out): check the address and any firewall';
  if (err.code === 'ENOTFOUND') return 'The host name could not be resolved';
  if (err.code === 'ER_ACCESS_DENIED_ERROR') return 'Access denied: wrong user name or password for that address';
  return (err.message ?? String(e)).replace(/\s+/g, ' ').slice(0, 300);
}

export async function withConnection<T>(t: Target, f: (c: Connection) => Promise<T>): Promise<T> {
  const c = await connect(t);
  try { return await f(c); } finally { await c.end().catch(() => undefined); }
}

/** JSON-safe cell: binary data becomes a small descriptor instead of raw bytes. */
export function jsonValue(v: unknown): unknown {
  if (Buffer.isBuffer(v)) return { $binary: true, size: v.length, hex: v.subarray(0, 32).toString('hex') };
  if (typeof v === 'bigint') return v.toString();
  if (v instanceof Date) return v.toISOString();
  if (v !== null && typeof v === 'object') return JSON.stringify(v);
  return v;
}

export async function scalar(c: Connection, sql: string, params: unknown[] = []): Promise<unknown> {
  const [rows] = await c.query({ sql, rowsAsArray: true }, params) as unknown as [unknown[][]];
  return rows[0]?.[0] ?? null;
}
