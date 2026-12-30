import { HttpAdapterHost } from '@nestjs/core';
import type { Permission } from '@enderite/shared';
import { HttpException, Inject, Injectable, Logger, OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { STATUS_CODES, type IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import { createInterface } from 'node:readline';
import { WebSocket, WebSocketServer } from 'ws';
import { ENV, Env } from '../config/env';
import { CryptoService } from '../common/crypto.service';
import { AccessService, KeyLimits } from '../access/access.service';
import { IpPolicyService } from '../access/ip-policy.service';
import { ApiKeysService } from '../auth/api-keys.service';
import { withActingKey } from '../common/request-context';
import { PrismaService } from '../prisma/prisma.service';
import { SESSION_COOKIE } from '../common/http';
import { NodesService } from '../nodes/nodes.service';
import { PROTOCOL_CONSOLE_HISTORY } from '../nodes/daemon.client';
import { ServersService } from './servers.service';

const PATH_RE = /^\/api\/v1\/servers\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/console$/i;
const MAX_PER_SERVER = 10;
const MAX_TOTAL = 200;
const MAX_BUFFERED = 2 * 1024 * 1024;
/** While a replay is being sent, wait for the browser once this much is queued (well below MAX_BUFFERED, which closes the connection). */
const PACE_BUFFERED = 256 * 1024;
const BATCH_LINES = 500;
/** At most one batch this often while lines keep coming; a line after a quiet moment goes out at once. */
const BATCH_MS = 40;

/** How much of the log a console replays when it opens: lines of the current run and of the run before it (-1 = everything Docker still has). */
export interface ConsoleHistory { current: number; previous: number }
export function parseHistory(url: string): ConsoleHistory {
  const q = new URL(url, 'http://x').searchParams;
  const num = (k: string, d: number) => { const v = q.get(k); if (v === null || v === '') return d; const n = Number(v); return Number.isInteger(n) && n >= -1 && n <= 1_000_000 ? n : d; };
  return { current: num('current', 200), previous: num('previous', 0) };
}

interface Who { adminId: string; username: string; sessionId?: string; tokenId?: string; key?: KeyLimits; ip?: string | null }
/** How long a console may run on a permission check before it is repeated. */
const RECHECK_MS = 15_000;

export function parseCookies(header: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of (header ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) { try { out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim()); } catch { /* ignore malformed */ } }
  }
  return out;
}

/**
 * The visitor's address, worked out the way Express does it for the HTTP API: starting at the connection itself, each address
 * that is a trusted proxy is replaced by the one it reports in X-Forwarded-For.
 */
export function upgradeIp(req: Pick<IncomingMessage, 'headers' | 'socket'>, trust: (addr: string, hop: number) => boolean): string | null {
  const header = req.headers['x-forwarded-for'];
  const reported = (Array.isArray(header) ? header.join(',') : header ?? '').split(',').map((s) => s.trim()).filter(Boolean).reverse();
  let addr = req.socket.remoteAddress ?? null;
  for (let hop = 0; addr !== null && hop < reported.length && trust(addr, hop); hop++) addr = reported[hop]!;
  return addr;
}

const sleep = (ms: number, signal: AbortSignal) => new Promise<void>((r) => { const t = setTimeout(r, ms); signal.addEventListener('abort', () => { clearTimeout(t); r(); }, { once: true }); });

/**
 * Live console over WebSocket: `GET /api/v1/servers/:id/console` (upgrade).
 *
 * Authentication is the same as the REST API (session cookie with a verified second factor, or a Bearer API token).
 * Browsers always send `Origin` on WebSocket handshakes and cookie sessions must match the panel origin, which blocks
 * cross-site WebSocket hijacking (there is no CSRF header on a WebSocket).
 *
 * The IP access policy and the limits of an API key apply here too; a read-only key can watch but not send commands.
 *
 * Server → client: {type:"line",line} | {type:"error",message} | {type:"ready"}.   Client → server: {type:"command",command}.
 */
@Injectable()
export class ConsoleGateway implements OnApplicationBootstrap, OnModuleDestroy {
  private readonly log = new Logger(ConsoleGateway.name);
  private readonly wss = new WebSocketServer({ noServer: true, maxPayload: 8 * 1024 });
  private readonly perServer = new Map<string, number>();
  private heartbeat?: NodeJS.Timeout;

  constructor(
    private readonly host: HttpAdapterHost,
    private readonly prisma: PrismaService,
    private readonly crypto: CryptoService,
    private readonly access: AccessService,
    private readonly servers: ServersService,
    private readonly nodes: NodesService,
    private readonly keys: ApiKeysService,
    private readonly ipPolicy: IpPolicyService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  onApplicationBootstrap() {
    const http = this.host.httpAdapter?.getHttpServer();
    if (!http) return;
    http.on('upgrade', (req: IncomingMessage, socket: Duplex, head: Buffer) => { void this.onUpgrade(req, socket, head); });
    this.heartbeat = setInterval(() => {
      for (const ws of this.wss.clients) {
        const w = ws as WebSocket & { alive?: boolean; recheck?: () => void };
        if (w.alive === false) { ws.terminate(); continue; }
        w.alive = false; ws.ping();
        w.recheck?.();
      }
    }, RECHECK_MS);
    this.heartbeat.unref();
  }

  onModuleDestroy() {
    if (this.heartbeat) clearInterval(this.heartbeat);
    for (const ws of this.wss.clients) ws.terminate();
    this.wss.close();
  }

  private reject(socket: Duplex, code: number, text: string) {
    if (socket.writable) socket.write(`HTTP/1.1 ${code} ${text}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
    socket.destroy();
  }

  private async authenticate(req: IncomingMessage, ip: string | null): Promise<Who | { status: number; text: string }> {
    const auth = req.headers.authorization;
    if (auth?.startsWith('Bearer ')) {
      try {
        const k = await this.keys.authenticate(auth.slice(7).trim(), ip);
        return { adminId: k.adminId, username: k.username, tokenId: k.limits.id, key: k.limits, ip };
      } catch (e) {
        if (!(e instanceof HttpException)) throw e;
        const status = e.getStatus();
        return { status, text: STATUS_CODES[status] ?? 'Error' };
      }
    }
    if (req.headers.origin !== this.env.panelOrigin) return { status: 403, text: 'Forbidden' };
    const raw = parseCookies(req.headers.cookie)[SESSION_COOKIE];
    if (!raw) return { status: 401, text: 'Unauthorized' };
    const s = await this.prisma.session.findUnique({ where: { tokenHash: this.crypto.sha256(raw) }, include: { admin: true } });
    if (!s || s.revokedAt || s.expiresAt < new Date() || !s.mfaVerified) return { status: 401, text: 'Unauthorized' };
    return { adminId: s.adminId, username: s.admin.username, sessionId: s.id, ip };
  }

  /**
   * A console stays open for hours, so the credential and the permission are checked again while it runs: signing out,
   * revoking the token, disabling the administrator, taking the server away or no longer allowing the address closes it within seconds.
   */
  async stillAllowed(who: Who, serverId: string, need: Permission = 'servers.console'): Promise<boolean> {
    const now = new Date();
    if (who.ip !== undefined && !(await this.ipPolicy.allows(who.ip, `/api/v1/servers/${serverId}/console`, null))) return false;
    let key: KeyLimits | null = null;
    if (who.sessionId) {
      const s = await this.prisma.session.findUnique({ where: { id: who.sessionId }, select: { revokedAt: true, expiresAt: true, mfaVerified: true } });
      if (!s || s.revokedAt || s.expiresAt < now || !s.mfaVerified) return false;
    } else if (who.tokenId) {
      key = await this.keys.stillValid(who.tokenId, who.ip);
      if (!key) return false;
    } else return false;
    const acc = await this.access.load(who.adminId, key);
    return !!acc && this.access.hasOn(acc, serverId, [need]) && (await this.access.canServer(acc, serverId));
  }

  private ipOf(req: IncomingMessage): string | null {
    // the same trust setting Express uses for the HTTP API ('trust proxy' in bootstrap.ts)
    const app = this.host.httpAdapter.getInstance() as { get?: (name: string) => unknown };
    const trust = app.get?.('trust proxy fn');
    return upgradeIp(req, typeof trust === 'function' ? (trust as (addr: string, hop: number) => boolean) : () => false);
  }

  private async onUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer) {
    const m = PATH_RE.exec((req.url ?? '').split('?')[0]!);
    if (!m) return; // not ours; leave it for other upgrade handlers
    socket.on('error', () => socket.destroy());
    try {
      const ip = this.ipOf(req);
      if (!(await this.ipPolicy.allows(ip, (req.url ?? '').split('?')[0]!, req.headers['user-agent'] ?? null))) return this.reject(socket, 403, 'Forbidden');
      const who = await this.authenticate(req, ip);
      if ('status' in who) return this.reject(socket, who.status, who.text);
      const id = m[1]!.toLowerCase();
      const server = await this.prisma.server.findUnique({ where: { id }, select: { id: true } });
      if (!server) return this.reject(socket, 404, 'Not Found');
      const acc = await this.access.load(who.adminId, who.key ?? null);
      if (!acc || !this.access.hasOn(acc, id, ['servers.console']) || !(await this.access.canServer(acc, id))) return this.reject(socket, 403, 'Forbidden');
      if (this.wss.clients.size >= MAX_TOTAL || (this.perServer.get(id) ?? 0) >= MAX_PER_SERVER) return this.reject(socket, 429, 'Too Many Requests');
      this.wss.handleUpgrade(req, socket, head, (ws) => this.attach(ws, id, who, ip, parseHistory(req.url ?? '')));
    } catch (e) {
      this.log.error(`console upgrade failed: ${(e as Error).message}`);
      this.reject(socket, 500, 'Internal Server Error');
    }
  }

  private attach(ws: WebSocket, serverId: string, who: Who, ip: string | null, hist: ConsoleHistory) {
    this.perServer.set(serverId, (this.perServer.get(serverId) ?? 0) + 1);
    const ac = new AbortController();
    const w = ws as WebSocket & { alive?: boolean };
    w.alive = true;
    ws.on('pong', () => { w.alive = true; });
    ws.on('close', () => {
      ac.abort();
      const n = (this.perServer.get(serverId) ?? 1) - 1;
      if (n <= 0) this.perServer.delete(serverId); else this.perServer.set(serverId, n);
    });
    ws.on('error', () => ac.abort());

    const send = (o: object) => {
      if (ws.readyState !== WebSocket.OPEN) return;
      if (ws.bufferedAmount > MAX_BUFFERED) { ws.close(1013, 'Client too slow'); return; }
      ws.send(JSON.stringify(o));
    };

    let checkedAt = Date.now();
    const recheck = async (maxAgeMs = RECHECK_MS - 1000): Promise<boolean> => {
      if (Date.now() - checkedAt < maxAgeMs) return true;
      const ok = await this.stillAllowed(who, serverId).catch(() => true); // a database hiccup must not drop every console
      checkedAt = Date.now();
      if (!ok) { send({ type: 'error', message: 'You are signed out or no longer have access to this console' }); ws.close(4401, 'Access revoked'); }
      return ok;
    };
    (w as typeof w & { recheck?: () => void }).recheck = () => { void recheck(); };

    // Commands: at most 5 per second, bursts of 10.
    let tokens = 10; let refilled = Date.now();
    ws.on('message', (data) => {
      const now = Date.now();
      tokens = Math.min(10, tokens + ((now - refilled) / 1000) * 5); refilled = now;
      let msg: { type?: string; command?: unknown };
      try { msg = JSON.parse(data.toString()) as typeof msg; } catch { return send({ type: 'error', message: 'Invalid message' }); }
      if (msg.type !== 'command' || typeof msg.command !== 'string') return send({ type: 'error', message: 'Unknown message type' });
      if (who.key?.readOnly) return send({ type: 'error', message: 'This API key is read-only: it can watch the console but not send commands' });
      if (tokens < 1) return send({ type: 'error', message: 'Too many commands; slow down' });
      tokens -= 1;
      const command = msg.command;
      void recheck(2000).then(async (ok) => { if (!ok) return; if (!(await this.stillAllowed(who, serverId, 'servers.console.command'))) return send({ type: 'error', message: 'You may read this console but not send commands' }); return withActingKey(who.key && { id: who.key.id, name: who.key.name }, () => this.servers.sendCommand(serverId, command, who.adminId, ip)); }).catch((e: Error) => send({ type: 'error', message: e.message }));
    });

    send({ type: 'ready' });
    void this.pump(serverId, ac.signal, send, ws, hist).catch((e: Error) => { this.log.warn(`console pump ended: ${e.message}`); ws.close(1011, 'Console unavailable'); });
  }

  /**
   * Follows the container across restarts: the first connection replays recent history, later runs are shown from
   * their start, and a dropped stream of the same run resumes with new lines only.
   */
  private async pump(serverId: string, signal: AbortSignal, send: (o: object) => void, ws: WebSocket, hist: ConsoleHistory) {
    let lastRun: string | null = null;
    let lastErr = '';
    let modern: boolean | null = null;
    // History can be hundreds of thousands of lines: it goes out in batches, and waits while the browser is still reading.
    const batch: string[] = [];
    let timer: ReturnType<typeof setTimeout> | null = null; // a followed stream never ends, so the last lines of a batch go out after a moment
    let flushedAt = 0;
    const flush = async () => {
      if (timer) { clearTimeout(timer); timer = null; }
      if (!batch.length) return;
      flushedAt = Date.now();
      while (ws.readyState === WebSocket.OPEN && ws.bufferedAmount > PACE_BUFFERED && !signal.aborted) await sleep(25, signal);
      send({ type: 'lines', lines: batch.splice(0) });
    };
    const oneStream = async (client: ReturnType<NodesService['client']>, query: string, batched = false) => {
      await client.stream('GET', `/v1/servers/${serverId}/console?${query}`, async (res) => {
        const rl = createInterface({ input: res, crlfDelay: Infinity });
        for await (const raw of rl) {
          if (signal.aborted) break;
          try {
            const o = JSON.parse(raw) as { line?: string; end?: boolean };
            if (typeof o.line === 'string') { if (batched) { batch.push(o.line); if (batch.length >= BATCH_LINES) await flush(); else if (!timer) timer = setTimeout(() => { timer = null; void flush(); }, Math.max(0, flushedAt + BATCH_MS - Date.now())); } else send({ type: 'line', line: o.line }); }
            if (o.end) break;
          } catch { /* ignore a malformed frame */ }
        }
        await flush();
      }, { signal });
    };
    while (!signal.aborted) {
      const s = await this.prisma.server.findUnique({ where: { id: serverId }, include: { node: true } });
      if (!s) { send({ type: 'error', message: 'This server no longer exists' }); return; }
      try {
        const client = this.nodes.client(s.node);
        const st = await this.servers.daemonStatus(s, false);
        lastErr = '';
        if (!st.exists) { await sleep(2000, signal); continue; }
        // asked of the daemon itself (the stored protocol can lag behind an update); once per connection
        modern ??= await this.nodes.assertProtocol(s.node, PROTOCOL_CONSOLE_HISTORY).then(() => true, () => false);
        if (!st.running) {
          if (lastRun === null) { // what happened before, once
            lastRun = 'history';
            if (modern) {
              if (hist.previous !== 0) await oneStream(client, `beforeRun=${hist.previous}`, true);
              send({ type: 'run', current: false });
              if (hist.current !== 0) await oneStream(client, `runTail=${hist.current}`, true);
            } else await oneStream(client, `tail=${hist.current < 0 || hist.current > 200 ? 200 : hist.current}`);
          }
          await sleep(1500, signal);
          continue;
        }
        const run = st.startedAt ?? '';
        const first = lastRun === null;
        const same = lastRun === run;
        lastRun = run;
        if (first && modern) {
          if (hist.previous !== 0) await oneStream(client, `beforeRun=${hist.previous}`, true);
          send({ type: 'run', current: true, startedAt: run });
          await oneStream(client, `runTail=${hist.current}`, hist.current !== 0); // then follows the run live
        } else {
          if (!first && !same) send({ type: 'run', current: true, startedAt: run });
          await oneStream(client, `tail=${first ? 200 : same ? 0 : -1}${!first && !same ? '&fromStart=1' : ''}`);
        }
        await sleep(300, signal);
      } catch (e) {
        const msg = `Cannot read the console right now: ${(e as Error).message}`;
        if (msg !== lastErr) send({ type: 'error', message: msg });
        lastErr = msg;
        await sleep(3000, signal);
      }
    }
  }
}
