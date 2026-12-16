import { existsSync, promises as fsp } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join, resolve } from 'node:path';

/**
 * What a machine needs to become a node without installing the panel: the daemon binary, its two unit files and the
 * installer script. The panel serves them to someone who holds a valid one-time enrolment token, so the new machine
 * gets exactly the version this panel runs and needs nothing from GitHub.
 */
export type NodeFile = 'daemon' | 'daemon.service' | 'quota.service';
export const NODE_FILES: readonly NodeFile[] = ['daemon', 'daemon.service', 'quota.service'];
export type NodeArch = 'amd64' | 'arm64';
export const NODE_ARCHES: readonly NodeArch[] = ['amd64', 'arm64'];

/** The checkout (or /opt/enderite) this API runs from: the closest parent that holds deploy/systemd. */
export function repoRoot(from = __dirname): string | null {
  let d = resolve(from);
  for (let i = 0; i < 8; i++) {
    if (existsSync(join(d, 'deploy', 'systemd', 'enderite-daemon.service'))) return d;
    const up = dirname(d);
    if (up === d) break;
    d = up;
  }
  return null;
}

export const daemonBinaryPath = () => process.env.ENDERITE_DAEMON_BINARY || '/usr/local/bin/enderite-daemon';

/** CPU architecture of a Linux ELF executable, from its header. null when it is not an x86-64 or arm64 ELF file. */
export function elfArch(head: Buffer): NodeArch | null {
  if (head.length < 20 || head.readUInt32BE(0) !== 0x7f454c46) return null;
  const machine = head[5] === 2 ? head.readUInt16BE(18) : head.readUInt16LE(18); // EI_DATA: 2 = big endian
  if (machine === 0x3e) return 'amd64';
  if (machine === 0xb7) return 'arm64';
  return null;
}

export interface ServedFile { name: string; data: Buffer; sha256: string }

/** Reads one of the files for a node. Throws an Error with a message fit for the administrator when it cannot be served. */
export async function readNodeFile(file: NodeFile, arch: NodeArch, root = repoRoot()): Promise<ServedFile> {
  const read = async (p: string) => { const data = await fsp.readFile(p); return { name: file, data, sha256: createHash('sha256').update(data).digest('hex') }; };
  if (file === 'daemon') {
    const p = daemonBinaryPath();
    let data: Buffer;
    try { data = await fsp.readFile(p); } catch { throw new Error(`This panel has no daemon binary at ${p} to hand out. Copy the daemon to the new machine yourself and run the installer with --daemon-binary.`); }
    const have = elfArch(data);
    if (have !== arch) throw new Error(`This panel's daemon is built for ${have ?? 'an unknown CPU'}, the new machine is ${arch}. Build the daemon for ${arch} and run the installer with --daemon-binary.`);
    return { name: file, data, sha256: createHash('sha256').update(data).digest('hex') };
  }
  if (!root) throw new Error('This panel cannot find its deploy files.');
  return read(join(root, 'deploy', 'systemd', file === 'daemon.service' ? 'enderite-daemon.service' : 'enderite-quota.service'));
}

export async function readInstallScript(root = repoRoot()): Promise<string> {
  if (!root) throw new Error('This panel cannot find its installer script.');
  return fsp.readFile(join(root, 'scripts', 'install-node.sh'), 'utf8');
}
