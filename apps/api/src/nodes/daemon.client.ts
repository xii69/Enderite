import * as http from 'node:http';
import * as https from 'node:https';
import * as tls from 'node:tls';
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { createReadStream } from 'node:fs';
import type { IncomingMessage } from 'node:http';
import { DAEMON_HEADERS } from '@enderite/shared';

export interface DaemonTarget {
  id: string;
  scheme: string;
  fqdn: string;
  port: number;
  tlsFingerprint?: string | null;
}

export class DaemonError extends Error {
  constructor(message: string, readonly statusCode?: number) {
    super(message);
  }
}

const norm = (fp: string) => fp.replace(/[:\s]/g, '').toLowerCase();

/**
 * HTTPS agent that enforces a certificate pin. Node skips `checkServerIdentity` when chain validation already failed
 * (always the case for the daemon's self-signed certificate), so the pin is verified here, after the handshake and
 * BEFORE the socket is handed to the request, i.e. no signed request bytes are ever sent to a mismatched peer.
 */
class PinnedAgent extends https.Agent {
  constructor(private readonly pin: string) {
    super({ keepAlive: true, maxSockets: 8 });
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  override createConnection(options: any, cb?: any): any {
    const socket = tls.connect({ ...options, rejectUnauthorized: false });
    const fail = (e: Error) => { socket.destroy(); cb?.(e); };
    socket.once('error', fail);
    socket.once('secureConnect', () => {
      socket.removeListener('error', fail);
      const fp = socket.getPeerCertificate()?.fingerprint256;
      if (!fp || norm(fp) !== this.pin) return fail(new Error('Daemon TLS fingerprint mismatch'));
      cb?.(null, socket);
    });
    return undefined;
  }
}

/** Pools are keyed by host, port and pin so a warm socket can never be reused under a different pin. */
const agents = new Map<string, https.Agent | http.Agent>();
function agentFor(isHttps: boolean, host: string, port: number, pin: string | null) {
  const key = `${isHttps ? 'https' : 'http'}://${host}:${port}#${pin ?? ''}`;
  let a = agents.get(key);
  if (!a) {
    a = !isHttps ? new http.Agent({ keepAlive: true, maxSockets: 8 }) : pin ? new PinnedAgent(pin) : new https.Agent({ keepAlive: true, maxSockets: 8 });
    agents.set(key, a);
  }
  return a;
}
/** Drop pooled sockets for a node (called when its address, pin or secret changes). */
export function resetDaemonAgents() {
  for (const a of agents.values()) a.destroy();
  agents.clear();
}

/** Canonical string that both sides sign: method, path+query, unix ts, nonce, sha256(body). */
export function signingString(method: string, pathAndQuery: string, ts: string, nonce: string, body: Buffer | string): string {
  return signingStringHash(method, pathAndQuery, ts, nonce, createHash('sha256').update(body).digest('hex'));
}

/** Same string, but with a pre-computed body hash (streamed uploads declare their sha256 up front). */
export function signingStringHash(method: string, pathAndQuery: string, ts: string, nonce: string, bodySha256: string): string {
  return [method.toUpperCase(), pathAndQuery, ts, nonce, bodySha256].join('\n');
}

export interface RequestOptions {
  timeoutMs?: number;
  /** Stream a file as the request body. Its sha256 is declared in a header covered by the signature. */
  stream?: { path: string; size: number; sha256: string };
  /** Extra request headers (not covered by the signature; use only for data the receiver verifies itself). */
  headers?: Record<string, string>;
}

/**
 * HTTP(S) client for the Enderite daemon. Every request is HMAC-SHA256 signed with the node's shared secret
 * (timestamp + nonce prevent replay). HTTPS connections pin the daemon certificate's SHA-256 fingerprint when one is
 * configured (daemons generate self-signed certificates), otherwise normal CA validation applies.
 */
export class DaemonClient {
  constructor(private readonly target: DaemonTarget, private readonly secret: string, private readonly timeoutMs = 10_000) {}

  async request<T>(method: string, path: string, body?: unknown, opts: RequestOptions = {}): Promise<T> {
    const payload = body === undefined ? Buffer.alloc(0) : Buffer.from(JSON.stringify(body));
    const ts = Math.floor(Date.now() / 1000).toString();
    const nonce = randomBytes(16).toString('hex');
    const signed = opts.stream ? signingStringHash(method, path, ts, nonce, opts.stream.sha256) : signingString(method, path, ts, nonce, payload);
    const sig = createHmac('sha256', this.secret).update(signed).digest('hex');
    const timeoutMs = opts.timeoutMs ?? this.timeoutMs;
    const isHttps = this.target.scheme === 'https';
    const lib = isHttps ? https : http;
    const pin = this.target.tlsFingerprint ? norm(this.target.tlsFingerprint) : null;

    return new Promise<T>((resolve, reject) => {
      const req = lib.request(
        {
          method, host: this.target.fqdn, port: this.target.port, path, timeout: timeoutMs,
          agent: agentFor(isHttps, this.target.fqdn, this.target.port, pin),
          headers: {
            ...(opts.stream
              ? { 'content-type': 'application/octet-stream', 'content-length': opts.stream.size, 'x-enderite-body-hash': opts.stream.sha256 }
              : { 'content-type': 'application/json', 'content-length': payload.length }),
            ...(opts.headers ?? {}),
            [DAEMON_HEADERS.node]: this.target.id, [DAEMON_HEADERS.timestamp]: ts, [DAEMON_HEADERS.nonce]: nonce, [DAEMON_HEADERS.signature]: sig,
          },
        },
        (res) => {
          const chunks: Buffer[] = [];
          let size = 0;
          res.on('data', (c: Buffer) => {
            size += c.length;
            if (size > 10 * 1024 * 1024) { req.destroy(new DaemonError('Daemon response too large')); return; }
            chunks.push(c);
          });
          res.on('end', () => {
            const text = Buffer.concat(chunks).toString('utf8');
            const status = res.statusCode ?? 0;
            if (status < 200 || status >= 300) {
              let msg = text;
              try { msg = (JSON.parse(text) as { error?: string }).error ?? text; } catch { /* keep raw text */ }
              return reject(new DaemonError(`Daemon returned ${status}: ${msg}`, status));
            }
            try { resolve((text ? JSON.parse(text) : undefined) as T); } catch { reject(new DaemonError('Daemon returned invalid JSON')); }
          });
        },
      );
      req.on('timeout', () => req.destroy(new DaemonError('Daemon request timed out')));
      req.on('error', (e) => reject(e instanceof DaemonError ? e : new DaemonError(`Cannot reach daemon: ${e.message}`)));
      if (opts.stream) {
        const rs = createReadStream(opts.stream.path);
        rs.on('error', (e) => req.destroy(e));
        rs.pipe(req);
      } else {
        req.end(payload);
      }
    });
  }

  /**
   * Signed request whose response body is consumed incrementally by `handler` (console streams, file downloads).
   * Resolves when the body ends or `signal` aborts; non-2xx responses reject with the daemon's error message.
   */
  stream(method: string, path: string, handler: (res: IncomingMessage) => Promise<void> | void, opts: StreamOptions = {}): Promise<void> {
    const self = { target: this.target, secret: this.secret };
    const ts = Math.floor(Date.now() / 1000).toString();
    const nonce = randomBytes(16).toString('hex');
    const sig = createHmac('sha256', self.secret).update(signingString(method, path, ts, nonce, Buffer.alloc(0))).digest('hex');
    const isHttps = self.target.scheme === 'https';
    const lib = isHttps ? https : http;
    const pin = self.target.tlsFingerprint ? norm(self.target.tlsFingerprint) : null;
    return new Promise<void>((resolve, reject) => {
      if (opts.signal?.aborted) return resolve();
      const req = lib.request({
        method, host: self.target.fqdn, port: self.target.port, path,
        // A dedicated agent: a long-lived stream must not hold a pooled keep-alive socket.
        agent: isHttps ? (pin ? new PinnedAgent(pin) : new https.Agent()) : new http.Agent(),
        headers: { 'content-length': 0, [DAEMON_HEADERS.node]: self.target.id, [DAEMON_HEADERS.timestamp]: ts, [DAEMON_HEADERS.nonce]: nonce, [DAEMON_HEADERS.signature]: sig },
      }, (res) => {
        req.setTimeout(0);
        const status = res.statusCode ?? 0;
        if (status < 200 || status >= 300) {
          const chunks: Buffer[] = [];
          res.on('data', (c: Buffer) => { if (chunks.length < 64) chunks.push(c); });
          res.on('end', () => {
            const text = Buffer.concat(chunks).toString('utf8');
            let msg = text;
            try { msg = (JSON.parse(text) as { error?: string }).error ?? text; } catch { /* raw */ }
            reject(new DaemonError(`Daemon returned ${status}: ${msg}`, status));
          });
          return;
        }
        // The handler may still be working when the body ends (a final batch to send): the stream is done when it is.
        const done = Promise.resolve(handler(res)).then(() => { res.destroy(); resolve(); }, (e) => { res.destroy(); reject(e); });
        const ended = () => { void Promise.race([done, new Promise<void>((r) => setTimeout(r, 5000).unref())]).then(() => resolve()); };
        res.on('error', ended);
        res.on('close', ended);
      });
      req.setTimeout(opts.connectTimeoutMs ?? 10_000, () => req.destroy(new DaemonError('Daemon request timed out')));
      req.on('error', (e) => (opts.signal?.aborted ? resolve() : reject(e instanceof DaemonError ? e : new DaemonError(`Cannot reach daemon: ${e.message}`))));
      opts.signal?.addEventListener('abort', () => req.destroy(), { once: true });
      req.end();
    });
  }
}


export interface StreamOptions {
  signal?: AbortSignal;
  /** Time allowed to connect and receive response headers (the body may then run for as long as it likes). */
  connectTimeoutMs?: number;
}

/** 20: POST /v1/servers/{id}/plugins/inspect (checksums and descriptor of jars). */
export const PROTOCOL_PLUGIN_INSPECT = 20;
/** 20 as well: installs may carry an MD5 checksum (Purpur publishes nothing else). */
export const PROTOCOL_MD5_CHECKSUM = 20;

/** 21: built-in SFTP (GET /v1/sftp, GET/PUT/DELETE /v1/servers/{id}/sftp). */
export const PROTOCOL_SFTP = 21;
/** 22: GET /v1/storage, POST /v1/storage/scan, POST /v1/storage/docker/prune (the Storage page). */
export const PROTOCOL_STORAGE = 22;
/** 23: DELETE /v1/storage/backups/{id} (the Storage page's "Delete leftover"). */
export const PROTOCOL_STORAGE_CLEANUP = 23;

/** 24: Spec.maxConnections for managed MariaDB (PUT /v1/services/{id}); older daemons reject the unknown field. */
export const PROTOCOL_DB_MAX_CONNECTIONS = 24;

/** 25: a server whose disk image is not mounted is reported (status `diskDetached`) and file access, SFTP, uploads, installs, the shell and new backups are refused with 409. Nothing to gate: older daemons simply lack the field and the refusals. */
export const PROTOCOL_DISK_DETACHED = 25;

/** 26: sha256 and parts of a file, expectedSha256 on save, command output (waitMs), log files, text search, and copies kept before files are replaced. */
export const PROTOCOL_REMOTE_FILES = 26;

/** Lowest daemon protocol this API speaks. */
export const MIN_DAEMON_PROTOCOL = 5;
/** Protocol that introduced mod loader installs, modpacks, the mods/ folder, server transfer and hard disk limits. */
export const PROTOCOL_MODS_TRANSFER = 7;
/** Managed Java runtimes, Spec.javaRuntime and program arguments after the jar. */
export const PROTOCOL_JAVA = 8;
export const PROTOCOL_SERVICES = 9;
/** Zip, extract and copy in the file manager. */
export const PROTOCOL_FILE_ARCHIVES = 10;
/** GET /v1/servers/{id}/listening: the ports a running server has open. */
export const PROTOCOL_LISTENING = 11;
/** 12: the container's /tmp can run native libraries and has a size (Spec.tmpMb); memory breakdown in the stats. */
export const PROTOCOL_MEMORY = 12;
/** Spec.fonts (a Java image with fontconfig and fonts) and the {fonts, warning} answer of the ensure call. */
export const PROTOCOL_FONTS = 13;
/** 14: GET /v1/servers/{id}/disk, disk use of a folder split by its children. */
export const PROTOCOL_DISK = 14;
/** 15: the import inbox (GET /v1/import, POST /v1/import/inspect, DELETE /v1/import/{name}, POST /v1/servers/{id}/files/import) and extract "strip". */
export const PROTOCOL_IMPORT = 15;
export const PROTOCOL_SHELL = 16;
/** 17: Spec.app, a plain Java program may be given --port, --host and similar options. */
export const PROTOCOL_APP_ARGS = 17;
/** 18: Spec.readyPattern, and the ready state is remembered for the whole run. */
export const PROTOCOL_READY = 18;

/** Returns an error message when the daemon's /v1/health payload is too old (or malformed), else null. */
export function protocolProblem(health: { protocol?: unknown }, min = MIN_DAEMON_PROTOCOL, feature?: string): string | null {
  if (typeof health.protocol !== 'number') return 'The daemon did not report a protocol version; upgrade the daemon.';
  if (health.protocol < min) return `The daemon speaks protocol ${health.protocol} but ${min} is required${feature ? ` for ${feature}` : ''}; upgrade the daemon on this node.`;
  return null;
}
/** 19: console history of the previous run (beforeRun) and the last N lines of the current run (runTail). */
export const PROTOCOL_CONSOLE_HISTORY = 19;

/** The newest protocol this panel knows. A daemon below it still works, with fewer features; the health page says so. A test keeps this equal to the daemon's own ProtocolVersion. */
export const LATEST_DAEMON_PROTOCOL = Math.max(PROTOCOL_PLUGIN_INSPECT, PROTOCOL_MD5_CHECKSUM, PROTOCOL_CONSOLE_HISTORY, PROTOCOL_SFTP, PROTOCOL_STORAGE, PROTOCOL_STORAGE_CLEANUP, PROTOCOL_DB_MAX_CONNECTIONS, PROTOCOL_DISK_DETACHED, PROTOCOL_REMOTE_FILES);
