import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, rm, stat } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { PassThrough, Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { createGunzip, createGzip } from 'node:zlib';
import type { Request } from 'express';
import type Redis from 'ioredis';
import type { DbTaskDto } from '@enderite/shared';
import { PrismaService } from '../../prisma/prisma.service';
import { AuditService } from '../../audit/audit.service';
import { InstancesService } from '../instances.service';
import { DbTasksService, type TaskCtx } from '../tasks.service';
import type { Target } from '../sql/mysql';
import * as e from './engine';
import type { RedisCommandDto, DeleteKeysDto, ImportRedisLiveDto, ProbeRedisDto, RedisRenameDto, ScanQuery, TtlDto, WriteKeyDto } from './redis.dto';

const MAX_UPLOAD = 8 * 1024 ** 3;
const label = (db: number) => `db${db}`;
const dbOf = (name: string) => Number(name.replace(/^db/, ''));

@Injectable()
export class RedisDataService {
  constructor(private readonly inst: InstancesService, private readonly tasks: DbTasksService, private readonly prisma: PrismaService, private readonly audit: AuditService) {
    tasks.redis = {
      backup: (id, target, dbs, source, ctx) => this.backupRun(id, target, dbs, source, ctx),
      restore: (target, path, to, overwrite, ctx) => this.loadFile(target, path, to, overwrite, ctx),
      databases: (target) => this.populated(target),
    };
  }

  private async live(id: string) { return this.inst.live(id, 'REDIS'); }
  private async run<T>(id: string, db: number | undefined, f: (r: Redis) => Promise<T>, commandTimeout?: number): Promise<T> {
    const { target } = await this.live(id);
    return e.withRedis(target, db ?? 0, f, { commandTimeout });
  }

  // ───────── browsing and editing ─────────
  info(id: string) { return this.run(id, 0, (r) => e.info(r)); }
  scan(id: string, q: ScanQuery) { return this.run(id, q.db, (r) => e.scanKeys(r, { cursor: q.cursor ?? '0', match: q.match, type: q.type, count: q.count ?? 100 })); }
  read(id: string, db: number | undefined, key: string, offset: string, count: number) { return this.run(id, db, (r) => e.readKey(r, key, offset, count)); }
  async write(id: string, w: WriteKeyDto, adminId: string, ip: string | null) {
    const changed = await this.run(id, w.db, (r) => e.writeKey(r, w));
    await this.audit.record({ adminId, action: w.type ? 'redis.key.create' : 'redis.key.update', targetType: 'database', targetId: id, ip, metadata: { db: w.db ?? 0, key: w.key.slice(0, 200), op: w.op ?? w.type } });
    return { changed };
  }
  async remove(id: string, d: DeleteKeysDto, adminId: string, ip: string | null) {
    const deleted = await this.run(id, d.db, (r) => e.deleteKeys(r, d.keys));
    await this.audit.record({ adminId, action: 'redis.key.delete', targetType: 'database', targetId: id, ip, metadata: { db: d.db ?? 0, keys: d.keys.slice(0, 20).map((k) => k.slice(0, 100)), count: d.keys.length } });
    return { deleted };
  }
  async ttl(id: string, t: TtlDto, adminId: string, ip: string | null) {
    await this.run(id, t.db, (r) => e.setTtl(r, t.key, t.seconds ?? null));
    await this.audit.record({ adminId, action: 'redis.key.ttl', targetType: 'database', targetId: id, ip, metadata: { db: t.db ?? 0, key: t.key.slice(0, 200), seconds: t.seconds ?? null } });
  }
  async rename(id: string, t: RedisRenameDto, adminId: string, ip: string | null) {
    await this.run(id, t.db, (r) => e.renameKey(r, t.key, t.to, !!t.overwrite));
    await this.audit.record({ adminId, action: 'redis.key.rename', targetType: 'database', targetId: id, ip, metadata: { db: t.db ?? 0, from: t.key.slice(0, 200), to: t.to.slice(0, 200) } });
  }
  async flush(id: string, db: number | undefined, confirm: string, adminId: string, ip: string | null) {
    const row = await this.inst.row(id, 'REDIS');
    if (confirm !== row.name) throw new BadRequestException(`Type the name "${row.name}" to confirm`);
    const n = await this.run(id, db, async (r) => { const c = await r.dbsize(); await r.flushdb(); return c; });
    await this.audit.record({ adminId, action: 'redis.flush', targetType: 'database', targetId: id, ip, metadata: { db: db ?? 0, keys: n } });
    return { deleted: n };
  }

  async command(id: string, c: RedisCommandDto, adminId: string, ip: string | null) {
    const argv = e.parseCommandLine(c.command);
    e.checkCommand(argv);
    const name = argv[0]!.toUpperCase();
    if (e.NEEDS_CONFIRM.has(name)) {
      const row = await this.inst.row(id, 'REDIS');
      if (c.confirm !== row.name) throw new BadRequestException(`${name} deletes data. Type the name "${row.name}" in the confirmation box to run it.`);
    }
    const t0 = Date.now();
    try {
      const reply = await this.run(id, c.db, (r) => e.runCommand(r, argv), 20_000);
      await this.audit.record({ adminId, action: 'redis.command', targetType: 'database', targetId: id, ip, metadata: { db: c.db ?? 0, command: this.redact(argv).join(' ').slice(0, 300) } });
      return { reply, ms: Date.now() - t0 };
    } catch (err) {
      await this.audit.record({ adminId, action: 'redis.command', targetType: 'database', targetId: id, ip, success: false, metadata: { db: c.db ?? 0, command: this.redact(argv).join(' ').slice(0, 300), error: (err as Error).message.slice(0, 200) } });
      throw err;
    }
  }
  /** Values are not written to the audit log for commands that carry secrets. */
  private redact(argv: string[]): string[] { return ['AUTH', 'HELLO'].includes(argv[0]!.toUpperCase()) ? [argv[0]!, '***'] : argv; }

  // ───────── importing ─────────
  async probe(d: ProbeRedisDto) {
    const t: Target = { host: d.host, port: d.port, user: d.user ?? 'default', password: d.password ?? '' };
    const r = await e.open(t, 0, { connectTimeout: 6000 });
    try {
      const i = await e.info(r).catch((err) => { throw new BadRequestException(e.redisError(err)); });
      return { version: i.summary.version, databases: i.databases };
    } finally { r.disconnect(); }
  }

  async importLive(id: string, d: ImportRedisLiveDto, adminId: string, ip: string | null): Promise<DbTaskDto> {
    const { target } = await this.live(id);
    const src: Target = { host: d.host, port: d.port, user: d.user ?? 'default', password: d.password ?? '' };
    const sdb = d.sourceDb ?? 0, tdb = d.targetDb ?? sdb;
    const probe = await this.probe(d);
    const has = probe.databases.find((x) => x.db === sdb);
    if (!has || has.keys === 0) throw new BadRequestException(`Database ${sdb} on the source has no keys`);
    const title = `Copy db${sdb} from ${d.host}:${d.port}`;
    const t = await this.tasks.startTask(id, 'IMPORT_LIVE', title, adminId, async (ctx) => {
      const s = await e.open(src, sdb, { commandTimeout: 60_000 });
      const dst = await e.open(target, tdb, { commandTimeout: 60_000 });
      try {
        const total = await s.dbsize();
        ctx.log(`Copying ${d.match ? `keys matching ${d.match}` : `${total} keys`} from db${sdb} into db${tdb}`);
        let seen = 0, written = 0, skipped = 0;
        for await (const keys of e.eachKey(s, d.match ?? '*')) {
          if (ctx.cancelled()) throw new Error('Cancelled');
          const items = await e.dumpBatch(s, keys);
          const r = await e.restoreBatch(dst, items, !!d.overwrite);
          seen += keys.length; written += r.written; skipped += r.skipped;
          ctx.progress(total ? (seen / Math.max(total, seen)) * 100 : 50);
        }
        ctx.log(`Wrote ${written} keys${skipped ? `, left ${skipped} that already existed (not replaced)` : ''}`);
        if (!d.match) {
          const missing = await this.verify(s, dst);
          if (missing > 0 && !d.overwrite && skipped === 0) throw new Error(`${missing} keys of the source are not present here after the copy`);
          ctx.log(missing === 0 ? 'Every key of the source is present here' : `${missing} keys of the source are not present here (they were skipped or expired during the copy)`);
        }
      } finally { s.disconnect(); dst.disconnect(); }
    });
    await this.audit.record({ adminId, action: 'redis.import.live.start', targetType: 'database', targetId: id, ip, metadata: { host: d.host, port: d.port, sourceDb: sdb, targetDb: tdb, match: d.match, overwrite: !!d.overwrite } });
    return t;
  }

  /** How many source keys are missing in the target (sampled by existence checks on all keys; keys with a TTL that ran out are ignored). */
  private async verify(s: Redis, dst: Redis): Promise<number> {
    let missing = 0;
    for await (const keys of e.eachKey(s, '*', 500)) {
      const p = dst.pipeline(); for (const k of keys) p.exists(k);
      const res = (await p.exec()) ?? [];
      const miss = keys.filter((_, i) => Number(res[i]?.[1] ?? 0) === 0);
      if (miss.length) { const q = s.pipeline(); for (const k of miss) q.exists(k); missing += ((await q.exec()) ?? []).filter((x) => Number(x[1] ?? 0) === 1).length; }
    }
    return missing;
  }

  // ───────── files (JSON lines, gzip) ─────────
  /** A line per key: {"k": base64 key, "t": ttl ms (0 = none), "d": base64 DUMP payload}. Restorable with RESTORE on any Redis that reads that RDB version. */
  private async *lines(r: Redis, db: number, ctx?: TaskCtx, progress?: (pct: number) => void): AsyncGenerator<string> {
    const version = (await e.info(r)).summary.version;
    yield JSON.stringify({ enderite: 'redis-dump', version: 1, redis: version, db, at: new Date().toISOString() }) + '\n';
    const total = await r.dbsize();
    let n = 0;
    for await (const keys of e.eachKey(r)) {
      if (ctx?.cancelled()) throw new Error('Cancelled');
      for (const it of await e.dumpBatch(r, keys)) yield JSON.stringify({ k: it.key.toString('base64'), t: it.ttl, d: it.dump.toString('base64') }) + '\n';
      n += keys.length; if (total) progress?.((n / Math.max(total, n)) * 100);
    }
  }

  async exportTo(id: string, db: number | undefined, out: NodeJS.WritableStream): Promise<void> {
    const { target } = await this.live(id);
    const r = await e.open(target, db ?? 0, { commandTimeout: 60_000 });
    try { await pipeline(Readable.from(this.lines(r, db ?? 0)), createGzip(), out); } finally { r.disconnect(); }
  }

  async backupRun(id: string, target: Target, dbs: number[], source: string, ctx: TaskCtx) {
    for (const [i, db] of dbs.entries()) {
      ctx.log(`Backing up ${label(db)}`);
      const r = await e.open(target, db, { commandTimeout: 60_000 });
      try {
        const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..+/, '').replace('T', '-');
        const fileName = `${label(db)}-${stamp}-${randomUUID().slice(0, 6)}.jsonl.gz`;
        const path = join(this.tasks.dir(id), fileName);
        await mkdir(dirname(path), { recursive: true, mode: 0o700 });
        const hash = createHash('sha256'); const tap = new PassThrough(); tap.on('data', (b: Buffer) => hash.update(b));
        try { await pipeline(Readable.from(this.lines(r, db, ctx, (p) => ctx.progress(((i + p / 100) / dbs.length) * 100))), createGzip(), tap, createWriteStream(path, { mode: 0o600 })); }
        catch (err) { await rm(path, { force: true }); throw err; }
        const size = (await stat(path)).size;
        await this.prisma.dbBackup.create({ data: { instanceId: id, databaseName: label(db), fileName, sizeBytes: BigInt(size), sha256: hash.digest('hex'), source } });
        ctx.log(`${label(db)}: ${(size / 1048576).toFixed(2)} MiB`);
      } finally { r.disconnect(); }
    }
  }

  async populated(target: Target): Promise<number[]> {
    const r = await e.open(target, 0);
    try { return (await e.info(r)).databases.filter((d) => d.keys > 0).map((d) => d.db); } finally { r.disconnect(); }
  }

  async loadFile(target: Target, path: string, db: number, overwrite: boolean, ctx: TaskCtx) {
    const dst = await e.open(target, db, { commandTimeout: 60_000 }); // connect first: a stream that is flowing with nobody reading loses its bytes
    const size = (await stat(path)).size;
    const magic = await new Promise<Buffer>((res, rej) => { const s = createReadStream(path, { start: 0, end: 1 }); const ch: Buffer[] = []; s.on('data', (b) => ch.push(b as Buffer)); s.on('end', () => res(Buffer.concat(ch))); s.on('error', rej); });
    const body = this.tasks.fileStream(path, magic[0] === 0x1f && magic[1] === 0x8b, size, ctx);
    let header = false, batch: e.Dumped[] = [], written = 0, skipped = 0, lineNo = 0;
    const flush = async () => { if (!batch.length) return; const r = await e.restoreBatch(dst, batch, overwrite); written += r.written; skipped += r.skipped; batch = []; };
    const rl = createInterface({ input: body, crlfDelay: Infinity });
    try {
      for await (const line of rl) {
        if (ctx.cancelled()) throw new Error('Cancelled');
        lineNo++;
        if (!line.trim()) continue;
        let o: { enderite?: string; k?: string; t?: number; d?: string };
        try { o = JSON.parse(line); } catch { throw new Error(`Line ${lineNo} is not valid JSON: this is not an Enderite Redis export`); }
        if (!header) { if (o.enderite !== 'redis-dump') throw new Error('This file is not an Enderite Redis export (the first line is missing). Use "Copy from another server" to move data from a live Redis, or export from Enderite first.'); header = true; continue; }
        if (typeof o.k !== 'string' || typeof o.d !== 'string' || typeof o.t !== 'number') throw new Error(`Line ${lineNo} is not a key entry`);
        batch.push({ key: Buffer.from(o.k, 'base64'), ttl: o.t, dump: Buffer.from(o.d, 'base64') });
        if (batch.length >= 200) await flush();
      }
      await flush();
    } catch (err) { throw err instanceof Error && /BUSYKEY|DUMP payload|Bad data format/.test(err.message) ? new Error(`Redis refused a key: ${err.message}. The dump may come from a newer Redis version than this one.`) : err; }
    finally { dst.disconnect(); body.destroy(); }
    if (!header) throw new Error('The file is empty');
    ctx.log(`Wrote ${written} keys into db${db}${skipped ? `, left ${skipped} that already existed (not replaced)` : ''}`);
  }

  async importUpload(id: string, db: number | undefined, overwrite: boolean | undefined, req: Request, fileName: string, adminId: string, ip: string | null): Promise<DbTaskDto> {
    const { target } = await this.live(id);
    const len = Number(req.headers['content-length']);
    if (!Number.isFinite(len) || len <= 0) throw new BadRequestException('The upload has no size (the Content-Length header is missing)');
    if (len > MAX_UPLOAD) throw new BadRequestException('The file is larger than 8 GiB');
    const tmp = await this.tasks.saveUpload(req, len);
    const t = await this.tasks.startTask(id, 'IMPORT_FILE', `Import ${fileName} into db${db ?? 0}`, adminId, async (ctx) => {
      try { await this.loadFile(target, tmp, db ?? 0, !!overwrite, ctx); } finally { await rm(tmp, { force: true }); }
    }).catch(async (err) => { await rm(tmp, { force: true }); throw err; });
    await this.audit.record({ adminId, action: 'redis.import.file.start', targetType: 'database', targetId: id, ip, metadata: { file: fileName, bytes: len, db: db ?? 0, overwrite: !!overwrite } });
    return t;
  }

  /** Confirms the backup belongs to this Redis instance before anything is read. */
  async backupOf(id: string, backupId: string) {
    const b = await this.prisma.dbBackup.findFirst({ where: { id: backupId, instanceId: id } });
    if (!b) throw new NotFoundException('Backup not found');
    return b;
  }
  dbOfLabel(name: string) { return dbOf(name); }
  conflict(msg: string): never { throw new ConflictException(msg); }
}
