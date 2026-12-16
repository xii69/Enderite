import { PrismaService } from '../prisma/prisma.service';
import { searchNames, shouldKeepVersion, VERSIONS_PER_FILE, VERSIONS_PER_SERVER, VERSION_KEEP_DAYS } from './file-versions';
import { BadGatewayException, BadRequestException, ConflictException, Injectable, NotFoundException, PayloadTooLargeException } from '@nestjs/common';
import type { Request, Response } from 'express';
import { createHash, randomUUID } from 'node:crypto';
import { createWriteStream, promises as fsp } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DaemonError, PROTOCOL_FILE_ARCHIVES, PROTOCOL_IMPORT } from '../nodes/daemon.client';
import { NodesService } from '../nodes/nodes.service';
import { AuditService } from '../audit/audit.service';
import { ServersService } from './servers.service';

export const MAX_FILE_UPLOAD = 1024 * 1024 * 1024;

export interface FileEntryDto { name: string; type: 'file' | 'dir' | 'symlink' | 'other'; size: number; modified: string; mode: string }
export interface FileContentDto { path: string; size: number; modified: string; binary: boolean; content: string }

/** Translates a daemon failure into the HTTP error an administrator should see. */
export function mapDaemonError(e: unknown): Error {
  if (!(e instanceof DaemonError)) return new BadGatewayException((e as Error).message);
  const msg = e.message.replace(/^Daemon returned \d+: /, '');
  switch (e.statusCode) {
    case 400: return new BadRequestException(msg);
    case 404: return new NotFoundException(msg);
    case 409: return new ConflictException(msg);
    case 413: return new PayloadTooLargeException(msg);
    default: return new BadGatewayException(e.message);
  }
}

const q = (p: string | undefined) => encodeURIComponent(p ?? '');

/** File access for a server's data directory. The daemon enforces confinement; this layer authenticates, audits and proxies. */
@Injectable()
export class FilesService {
  constructor(private readonly servers: ServersService, private readonly nodes: NodesService, private readonly audit: AuditService, private readonly prisma: PrismaService) {}

  private async client(id: string) {
    const s = await this.servers.getFull(id);
    await this.nodes.assertProtocol(s.node);
    return { s, c: this.nodes.client(s.node) };
  }

  async list(id: string, path?: string): Promise<{ path: string; entries: FileEntryDto[] }> {
    const { c } = await this.client(id);
    const r = await c.request<{ entries: FileEntryDto[] }>('GET', `/v1/servers/${id}/files?path=${q(path)}`, undefined, { timeoutMs: 20_000 }).catch((e) => { throw mapDaemonError(e); });
    return { path: path ?? '', entries: r.entries };
  }

  async read(id: string, path: string | undefined): Promise<FileContentDto> {
    if (!path) throw new BadRequestException('Choose a file or folder (the path parameter is missing)');
    const { c } = await this.client(id);
    return c.request<FileContentDto>('GET', `/v1/servers/${id}/files/content?path=${q(path)}`, undefined, { timeoutMs: 20_000 }).catch((e) => { throw mapDaemonError(e); });
  }

  async write(id: string, path: string | undefined, content: string, adminId: string, ip: string | null) {
    if (!path) throw new BadRequestException('Choose a file or folder (the path parameter is missing)');
    const { c } = await this.client(id);
    await this.keepVersion(id, path, content, adminId); // before the text is replaced
    const r = await c.request<{ size: number }>('PUT', `/v1/servers/${id}/files/content?path=${q(path)}`, { content }, { timeoutMs: 30_000 }).catch((e) => { throw mapDaemonError(e); });
    await this.audit.record({ adminId, action: 'file.write', targetType: 'server', targetId: id, ip, metadata: { path, size: r.size } });
    return r;
  }

  /** Remembers the text that is about to be replaced (best effort: failing to keep a version never blocks the save). */
  private async keepVersion(id: string, path: string, next: string, adminId: string) {
    try {
      const old = await this.read(id, path).catch(() => null);
      const last = await this.prisma.fileVersion.findFirst({ where: { serverId: id, path }, orderBy: { createdAt: 'desc' }, select: { content: true } });
      if (!shouldKeepVersion(old, next, last?.content ?? null)) return;
      const admin = await this.prisma.admin.findUnique({ where: { id: adminId }, select: { username: true } });
      await this.prisma.fileVersion.create({ data: { serverId: id, path, content: old!.content, size: Buffer.byteLength(old!.content), adminName: admin?.username ?? null } });
      const extra = await this.prisma.fileVersion.findMany({ where: { serverId: id, path }, orderBy: { createdAt: 'desc' }, skip: VERSIONS_PER_FILE, select: { id: true } });
      const old30 = new Date(Date.now() - VERSION_KEEP_DAYS * 86_400_000);
      await this.prisma.fileVersion.deleteMany({ where: { OR: [{ id: { in: extra.map((x) => x.id) } }, { serverId: id, createdAt: { lt: old30 } }] } });
      const over = await this.prisma.fileVersion.findMany({ where: { serverId: id }, orderBy: { createdAt: 'desc' }, skip: VERSIONS_PER_SERVER, select: { id: true } });
      if (over.length) await this.prisma.fileVersion.deleteMany({ where: { id: { in: over.map((x) => x.id) } } });
    } catch { /* see above */ }
  }

  async versions(id: string, path: string | undefined) {
    if (!path) throw new BadRequestException('Choose a file or folder (the path parameter is missing)');
    await this.client(id);
    const rows = await this.prisma.fileVersion.findMany({ where: { serverId: id, path }, orderBy: { createdAt: 'desc' }, take: VERSIONS_PER_FILE, select: { id: true, size: true, adminName: true, createdAt: true } });
    return rows.map((r) => ({ id: r.id, size: r.size, by: r.adminName, at: r.createdAt.toISOString() }));
  }
  async version(id: string, versionId: string) {
    const v = await this.prisma.fileVersion.findFirst({ where: { id: versionId, serverId: id } });
    if (!v) throw new NotFoundException('That version no longer exists');
    return { id: v.id, path: v.path, content: v.content, size: v.size, by: v.adminName, at: v.createdAt.toISOString() };
  }

  /** File and folder names under a folder, by name (not content). Bounded: see searchNames. */
  async search(id: string, path: string | undefined, query: string | undefined) {
    const text = (query ?? '').trim();
    if (text.length < 2) throw new BadRequestException('Type at least 2 characters');
    if (text.length > 100) throw new BadRequestException('The search text is too long');
    await this.client(id);
    const skip = (p: string) => /(^|\/)(region|entities|poi|DIM-?\d+|playerdata|stats|advancements|libraries|versions|cache)$/.test(p);
    return searchNames((d) => this.list(id, d).then((r) => r.entries), (path ?? '').replace(/^\/+|\/+$/g, ''), text, skip);
  }

  async mkdir(id: string, path: string, adminId: string, ip: string | null) {
    const { c } = await this.client(id);
    await c.request('POST', `/v1/servers/${id}/files/mkdir`, { path }).catch((e) => { throw mapDaemonError(e); });
    await this.audit.record({ adminId, action: 'file.mkdir', targetType: 'server', targetId: id, ip, metadata: { path } });
    return { ok: true };
  }

  async rename(id: string, from: string, to: string, adminId: string, ip: string | null) {
    const { c } = await this.client(id);
    await c.request('POST', `/v1/servers/${id}/files/rename`, { from, to }).catch((e) => { throw mapDaemonError(e); });
    await this.audit.record({ adminId, action: 'file.rename', targetType: 'server', targetId: id, ip, metadata: { from, to } });
    return { ok: true };
  }

  async remove(id: string, path: string | undefined, adminId: string, ip: string | null) {
    if (!path) throw new BadRequestException('Choose a file or folder (the path parameter is missing)');
    const { c } = await this.client(id);
    await c.request('DELETE', `/v1/servers/${id}/files?path=${q(path)}`, undefined, { timeoutMs: 120_000 }).catch((e) => { throw mapDaemonError(e); });
    await this.audit.record({ adminId, action: 'file.delete', targetType: 'server', targetId: id, ip, metadata: { path } });
    return { ok: true };
  }

  /** Streams the request body to a temp file (hashing it), then forwards it with the declared hash the daemon verifies. */
  async upload(id: string, path: string | undefined, req: Request, adminId: string, ip: string | null) {
    if (!path) throw new BadRequestException('Choose a file path that includes the file name');
    const { c } = await this.client(id);
    const declared = Number(req.headers['content-length']);
    if (!Number.isFinite(declared) || declared < 0) throw new BadRequestException('The upload has no size (the Content-Length header is missing)');
    if (declared > MAX_FILE_UPLOAD) throw new PayloadTooLargeException(`File too large (max ${MAX_FILE_UPLOAD >> 20} MiB)`);
    const tmp = join(tmpdir(), `enderite-file-${randomUUID()}`);
    const hash = createHash('sha256');
    let size = 0;
    try {
      await new Promise<void>((resolve, reject) => {
        const out = createWriteStream(tmp, { mode: 0o600 });
        req.on('data', (b: Buffer) => { size += b.length; hash.update(b); if (size > MAX_FILE_UPLOAD) { req.destroy(); out.destroy(); reject(new PayloadTooLargeException('File too large')); } });
        req.on('error', reject); out.on('error', reject); out.on('finish', resolve);
        req.pipe(out);
      });
      const sha256 = hash.digest('hex');
      const r = await c.request<{ size: number }>('PUT', `/v1/servers/${id}/files/upload?path=${q(path)}`, undefined, { timeoutMs: 30 * 60_000, stream: { path: tmp, size, sha256 } }).catch((e) => { throw mapDaemonError(e); });
      await this.audit.record({ adminId, action: 'file.upload', targetType: 'server', targetId: id, ip, metadata: { path, size: r.size, sha256 } });
      return { size: r.size, sha256 };
    } finally {
      await fsp.rm(tmp, { force: true });
    }
  }

  async download(id: string, path: string | undefined, res: Response, adminId: string, ip: string | null) {
    if (!path) throw new BadRequestException('Choose a file or folder (the path parameter is missing)');
    const { c } = await this.client(id);
    const name = (path.split('/').filter(Boolean).pop() ?? 'file').replace(/[^\w.\- ]/g, '_');
    await c.stream('GET', `/v1/servers/${id}/files/download?path=${q(path)}`, async (up) => {
      res.status(200).set({ 'Content-Type': 'application/octet-stream', 'Content-Length': up.headers['content-length'] ?? '', 'Content-Disposition': `attachment; filename="${name}"`, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store' });
      await new Promise<void>((resolve) => { up.pipe(res); up.on('end', resolve); up.on('error', resolve); res.on('close', resolve); });
    }).catch((e) => { throw mapDaemonError(e); });
    await this.audit.record({ adminId, action: 'file.download', targetType: 'server', targetId: id, ip, metadata: { path } });
  }

  // ───────── several items at once ─────────
  async removeMany(id: string, paths: string[], adminId: string, ip: string | null) {
    const { c } = await this.client(id);
    const failed: Array<{ path: string; error: string }> = [];
    let deleted = 0;
    for (const path of paths) {
      try { await c.request('DELETE', `/v1/servers/${id}/files?path=${q(path)}`, undefined, { timeoutMs: 120_000 }); deleted++; }
      catch (e) { failed.push({ path, error: mapDaemonError(e).message }); }
    }
    await this.audit.record({ adminId, action: 'file.delete', targetType: 'server', targetId: id, ip, success: failed.length === 0, metadata: { paths: paths.slice(0, 50), count: paths.length, failed: failed.length } });
    return { deleted, failed };
  }

  /** Moves each item into dest under its own name; items that cannot move are reported, the rest still move. */
  async move(id: string, paths: string[], dest: string, adminId: string, ip: string | null) {
    const { c } = await this.client(id);
    const to = dest.replace(/^\/+|\/+$/g, '');
    const failed: Array<{ path: string; error: string }> = [];
    const moved: string[] = [];
    for (const from of paths) {
      const base = from.split('/').filter(Boolean).pop() ?? '';
      try { await c.request('POST', `/v1/servers/${id}/files/rename`, { from, to: to ? `${to}/${base}` : base }); moved.push(from); }
      catch (e) { failed.push({ path: from, error: mapDaemonError(e).message }); }
    }
    await this.audit.record({ adminId, action: 'file.move', targetType: 'server', targetId: id, ip, success: failed.length === 0, metadata: { paths: paths.slice(0, 50), count: paths.length, dest: to, failed: failed.length } });
    return { moved: moved.length, failed };
  }

  private async job(id: string, kind: 'zip' | 'extract' | 'copy' | 'import', body: unknown, audit: { action: string; adminId: string; ip: string | null; metadata: Record<string, string | number | boolean | string[]> }) {
    const { s, c } = await this.client(id);
    await this.nodes.assertProtocol(s.node, PROTOCOL_FILE_ARCHIVES, 'zip, extract and copy');
    const r = await c.request<{ jobId: string }>('POST', `/v1/servers/${id}/files/${kind}`, body).catch((e) => { throw mapDaemonError(e); });
    await this.audit.record({ adminId: audit.adminId, action: audit.action, targetType: 'server', targetId: id, ip: audit.ip, metadata: audit.metadata });
    return { jobId: r.jobId };
  }
  zip(id: string, paths: string[], dest: string, adminId: string, ip: string | null) { return this.job(id, 'zip', { paths, dest }, { action: 'file.zip', adminId, ip, metadata: { paths: paths.slice(0, 50), count: paths.length, dest } }); }
  async extract(id: string, path: string, dest: string, overwrite: boolean, adminId: string, ip: string | null, strip = false) {
    if (strip) await this.nodes.assertProtocol((await this.servers.getFull(id)).node, PROTOCOL_IMPORT, 'unpacking without the top folder');
    return this.job(id, 'extract', strip ? { path, dest, overwrite, strip } : { path, dest, overwrite }, { action: 'file.extract', adminId, ip, metadata: { path, dest, overwrite, strip } });
  }
  copy(id: string, paths: string[], dest: string, adminId: string, ip: string | null) { return this.job(id, 'copy', { paths, dest }, { action: 'file.copy', adminId, ip, metadata: { paths: paths.slice(0, 50), count: paths.length, dest } }); }

  // ── import of existing server files (protocol 15) ──
  private async importClient(id: string) {
    const s = await this.servers.getFull(id);
    await this.nodes.assertProtocol(s.node, PROTOCOL_IMPORT, 'importing files');
    return { s, c: this.nodes.client(s.node) };
  }
  /** The folders in the node's import inbox. */
  async importList(id: string) {
    const { c } = await this.importClient(id);
    return c.request<{ dir: string; folders: Array<{ name: string }> }>('GET', '/v1/import', undefined, { timeoutMs: 20_000 }).catch((e) => { throw mapDaemonError(e); });
  }
  async importInspect(id: string, name: string) {
    const { c } = await this.importClient(id);
    return c.request<Record<string, unknown>>('POST', '/v1/import/inspect', { name }, { timeoutMs: 120_000 }).catch((e) => { throw mapDaemonError(e); });
  }
  /** Copies an inbox folder into the server's files. The server must be stopped and installed. */
  async importStart(id: string, name: string, adminId: string, ip: string | null) {
    const { s } = await this.importClient(id);
    if (!['OFFLINE', 'CRASHED', 'ERROR'].includes(s.state)) throw new ConflictException(s.state === 'INSTALLING' ? 'Wait for the installation to finish before importing files' : 'Stop the server before importing files');
    return this.job(id, 'import', { name }, { action: 'server.import', adminId, ip, metadata: { name } });
  }
  async importDelete(id: string, name: string, adminId: string, ip: string | null) {
    const { c } = await this.importClient(id);
    await c.request('DELETE', `/v1/import/${encodeURIComponent(name)}`, undefined, { timeoutMs: 120_000 }).catch((e) => { throw mapDaemonError(e); });
    await this.audit.record({ adminId, action: 'server.import.delete', targetType: 'server', targetId: id, ip, metadata: { name } });
    return { ok: true };
  }

  /** Progress of a zip/extract/copy started above. The job must belong to this server. */
  async jobStatus(id: string, jobId: string) {
    const { c } = await this.client(id);
    const j = await c.request<{ serverId: string; kind: string; status: string; progress: number; error?: string; detail?: string }>('GET', `/v1/jobs/${encodeURIComponent(jobId)}`).catch((e) => { throw mapDaemonError(e); });
    if (j.serverId !== id || !j.kind.startsWith('files:')) throw new NotFoundException('Job not found');
    let result: unknown = null;
    try { result = j.detail ? JSON.parse(j.detail) : null; } catch { /* no result */ }
    return { kind: j.kind.slice(6), status: j.status, progress: j.progress, error: j.error ?? null, result };
  }

  /** Streams a zip of the selection (nothing is written on the node). */
  async downloadZip(id: string, paths: string[], name: string, res: Response, adminId: string, ip: string | null) {
    if (paths.length === 0) throw new BadRequestException('Choose at least one file or folder (the path parameter, repeated for each item)');
    if (paths.length > 200) throw new BadRequestException('Select at most 200 items to download at once; zip them on the server instead');
    const { s, c } = await this.client(id);
    await this.nodes.assertProtocol(s.node, PROTOCOL_FILE_ARCHIVES, 'zip, extract and copy');
    const safe = (name || 'download').replace(/\.zip$/i, '').replace(/[^\w.\- ]/g, '_').slice(0, 80) || 'download';
    const qs = paths.map((p) => `path=${q(p)}`).join('&');
    await c.stream('GET', `/v1/servers/${id}/files/zip?${qs}`, async (up) => {
      res.status(200).set({ 'Content-Type': 'application/zip', 'Content-Disposition': `attachment; filename="${safe}.zip"`, 'X-Content-Type-Options': 'nosniff', 'Cache-Control': 'no-store' });
      await new Promise<void>((resolve) => { up.pipe(res); up.on('end', resolve); up.on('error', resolve); res.on('close', resolve); });
    }).catch((e) => { throw mapDaemonError(e); });
    await this.audit.record({ adminId, action: 'file.download', targetType: 'server', targetId: id, ip, metadata: { paths: paths.slice(0, 50), count: paths.length, zip: true } });
  }
}
