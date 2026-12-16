import { BadRequestException, ConflictException, Inject, Injectable, Logger, NotFoundException, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync } from 'node:fs';
import { mkdir, readFile, rm, stat, open } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { PassThrough, Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createGunzip, createGzip } from 'node:zlib';
import type { Request } from 'express';
import type { Connection } from 'mysql2/promise';
import type { DbBackupDto, DbScheduleDto, DbTaskDto } from '@enderite/shared';
import type { DbBackup, DbSchedule, DbTask } from '@prisma/client';
import { ENV, Env } from '../config/env';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { nextRun, parseCron, validTimezone, CronError, minGapSeconds } from '../common/cron';
import { InstancesService } from './instances.service';
import { SqlService } from './sql.service';
import { cleanError, connect, isSystemDatabase, qi, scalar, withConnection, type Target } from './sql/mysql';
import { dumpDatabase, type DumpPiece } from './sql/dump';
import { importSql } from './sql/importer';
import * as admin from './sql/admin';
import type { ImportLiveDto, ProbeDto, ScheduleDto } from './databases.dto';

const MAX_LOG = 300;
const MAX_UPLOAD = 8 * 1024 ** 3;
const DB_STATEMENTS = /^\s*(?:\/\*!\d+\s*)?(CREATE\s+(?:DATABASE|SCHEMA)|DROP\s+(?:DATABASE|SCHEMA)|USE\s)/i;

export interface TaskCtx { log(line: string): void; progress(pct: number): void; cancelled(): boolean }

@Injectable()
export class DbTasksService implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly log = new Logger('DatabaseTasks');
  private readonly cancelled = new Set<string>();
  private readonly running = new Map<string, string>(); // instanceId -> taskId
  private readonly done = new Map<string, Promise<void>>();
  private timer: NodeJS.Timeout | null = null;
  /** Set by the Redis service: backup, restore and listing for instances of kind REDIS. */
  redis: {
    backup(id: string, target: Target, dbs: number[], source: string, ctx: TaskCtx): Promise<void>;
    restore(target: Target, path: string, db: number, overwrite: boolean, ctx: TaskCtx): Promise<void>;
    databases(target: Target): Promise<number[]>;
  } | null = null;

  constructor(private readonly prisma: PrismaService, private readonly inst: InstancesService, private readonly sql: SqlService, private readonly audit: AuditService, @Inject(ENV) private readonly env: Env) {}

  async onApplicationBootstrap() {
    // Work that was running when the API stopped cannot be resumed: say so instead of showing it as running forever.
    await this.prisma.dbTask.updateMany({ where: { status: 'RUNNING' }, data: { status: 'FAILED', error: 'Interrupted: the panel was restarted while this was running', finishedAt: new Date() } }).catch(() => undefined);
    await rm(join(this.env.databases.backupDir, 'tmp'), { recursive: true, force: true }).catch(() => undefined);
    this.timer = setInterval(() => void this.tick().catch((e) => this.log.error(`database schedule tick failed: ${(e as Error).stack ?? e}`)), 60_000);
    this.timer.unref(); // never the reason the process stays alive
    if (this.destroyed) { clearInterval(this.timer); this.timer = null; } // the app was closed while the start-up work above was still running
  }
  private destroyed = false;
  onModuleDestroy() { this.destroyed = true; if (this.timer) clearInterval(this.timer); }

  // ───────── tasks ─────────
  private taskDto(t: DbTask): DbTaskDto {
    return { id: t.id, instanceId: t.instanceId, kind: t.kind, title: t.title, status: t.status, progress: t.progress, log: t.log, error: t.error, startedAt: t.startedAt.toISOString(), finishedAt: t.finishedAt?.toISOString() ?? null };
  }

  async listTasks(instanceId: string): Promise<DbTaskDto[]> {
    await this.inst.row(instanceId);
    return (await this.prisma.dbTask.findMany({ where: { instanceId }, orderBy: { startedAt: 'desc' }, take: 30 })).map((t) => this.taskDto(t));
  }

  async getTask(instanceId: string, taskId: string): Promise<DbTaskDto> {
    const t = await this.prisma.dbTask.findFirst({ where: { id: taskId, instanceId } });
    if (!t) throw new NotFoundException('Task not found');
    return this.taskDto(t);
  }

  async cancel(instanceId: string, taskId: string): Promise<DbTaskDto> {
    const t = await this.prisma.dbTask.findFirst({ where: { id: taskId, instanceId } });
    if (!t) throw new NotFoundException('Task not found');
    if (t.status !== 'RUNNING') throw new ConflictException('This task has already finished');
    this.cancelled.add(taskId);
    return this.taskDto(t);
  }

  /** Test helper: resolves when the task has finished. */
  async finished(taskId: string): Promise<DbTaskDto> {
    await this.done.get(taskId);
    const t = await this.prisma.dbTask.findUnique({ where: { id: taskId } });
    return this.taskDto(t!);
  }

  async startTask(instanceId: string, kind: DbTask['kind'], title: string, adminId: string | null, work: (c: TaskCtx) => Promise<void>): Promise<DbTaskDto> {
    if (this.running.has(instanceId)) throw new ConflictException('Another import, backup or restore is still running on this instance. Wait for it or cancel it.');
    const t = await this.prisma.dbTask.create({ data: { instanceId, kind, title, adminId } });
    this.running.set(instanceId, t.id);
    const lines: string[] = [];
    let last = 0;
    let pending: Promise<unknown> = Promise.resolve();
    const flush = (data: Partial<DbTask>) => { pending = pending.then(() => this.prisma.dbTask.update({ where: { id: t.id }, data }).catch(() => undefined)); };
    const ctx: TaskCtx = {
      log: (line) => { lines.push(`${new Date().toISOString().slice(11, 19)} ${line}`); if (lines.length > MAX_LOG) lines.splice(0, lines.length - MAX_LOG); flush({ log: [...lines] }); },
      progress: (pct) => { const p = Math.max(0, Math.min(99, Math.round(pct))); if (p !== last) { last = p; flush({ progress: p }); } },
      cancelled: () => this.cancelled.has(t.id),
    };
    this.done.set(t.id, (async () => {
      let error: string | null = null;
      try { await work(ctx); } catch (e) { error = ctx.cancelled() ? 'Cancelled' : (e as Error).message || String(e); }
      await pending;
      await this.prisma.dbTask.update({ where: { id: t.id }, data: { status: error ? 'FAILED' : 'SUCCEEDED', error, progress: error ? last : 100, finishedAt: new Date(), log: [...lines, `${new Date().toISOString().slice(11, 19)} ${error ? `Failed: ${error}` : 'Done'}`].slice(-MAX_LOG) } }).catch(() => undefined);
      this.running.delete(instanceId);
      this.cancelled.delete(t.id);
      await this.audit.record({ adminId: adminId ?? undefined, action: `database.${kind.toLowerCase().replace('_', '.')}`, targetType: 'database', targetId: instanceId, success: !error, metadata: { title, error } });
      this.done.delete(t.id);
    })());
    return this.taskDto(t);
  }

  // ───────── copying from another server ─────────
  /** Connects to a source server the administrator named and lists what can be copied (also a connection test). */
  async probeSource(dto: ProbeDto) {
    const src: Target = { host: dto.host, port: dto.port, user: dto.user, password: dto.password };
    let c: Connection;
    try { c = await connect(src, 6000); } catch (e) { throw new BadRequestException(`Could not connect: ${cleanError(e)}`); }
    try {
      const version = String(await scalar(c, 'SELECT VERSION()'));
      const databases = (await admin.listDatabases(c)).filter((d) => !d.system);
      return { version, databases };
    } finally { await c.end().catch(() => undefined); }
  }

  async importLive(id: string, dto: ImportLiveDto, adminId: string, ip: string | null): Promise<DbTaskDto> {
    const { target } = await this.inst.live(id, 'MARIADB');
    const names = [...new Set(dto.databases)];
    if (!names.length) throw new BadRequestException('Choose at least one database to copy');
    if (names.some(isSystemDatabase)) throw new BadRequestException('System databases (mysql, sys, …) cannot be copied');
    if (dto.targetName && names.length !== 1) throw new BadRequestException('A new name only works when copying a single database');
    if (dto.targetName && dto.copyUsers) throw new BadRequestException('Users cannot be copied when the database is renamed (their privileges name the original database)');
    const src: Target = { host: dto.host, port: dto.port, user: dto.user, password: dto.password };
    // Fail fast, before the task exists, on things the administrator can fix.
    const srcInfo = await this.probeSource({ host: dto.host, port: dto.port, user: dto.user, password: dto.password });
    for (const n of names) if (!srcInfo.databases.some((d) => d.name === n)) throw new BadRequestException(`The source has no database named "${n}"`);
    for (const n of names) await this.sql.assertWritable(id, dto.targetName ?? n, dto.overwrite);
    const title = `Copy ${names.join(', ')} from ${dto.host}:${dto.port}`;
    return this.startTask(id, 'IMPORT_LIVE', title, adminId, async (ctx) => {
      const s = await connect(src, 8000);
      try {
        for (const [i, name] of names.entries()) {
          const to = dto.targetName ?? name;
          const meta = srcInfo.databases.find((d) => d.name === name)!;
          ctx.log(`Copying ${name}${to !== name ? ` as ${to}` : ''} (${meta.tables} table${meta.tables === 1 ? '' : 's'})`);
          await this.copyOne(s, target, name, to, meta.charset, meta.collation, ctx, (i + 0) / names.length, 1 / names.length);
          if (dto.copyUsers) await this.copyUsers(s, target, name, ctx);
        }
      } finally { await s.end().catch(() => undefined); }
    }).then(async (t) => { await this.audit.record({ adminId, action: 'database.import.live.start', targetType: 'database', targetId: id, ip, metadata: { host: dto.host, port: dto.port, databases: names, overwrite: !!dto.overwrite, copyUsers: !!dto.copyUsers } }); return t; });
  }

  private async copyOne(src: Connection, target: Target, from: string, to: string, charset: string, collation: string, ctx: TaskCtx, base: number, span: number) {
    const dst0 = await connect(target, 8000);
    try {
      const ex = await admin.databaseExists(dst0, to);
      if (ex.exists && ex.tables > 0) { ctx.log(`Replacing the existing ${to} (${ex.tables} tables)`); await admin.dropDatabase(dst0, to); }
      if (!ex.exists || ex.tables > 0) await admin.createDatabase(dst0, to, charset, collation);
    } finally { await dst0.end().catch(() => undefined); }
    const dst = await connect({ ...target, database: to }, 8000);
    try {
      async function* text(): AsyncGenerator<string> {
        for await (const p of dumpDatabase(src, from, { data: true, routines: true })) {
          if (ctx.cancelled()) throw new Error('Cancelled');
          if (p.warning) ctx.log(`Warning: ${p.warning}`);
          if (p.tableCount) ctx.progress((base + span * ((p.tableIndex ?? 0) / p.tableCount)) * 100);
          if (p.table && !p.rows && p.sql.includes('CREATE TABLE')) ctx.log(`  ${p.table}`);
          yield p.sql;
        }
      }
      const n = await importSql(dst, text(), { shouldStop: ctx.cancelled });
      ctx.log(`Ran ${n} statements; checking row counts`);
      const mismatch = await this.compareCounts(src, dst, from, to);
      if (mismatch.length) throw new Error(`The copy does not match the source: ${mismatch.join('; ')}`);
      ctx.log(`${to}: every table has the same number of rows as the source`);
    } catch (e) {
      await dst.end().catch(() => undefined);
      await this.discard(target, to, ctx);
      throw e;
    } finally { await dst.end().catch(() => undefined); }
  }

  private async compareCounts(src: Connection, dst: Connection, from: string, to: string): Promise<string[]> {
    const [tables] = await src.query("SELECT TABLE_NAME AS n FROM information_schema.TABLES WHERE TABLE_SCHEMA = ? AND TABLE_TYPE = 'BASE TABLE'", [from]) as unknown as [{ n: string }[]];
    const out: string[] = [];
    for (const t of tables) {
      const a = String(await scalar(src, `SELECT COUNT(*) FROM ${qi(from)}.${qi(t.n)}`));
      const b = String(await scalar(dst, `SELECT COUNT(*) FROM ${qi(to)}.${qi(t.n)}`));
      if (a !== b) out.push(`${t.n}: ${a} rows at the source, ${b} here`);
    }
    return out;
  }

  private async copyUsers(src: Connection, target: Target, db: string, ctx: TaskCtx) {
    const users = (await admin.listUsers(src, new Set())).filter((u) => u.databases.includes(db));
    if (!users.length) { ctx.log(`No users have access to ${db} at the source`); return; }
    const dst = await connect(target, 8000);
    try {
      for (const u of users) {
        const r = await admin.userReplay(src, u.user, u.host, db);
        if (r.create) await dst.query(r.create.replace(/^CREATE USER\s+(?!IF NOT EXISTS)/i, 'CREATE USER IF NOT EXISTS '));
        for (const g of r.grants) await dst.query(g);
        ctx.log(`User ${u.user}@${u.host} copied with the same password and access to ${db}`);
      }
    } finally { await dst.end().catch(() => undefined); }
  }

  // ───────── files ─────────
  dir(id: string) { return join(this.env.databases.backupDir, id); }

  /** Saves the request body to a temp file (bounded), then imports it in a task. */
  async importUpload(id: string, database: string, overwrite: boolean | undefined, req: Request, fileName: string, adminId: string, ip: string | null): Promise<DbTaskDto> {
    const { target } = await this.inst.live(id, 'MARIADB');
    if (isSystemDatabase(database)) throw new BadRequestException('Choose a database that is not a system database');
    admin.assertDbName(database);
    const len = Number(req.headers['content-length']);
    if (!Number.isFinite(len) || len <= 0) throw new BadRequestException('The upload has no size (the Content-Length header is missing)');
    if (len > MAX_UPLOAD) throw new BadRequestException('The file is larger than 8 GiB');
    await this.sql.assertWritable(id, database, overwrite);
    const tmp = await this.saveUpload(req, len);
    const title = `Import ${fileName} into ${database}`;
    return this.startTask(id, 'IMPORT_FILE', title, adminId, async (ctx) => {
      try { await this.loadFile(target, tmp, database, overwrite, ctx); } finally { await rm(tmp, { force: true }); }
    }).then(async (t) => { await this.audit.record({ adminId, action: 'database.import.file.start', targetType: 'database', targetId: id, ip, metadata: { file: fileName, bytes: len, database, overwrite: !!overwrite } }); return t; })
      .catch(async (e) => { await rm(tmp, { force: true }); throw e; });
  }

  /** Saves a request body of known length to a private temp file. */
  async saveUpload(req: Request, len: number): Promise<string> {
    const tmp = join(this.env.databases.backupDir, 'tmp', `${randomUUID()}.upload`);
    await mkdir(dirname(tmp), { recursive: true, mode: 0o700 });
    let got = 0;
    const counter = new PassThrough();
    counter.on('data', (b: Buffer) => { got += b.length; if (got > len) counter.destroy(new Error('The upload is longer than its Content-Length')); });
    try { await pipeline(req, counter, createWriteStream(tmp, { mode: 0o600 })); }
    catch (e) { await rm(tmp, { force: true }); throw new BadRequestException(`Upload failed: ${(e as Error).message}`); }
    if (got !== len) { await rm(tmp, { force: true }); throw new BadRequestException('The upload was cut short'); }
    return tmp;
  }

  /**
   * Reads a file (gunzipping it when asked) as a paused, back-pressured stream. Progress is counted in a pass-through stage:
   * a 'data' listener on the file stream itself would start it flowing before anyone reads, and bytes would be lost.
   */
  fileStream(path: string, gz: boolean, size: number, ctx: TaskCtx): Readable {
    let read = 0;
    const raw = createReadStream(path);
    const count = new PassThrough({ transform(chunk: Buffer, _e, cb) { read += chunk.length; ctx.progress((read / Math.max(size, 1)) * 100); cb(null, chunk); } });
    raw.on('error', (e) => count.destroy(e));
    raw.pipe(count);
    if (!gz) return count;
    const out = count.pipe(createGunzip());
    count.on('error', (e) => out.destroy(e));
    return out;
  }

  /** Loads a .sql or .sql.gz file into one database (created if needed, replaced if it has tables and overwrite was agreed). */
  private async loadFile(target: Target, path: string, database: string, overwrite: boolean | undefined, ctx: TaskCtx) {
    const fh = await open(path, 'r');
    const magic = Buffer.alloc(2);
    await fh.read(magic, 0, 2, 0); await fh.close();
    const gz = magic[0] === 0x1f && magic[1] === 0x8b;
    const size = (await stat(path)).size;
    ctx.log(`${gz ? 'Compressed' : 'Plain'} SQL file, ${(size / 1048576).toFixed(1)} MiB`);
    const c0 = await connect(target, 8000);
    try {
      const ex = await admin.databaseExists(c0, database);
      if (ex.exists && ex.tables > 0) { if (!overwrite) throw new Error(`${database} has tables and replacing was not confirmed`); ctx.log(`Replacing ${database} (${ex.tables} tables)`); await admin.dropDatabase(c0, database); }
      if (!ex.exists || ex.tables > 0) await admin.createDatabase(c0, database);
    } finally { await c0.end().catch(() => undefined); }
    const c = await connect({ ...target, database }, 8000);
    let skipped = 0; let drops = 0;
    let pendingDrop: string | null = null; // DROP DATABASE x is only tolerated right before the file's own CREATE DATABASE x
    const body = this.fileStream(path, gz, size, ctx);
    const refuse = () => new Error('The file contains DROP DATABASE; Enderite will not run that. Remove it from the file.');
    try {
      const n = await importSql(c, body, {
        shouldStop: ctx.cancelled,
        skip: (stmt) => {
          const drop = /^\s*(?:\/\*!\d+\s*)?DROP\s+(?:DATABASE|SCHEMA)\s+(?:IF\s+EXISTS\s+)?`?([^`\s;*]+)/i.exec(stmt);
          if (pendingDrop !== null) {
            const create = /^\s*CREATE\s+(?:DATABASE|SCHEMA)\s+(?:\/\*!\d+\s+)?(?:IF\s+NOT\s+EXISTS\s*)?(?:\*\/\s*)?`?([^`\s;*]+)/i.exec(stmt);
            if (!create || create[1] !== pendingDrop) throw refuse();
            pendingDrop = null;
          }
          if (drop) { pendingDrop = drop[1]!; drops++; return true; }
          if (!DB_STATEMENTS.test(stmt)) return false;
          skipped++; return true; // CREATE DATABASE / USE: the target database is the one chosen here
        },
      });
      if (pendingDrop !== null) throw refuse();
      ctx.log(`Ran ${n} statements${skipped ? `; left out ${skipped} CREATE DATABASE/USE statement${skipped === 1 ? '' : 's'} because the target is ${database}` : ''}${drops ? `; ignored ${drops} DROP DATABASE statement${drops === 1 ? '' : 's'} that came right before the file's own CREATE DATABASE` : ''}`);
    } catch (e) {
      await c.end().catch(() => undefined); // closing it releases any LOCK TABLES the file left open, which would block the DROP
      await this.discard(target, database, ctx);
      throw e;
    } finally { await c.end().catch(() => undefined); body.destroy(); }
  }

  /** Removes a database that a failed import left half-built, so nothing partial is kept. */
  private async discard(target: Target, database: string, ctx: TaskCtx) {
    const c = await connect(target, 8000).catch(() => null);
    if (!c) return;
    try { await c.query('SET SESSION lock_wait_timeout = 15'); await admin.dropDatabase(c, database); ctx.log(`Removed the partly imported ${database}`); }
    catch { /* already gone */ } finally { await c.end().catch(() => undefined); }
  }

  /** Streams a gzip-compressed dump of one database to the client (the connection stays open while it is produced). */
  async exportTo(id: string, database: string, out: NodeJS.WritableStream, data: boolean): Promise<void> {
    const { target } = await this.inst.live(id, 'MARIADB');
    admin.assertDbName(database);
    const c = await connect(target, 8000);
    try {
      async function* text() { for await (const p of dumpDatabase(c, database, { data, routines: true })) yield p.sql; }
      await pipeline(Readable.from(text()), createGzip(), out);
    } finally { await c.end().catch(() => undefined); }
  }

  async auditExport(id: string, database: string, adminId: string, ip: string | null) {
    await this.audit.record({ adminId, action: 'database.export', targetType: 'database', targetId: id, ip, metadata: { database } });
  }

  // ───────── backups ─────────
  private backupDto(b: DbBackup): DbBackupDto {
    return { id: b.id, instanceId: b.instanceId, databaseName: b.databaseName, fileName: b.fileName, sizeBytes: Number(b.sizeBytes), sha256: b.sha256, locked: b.locked, source: b.source, createdAt: b.createdAt.toISOString() };
  }

  async listBackups(instanceId: string): Promise<DbBackupDto[]> {
    await this.inst.row(instanceId);
    return (await this.prisma.dbBackup.findMany({ where: { instanceId }, orderBy: { createdAt: 'desc' } })).map((b) => this.backupDto(b));
  }

  private async backupRow(instanceId: string, id: string): Promise<DbBackup> {
    const b = await this.prisma.dbBackup.findFirst({ where: { id, instanceId } });
    if (!b) throw new NotFoundException('Backup not found');
    return b;
  }

  async backupNow(id: string, databases: string[] | undefined, adminId: string | null, source = 'manual', ip: string | null = null): Promise<DbTaskDto> {
    const kind = (await this.inst.row(id)).kind;
    if (kind === 'REDIS') return this.backupRedis(id, databases, adminId, source, ip);
    const { target } = await this.inst.live(id, 'MARIADB');
    const all = (await withConnection(target, (c) => admin.listDatabases(c))).filter((d) => !d.system).map((d) => d.name);
    const names = databases?.length ? [...new Set(databases)] : all;
    for (const n of names) if (!all.includes(n)) throw new BadRequestException(`There is no database named "${n}" to back up`);
    if (!names.length) throw new BadRequestException('There are no databases to back up yet');
    return this.startTask(id, 'BACKUP', `Back up ${names.join(', ')}`, adminId, async (ctx) => {
      const c = await connect(target, 8000);
      try {
        for (const [i, n] of names.entries()) {
          ctx.log(`Backing up ${n}`);
          await this.writeBackup(c, id, n, source, ctx, i / names.length, 1 / names.length);
        }
      } finally { await c.end().catch(() => undefined); }
      if (source.startsWith('schedule:')) await this.prune(id, source, names, ctx);
    }).then(async (t) => { if (adminId) await this.audit.record({ adminId, action: 'database.backup.start', targetType: 'database', targetId: id, ip, metadata: { databases: names } }); return t; });
  }

  private async backupRedis(id: string, databases: string[] | undefined, adminId: string | null, source: string, ip: string | null): Promise<DbTaskDto> {
    const { target } = await this.inst.live(id, 'REDIS');
    if (!this.redis) throw new Error('Redis support is not loaded');
    const populated = await this.redis.databases(target);
    const dbs = databases?.length ? databases.map((d) => Number(String(d).replace(/^db/, ''))) : populated;
    if (dbs.some((d) => !Number.isInteger(d) || d < 0 || d > 63)) throw new BadRequestException('Database numbers are 0 to 63');
    if (!dbs.length) throw new BadRequestException('There are no keys to back up yet');
    const redis = this.redis;
    return this.startTask(id, 'BACKUP', `Back up ${dbs.map((d) => `db${d}`).join(', ')}`, adminId, async (ctx) => {
      await redis.backup(id, target, dbs, source, ctx);
      if (source.startsWith('schedule:')) await this.prune(id, source, dbs.map((d) => `db${d}`), ctx);
    }).then(async (t) => { if (adminId) await this.audit.record({ adminId, action: 'redis.backup.start', targetType: 'database', targetId: id, ip, metadata: { databases: dbs } }); return t; });
  }

  /** Restores a Redis backup into one database. */
  async restoreRedis(id: string, backupId: string, targetDb: number | undefined, overwrite: boolean | undefined, adminId: string, ip: string | null): Promise<DbTaskDto> {
    const { target } = await this.inst.live(id, 'REDIS');
    const b = await this.backupRow(id, backupId);
    const f = await this.backupFile(id, backupId);
    const to = targetDb ?? Number(b.databaseName.replace(/^db/, ''));
    const redis = this.redis!;
    return this.startTask(id, 'RESTORE', `Restore ${b.fileName} into db${to}`, adminId, async (ctx) => {
      ctx.log('Checking the backup file against its recorded checksum');
      const h = createHash('sha256');
      await pipeline(createReadStream(f.path), async function* (s) { for await (const chunk of s) h.update(chunk as Buffer); yield* []; });
      if (h.digest('hex') !== b.sha256) throw new Error('The backup file does not match its checksum: it was changed or damaged. It was not restored.');
      await redis.restore(target, f.path, to, !!overwrite, ctx);
    }).then(async (t) => { await this.audit.record({ adminId, action: 'redis.restore.start', targetType: 'database', targetId: id, ip, metadata: { file: b.fileName, db: to, overwrite: !!overwrite } }); return t; });
  }

  private async writeBackup(c: Connection, instanceId: string, database: string, source: string, ctx: TaskCtx, base: number, span: number) {
    const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..+/, '').replace('T', '-');
    const fileName = `${database}-${stamp}-${randomUUID().slice(0, 6)}.sql.gz`;
    const path = join(this.dir(instanceId), fileName);
    await mkdir(dirname(path), { recursive: true, mode: 0o700 });
    const hash = createHash('sha256');
    const tap = new PassThrough();
    tap.on('data', (b: Buffer) => hash.update(b));
    async function* text(): AsyncGenerator<string> {
      for await (const p of dumpDatabase(c, database, { data: true, routines: true }) as AsyncGenerator<DumpPiece>) {
        if (ctx.cancelled()) throw new Error('Cancelled');
        if (p.warning) ctx.log(`Warning: ${p.warning}`);
        if (p.tableCount) ctx.progress((base + span * ((p.tableIndex ?? 0) / p.tableCount)) * 100);
        yield p.sql;
      }
    }
    try { await pipeline(Readable.from(text()), createGzip(), tap, createWriteStream(path, { mode: 0o600 })); }
    catch (e) { await rm(path, { force: true }); throw e; }
    const size = (await stat(path)).size;
    await this.prisma.dbBackup.create({ data: { instanceId, databaseName: database, fileName, sizeBytes: BigInt(size), sha256: hash.digest('hex'), source } });
    ctx.log(`${database}: ${(size / 1048576).toFixed(2)} MiB`);
  }

  private async prune(instanceId: string, source: string, names: string[], ctx: TaskCtx) {
    const sched = await this.prisma.dbSchedule.findUnique({ where: { id: source.slice('schedule:'.length) } });
    if (!sched) return;
    for (const n of names) {
      const old = (await this.prisma.dbBackup.findMany({ where: { instanceId, databaseName: n, source, locked: false }, orderBy: { createdAt: 'desc' } })).slice(sched.retainCount);
      for (const b of old) { await rm(join(this.dir(instanceId), b.fileName), { force: true }); await this.prisma.dbBackup.delete({ where: { id: b.id } }); ctx.log(`Removed old backup ${b.fileName} (keeping ${sched.retainCount})`); }
    }
  }

  async setLocked(instanceId: string, id: string, locked: boolean): Promise<DbBackupDto> {
    await this.backupRow(instanceId, id);
    return this.backupDto(await this.prisma.dbBackup.update({ where: { id }, data: { locked } }));
  }

  async deleteBackup(instanceId: string, id: string, adminId: string, ip: string | null): Promise<void> {
    const b = await this.backupRow(instanceId, id);
    if (b.locked) throw new ConflictException('This backup is locked: unlock it first');
    await rm(join(this.dir(instanceId), b.fileName), { force: true });
    await this.prisma.dbBackup.delete({ where: { id } });
    await this.audit.record({ adminId, action: 'database.backup.delete', targetType: 'database', targetId: instanceId, ip, metadata: { file: b.fileName } });
  }

  async backupFile(instanceId: string, id: string): Promise<{ path: string; name: string; size: number }> {
    const b = await this.backupRow(instanceId, id);
    const path = join(this.dir(instanceId), b.fileName);
    if (!existsSync(path)) throw new NotFoundException('The backup file is missing from the panel host');
    return { path, name: b.fileName, size: Number(b.sizeBytes) };
  }

  async restore(instanceId: string, backupId: string, targetName: string | undefined, overwrite: boolean | undefined, adminId: string, ip: string | null): Promise<DbTaskDto> {
    const { target } = await this.inst.live(instanceId, 'MARIADB');
    const b = await this.backupRow(instanceId, backupId);
    const to = targetName ?? b.databaseName;
    admin.assertDbName(to);
    if (isSystemDatabase(to)) throw new BadRequestException('Choose a database that is not a system database');
    const f = await this.backupFile(instanceId, backupId);
    await this.sql.assertWritable(instanceId, to, overwrite);
    return this.startTask(instanceId, 'RESTORE', `Restore ${b.fileName} into ${to}`, adminId, async (ctx) => {
      ctx.log('Checking the backup file against its recorded checksum');
      const h = createHash('sha256');
      await pipeline(createReadStream(f.path), async function* (s) { for await (const chunk of s) { h.update(chunk as Buffer); } yield* []; });
      if (h.digest('hex') !== b.sha256) throw new Error('The backup file does not match its checksum: it was changed or damaged. It was not restored.');
      await this.loadFile(target, f.path, to, overwrite, ctx);
    }).then(async (t) => { await this.audit.record({ adminId, action: 'database.restore.start', targetType: 'database', targetId: instanceId, ip, metadata: { file: b.fileName, database: to } }); return t; });
  }

  /** Called after an instance is deleted: its backup files go with it. */
  async purgeFiles(instanceId: string): Promise<void> { await rm(this.dir(instanceId), { recursive: true, force: true }).catch(() => undefined); }

  // ───────── schedules ─────────
  private scheduleDto(s: DbSchedule): DbScheduleDto {
    return { id: s.id, instanceId: s.instanceId, databases: s.databases, cron: s.cron, timezone: s.timezone, retainCount: s.retainCount, enabled: s.enabled, lastRunAt: s.lastRunAt?.toISOString() ?? null, nextRunAt: s.nextRunAt?.toISOString() ?? null };
  }

  private next(cron: string, tz: string): Date {
    let spec;
    try { spec = parseCron(cron); } catch (e) { throw new BadRequestException(e instanceof CronError ? e.message : 'Invalid schedule'); }
    if (!validTimezone(tz)) throw new BadRequestException(`Unknown time zone "${tz}"`);
    if (minGapSeconds(spec, tz, new Date()) < 3600) throw new BadRequestException('Backups can run at most once an hour');
    const n = nextRun(spec, tz, new Date());
    if (!n) throw new BadRequestException('This schedule never runs');
    return n;
  }

  async listSchedules(instanceId: string): Promise<DbScheduleDto[]> {
    await this.inst.row(instanceId);
    return (await this.prisma.dbSchedule.findMany({ where: { instanceId }, orderBy: { createdAt: 'asc' } })).map((s) => this.scheduleDto(s));
  }

  async createSchedule(instanceId: string, dto: ScheduleDto, adminId: string, ip: string | null): Promise<DbScheduleDto> {
    await this.inst.row(instanceId);
    const tz = dto.timezone ?? 'UTC';
    const nextRunAt = this.next(dto.cron, tz);
    const s = await this.prisma.dbSchedule.create({ data: { instanceId, databases: dto.databases ?? [], cron: dto.cron, timezone: tz, retainCount: dto.retainCount ?? 7, enabled: dto.enabled ?? true, nextRunAt } });
    await this.audit.record({ adminId, action: 'database.schedule.create', targetType: 'database', targetId: instanceId, ip, metadata: { cron: dto.cron, timezone: tz, databases: dto.databases ?? [] } });
    return this.scheduleDto(s);
  }

  async updateSchedule(instanceId: string, id: string, dto: ScheduleDto, adminId: string, ip: string | null): Promise<DbScheduleDto> {
    const s = await this.prisma.dbSchedule.findFirst({ where: { id, instanceId } });
    if (!s) throw new NotFoundException('Schedule not found');
    const tz = dto.timezone ?? s.timezone;
    const enabled = dto.enabled ?? s.enabled;
    const nextRunAt = enabled ? this.next(dto.cron, tz) : null;
    const u = await this.prisma.dbSchedule.update({ where: { id }, data: { databases: dto.databases ?? s.databases, cron: dto.cron, timezone: tz, retainCount: dto.retainCount ?? s.retainCount, enabled, nextRunAt } });
    await this.audit.record({ adminId, action: 'database.schedule.update', targetType: 'database', targetId: instanceId, ip, metadata: { cron: dto.cron, enabled } });
    return this.scheduleDto(u);
  }

  async deleteSchedule(instanceId: string, id: string, adminId: string, ip: string | null): Promise<void> {
    const s = await this.prisma.dbSchedule.findFirst({ where: { id, instanceId } });
    if (!s) throw new NotFoundException('Schedule not found');
    await this.prisma.dbSchedule.delete({ where: { id } });
    await this.audit.record({ adminId, action: 'database.schedule.delete', targetType: 'database', targetId: instanceId, ip, metadata: { cron: s.cron } });
  }

  /** Runs the schedules that are due. Exposed for tests; the timer calls it every minute. */
  async tick(now = new Date()): Promise<void> {
    const due = await this.prisma.dbSchedule.findMany({ where: { enabled: true, nextRunAt: { lte: now } }, include: { instance: true } });
    for (const s of due) {
      let nextRunAt: Date | null = null;
      try { nextRunAt = nextRun(parseCron(s.cron), s.timezone, now); } catch { /* disabled below */ }
      await this.prisma.dbSchedule.update({ where: { id: s.id }, data: { lastRunAt: now, nextRunAt, enabled: nextRunAt !== null } }); // advance first: a slow backup must not run twice
      try { await this.backupNow(s.instanceId, s.databases, null, `schedule:${s.id}`); }
      catch (e) {
        const t = await this.prisma.dbTask.create({ data: { instanceId: s.instanceId, kind: 'BACKUP', title: 'Scheduled backup', status: 'FAILED', error: (e as Error).message, finishedAt: new Date(), log: [`Skipped: ${(e as Error).message}`] } });
        this.log.warn(`scheduled backup of ${s.instance.name} skipped (${t.id}): ${(e as Error).message}`);
      }
    }
  }
}
