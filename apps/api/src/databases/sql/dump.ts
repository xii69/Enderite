import type { Connection } from 'mysql2/promise';
import { qi, qv } from './mysql';

export interface DumpOptions { data?: boolean; routines?: boolean }
export interface DumpPiece { sql: string; table?: string; tableIndex?: number; tableCount?: number; rows?: number;
  /** Something that could not be read (no permission, say) and is therefore missing from the dump. */
  warning?: string }

const BATCH_BYTES = 384 * 1024;
const BATCH_ROWS = 500;

/** `DEFINER=`a`@`b`` clauses refer to accounts that may not exist where the dump is loaded; without one the loading user owns the object. */
/** Definitions come back qualified with the source database; drop that so the dump loads into any database. */
export const unqualify = (sql: string, db: string): string => sql.split(`\`${db.replace(/`/g, '``')}\`.`).join('');
export const stripDefiner = (sql: string): string => sql.replace(/\sDEFINER\s*=\s*(`(?:[^`]|``)*`|'(?:[^']|'')*'|[^\s@]+)(@(`(?:[^`]|``)*`|'(?:[^']|'')*'|[^\s]+))?/i, '');

type Row = Record<string, unknown>;
interface RowSource {
  query(o: unknown): { stream(o: unknown): AsyncIterable<unknown[]> & { destroy(e?: Error): void } };
  once(ev: string, fn: (e?: Error) => void): void; off(ev: string, fn: (e?: Error) => void): void;
}

async function rows(c: Connection, sql: string, params: unknown[] = []): Promise<Row[]> {
  const [r] = await c.query(sql, params) as unknown as [Row[]];
  return r;
}

function formatValue(v: unknown): string {
  if (v === null || v === undefined) return 'NULL';
  if (typeof v === 'object' && !Buffer.isBuffer(v)) return qv(JSON.stringify(v));
  return qv(v);
}

const GEOMETRY_TYPE = /^(geometry|point|linestring|polygon|multipoint|multilinestring|multipolygon|geometrycollection)\b/i;
function formatHex(v: unknown): string {
  if (v === null || v === undefined) return 'NULL';
  const h = Buffer.isBuffer(v) ? v.toString('latin1') : String(v);
  return h === '' ? "''" : `0x${h}`;
}

export const DUMP_HEADER = [
  '/*!40101 SET NAMES utf8mb4 */;',
  'SET @OLD_TIME_ZONE = @@TIME_ZONE;',
  "SET time_zone = '+00:00';",
  'SET @OLD_FOREIGN_KEY_CHECKS = @@FOREIGN_KEY_CHECKS, FOREIGN_KEY_CHECKS = 0;',
  'SET @OLD_UNIQUE_CHECKS = @@UNIQUE_CHECKS, UNIQUE_CHECKS = 0;',
  "SET @OLD_SQL_MODE = @@SQL_MODE, SQL_MODE = 'NO_AUTO_VALUE_ON_ZERO';",
  '',
].join('\n');
export const DUMP_FOOTER = ['SET time_zone = @OLD_TIME_ZONE;', 'SET SQL_MODE = @OLD_SQL_MODE;', 'SET UNIQUE_CHECKS = @OLD_UNIQUE_CHECKS;', 'SET FOREIGN_KEY_CHECKS = @OLD_FOREIGN_KEY_CHECKS;', ''].join('\n');

/**
 * Yields a logical dump of one database as SQL text: tables (structure and rows), views, routines, triggers and events.
 * The dump has no CREATE DATABASE/USE: whoever loads it chooses the target database.
 */
export async function* dumpDatabase(c: Connection, db: string, opts: DumpOptions = {}): AsyncGenerator<DumpPiece> {
  const withData = opts.data !== false;
  const [tzRows] = await c.query('SELECT @@session.time_zone AS tz') as unknown as [{ tz: string }[]];
  const tz = tzRows[0]?.tz ?? 'SYSTEM';
  await c.query("SET time_zone = '+00:00'");
  try {
    yield* dumpBody(c, db, opts, withData);
  } finally {
    await c.query('SET time_zone = ?', [tz]).catch(() => undefined); // do not leak UTC into the caller's session
  }
}

const skipped = (what: string): DumpPiece => ({ sql: `\n-- NOT DUMPED: the ${what} could not be read (the user may lack permission to see its definition)\n`, warning: `The ${what} was not copied: its definition could not be read (the user may lack permission to see it)` });

async function* dumpBody(c: Connection, db: string, opts: DumpOptions, withData: boolean): AsyncGenerator<DumpPiece> {
  yield { sql: `-- Enderite dump of ${db}\n-- ${new Date().toISOString()}\n` + DUMP_HEADER };
  const objs = await rows(c, 'SELECT TABLE_NAME AS name, TABLE_TYPE AS type FROM information_schema.TABLES WHERE TABLE_SCHEMA = ? ORDER BY TABLE_NAME', [db]);
  const tables = objs.filter((o) => o.type !== 'VIEW' && o.type !== 'SEQUENCE');
  const views = objs.filter((o) => o.type === 'VIEW');
  let index = 0;
  for (const t of tables) {
    const name = String(t.name);
    index++;
    const [create] = await rows(c, `SHOW CREATE TABLE ${qi(db)}.${qi(name)}`);
    const ddl = String(create?.['Create Table'] ?? '');
    yield { sql: `\n-- Table ${name}\nDROP TABLE IF EXISTS ${qi(name)};\n${ddl};\n`, table: name, tableIndex: index, tableCount: tables.length };
    if (!withData) continue;
    const colInfo = (await rows(c, `SHOW COLUMNS FROM ${qi(db)}.${qi(name)}`)).filter((col) => !/GENERATED|VIRTUAL|STORED/i.test(String(col.Extra ?? '')));
    const cols = colInfo.map((col) => String(col.Field));
    if (cols.length === 0) continue;
    // Spatial values come back from the driver as parsed objects; read them as the server's own binary form (HEX) and write a hex literal.
    const spatial = colInfo.map((col) => GEOMETRY_TYPE.test(String(col.Type ?? '')));
    const select = cols.map((col, k) => (spatial[k] ? `HEX(${qi(col)})` : qi(col))).join(', ');
    const fmt = spatial.map((sp) => (sp ? formatHex : formatValue));
    const head = `INSERT INTO ${qi(name)} (${cols.map(qi).join(', ')}) VALUES\n`;
    const core = (c as unknown as { connection: RowSource }).connection;
    const stream = core.query({ sql: `SELECT ${select} FROM ${qi(db)}.${qi(name)}`, rowsAsArray: true }).stream({ highWaterMark: 500 });
    // A killed or dropped connection can leave the row stream waiting forever; make it fail instead.
    const dead = (e?: Error) => stream.destroy(e instanceof Error ? e : new Error('The connection to the source was lost'));
    core.once('error', dead); core.once('close', dead);
    try {
      let batch: string[] = [];
      let bytes = 0;
      let total = 0;
      for await (const r of stream) {
        const line = '(' + r.map((v, k) => fmt[k]!(v)).join(',') + ')';
        batch.push(line); bytes += line.length; total++;
        if (batch.length >= BATCH_ROWS || bytes >= BATCH_BYTES) {
          yield { sql: head + batch.join(',\n') + ';\n', table: name, rows: total };
          batch = []; bytes = 0;
        }
      }
      if (batch.length) yield { sql: head + batch.join(',\n') + ';\n', table: name, rows: total };
    } finally { core.off('error', dead); core.off('close', dead); }
  }
  for (const sq of objs.filter((o) => o.type === 'SEQUENCE')) {
    const name = String(sq.name);
    const [create] = await rows(c, `SHOW CREATE SEQUENCE ${qi(db)}.${qi(name)}`);
    const ddl = String(create?.['Create Table'] ?? '');
    if (!ddl) continue;
    yield { sql: `\n-- Sequence ${name}\nDROP SEQUENCE IF EXISTS ${qi(name)};\n${ddl};\n` };
    if (withData) {
      const [st] = await rows(c, `SELECT next_not_cached_value AS n FROM ${qi(db)}.${qi(name)}`);
      if (st?.n !== undefined && st.n !== null) yield { sql: `SELECT SETVAL(${qi(name)}, ${BigInt(String(st.n))}, 0);\n` };
    }
  }
  // Views can build on other views, so each is written after the views it mentions.
  const defs = new Map<string, string>();
  for (const v of views) {
    const [create] = await rows(c, `SHOW CREATE VIEW ${qi(db)}.${qi(String(v.name))}`);
    const ddl = unqualify(stripDefiner(String(create?.['Create View'] ?? '')), db);
    if (ddl) defs.set(String(v.name), ddl);
  }
  const pending = [...defs.keys()];
  const done = new Set<string>();
  while (pending.length) {
    let k = pending.findIndex((name) => [...defs.keys()].every((other) => other === name || done.has(other) || !defs.get(name)!.includes(qi(other))));
    if (k === -1) k = 0; // a cycle cannot be created in any order; write what is left as it is
    const name = pending.splice(k, 1)[0]!;
    done.add(name);
    yield { sql: `\n-- View ${name}\nDROP VIEW IF EXISTS ${qi(name)};\n${defs.get(name)};\n` };
  }
  if (opts.routines === false) { yield { sql: '\n' + DUMP_FOOTER }; return; }
  for (const r of await rows(c, 'SELECT ROUTINE_NAME AS name, ROUTINE_TYPE AS type FROM information_schema.ROUTINES WHERE ROUTINE_SCHEMA = ? ORDER BY ROUTINE_NAME', [db])) {
    const kind = String(r.type) === 'FUNCTION' ? 'FUNCTION' : 'PROCEDURE';
    const [create] = await rows(c, `SHOW CREATE ${kind} ${qi(db)}.${qi(String(r.name))}`).catch(() => [undefined]);
    const ddl = create?.[kind === 'FUNCTION' ? 'Create Function' : 'Create Procedure'];
    if (!ddl) yield skipped(`${kind.toLowerCase()} ${r.name}`);
    else yield { sql: `\n-- ${kind} ${r.name}\nDROP ${kind} IF EXISTS ${qi(String(r.name))};\nDELIMITER ;;\n${unqualify(stripDefiner(String(ddl)), db)} ;;\nDELIMITER ;\n` };
  }
  for (const r of await rows(c, 'SELECT TRIGGER_NAME AS name FROM information_schema.TRIGGERS WHERE TRIGGER_SCHEMA = ? ORDER BY TRIGGER_NAME', [db])) {
    const [create] = await rows(c, `SHOW CREATE TRIGGER ${qi(db)}.${qi(String(r.name))}`).catch(() => [undefined]);
    const ddl = create?.['SQL Original Statement'];
    if (!ddl) yield skipped(`trigger ${r.name}`);
    else yield { sql: `\n-- Trigger ${r.name}\nDROP TRIGGER IF EXISTS ${qi(String(r.name))};\nDELIMITER ;;\n${unqualify(stripDefiner(String(ddl)), db)} ;;\nDELIMITER ;\n` };
  }
  for (const r of await rows(c, 'SELECT EVENT_NAME AS name FROM information_schema.EVENTS WHERE EVENT_SCHEMA = ? ORDER BY EVENT_NAME', [db]).catch(() => [])) {
    const [create] = await rows(c, `SHOW CREATE EVENT ${qi(db)}.${qi(String(r.name))}`).catch(() => [undefined]);
    const ddl = create?.['Create Event'];
    if (!ddl) yield skipped(`event ${r.name}`);
    else yield { sql: `\n-- Event ${r.name}\nDROP EVENT IF EXISTS ${qi(String(r.name))};\nDELIMITER ;;\n${unqualify(stripDefiner(String(ddl)), db)} ;;\nDELIMITER ;\n` };
  }
  yield { sql: '\n' + DUMP_FOOTER };
}
