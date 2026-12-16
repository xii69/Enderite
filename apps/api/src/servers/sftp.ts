import { pbkdf2, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const pbkdf2Async = promisify(pbkdf2);

/** PBKDF2-HMAC-SHA256 work factor (OWASP's current figure). The daemon accepts 100 000 to 2 000 000. */
export const SFTP_ITERATIONS = 600_000;
export const SFTP_PASSWORD_MIN = 12;
export const SFTP_PASSWORD_MAX = 128;

/** No 0/O, 1/l/I: a password that is read off the screen and typed must survive that. */
const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789';

export function generateSftpPassword(length = 20): string {
  let out = '';
  for (let i = 0; i < length; i++) out += ALPHABET[randomInt(ALPHABET.length)];
  return out;
}

/** null when the password may be used, otherwise what is wrong with it. */
export function sftpPasswordProblem(pw: string): string | null {
  if (pw.length < SFTP_PASSWORD_MIN) return `The password must have at least ${SFTP_PASSWORD_MIN} characters`;
  if (pw.length > SFTP_PASSWORD_MAX) return `The password can have at most ${SFTP_PASSWORD_MAX} characters`;
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(pw)) return 'The password cannot contain control characters';
  if (new Set(pw).size < 4) return 'The password is too repetitive';
  return null;
}

/**
 * The account name: the server's name made safe, a dot and the start of its id. It must stay valid for the daemon
 * (`^[a-z0-9][a-z0-9._-]{2,39}$`) and stable, so a server that is renamed keeps its account. `attempt` lengthens the
 * id part when two servers collide.
 */
export function sftpUsername(serverName: string, serverId: string, attempt = 0): string {
  const slug = serverName.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 20).replace(/-+$/g, '') || 'server';
  const id = serverId.replace(/[^a-f0-9]/gi, '').toLowerCase();
  return `${slug}.${id.slice(0, 6 + attempt * 2) || randomBytes(3).toString('hex')}`;
}

export interface Verifier { iterations: number; salt: string; hash: string }

export async function makeVerifier(password: string, iterations = SFTP_ITERATIONS): Promise<Verifier> {
  const salt = randomBytes(16);
  const hash = await pbkdf2Async(password, salt, iterations, 32, 'sha256');
  return { iterations, salt: salt.toString('base64'), hash: hash.toString('base64') };
}

export async function verifierMatches(password: string, v: Verifier): Promise<boolean> {
  const got = await pbkdf2Async(password, Buffer.from(v.salt, 'base64'), v.iterations, 32, 'sha256');
  const want = Buffer.from(v.hash, 'base64');
  return got.length === want.length && timingSafeEqual(got, want);
}

const LOOPBACK = /^(localhost|127\.\d+\.\d+\.\d+|\[?::1\]?|0\.0\.0\.0)$/i;

/**
 * What a client should connect to. The node's public address when one is set; otherwise its own address, unless that
 * only works on the node itself (the local node), in which case the address the administrator reached this panel by.
 */
export function sftpHost(node: { publicAddress: string | null; fqdn: string; isLocal: boolean }, requestHost: string | null): string | null {
  if (node.publicAddress) return node.publicAddress;
  if ((node.isLocal || LOOPBACK.test(node.fqdn)) && requestHost) return requestHost.replace(/^\[|\]$/g, '');
  return node.fqdn;
}

export interface SftpNodeStatus { listening: boolean; port: number; hostKeyFingerprint: string }

/** Why a node cannot serve SFTP (null when it can). `protocol` is null when the node did not answer. */
export function sftpUnavailableReason(protocol: number | null, status: SftpNodeStatus | null, minProtocol: number): string | null {
  if (protocol === null) return 'The node did not answer. Try again when it is online.';
  if (protocol < minProtocol) return `This node's daemon is too old for SFTP (protocol ${protocol}, needs ${minProtocol}). Update the daemon on the node.`;
  if (!status) return 'The node did not answer. Try again when it is online.';
  if (!status.listening) return 'SFTP is switched off on this node. Add "sftpListen": "0.0.0.0:2022" to its daemon.json and restart the daemon (see the SFTP page of the guide).';
  return null;
}
