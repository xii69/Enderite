import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import type { Connection } from 'mysql2/promise';
import type { SqlDatabaseDto, SqlUserDto } from '@enderite/shared';
import { DB_NAME_RE, HOST_RE, USER_NAME_RE, cleanError, isSystemDatabase, qi } from './mysql';

type Row = Record<string, unknown>;
async function rows(c: Connection, sql: string, params: unknown[] = []): Promise<Row[]> {
  const [r] = await c.query(sql, params) as unknown as [Row[]];
  return r;
}

export const PRIVILEGE_SETS = {
  all: 'ALL PRIVILEGES',
  readwrite: 'SELECT, INSERT, UPDATE, DELETE, CREATE, DROP, ALTER, INDEX, REFERENCES, CREATE TEMPORARY TABLES, LOCK TABLES, CREATE VIEW, SHOW VIEW, CREATE ROUTINE, ALTER ROUTINE, EXECUTE, TRIGGER, EVENT',
  readonly: 'SELECT, SHOW VIEW, EXECUTE',
} as const;
export type PrivilegeSet = keyof typeof PRIVILEGE_SETS;

export function assertDbName(n: string): void {
  if (!DB_NAME_RE.test(n)) throw new BadRequestException('Database names use letters, digits, _ $ and - (up to 64 characters)');
}
export function assertUser(user: string, host: string): void {
  if (!USER_NAME_RE.test(user)) throw new BadRequestException('User names use letters, digits and . _ $ - (up to 32 characters)');
  if (!HOST_RE.test(host)) throw new BadRequestException('The host is % (any) or an address / host name');
}

async function run(c: Connection, sql: string, params: unknown[] = []): Promise<void> {
  try { await c.query(sql, params); } catch (e) { throw new BadRequestException(cleanError(e)); }
}

export async function listDatabases(c: Connection): Promise<SqlDatabaseDto[]> {
  const r = await rows(c, `SELECT s.SCHEMA_NAME AS name, s.DEFAULT_CHARACTER_SET_NAME AS charset, s.DEFAULT_COLLATION_NAME AS collation,
      COUNT(t.TABLE_NAME) AS tables, COALESCE(SUM(t.DATA_LENGTH + t.INDEX_LENGTH), 0) AS size
    FROM information_schema.SCHEMATA s LEFT JOIN information_schema.TABLES t ON t.TABLE_SCHEMA = s.SCHEMA_NAME
    GROUP BY s.SCHEMA_NAME, s.DEFAULT_CHARACTER_SET_NAME, s.DEFAULT_COLLATION_NAME ORDER BY s.SCHEMA_NAME`);
  return r.map((x) => ({ name: String(x.name), charset: String(x.charset), collation: String(x.collation), tables: Number(x.tables), sizeBytes: Number(x.size), system: isSystemDatabase(String(x.name)) }));
}

export async function listCollations(c: Connection): Promise<{ charset: string; collations: string[]; default: string }[]> {
  const r = await rows(c, 'SELECT CHARACTER_SET_NAME AS cs, COLLATION_NAME AS name, IS_DEFAULT AS def FROM information_schema.COLLATIONS ORDER BY CHARACTER_SET_NAME, COLLATION_NAME');
  const by = new Map<string, { charset: string; collations: string[]; default: string }>();
  for (const x of r) {
    const cs = String(x.cs);
    const e = by.get(cs) ?? { charset: cs, collations: [], default: '' };
    e.collations.push(String(x.name));
    if (String(x.def) === 'Yes') e.default = String(x.name);
    by.set(cs, e);
  }
  return [...by.values()];
}

export async function createDatabase(c: Connection, name: string, charset = 'utf8mb4', collation = 'utf8mb4_unicode_ci'): Promise<void> {
  assertDbName(name);
  if (isSystemDatabase(name)) throw new BadRequestException('That name is reserved by the server');
  if (!/^[a-z0-9_]{2,32}$/.test(charset) || !/^[a-z0-9_]{2,64}$/.test(collation)) throw new BadRequestException('Invalid character set or collation');
  const exists = await rows(c, 'SELECT 1 FROM information_schema.SCHEMATA WHERE SCHEMA_NAME = ?', [name]);
  if (exists.length) throw new ConflictException(`A database called ${name} already exists`);
  await run(c, `CREATE DATABASE ${qi(name)} CHARACTER SET ${charset} COLLATE ${collation}`);
}

export async function dropDatabase(c: Connection, name: string): Promise<void> {
  assertDbName(name);
  if (isSystemDatabase(name)) throw new BadRequestException('System databases cannot be dropped');
  const exists = await rows(c, 'SELECT 1 FROM information_schema.SCHEMATA WHERE SCHEMA_NAME = ?', [name]);
  if (!exists.length) throw new NotFoundException(`No database called ${name}`);
  await run(c, `DROP DATABASE ${qi(name)}`);
}

export async function databaseExists(c: Connection, name: string): Promise<{ exists: boolean; tables: number }> {
  const r = await rows(c, 'SELECT COUNT(t.TABLE_NAME) AS tables FROM information_schema.SCHEMATA s LEFT JOIN information_schema.TABLES t ON t.TABLE_SCHEMA = s.SCHEMA_NAME WHERE s.SCHEMA_NAME = ? GROUP BY s.SCHEMA_NAME', [name]);
  return { exists: r.length > 0, tables: r[0] ? Number(r[0].tables) : 0 };
}

export async function listUsers(c: Connection, tracked: Set<string>): Promise<SqlUserDto[]> {
  const users = await rows(c, 'SELECT User AS user, Host AS host FROM mysql.user WHERE User <> \'\' ORDER BY User, Host');
  const privs = await rows(c, 'SELECT GRANTEE AS grantee, TABLE_SCHEMA AS db FROM information_schema.SCHEMA_PRIVILEGES GROUP BY GRANTEE, TABLE_SCHEMA');
  const global = await rows(c, 'SELECT GRANTEE AS grantee FROM information_schema.USER_PRIVILEGES WHERE PRIVILEGE_TYPE = \'ALL PRIVILEGES\' OR PRIVILEGE_TYPE = \'SUPER\' GROUP BY GRANTEE');
  const globalSet = new Set(global.map((g) => String(g.grantee)));
  return users.map((u) => {
    const key = `'${String(u.user)}'@'${String(u.host)}'`;
    const dbs = privs.filter((p) => String(p.grantee) === key).map((p) => String(p.db));
    return { user: String(u.user), host: String(u.host), databases: globalSet.has(key) ? ['*'] : dbs, tracked: tracked.has(String(u.user)), locked: false };
  });
}

export async function createUser(c: Connection, user: string, host: string, password: string): Promise<void> {
  assertUser(user, host);
  const ex = await rows(c, 'SELECT 1 FROM mysql.user WHERE User = ? AND Host = ?', [user, host]);
  if (ex.length) throw new ConflictException(`${user}@${host} already exists`);
  await run(c, 'CREATE USER ?@? IDENTIFIED BY ?', [user, host, password]);
}

export async function setPassword(c: Connection, user: string, host: string, password: string): Promise<void> {
  assertUser(user, host);
  await run(c, 'ALTER USER ?@? IDENTIFIED BY ?', [user, host, password]);
}

export async function dropUser(c: Connection, user: string, host: string): Promise<void> {
  assertUser(user, host);
  await run(c, 'DROP USER ?@?', [user, host]);
}

export async function grant(c: Connection, user: string, host: string, db: string, set: PrivilegeSet): Promise<void> {
  assertUser(user, host); assertDbName(db);
  if (!(set in PRIVILEGE_SETS)) throw new BadRequestException('Unknown privilege set');
  await run(c, `GRANT ${PRIVILEGE_SETS[set]} ON ${qi(db)}.* TO ?@?`, [user, host]);
}

export async function revoke(c: Connection, user: string, host: string, db: string): Promise<void> {
  assertUser(user, host); assertDbName(db);
  // removing access that was never there is not an error (it matters when one request covers many databases)
  await run(c, `REVOKE ALL PRIVILEGES ON ${qi(db)}.* FROM ?@?`, [user, host]).catch((e: unknown) => { if (!/no such grant/i.test(String((e as Error).message))) throw e; });
}

/** Statements that recreate a user and its privileges on one database (used when copying a database between servers). */
export async function userReplay(c: Connection, user: string, host: string, db: string): Promise<{ create: string | null; grants: string[] }> {
  const created = await rows(c, 'SHOW CREATE USER ?@?', [user, host]).catch(() => []);
  const create = created[0] ? String(Object.values(created[0])[0]) : null;
  const grants = (await rows(c, 'SHOW GRANTS FOR ?@?', [user, host]).catch(() => []))
    .map((g) => String(Object.values(g)[0]))
    .filter((g) => g.includes(` ON ${qi(db)}.`) && !/^GRANT USAGE/i.test(g));
  return { create, grants };
}
