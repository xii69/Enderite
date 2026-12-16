import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import type { SqlColumnDto, SqlDatabaseDto, SqlIndexDto, SqlResultDto, SqlTableDto, SqlUserDto } from '@enderite/shared';
import { CryptoService } from '../common/crypto.service';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { InstancesService, randomPassword } from './instances.service';
import { withConnection, connect, cleanError } from './sql/mysql';
import * as admin from './sql/admin';
import * as data from './sql/data';
import type { BrowseDto, CreateSqlDatabaseDto, CreateSqlUserDto, DeleteRowsDto, GrantDto, InsertRowDto, RunSqlDto, SetSqlPasswordDto, SqlUserRefDto, UpdateRowDto } from './databases.dto';

const bad = (e: unknown): never => {
  if (e && typeof (e as { getStatus?: unknown }).getStatus === 'function') throw e;
  throw new BadRequestException(cleanError(e));
};

/** Administration and the data editor for MariaDB instances. Every call connects as the instance's administrator. */
@Injectable()
export class SqlService {
  constructor(private readonly inst: InstancesService, private readonly prisma: PrismaService, private readonly crypto: CryptoService, private readonly audit: AuditService) {}

  private async run<T>(id: string, f: (c: import('mysql2/promise').Connection) => Promise<T>): Promise<T> {
    const { target } = await this.inst.live(id, 'MARIADB');
    try { return await withConnection(target, f); } catch (e) { return bad(e); }
  }

  // ───────── databases ─────────
  listDatabases(id: string): Promise<SqlDatabaseDto[]> { return this.run(id, (c) => admin.listDatabases(c)); }
  collations(id: string) { return this.run(id, (c) => admin.listCollations(c)); }

  async createDatabase(id: string, dto: CreateSqlDatabaseDto, adminId: string, ip: string | null): Promise<{ name: string; user: { user: string; host: string; password: string } | null }> {
    const user = dto.createUser ? (dto.username ?? dto.name.slice(0, 32)) : null;
    const password = user ? randomPassword() : null;
    await this.run(id, async (c) => {
      await admin.createDatabase(c, dto.name, dto.charset, dto.collation);
      if (user && password) {
        try { await admin.createUser(c, user, '%', password); await admin.grant(c, user, '%', dto.name, 'all'); }
        catch (e) { await admin.dropDatabase(c, dto.name).catch(() => undefined); throw e; } // all or nothing
      }
    });
    if (user && password) await this.prisma.dbAccount.upsert({ where: { instanceId_username: { instanceId: id, username: user } }, create: { instanceId: id, username: user, passwordEnc: this.crypto.encrypt(password) }, update: { passwordEnc: this.crypto.encrypt(password) } });
    await this.audit.record({ adminId, action: 'database.sql.create', targetType: 'database', targetId: id, ip, metadata: { database: dto.name, user } });
    return { name: dto.name, user: user && password ? { user, host: '%', password } : null };
  }

  async dropDatabase(id: string, name: string, confirm: string | undefined, adminId: string, ip: string | null): Promise<void> {
    if (confirm !== name) throw new BadRequestException(`Type the database name "${name}" to confirm`);
    await this.run(id, (c) => admin.dropDatabase(c, name));
    await this.audit.record({ adminId, action: 'database.sql.drop', targetType: 'database', targetId: id, ip, metadata: { database: name } });
  }

  // ───────── users ─────────
  async listUsers(id: string): Promise<SqlUserDto[]> {
    const tracked = new Set((await this.prisma.dbAccount.findMany({ where: { instanceId: id }, select: { username: true } })).map((a) => a.username));
    return this.run(id, (c) => admin.listUsers(c, tracked));
  }

  /** The databases a request names: one, several, or every user database that exists now (never the system schemas). */
  private async targets(c: import('mysql2/promise').Connection, dto: { database?: string; databases?: string[]; allDatabases?: boolean }): Promise<string[]> {
    if (dto.allDatabases) {
      const all = (await admin.listDatabases(c)).filter((d) => !d.system).map((d) => d.name);
      if (all.length === 0) throw new BadRequestException('There are no databases yet');
      return all;
    }
    const named = [...new Set([...(dto.databases ?? []), ...(dto.database ? [dto.database] : [])])];
    if (named.length) { // MariaDB would accept a grant on a name that does not exist
      const have = new Set((await admin.listDatabases(c)).map((d) => d.name));
      const missing = named.filter((n) => !have.has(n));
      if (missing.length) throw new BadRequestException(`No such database: ${missing.join(', ')}`);
    }
    return named;
  }

  async createUser(id: string, dto: CreateSqlUserDto, adminId: string, ip: string | null): Promise<{ user: string; host: string; password: string; databases: string[] }> {
    const host = dto.host ?? '%';
    const password = dto.password ?? randomPassword();
    const named = !!(dto.database || dto.databases?.length || dto.allDatabases);
    if (dto.access && !named) throw new BadRequestException('Choose the databases that access applies to');
    let dbs: string[] = [];
    await this.run(id, async (c) => {
      dbs = await this.targets(c, dto);
      await admin.createUser(c, dto.user, host, password);
      try { for (const d of dbs) await admin.grant(c, dto.user, host, d, dto.access ?? 'all'); }
      catch (e) { await admin.dropUser(c, dto.user, host).catch(() => undefined); throw e; } // all or nothing
    });
    await this.track(id, dto.user, password);
    await this.audit.record({ adminId, action: 'database.sql.user.create', targetType: 'database', targetId: id, ip, metadata: { user: dto.user, host, databases: dbs, allDatabases: !!dto.allDatabases, access: dto.access } });
    return { user: dto.user, host, password, databases: dbs };
  }

  private track(id: string, username: string, password: string) {
    return this.prisma.dbAccount.upsert({ where: { instanceId_username: { instanceId: id, username } }, create: { instanceId: id, username, passwordEnc: this.crypto.encrypt(password) }, update: { passwordEnc: this.crypto.encrypt(password) } });
  }

  async setPassword(id: string, dto: SetSqlPasswordDto, adminId: string, ip: string | null): Promise<{ user: string; host: string; password: string }> {
    const host = dto.host ?? '%';
    const password = dto.password ?? randomPassword();
    await this.run(id, (c) => admin.setPassword(c, dto.user, host, password));
    await this.track(id, dto.user, password);
    await this.audit.record({ adminId, action: 'database.sql.user.password', targetType: 'database', targetId: id, ip, metadata: { user: dto.user, host } });
    return { user: dto.user, host, password };
  }

  async revealPassword(id: string, user: string, adminId: string, ip: string | null): Promise<{ user: string; password: string }> {
    const a = await this.prisma.dbAccount.findUnique({ where: { instanceId_username: { instanceId: id, username: user } } });
    if (!a) throw new NotFoundException('Enderite does not hold this user\'s password (it was not created here). Set a new password to get one.');
    await this.audit.record({ adminId, action: 'database.sql.user.reveal', targetType: 'database', targetId: id, ip, metadata: { user } });
    return { user, password: this.crypto.decrypt(a.passwordEnc) };
  }

  async dropUser(id: string, dto: SqlUserRefDto, adminId: string, ip: string | null): Promise<void> {
    const host = dto.host ?? '%';
    await this.run(id, (c) => admin.dropUser(c, dto.user, host));
    const left = await this.run(id, async (c) => (await admin.listUsers(c, new Set())).some((u) => u.user === dto.user));
    if (!left) await this.prisma.dbAccount.deleteMany({ where: { instanceId: id, username: dto.user } });
    await this.audit.record({ adminId, action: 'database.sql.user.drop', targetType: 'database', targetId: id, ip, metadata: { user: dto.user, host } });
  }

  async grant(id: string, dto: GrantDto, adminId: string, ip: string | null): Promise<{ databases: string[] }> {
    const host = dto.host ?? '%';
    let dbs: string[] = [];
    await this.run(id, async (c) => {
      dbs = await this.targets(c, dto);
      if (dbs.length === 0) throw new BadRequestException('Choose at least one database');
      for (const d of dbs) await (dto.access === 'none' ? admin.revoke(c, dto.user, host, d) : admin.grant(c, dto.user, host, d, dto.access));
    });
    await this.audit.record({ adminId, action: 'database.sql.grant', targetType: 'database', targetId: id, ip, metadata: { user: dto.user, host, databases: dbs, allDatabases: !!dto.allDatabases, access: dto.access } });
    return { databases: dbs };
  }

  // ───────── data editor ─────────
  tables(id: string, db: string): Promise<SqlTableDto[]> { return this.run(id, (c) => data.listTables(c, db)); }
  async describe(id: string, db: string, table: string): Promise<{ columns: SqlColumnDto[]; indexes: SqlIndexDto[]; primaryKey: string[]; createSql: string; kind: 'TABLE' | 'VIEW'; editable: boolean }> {
    return this.run(id, (c) => data.describeTable(c, db, table));
  }
  browse(id: string, q: BrowseDto) {
    return this.run(id, (c) => data.browse(c, q.database, q.table, { page: q.page ?? 1, pageSize: q.pageSize ?? 50, sort: q.sort, dir: q.dir, filters: q.filters }));
  }
  async insert(id: string, q: InsertRowDto, adminId: string, ip: string | null) {
    const r = await this.run(id, (c) => data.insertRow(c, q.database, q.table, q.values));
    await this.audit.record({ adminId, action: 'database.row.insert', targetType: 'database', targetId: id, ip, metadata: { database: q.database, table: q.table } });
    return r;
  }
  async update(id: string, q: UpdateRowDto, adminId: string, ip: string | null) {
    const r = await this.run(id, (c) => data.updateRow(c, q.database, q.table, q.key, q.set));
    await this.audit.record({ adminId, action: 'database.row.update', targetType: 'database', targetId: id, ip, metadata: { database: q.database, table: q.table, columns: Object.keys(q.set) } });
    return r;
  }
  async remove(id: string, q: DeleteRowsDto, adminId: string, ip: string | null) {
    const r = await this.run(id, (c) => data.deleteRows(c, q.database, q.table, q.keys));
    await this.audit.record({ adminId, action: 'database.row.delete', targetType: 'database', targetId: id, ip, metadata: { database: q.database, table: q.table, rows: r.affectedRows } });
    return r;
  }

  async console(id: string, q: RunSqlDto, adminId: string, ip: string | null): Promise<SqlResultDto> {
    const { target } = await this.inst.live(id, 'MARIADB');
    const c = await connect({ ...target, database: q.database }, 8000).catch(bad);
    try {
      const r = await data.runSql(c, q.sql);
      await this.audit.record({ adminId, action: 'database.sql.run', targetType: 'database', targetId: id, ip, metadata: { database: q.database ?? null, statement: q.sql.trim().slice(0, 300), rows: r.rows.length, affected: r.affectedRows } });
      return r;
    } catch (e) {
      await this.audit.record({ adminId, action: 'database.sql.run', targetType: 'database', targetId: id, ip, success: false, metadata: { database: q.database ?? null, statement: q.sql.trim().slice(0, 300), error: cleanError(e) } });
      return bad(e);
    } finally { c.destroy(); }
  }

  /** Throws a clear conflict if the database to be replaced has tables and the caller did not agree to overwrite. */
  async assertWritable(id: string, name: string, overwrite: boolean | undefined): Promise<void> {
    const ex = await this.run(id, (c) => admin.databaseExists(c, name));
    if (ex.exists && ex.tables > 0 && !overwrite) throw new ConflictException(`"${name}" already exists and has ${ex.tables} table${ex.tables === 1 ? '' : 's'}. Confirm "replace" to overwrite it.`);
  }
}
