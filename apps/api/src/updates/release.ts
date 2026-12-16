import { createHash, createPublicKey, verify, type KeyObject } from 'node:crypto';
import { createReadStream, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export interface ReleaseFile { name: string; sha256: string; size: number }
export interface Manifest { version: string; channel?: string; createdAt?: string; source: ReleaseFile; daemon: Record<string, ReleaseFile> }

export class ReleaseError extends Error {}

/** Reads every *.pub (PEM, Ed25519) in `dir`. A malformed key file is an error, never skipped silently. */
export function loadKeys(dir: string): KeyObject[] {
  let names: string[];
  try { names = readdirSync(dir).filter((n) => n.endsWith('.pub')); } catch { return []; }
  return names.map((n) => {
    const k = createPublicKey(readFileSync(join(dir, n)));
    if (k.asymmetricKeyType !== 'ed25519') throw new ReleaseError(`${n} is not an Ed25519 key`);
    return k;
  });
}

const SEMVER = /^v?(\d+)\.(\d+)\.(\d+)(-[0-9A-Za-z.-]+)?(\+[0-9A-Za-z.-]+)?$/;
export function parseSemver(v: string): [number, number, number, boolean] | null {
  const m = SEMVER.exec(v);
  return m ? [Number(m[1]), Number(m[2]), Number(m[3]), !!m[4]] : null;
}
/** -1, 0 or 1. A pre-release ("1.0.0-dev") sorts before the release. Non-semver input compares as equal. */
export function compareSemver(a: string, b: string): number {
  const pa = parseSemver(a), pb = parseSemver(b);
  if (!pa || !pb) return 0;
  for (let i = 0; i < 3; i++) if (pa[i] !== pb[i]) return (pa[i] as number) < (pb[i] as number) ? -1 : 1;
  return pa[3] === pb[3] ? 0 : pa[3] ? -1 : 1;
}

const SAFE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,120}$/;
const SHA = /^[0-9a-f]{64}$/;

/** Verifies the detached Ed25519 signature (base64) over the exact manifest bytes, then validates its shape. */
export function verifyManifest(raw: Buffer, sigB64: string, keys: KeyObject[]): Manifest {
  if (keys.length === 0) throw new ReleaseError('No release key is installed (put the public key in the release keys directory)');
  const sig = Buffer.from(sigB64.trim(), 'base64');
  if (sig.length !== 64) throw new ReleaseError('The manifest signature is malformed');
  if (!keys.some((k) => verify(null, raw, k, sig))) throw new ReleaseError('The manifest signature does not verify against any trusted release key');
  let m: Manifest;
  try { m = JSON.parse(raw.toString('utf8')) as Manifest; } catch { throw new ReleaseError('The manifest is not valid JSON'); }
  if (!parseSemver(m.version ?? '')) throw new ReleaseError(`The manifest version "${String(m.version)}" is not a semantic version`);
  const chk = (f: ReleaseFile | undefined, what: string) => {
    if (!f || !SAFE_NAME.test(f.name) || !SHA.test(f.sha256) || !Number.isInteger(f.size) || f.size <= 0 || f.size > 600 * 1024 * 1024) throw new ReleaseError(`The manifest entry for ${what} is invalid`);
  };
  chk(m.source, 'the source archive');
  for (const [arch, f] of Object.entries(m.daemon ?? {})) { if (!/^[a-z0-9]{2,10}$/.test(arch)) throw new ReleaseError('The manifest lists an invalid architecture'); chk(f, `the ${arch} daemon`); }
  return m;
}

export function sha256File(path: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const h = createHash('sha256');
    const s = createReadStream(path);
    s.on('data', (d: Buffer) => h.update(d)); s.on('error', reject); s.on('end', () => resolve(h.digest('hex')));
  });
}
