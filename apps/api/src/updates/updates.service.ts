import { BadGatewayException, BadRequestException, ConflictException, HttpException, Inject, Injectable, Logger, NotFoundException, OnModuleDestroy, OnModuleInit, ServiceUnavailableException } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { AlertsService } from '../alerts/alerts.service';
import { ENV, Env } from '../config/env';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { NodesService } from '../nodes/nodes.service';
import { compareSemver, loadKeys, ReleaseError, verifyManifest, type Manifest } from './release';

/** Read from package.json (two levels above src/updates and dist/updates) so the version has one source of truth. */
export const CURRENT_VERSION: string = (JSON.parse(readFileSync(join(__dirname, '..', '..', 'package.json'), 'utf8')) as { version: string }).version;
interface Checked { manifest: Manifest; raw: Buffer; sig: string }
interface UpdateResult { id: string; status: 'SUCCEEDED' | 'FAILED' | 'ROLLED_BACK'; log?: string; backupRef?: string }

@Injectable()
export class UpdatesService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('Updates');
  private timer: NodeJS.Timeout | null = null;
  constructor(@Inject(ENV) private readonly env: Env, private readonly prisma: PrismaService, private readonly audit: AuditService, private readonly nodes: NodesService, private readonly alerts: AlertsService) {}

  onModuleInit() {
    if (process.env.ENDERITE_DISABLE_POLLER === 'true') return;
    this.timer = setInterval(() => { void this.reconcile().catch((e) => this.log.warn(`reconcile: ${(e as Error).message}`)); }, 5000);
    void this.reconcile().catch(() => undefined);
    const autoCheck = () => { void this.notifyIfAvailable().catch((e) => this.log.debug(`update check: ${(e as Error).message}`)); };
    const t2 = setInterval(autoCheck, 6 * 3600_000); t2.unref();
    setTimeout(autoCheck, 60_000).unref();
  }

  private notifiedVersion = '';
  /** Periodic check (only when an update source and release key exist): tells subscribed channels about a new version once. */
  async notifyIfAvailable() {
    if (!this.env.updates.baseUrl) return;
    const c = await this.check();
    if (c.available && c.latest !== this.notifiedVersion) {
      this.notifiedVersion = c.latest;
      this.alerts.emit('update.available', { key: `update:${c.latest}`, cooldownMs: 7 * 86400_000, title: `Enderite ${c.latest} is available`, text: `You run ${c.current}. Open Settings → Updates to review and apply it.` });
    }
  }
  onModuleDestroy() { if (this.timer) clearInterval(this.timer); }

  private get dir() { mkdirSync(this.env.updates.dir, { recursive: true, mode: 0o750 }); return this.env.updates.dir; }

  keysInstalled() { try { return loadKeys(this.env.updates.keysDir).length; } catch { return 0; } }

  async status() {
    const history = await this.prisma.updateRecord.findMany({ orderBy: { startedAt: 'desc' }, take: 20 });
    return {
      current: CURRENT_VERSION, configured: !!this.env.updates.baseUrl, keysInstalled: this.keysInstalled(),
      running: history.some((h) => h.status === 'RUNNING'), history,
    };
  }

  private async get(path: string, max: number): Promise<Buffer> {
    const base = this.env.updates.baseUrl;
    if (!base) throw new ServiceUnavailableException('No update source is configured (ENDERITE_UPDATE_URL)');
    let res: Response;
    try { res = await fetch(`${base}/${path}`, { headers: this.env.updates.token ? { authorization: `Bearer ${this.env.updates.token}` } : {}, signal: AbortSignal.timeout(30_000), redirect: 'follow' }); }
    catch (e) { throw new BadGatewayException(`Could not reach the update server: ${(e as Error).message}`); }
    if (!res.ok) throw new BadGatewayException(`The update server answered ${res.status} for ${path}`);
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > max) throw new BadGatewayException(`${path} is larger than expected, so it was refused`);
    return buf;
  }

  /** Fetches the manifest and verifies its signature. Nothing unsigned is ever returned. */
  async fetchManifest(): Promise<Checked> {
    const keys = (() => { try { return loadKeys(this.env.updates.keysDir); } catch (e) { throw new ServiceUnavailableException((e as Error).message); } })();
    if (keys.length === 0) throw new ServiceUnavailableException(`No release key is installed in ${this.env.updates.keysDir}. Updates are refused until the release public key is placed there.`);
    const raw = await this.get('manifest.json', 64 * 1024);
    const sig = (await this.get('manifest.json.sig', 1024)).toString('utf8').trim();
    try { return { manifest: verifyManifest(raw, sig, keys), raw, sig }; } catch (e) { if (e instanceof ReleaseError) throw new BadGatewayException(`Refusing this release: ${e.message}`); throw e; }
  }

  async check() {
    const { manifest } = await this.fetchManifest();
    return { current: CURRENT_VERSION, latest: manifest.version, available: compareSemver(manifest.version, CURRENT_VERSION) > 0, channel: manifest.channel ?? null, createdAt: manifest.createdAt ?? null, daemonArchitectures: Object.keys(manifest.daemon) };
  }

  /** Streams a release file to disk, checking size and sha256 against the signed manifest. */
  private async download(name: string, expect: { sha256: string; size: number }, dest: string) {
    const base = this.env.updates.baseUrl as string;
    const res = await fetch(`${base}/${name}`, { headers: this.env.updates.token ? { authorization: `Bearer ${this.env.updates.token}` } : {}, signal: AbortSignal.timeout(30 * 60_000), redirect: 'follow' }).catch((e: Error) => { throw new BadGatewayException(`Could not download ${name}: ${e.message}`); });
    if (!res.ok || !res.body) throw new BadGatewayException(`The update server answered ${res.status} for ${name}`);
    const tmp = `${dest}.part`;
    const h = createHash('sha256'); let n = 0;
    try {
      await pipeline(Readable.fromWeb(res.body as never), async function* (src) { for await (const c of src as AsyncIterable<Buffer>) { n += c.length; if (n > expect.size) throw new BadGatewayException(`${name} is larger than the signed manifest says`); h.update(c); yield c; } }, createWriteStream(tmp, { mode: 0o640 }));
      if (n !== expect.size) throw new BadGatewayException(`${name} is ${n} bytes, the signed manifest says ${expect.size}`);
      if (h.digest('hex') !== expect.sha256) throw new BadGatewayException(`${name} does not match the sha256 in the signed manifest`);
      renameSync(tmp, dest);
    } catch (e) { rmSync(tmp, { force: true }); throw e; }
  }

  /**
   * Stages a verified release for the root-owned updater (apply-update.sh, triggered by a systemd path unit).
   * The API cannot change anything under /opt itself, and the updater re-verifies the signature with its own keys.
   */
  async apply(version: string, adminId: string, ip: string | null) {
    try { return await this.stage(version, adminId, ip); } catch (e) {
      if (e instanceof HttpException) throw e;
      const err = e as NodeJS.ErrnoException;
      this.log.error(`update ${version}: ${err.stack ?? err.message}`);
      const hint = err.code === 'EROFS' || err.code === 'EACCES' || err.code === 'EPERM'
        ? ` The API may not write to ${this.env.updates.dir}. On the machine, update once with sudo ./scripts/update.sh --ref v${version}; that also fixes in-panel updates for the future.`
        : '';
      throw new ServiceUnavailableException(`The update could not be prepared: ${err.message}.${hint}`);
    }
  }

  private async stage(version: string, adminId: string, ip: string | null) {
    const { manifest, raw, sig } = await this.fetchManifest();
    if (manifest.version !== version) throw new ConflictException(`The latest signed release is ${manifest.version}, not ${version}. Run a new check.`);
    if (compareSemver(manifest.version, CURRENT_VERSION) <= 0) throw new ConflictException(`${manifest.version} is not newer than the installed ${CURRENT_VERSION} (downgrades are refused)`);
    if (await this.prisma.updateRecord.findFirst({ where: { status: 'RUNNING', component: 'panel' } })) throw new ConflictException('An update is already running');
    if (existsSync(join(this.dir, 'request.json'))) throw new ConflictException('An update request is already waiting for the updater');
    const work = join(this.dir, manifest.version);
    rmSync(work, { recursive: true, force: true }); mkdirSync(work, { recursive: true, mode: 0o750 });
    await this.download(manifest.source.name, manifest.source, join(work, 'source.tar.gz'));
    writeFileSync(join(work, 'manifest.json'), raw); writeFileSync(join(work, 'manifest.json.sig'), sig);
    const rec = await this.prisma.updateRecord.create({ data: { component: 'panel', fromVersion: CURRENT_VERSION, toVersion: manifest.version, status: 'RUNNING', log: 'Verified and handed to the updater.\n' } });
    writeFileSync(join(this.dir, 'request.tmp'), JSON.stringify({ id: rec.id, version: manifest.version, requestedAt: new Date().toISOString() }));
    renameSync(join(this.dir, 'request.tmp'), join(this.dir, 'request.json'));
    await this.audit.record({ adminId, action: 'update.apply', targetType: 'update', targetId: rec.id, ip, metadata: { from: CURRENT_VERSION, to: manifest.version } });
    return rec;
  }

  /** The updater reports through result.json; the database follows it. Survives API restarts because the file is the truth. */
  async reconcile() {
    const resultPath = join(this.env.updates.dir, 'result.json');
    if (existsSync(resultPath)) {
      let r: UpdateResult | null = null;
      try { r = JSON.parse(readFileSync(resultPath, 'utf8')) as UpdateResult; } catch { /* half-written: next tick */ }
      if (r && typeof r.id === 'string' && ['SUCCEEDED', 'FAILED', 'ROLLED_BACK'].includes(r.status)) {
        if (r.status !== 'SUCCEEDED') this.alerts.emit('update.failed', { key: `updfail:${r.id}`, title: r.status === 'ROLLED_BACK' ? 'An Enderite update failed and was rolled back' : 'An Enderite update failed', text: `${String(r.log ?? '').slice(-600)}` });
        await this.prisma.updateRecord.updateMany({ where: { id: r.id, status: 'RUNNING' }, data: { status: r.status, log: String(r.log ?? '').slice(-20_000), backupRef: r.backupRef ?? null, finishedAt: new Date() } });
        try { unlinkSync(resultPath); } catch { /* already gone */ }
      }
    }
    const stale = new Date(Date.now() - 3 * 3600_000);
    const inflight = existsSync(join(this.env.updates.dir, 'request.json')) || existsSync(join(this.env.updates.dir, 'inflight.json'));
    if (!inflight) await this.prisma.updateRecord.updateMany({ where: { status: 'RUNNING', component: 'panel', startedAt: { lt: stale } }, data: { status: 'FAILED', finishedAt: new Date(), log: 'The updater never reported a result.' } });
  }

  /** Pushes the signed daemon binary to one node; the node verifies the manifest and binary itself. */
  async pushDaemon(nodeId: string, version: string | undefined, adminId: string, ip: string | null) {
    const node = await this.prisma.node.findUnique({ where: { id: nodeId } });
    if (!node) throw new NotFoundException('Node not found');
    const client = this.nodes.client(node);
    let health: { version?: string; selfUpdate?: boolean };
    try { health = await client.request('GET', '/v1/health'); } catch (e) { throw new BadGatewayException(`The node is not reachable: ${(e as Error).message}`); }
    if (!health.selfUpdate) throw new ConflictException('Self-update is disabled on this node. The local node is updated together with the panel; for a remote node set "selfUpdate": true in its daemon.json.');
    const { manifest, raw, sig } = await this.fetchManifest();
    if (version && version !== manifest.version) throw new ConflictException(`The latest signed release is ${manifest.version}, not ${version}`);
    const sys = await client.request<{ arch: string }>('GET', '/v1/system');
    const entry = manifest.daemon[sys.arch];
    if (!entry) throw new BadRequestException(`The release has no daemon binary for ${sys.arch}`);
    const from = health.version ?? 'unknown';
    if (compareSemver(manifest.version, from) <= 0) throw new ConflictException(`The node already runs ${from}; ${manifest.version} is not newer`);
    const file = join(this.dir, `daemon-${manifest.version}-${sys.arch}`);
    if (!existsSync(file) || statSync(file).size !== entry.size) await this.download(entry.name, entry, file);
    const rec = await this.prisma.updateRecord.create({ data: { component: `daemon:${node.name}`, fromVersion: from, toVersion: manifest.version, status: 'RUNNING', log: 'Binary downloaded and verified; sending it to the node.\n' } });
    const finish = async (status: 'SUCCEEDED' | 'FAILED' | 'ROLLED_BACK', log: string) => { await this.prisma.updateRecord.update({ where: { id: rec.id }, data: { status, log: rec.log + log, finishedAt: new Date() } }); await this.audit.record({ adminId, action: 'update.daemon', targetType: 'node', targetId: nodeId, ip, success: status === 'SUCCEEDED', metadata: { from, to: manifest.version, status } }); return { ...rec, status, log: rec.log + log }; };
    try {
      await client.request('PUT', '/v1/update/daemon', undefined, { timeoutMs: 120_000, stream: { path: file, size: entry.size, sha256: entry.sha256 }, headers: { 'x-enderite-manifest': raw.toString('base64'), 'x-enderite-manifest-sig': sig } });
    } catch (e) { return finish('FAILED', `The node refused the update: ${(e as Error).message}\n`); }
    const deadline = Date.now() + 90_000; let seen = from;
    while (Date.now() < deadline) {
      await new Promise((r) => setTimeout(r, 2000));
      try { const h = await client.request<{ version?: string }>('GET', '/v1/health'); seen = h.version ?? seen; if (seen === manifest.version) return finish('SUCCEEDED', `The node now runs ${seen}. It confirms the new binary after 30 s of healthy operation; otherwise it rolls back by itself.\n`); } catch { /* restarting */ }
    }
    return finish('FAILED', `The node did not report ${manifest.version} within 90 s (last seen ${seen}); it rolls back by itself if the new binary does not stay up.\n`);
  }
}
