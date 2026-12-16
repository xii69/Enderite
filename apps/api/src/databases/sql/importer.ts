import type { Connection } from 'mysql2/promise';
import { cleanError } from './mysql';
import { splitStream } from './splitter';

export interface ImportHooks {
  onStatement?: (count: number) => void; shouldStop?: () => boolean;
  /** Return true to leave a statement out (it is not counted). May throw to refuse the whole file. */
  skip?: (statement: string) => boolean;
}

const BINARY_CHARSET = 63;
const BOM = '\u00ef\u00bb\u00bf'; // the UTF-8 byte order mark read as latin1

/**
 * Runs every statement of a SQL text stream, in order, on one connection (so SET and USE carry over).
 *
 * The text reaches the server byte for byte: Buffers are read as latin1 (one char per byte) and strings are first turned into
 * their UTF-8 bytes, while the driver is told to write the query as raw bytes. The session starts as utf8mb4, and any
 * SET NAMES in the file (a dump made with --default-character-set=latin1, say) is honoured by the server, so raw binary
 * values and non-UTF-8 dumps arrive exactly as written instead of being mangled by a decode and re-encode.
 */
export async function importSql(c: Connection, chunks: AsyncIterable<string | Buffer>, hooks: ImportHooks = {}): Promise<number> {
  const [tzRows] = await c.query('SELECT @@session.time_zone AS tz, @@session.sql_mode AS mode, @@session.foreign_key_checks AS fk, @@session.unique_checks AS uq') as unknown as [{ tz: string; mode: string; fk: number | string; uq: number | string }[]];
  const tz = String(tzRows[0]?.tz ?? 'SYSTEM');
  const mode = String(tzRows[0]?.mode ?? '');
  const fk = Number(tzRows[0]?.fk ?? 1) ? 1 : 0;
  const uq = Number(tzRows[0]?.uq ?? 1) ? 1 : 0;
  // The mode mysqldump/mariadb-dump headers set: loading a dump must not be stricter than the server it was made on
  // (a header-less --compact file inserts generated columns and zero dates that strict mode refuses).
  await c.query("SET sql_mode = 'NO_AUTO_VALUE_ON_ZERO'");
  await c.query("SET time_zone = '+00:00'"); // dumps are written in UTC
  await c.query('SET NAMES utf8mb4');
  // Files written without a header (mariadb-dump --compact) list tables alphabetically, so a child can come before its parent.
  await c.query('SET FOREIGN_KEY_CHECKS = 0, UNIQUE_CHECKS = 0');
  const cfg = (c as unknown as { connection: { config: { charsetNumber: number } } }).connection.config;
  const wasCharset = cfg.charsetNumber;
  cfg.charsetNumber = BINARY_CHARSET; // from here on the driver writes each query's characters as single bytes
  async function* wire(): AsyncGenerator<string> {
    let first = true;
    for await (const chunk of chunks) {
      let t = typeof chunk === 'string' ? Buffer.from(chunk, 'utf8').toString('latin1') : chunk.toString('latin1');
      if (first && t.startsWith(BOM)) t = t.slice(BOM.length);
      if (t) first = false;
      yield t;
    }
  }
  let n = 0;
  try {
    for await (const stmt of splitStream(wire())) {
      if (hooks.shouldStop?.()) throw new Error('Cancelled');
      if (hooks.skip?.(stmt)) continue;
      cfg.charsetNumber = BINARY_CHARSET; // the driver follows the server's SET NAMES; this must stay raw bytes for every statement
      try { await c.query(stmt); }
      catch (e) {
        const snippet = Buffer.from(stmt, 'latin1').toString('utf8').replace(/\s+/g, ' ').slice(0, 160);
        throw new Error(`${cleanError(e)} (statement ${n + 1}: ${snippet}${stmt.length > 160 ? '…' : ''})`);
      }
      n++;
      hooks.onStatement?.(n);
    }
  } finally {
    cfg.charsetNumber = wasCharset;
    await c.query('SET NAMES utf8mb4').catch(() => undefined); // the file may have changed the session character set
    await c.query('SET sql_mode = ?, FOREIGN_KEY_CHECKS = ?, UNIQUE_CHECKS = ?', [mode, fk, uq]).catch(() => undefined);
    await c.query('SET time_zone = ?', [tz]).catch(() => undefined);
  }
  return n;
}
