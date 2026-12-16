import { connect } from 'net';

export interface PingResult { online: number; max: number }

const varInt = (n: number): Buffer => { const out: number[] = []; let v = n >>> 0; do { let b = v & 0x7f; v >>>= 7; if (v) b |= 0x80; out.push(b); } while (v); return Buffer.from(out); };
const packet = (id: number, body: Buffer): Buffer => { const p = Buffer.concat([varInt(id), body]); return Buffer.concat([varInt(p.length), p]); };
const str = (s: string): Buffer => { const b = Buffer.from(s, 'utf8'); return Buffer.concat([varInt(b.length), b]); };

/** Reads a VarInt at `at`; null while the bytes are not all there yet, -1 length when malformed. */
function readVarInt(b: Buffer, at: number): { value: number; size: number } | null {
  let value = 0;
  for (let i = 0; i < 5; i++) {
    if (at + i >= b.length) return null;
    const byte = b[at + i]!;
    value |= (byte & 0x7f) << (7 * i);
    if (!(byte & 0x80)) return { value, size: i + 1 };
  }
  return { value: -1, size: 5 };
}

/** Pulls the player counts out of a status JSON. Anything that does not look like a status answer is rejected, never guessed. */
export function parseStatus(json: string): PingResult | null {
  try {
    const p = (JSON.parse(json) as { players?: { online?: unknown; max?: unknown } }).players;
    if (!p || typeof p.online !== 'number' || typeof p.max !== 'number' || p.online < 0 || p.max < 0 || !Number.isFinite(p.online) || !Number.isFinite(p.max)) return null;
    return { online: Math.floor(p.online), max: Math.floor(p.max) };
  } catch { return null; }
}

/** The Minecraft "server list ping" (Java Edition, 1.7 and newer): how many players are online right now. Resolves null on any failure. */
export function serverListPing(host: string, port: number, timeoutMs = 1500): Promise<PingResult | null> {
  return new Promise((resolve) => {
    const sock = connect({ host, port });
    let buf = Buffer.alloc(0), done = false;
    const finish = (r: PingResult | null) => { if (done) return; done = true; sock.destroy(); resolve(r); };
    sock.setTimeout(timeoutMs, () => finish(null));
    sock.once('error', () => finish(null));
    sock.once('close', () => finish(null));
    sock.once('connect', () => {
      const handshake = Buffer.concat([varInt(-1), str(host), Buffer.from([(port >> 8) & 0xff, port & 0xff]), varInt(1)]); // protocol -1: "just asking"
      sock.write(Buffer.concat([packet(0, handshake), packet(0, Buffer.alloc(0))]));
    });
    sock.on('data', (d: Buffer) => {
      buf = Buffer.concat([buf, d]);
      if (buf.length > 1_000_000) return finish(null);
      const len = readVarInt(buf, 0);
      if (!len) return;
      if (len.value < 1 || len.value > 1_000_000) return finish(null);
      if (buf.length < len.size + len.value) return;
      const id = readVarInt(buf, len.size);
      if (!id || id.value !== 0) return finish(null);
      const sl = readVarInt(buf, len.size + id.size);
      if (!sl || sl.value < 0) return finish(null);
      const start = len.size + id.size + sl.size;
      if (buf.length < start + sl.value) return finish(null);
      finish(parseStatus(buf.subarray(start, start + sl.value).toString('utf8')));
    });
  });
}
