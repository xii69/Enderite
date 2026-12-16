import { BadRequestException, NotFoundException } from '@nestjs/common';
import type { Connection } from 'mysql2/promise';
import type { SqlColumnDto, SqlIndexDto, SqlResultDto, SqlTableDto } from '@enderite/shared';
import { cleanError, jsonValue, qi } from './mysql';
import { assertDbName } from './admin';

type Row = Record<string, unknown>;
export type Cell = string | number | boolean | null;

async function rows(c: Connection, sql: string, params: unknown[] = []): Promise<Row[]> {
  const [r] = await c.query(sql, params) as unknown as [Row[]];
  return r;
}
const fail = (e: unknown): never => { throw new BadRequestException(cleanError(e)); };

export async function listTables(c: Connection, db: string): Promise<SqlTableDto[]> {
  assertDbName(db);
  const r = await rows(c, 'SELECT TABLE_NAME AS name, TABLE_TYPE AS type, ENGINE AS engine, TABLE_ROWS AS `rows`, DATA_LENGTH + INDEX_LENGTH AS size FROM information_schema.TABLES WHERE TABLE_SCHEMA = ? ORDER BY TABLE_NAME', [db]);
  return r.map((t) => ({ name: String(t.name), kind: String(t.type) === 'VIEW' ? 'VIEW' : 'TABLE', engine: t.engine === null ? null : String(t.engine), rows: t.rows === null ? null : Number(t.rows), sizeBytes: t.size === null ? null : Number(t.size) }));
}

export interface TableInfo { columns: SqlColumnDto[]; indexes: SqlIndexDto[]; primaryKey: string[]; createSql: string; kind: 'TABLE' | 'VIEW'; editable: boolean }

export async function describeTable(c: Connection, db: string, table: string): Promise<TableInfo> {
  assertDbName(db);
  const meta = await rows(c, 'SELECT TABLE_TYPE AS type FROM information_schema.TABLES WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ?', [db, table]);
  if (!meta.length) throw new NotFoundException(`No table ${table} in ${db}`);
  const kind = String(meta[0]!.type) === 'VIEW' ? 'VIEW' : 'TABLE';
  const cols = await rows(c, `SHOW FULL COLUMNS FROM ${qi(db)}.${qi(table)}`);
  const idx = kind === 'TABLE' ? await rows(c, `SHOW INDEX FROM ${qi(db)}.${qi(table)}`) : [];
  const [create] = await rows(c, `SHOW CREATE ${kind} ${qi(db)}.${qi(table)}`);
  const byName = new Map<string, SqlIndexDto>();
  for (const i of [...idx].sort((a, b) => Number(a.Seq_in_index) - Number(b.Seq_in_index))) {
    const n = String(i.Key_name);
    const e = byName.get(n) ?? { name: n, unique: Number(i.Non_unique) === 0, columns: [], type: String(i.Index_type) };
    e.columns.push(String(i.Column_name));
    byName.set(n, e);
  }
  const primaryKey = byName.get('PRIMARY')?.columns ?? [];
  return {
    kind, createSql: String(create?.[kind === 'VIEW' ? 'Create View' : 'Create Table'] ?? ''),
    columns: cols.map((x) => ({ name: String(x.Field), type: String(x.Type), nullable: String(x.Null) === 'YES', key: String(x.Key ?? ''), default: x.Default === null || x.Default === undefined ? null : String(x.Default), extra: String(x.Extra ?? ''), comment: String(x.Comment ?? '') })),
    indexes: [...byName.values()], primaryKey, editable: kind === 'TABLE' && primaryKey.length > 0,
  };
}

const OPS = { eq: '=', ne: '<>', lt: '<', lte: '<=', gt: '>', gte: '>=' } as const;
export interface Filter { column: string; op: 'eq' | 'ne' | 'lt' | 'lte' | 'gt' | 'gte' | 'contains' | 'startswith' | 'null' | 'notnull'; value?: string }
export interface BrowseQuery { page: number; pageSize: number; sort?: string; dir?: 'asc' | 'desc'; filters?: Filter[] }
export interface BrowseResult { columns: string[]; rows: unknown[][]; total: number; totalExact: boolean; primaryKey: string[]; editable: boolean; page: number; pageSize: number }

const likeEscape = (s: string) => s.replace(/[\\%_]/g, (m) => '\\' + m);

function where(info: TableInfo, filters: Filter[] = []): { sql: string; params: unknown[] } {
  const parts: string[] = [];
  const params: unknown[] = [];
  const names = new Set(info.columns.map((x) => x.name));
  for (const f of filters.slice(0, 10)) {
    if (!names.has(f.column)) throw new BadRequestException(`Unknown column ${f.column}`);
    const col = qi(f.column);
    if (f.op === 'null') parts.push(`${col} IS NULL`);
    else if (f.op === 'notnull') parts.push(`${col} IS NOT NULL`);
    else if (f.op === 'contains') { parts.push(`${col} LIKE ?`); params.push(`%${likeEscape(f.value ?? '')}%`); }
    else if (f.op === 'startswith') { parts.push(`${col} LIKE ?`); params.push(`${likeEscape(f.value ?? '')}%`); }
    else if (f.op in OPS) { parts.push(`${col} ${OPS[f.op as keyof typeof OPS]} ?`); params.push(f.value ?? ''); }
    else throw new BadRequestException(`Unknown filter ${f.op}`);
  }
  return { sql: parts.length ? ' WHERE ' + parts.join(' AND ') : '', params };
}

export async function browse(c: Connection, db: string, table: string, q: BrowseQuery): Promise<BrowseResult> {
  const info = await describeTable(c, db, table);
  const w = where(info, q.filters);
  let order = '';
  if (q.sort) {
    if (!info.columns.some((x) => x.name === q.sort)) throw new BadRequestException(`Unknown column ${q.sort}`);
    order = ` ORDER BY ${qi(q.sort)} ${q.dir === 'desc' ? 'DESC' : 'ASC'}`;
  } else if (info.primaryKey.length) order = ` ORDER BY ${info.primaryKey.map(qi).join(', ')}`;
  const pageSize = Math.min(Math.max(q.pageSize, 1), 500);
  const page = Math.max(q.page, 1);
  const from = `${qi(db)}.${qi(table)}`;
  const [data] = await c.query({ sql: `SELECT * FROM ${from}${w.sql}${order} LIMIT ? OFFSET ?`, rowsAsArray: true }, [...w.params, pageSize, (page - 1) * pageSize]).catch(fail) as unknown as [unknown[][]];
  let total: number;
  let exact = true;
  try {
    const [r] = await c.query(`SET STATEMENT max_statement_time = 2 FOR SELECT COUNT(*) AS n FROM ${from}${w.sql}`, w.params) as unknown as [Row[]];
    total = Number(r[0]!.n);
  } catch {
    exact = false;
    const [r] = await c.query('SELECT TABLE_ROWS AS n FROM information_schema.TABLES WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ?', [db, table]) as unknown as [Row[]];
    total = Number(r[0]?.n ?? 0);
  }
  return { columns: info.columns.map((x) => x.name), rows: data.map((r) => r.map(jsonValue)), total, totalExact: exact, primaryKey: info.primaryKey, editable: info.editable, page, pageSize };
}

function cell(v: unknown): Cell {
  if (v === null || typeof v === 'string' || typeof v === 'number') return v;
  if (typeof v === 'boolean') return v;
  throw new BadRequestException('Values must be text, numbers, true/false or null');
}
const bind = (v: Cell): string | number | null => (typeof v === 'boolean' ? (v ? 1 : 0) : v);

async function writable(c: Connection, db: string, table: string, cols: string[]): Promise<TableInfo> {
  const info = await describeTable(c, db, table);
  if (info.kind === 'VIEW') throw new BadRequestException('Views cannot be edited here');
  const names = new Map(info.columns.map((x) => [x.name, x]));
  for (const n of cols) {
    const col = names.get(n);
    if (!col) throw new BadRequestException(`Unknown column ${n}`);
    if (/GENERATED/i.test(col.extra)) throw new BadRequestException(`${n} is a generated column`);
  }
  return info;
}

export async function insertRow(c: Connection, db: string, table: string, values: Record<string, unknown>): Promise<{ insertId: string | null; affectedRows: number }> {
  const names = Object.keys(values);
  await writable(c, db, table, names);
  const from = `${qi(db)}.${qi(table)}`;
  const sql = names.length ? `INSERT INTO ${from} (${names.map(qi).join(', ')}) VALUES (${names.map(() => '?').join(', ')})` : `INSERT INTO ${from} () VALUES ()`;
  const [h] = await c.query(sql, names.map((n) => bind(cell(values[n])))).catch(fail) as unknown as [{ insertId: number | string; affectedRows: number }];
  return { insertId: h.insertId ? String(h.insertId) : null, affectedRows: h.affectedRows };
}

function keyWhere(info: TableInfo, key: Record<string, unknown>): { sql: string; params: unknown[] } {
  if (!info.primaryKey.length) throw new BadRequestException('This table has no primary key, so single rows cannot be identified. Use the SQL console.');
  const extra = Object.keys(key).filter((k) => !info.primaryKey.includes(k));
  if (extra.length || info.primaryKey.some((k) => !(k in key))) throw new BadRequestException(`Identify the row by its primary key: ${info.primaryKey.join(', ')}`);
  const params = info.primaryKey.map((k) => {
    const v = key[k];
    if (v === null || typeof v === 'object') throw new BadRequestException('Binary or empty key values cannot be used to find a row');
    return bind(cell(v));
  });
  return { sql: info.primaryKey.map((k) => `${qi(k)} = ?`).join(' AND '), params };
}

export async function updateRow(c: Connection, db: string, table: string, key: Record<string, unknown>, set: Record<string, unknown>): Promise<{ affectedRows: number }> {
  const names = Object.keys(set);
  if (!names.length) throw new BadRequestException('Nothing to change');
  const info = await writable(c, db, table, names);
  const w = keyWhere(info, key);
  const [h] = await c.query(`UPDATE ${qi(db)}.${qi(table)} SET ${names.map((n) => `${qi(n)} = ?`).join(', ')} WHERE ${w.sql} LIMIT 1`, [...names.map((n) => bind(cell(set[n]))), ...w.params]).catch(fail) as unknown as [{ affectedRows: number }];
  if (h.affectedRows === 0) {
    const [r] = await c.query(`SELECT 1 FROM ${qi(db)}.${qi(table)} WHERE ${w.sql} LIMIT 1`, w.params) as unknown as [Row[]];
    if (!r.length) throw new NotFoundException('That row no longer exists');
  }
  return { affectedRows: h.affectedRows };
}

export async function deleteRows(c: Connection, db: string, table: string, keys: Record<string, unknown>[]): Promise<{ affectedRows: number }> {
  if (!keys.length) throw new BadRequestException('Nothing to delete');
  if (keys.length > 500) throw new BadRequestException('Delete at most 500 rows at a time');
  const info = await writable(c, db, table, []);
  let n = 0;
  await c.query('START TRANSACTION');
  try {
    for (const k of keys) {
      const w = keyWhere(info, k);
      const [h] = await c.query(`DELETE FROM ${qi(db)}.${qi(table)} WHERE ${w.sql} LIMIT 1`, w.params).catch(fail) as unknown as [{ affectedRows: number }];
      n += h.affectedRows;
    }
    await c.query('COMMIT');
  } catch (e) { await c.query('ROLLBACK').catch(() => undefined); throw e; }
  return { affectedRows: n };
}

const RESULT_SET = /^\s*(?:\/\*.*?\*\/\s*)*(select|show|describe|desc|explain|with|values|table|analyze|check|checksum|optimize|repair)\b/is;

/** One SQL statement, run with a time limit and a row cap. */
export async function runSql(c: Connection, sql: string, rowCap = 1000): Promise<SqlResultDto> {
  const text = sql.trim().replace(/;+\s*$/, '');
  if (!text) throw new BadRequestException('Enter a statement');
  const t0 = Date.now();
  await c.query('SET SESSION max_statement_time = 30');
  if (!RESULT_SET.test(text)) {
    const [h] = await c.query(text).catch(fail) as unknown as [{ affectedRows?: number; insertId?: number | string }];
    return { columns: [], rows: [], affectedRows: h.affectedRows ?? 0, insertId: h.insertId ? String(h.insertId) : null, truncated: false, ms: Date.now() - t0 };
  }
  const query = (c as unknown as { connection: { query(o: unknown): { stream(o: unknown): AsyncIterable<unknown[]> & { destroy(): void }; on(e: string, f: (x: { name: string }[]) => void): void } } }).connection.query({ sql: text, rowsAsArray: true });
  let columns: string[] = [];
  query.on('fields', (f) => { columns = f.map((x) => x.name); });
  const out: unknown[][] = [];
  let truncated = false;
  try {
    for await (const r of query.stream({ highWaterMark: 100 })) {
      if (out.length >= rowCap) { truncated = true; break; }
      out.push(r.map(jsonValue));
    }
  } catch (e) { return fail(e); }
  if (truncated) c.destroy(); // the rest of a huge result is not wanted
  return { columns, rows: out, affectedRows: null, insertId: null, truncated, ms: Date.now() - t0 };
}
