import { BadRequestException, ConflictException, ForbiddenException, Inject, Injectable, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { generateAuthenticationOptions, generateRegistrationOptions, verifyAuthenticationResponse, verifyRegistrationResponse } from '@simplewebauthn/server';
import { randomBytes } from 'node:crypto';
import { isIP } from 'node:net';
import { AuditService } from '../audit/audit.service';
import { ENV, Env } from '../config/env';
import { PrismaService } from '../prisma/prisma.service';
import { AuthService, ClientInfo } from './auth.service';
import { RateLimitService } from './rate-limit.service';

type RegistrationResponse = Parameters<typeof verifyRegistrationResponse>[0]['response'];
type AuthenticationResponse = Parameters<typeof verifyAuthenticationResponse>[0]['response'];

const CHALLENGE_MS = 5 * 60_000;
const MAX_CHALLENGES = 5000;
const MAX_PASSKEYS = 20;
const WINDOW_SEC = 15 * 60;
const MAX_OPTIONS_PER_IP = 60;
const MAX_FAILS_PER_IP = 20;

/**
 * Why passkeys cannot be used at the panel's address, or null. Browsers tie a passkey to a host name and only offer them on a
 * secure page, so an IP address or plain HTTP cannot work; "localhost" is the exception they make.
 */
export function passkeyObstacle(origin: string): 'ip' | 'http' | null {
  const u = new URL(origin);
  if (u.hostname === 'localhost') return null;
  if (isIP(u.hostname.replace(/^\[|\]$/g, ''))) return 'ip';
  return u.protocol === 'https:' ? null : 'http';
}

/**
 * Passkeys: signing in with the lock of a phone or computer instead of a password. The device asks for a fingerprint, face or
 * PIN every time (user verification is required), so one passkey counts as both factors.
 */
@Injectable()
export class PasskeysService {
  /** Open challenges, each good for one use. In memory: one API process serves the panel. */
  private readonly challenges = new Map<string, { adminId: string | null; until: number }>();

  constructor(private readonly prisma: PrismaService, private readonly auth: AuthService, private readonly audit: AuditService, private readonly limiter: RateLimitService, @Inject(ENV) private readonly env: Env) {}

  private get rpId() { return new URL(this.env.panelOrigin).hostname; }

  private assertAvailable() {
    const o = passkeyObstacle(this.env.panelOrigin);
    if (o === 'ip') throw new BadRequestException('Passkeys need a domain name: browsers do not allow them for a panel that is opened by its IP address');
    if (o === 'http') throw new BadRequestException('Passkeys need HTTPS: browsers do not allow them on a page without it');
  }

  private newChallenge(adminId: string | null): Uint8Array<ArrayBuffer> {
    const now = Date.now();
    for (const [k, v] of this.challenges) if (v.until < now) this.challenges.delete(k);
    while (this.challenges.size >= MAX_CHALLENGES) this.challenges.delete(this.challenges.keys().next().value!);
    const raw = new Uint8Array(randomBytes(32));
    this.challenges.set(Buffer.from(raw).toString('base64url'), { adminId, until: now + CHALLENGE_MS });
    return raw;
  }
  private takeChallenge(challenge: string, adminId: string | null): boolean {
    const c = this.challenges.get(challenge);
    if (!c || c.adminId !== adminId) return false;
    this.challenges.delete(challenge);
    return c.until >= Date.now();
  }

  async list(adminId: string) {
    const rows = await this.prisma.passkey.findMany({ where: { adminId }, orderBy: { createdAt: 'asc' }, select: { id: true, name: true, rpId: true, createdAt: true, lastUsedAt: true } });
    return { obstacle: passkeyObstacle(this.env.panelOrigin), host: this.rpId, passkeys: rows.map(({ rpId, ...r }) => ({ ...r, host: rpId, usable: rpId === this.rpId })) };
  }

  /** The password is asked for again: whoever finds an open panel must not be able to leave a key of their own behind. */
  async registerOptions(adminId: string, password: string, c: ClientInfo) {
    this.assertAvailable();
    await this.auth.assertPassword(adminId, password, 'auth.passkey_add', c);
    const admin = await this.prisma.admin.findUniqueOrThrow({ where: { id: adminId }, include: { passkeys: true } });
    if (admin.passkeys.length >= MAX_PASSKEYS) throw new BadRequestException(`At most ${MAX_PASSKEYS} passkeys`);
    return generateRegistrationOptions({
      rpName: 'Enderite', rpID: this.rpId, userName: admin.username, userDisplayName: admin.username,
      userID: new Uint8Array(Buffer.from(admin.id)), challenge: this.newChallenge(admin.id), attestationType: 'none',
      excludeCredentials: admin.passkeys.filter((p) => p.rpId === this.rpId).map((p) => ({ id: p.credentialId, transports: p.transports })),
      authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
    });
  }

  async register(adminId: string, name: string, response: Record<string, unknown>, c: ClientInfo) {
    this.assertAvailable();
    const label = name.trim();
    if (!label) throw new BadRequestException('The name cannot be empty');
    let info;
    try {
      const v = await verifyRegistrationResponse({ response: response as unknown as RegistrationResponse, expectedChallenge: (x) => this.takeChallenge(x, adminId), expectedOrigin: this.env.panelOrigin, expectedRPID: this.rpId, requireUserVerification: true });
      if (!v.verified) throw new Error('not verified');
      info = v.registrationInfo;
    } catch { throw new BadRequestException('The passkey could not be added: the answer of the device was not valid or came too late. Try again.'); }
    const { credential } = info;
    if (await this.prisma.passkey.findUnique({ where: { credentialId: credential.id } })) throw new ConflictException('This passkey is already in use');
    const row = await this.prisma.passkey.create({ data: { adminId, name: label, credentialId: credential.id, publicKey: new Uint8Array(credential.publicKey), counter: BigInt(credential.counter), transports: (credential.transports ?? []).slice(0, 10), rpId: this.rpId } });
    await this.audit.record({ adminId, action: 'auth.passkey_add', targetType: 'passkey', targetId: row.id, ip: c.ip, userAgent: c.userAgent, metadata: { name: label } });
    return { id: row.id, name: row.name, createdAt: row.createdAt, lastUsedAt: null, host: row.rpId, usable: true };
  }

  async remove(adminId: string, id: string, c: ClientInfo) {
    const row = await this.prisma.passkey.findFirst({ where: { id, adminId } });
    if (!row) throw new NotFoundException('Passkey not found');
    await this.prisma.passkey.delete({ where: { id } });
    await this.audit.record({ adminId, action: 'auth.passkey_remove', targetType: 'passkey', targetId: id, ip: c.ip, userAgent: c.userAgent, metadata: { name: row.name } });
  }

  /** The device itself knows which account its passkeys belong to, so no user name is asked for (or given away). */
  async loginOptions(c: ClientInfo) {
    this.assertAvailable();
    const key = `passkey:options:${c.ip ?? 'unknown'}`;
    await this.limiter.assertBelow(key, MAX_OPTIONS_PER_IP);
    await this.limiter.hit(key, WINDOW_SEC);
    return generateAuthenticationOptions({ rpID: this.rpId, challenge: this.newChallenge(null), userVerification: 'required' });
  }

  async login(response: Record<string, unknown>, c: ClientInfo) {
    this.assertAvailable();
    const ipKey = `login:ip:${c.ip ?? 'unknown'}`;
    await this.limiter.assertBelow(ipKey, MAX_FAILS_PER_IP);
    const key = typeof response.id === 'string' ? await this.prisma.passkey.findUnique({ where: { credentialId: response.id }, include: { admin: true } }) : null;
    try {
      if (!key || key.rpId !== this.rpId) throw new Error('unknown passkey');
      const handle = (response.response as { userHandle?: unknown } | undefined)?.userHandle;
      if (handle !== undefined && handle !== null && handle !== Buffer.from(key.adminId).toString('base64url')) throw new Error('the passkey belongs to another account');
      const v = await verifyAuthenticationResponse({
        response: response as unknown as AuthenticationResponse, expectedChallenge: (x) => this.takeChallenge(x, null), expectedOrigin: this.env.panelOrigin, expectedRPID: this.rpId, requireUserVerification: true,
        credential: { id: key.credentialId, publicKey: new Uint8Array(key.publicKey), counter: Number(key.counter), transports: key.transports },
      });
      if (!v.verified) throw new Error('not verified');
      if (key.admin.disabled) throw new ForbiddenException('disabled');
      await this.prisma.passkey.update({ where: { id: key.id }, data: { counter: BigInt(v.authenticationInfo.newCounter), lastUsedAt: new Date() } });
    } catch {
      await this.limiter.hit(ipKey, WINDOW_SEC);
      await this.audit.record({ adminId: key?.adminId, action: 'auth.login', ip: c.ip, userAgent: c.userAgent, success: false, metadata: { mfa: 'passkey' } });
      throw new UnauthorizedException('This passkey was not accepted. Sign in with your password, or try again.');
    }
    const session = await this.auth.startSession(key.adminId, true, c);
    await this.audit.record({ adminId: key.adminId, action: 'auth.login', ip: c.ip, userAgent: c.userAgent, metadata: { mfa: 'passkey', passkey: key.name } });
    return { ...session, admin: key.admin };
  }
}
