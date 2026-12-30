import type { Permission } from '@enderite/shared';
import { BadRequestException, ForbiddenException, Inject, Injectable, NotFoundException, UnauthorizedException } from '@nestjs/common';
import * as argon2 from 'argon2';
import { newTotpSecret, totpCheck, totpKeyUri } from './totp';
import * as QRCode from 'qrcode';
import { createHash, randomBytes } from 'node:crypto';
import { PrismaService } from '../prisma/prisma.service';
import { CryptoService } from '../common/crypto.service';
import { AccessService } from '../access/access.service';
import { cleanEntries } from '../access/ip-policy';
import type { CreateTokenDto } from './auth.dto';
import { AuditService } from '../audit/audit.service';
import { Limit, RateLimitService } from './rate-limit.service';
import { ENV, Env } from '../config/env';

const LOGIN_WINDOW_SEC = 15 * 60;
const MAX_PER_IP = 20;
const MAX_PER_USER = 5;
/** For one user name, from all addresses that have never signed in to it together. */
const MAX_PER_USER_STRANGERS = 10;
const LOCK_AFTER = 10;
const LOCK_MINUTES = 15;
const ISSUER = 'Enderite';

export interface ClientInfo { ip: string | null; userAgent: string | null }
export const MIN_PASSWORD_LENGTH = 12;

@Injectable()
export class AuthService {
  /** Hash verified when the username is unknown so response time does not reveal valid usernames. */
  private dummyHash: Promise<string>;

  constructor(
    private readonly prisma: PrismaService,
    private readonly crypto: CryptoService,
    private readonly audit: AuditService,
    private readonly limiter: RateLimitService,
    private readonly access: AccessService,
    @Inject(ENV) private readonly env: Env,
  ) {
    this.dummyHash = argon2.hash('enderite-dummy-password', { type: argon2.argon2id });
  }

  hashPassword(pw: string) {
    return argon2.hash(pw, { type: argon2.argon2id });
  }

  assertPasswordPolicy(pw: string) {
    if (pw.length < MIN_PASSWORD_LENGTH) throw new BadRequestException(`Password must be at least ${MIN_PASSWORD_LENGTH} characters`);
  }

  csrfToken(csrfSecret: string): string {
    return this.crypto.hmacHex(csrfSecret, 'enderite-csrf-v1');
  }

  /** True when somebody has fully signed in to this account from this address before. */
  private async knownAddress(adminId: string, ip: string | null): Promise<boolean> {
    return !!ip && (await this.prisma.session.count({ where: { adminId, ip, mfaVerified: true } })) > 0;
  }

  /**
   * Wrong passwords from strangers must not keep the account's owner out: the limit on the user name alone, and the lock on
   * the account, only apply to addresses that have never signed in to it.
   */
  async login(username: string, password: string, c: ClientInfo) {
    const name = username.toLowerCase();
    const ipKey = `login:ip:${c.ip ?? 'unknown'}`;
    const userKey = `login:user:${name} ${c.ip ?? 'unknown'}`;
    const strangersKey = `login:name:${name}`;

    const admin = await this.prisma.admin.findUnique({ where: { username: name } });
    const known = admin ? await this.knownAddress(admin.id, c.ip) : false;
    const limits: Limit[] = [[ipKey, MAX_PER_IP], [userKey, MAX_PER_USER]];
    if (!known) limits.push([strangersKey, MAX_PER_USER_STRANGERS]);
    await this.limiter.take(limits, LOGIN_WINDOW_SEC);

    const locked = !known && !!admin?.lockedUntil && admin.lockedUntil > new Date();
    const ok = await argon2.verify(admin?.passwordHash ?? (await this.dummyHash), password).catch(() => false);

    if (!admin || !ok || locked || admin.disabled) {
      if (admin && !ok) {
        // added up by the database, so that attempts made at the same moment are all counted
        const { failedLogins } = await this.prisma.admin.update({ where: { id: admin.id }, data: { failedLogins: { increment: 1 } }, select: { failedLogins: true } });
        if (failedLogins >= LOCK_AFTER) await this.prisma.admin.update({ where: { id: admin.id }, data: { failedLogins: 0, lockedUntil: new Date(Date.now() + LOCK_MINUTES * 60_000) } });
      }
      await this.audit.record({ adminId: admin?.id, action: 'auth.login', ip: c.ip, userAgent: c.userAgent, success: false, metadata: { username, locked } });
      throw new UnauthorizedException('Invalid username or password');
    }

    if (!known) await this.prisma.admin.update({ where: { id: admin.id }, data: { failedLogins: 0, lockedUntil: null } });
    await this.limiter.reset(userKey);
    await this.limiter.release(known ? [ipKey] : [ipKey, strangersKey]);
    const mfaVerified = !admin.totpEnabled;
    const session = await this.startSession(admin.id, mfaVerified, c);
    if (mfaVerified) await this.audit.record({ adminId: admin.id, action: 'auth.login', ip: c.ip, userAgent: c.userAgent });
    return { token: session.token, session: session.row, admin, mfaRequired: !mfaVerified };
  }

  /** Opens a session for somebody whose sign-in has been checked. The caller writes the audit entry. */
  async startSession(adminId: string, mfaVerified: boolean, c: ClientInfo) {
    const token = this.crypto.token(32);
    const row = await this.prisma.session.create({
      data: {
        adminId,
        tokenHash: this.crypto.sha256(token),
        csrfSecret: this.crypto.token(24),
        ip: c.ip,
        userAgent: c.userAgent?.slice(0, 300) ?? null,
        mfaVerified,
        expiresAt: new Date(Date.now() + this.env.sessionTtlHours * 3600_000),
      },
    });
    // sessions that ended more than 30 days ago are of no use to anyone (the audit log keeps the sign-ins themselves)
    const stale = new Date(Date.now() - 30 * 86400_000);
    await this.prisma.session.deleteMany({ where: { adminId, OR: [{ expiresAt: { lt: stale } }, { revokedAt: { lt: stale } }] } }).catch(() => undefined);
    return { token, row };
  }

  async completeTotp(sessionId: string, adminId: string, dto: { code?: string; recoveryCode?: string }, c: ClientInfo) {
    const key = `totp:${adminId}`;
    const admin = await this.prisma.admin.findUniqueOrThrow({ where: { id: adminId } });
    if (!admin.totpEnabled || !admin.totpSecretEnc) throw new BadRequestException('2FA is not enabled');

    if (!dto.code && !dto.recoveryCode) throw new BadRequestException('Provide `code` or `recoveryCode`');
    await this.limiter.take([[key, MAX_PER_USER]], LOGIN_WINDOW_SEC);

    let valid = false;
    if (dto.code) {
      valid = totpCheck(dto.code, this.crypto.decrypt(admin.totpSecretEnc)) && (await this.claimTotpStep(adminId));
    } else {
      const h = this.crypto.sha256(dto.recoveryCode!.trim().toLowerCase());
      // removed and checked in one statement, so two requests racing with the same code cannot both succeed
      valid = (await this.prisma.$executeRaw`UPDATE "Admin" SET "recoveryCodes" = array_remove("recoveryCodes", ${h}) WHERE "id" = ${adminId} AND ${h} = ANY("recoveryCodes")`) === 1;
    }
    if (!valid) {
      await this.audit.record({ adminId, action: 'auth.totp', ip: c.ip, userAgent: c.userAgent, success: false });
      throw new UnauthorizedException('Invalid verification code');
    }
    await this.limiter.reset(key);
    await this.prisma.session.update({ where: { id: sessionId }, data: { mfaVerified: true } });
    await this.audit.record({ adminId, action: 'auth.login', ip: c.ip, userAgent: c.userAgent, metadata: { mfa: dto.recoveryCode ? 'recovery' : 'totp' } });
  }

  /** A TOTP code is good for one use: the step it belongs to is recorded, and a second use in the same 30 s is refused. */
  private async claimTotpStep(adminId: string): Promise<boolean> {
    const step = Math.floor(Date.now() / 30_000);
    const r = await this.prisma.admin.updateMany({ where: { id: adminId, OR: [{ totpLastStep: null }, { totpLastStep: { lt: step } }] }, data: { totpLastStep: step } });
    return r.count === 1;
  }

  async logout(sessionId: string, adminId: string, c: ClientInfo) {
    await this.prisma.session.update({ where: { id: sessionId }, data: { revokedAt: new Date() } });
    await this.audit.record({ adminId, action: 'auth.logout', ip: c.ip, userAgent: c.userAgent });
  }

  /** Asks for the password once more before something sensitive. Wrong ones are counted and written down under `action`. */
  async assertPassword(adminId: string, password: string, action: string, c: ClientInfo) {
    const key = `pw:${adminId}`;
    await this.limiter.take([[key, MAX_PER_USER]], LOGIN_WINDOW_SEC);
    const admin = await this.prisma.admin.findUniqueOrThrow({ where: { id: adminId } });
    if (!(await argon2.verify(admin.passwordHash, password).catch(() => false))) {
      await this.audit.record({ adminId, action, ip: c.ip, success: false });
      throw new ForbiddenException('Current password is incorrect');
    }
    await this.limiter.reset(key);
  }

  async changePassword(adminId: string, current: string, next: string, keepSessionId: string | undefined, c: ClientInfo, also: { removePasskeys?: boolean; revokeKeys?: boolean } = {}) {
    await this.assertPassword(adminId, current, 'auth.password_change', c);
    this.assertPasswordPolicy(next);
    await this.prisma.admin.update({ where: { id: adminId }, data: { passwordHash: await this.hashPassword(next) } });
    // Revoke every other session.
    await this.prisma.session.updateMany({ where: { adminId, revokedAt: null, id: { not: keepSessionId } }, data: { revokedAt: new Date() } });
    // Passkeys and API keys do not depend on the password, so they go only when asked: scripts may rely on the keys.
    const passkeys = also.removePasskeys ? (await this.prisma.passkey.deleteMany({ where: { adminId } })).count : 0;
    const keys = also.revokeKeys ? (await this.prisma.apiToken.updateMany({ where: { adminId, revokedAt: null }, data: { revokedAt: new Date() } })).count : 0;
    await this.audit.record({ adminId, action: 'auth.password_change', ip: c.ip, userAgent: c.userAgent, ...(also.removePasskeys || also.revokeKeys ? { metadata: { passkeysRemoved: passkeys, keysRevoked: keys } } : {}) });
  }

  // ─── TOTP management ───
  async totpSetup(adminId: string, password: string, c: ClientInfo) {
    await this.assertPassword(adminId, password, 'auth.2fa_setup', c);
    const admin = await this.prisma.admin.findUniqueOrThrow({ where: { id: adminId } });
    if (admin.totpEnabled) throw new BadRequestException('2FA is already enabled');
    const secret = newTotpSecret();
    await this.prisma.admin.update({ where: { id: adminId }, data: { totpSecretEnc: this.crypto.encrypt(secret) } });
    const otpauthUrl = totpKeyUri(admin.username, ISSUER, secret);
    return { secret, otpauthUrl, qrDataUrl: await QRCode.toDataURL(otpauthUrl) };
  }

  async totpEnable(adminId: string, code: string, c: ClientInfo) {
    const admin = await this.prisma.admin.findUniqueOrThrow({ where: { id: adminId } });
    if (admin.totpEnabled) throw new BadRequestException('2FA is already enabled');
    if (!admin.totpSecretEnc) throw new BadRequestException('Start 2FA setup first');
    if (!totpCheck(code, this.crypto.decrypt(admin.totpSecretEnc))) throw new BadRequestException('Invalid verification code');
    const codes = Array.from({ length: 10 }, () => randomBytes(5).toString('hex'));
    await this.prisma.admin.update({
      where: { id: adminId },
      data: { totpEnabled: true, recoveryCodes: codes.map((x) => this.crypto.sha256(x)) },
    });
    await this.audit.record({ adminId, action: 'auth.2fa_enable', ip: c.ip, userAgent: c.userAgent });
    return { recoveryCodes: codes };
  }

  async totpDisable(adminId: string, password: string, code: string, c: ClientInfo) {
    const admin = await this.prisma.admin.findUniqueOrThrow({ where: { id: adminId } });
    if (!admin.totpEnabled || !admin.totpSecretEnc) throw new BadRequestException('2FA is not enabled');
    const key = `totp-off:${adminId}`;
    await this.limiter.take([[key, MAX_PER_USER]], LOGIN_WINDOW_SEC);
    const okPw = await argon2.verify(admin.passwordHash, password).catch(() => false);
    const okCode = totpCheck(code, this.crypto.decrypt(admin.totpSecretEnc));
    if (!okPw || !okCode) {
      await this.audit.record({ adminId, action: 'auth.2fa_disable', ip: c.ip, success: false });
      throw new ForbiddenException('Password or code is incorrect');
    }
    await this.limiter.reset(key);
    await this.prisma.admin.update({ where: { id: adminId }, data: { totpEnabled: false, totpSecretEnc: null, totpLastStep: null, recoveryCodes: [] } });
    await this.audit.record({ adminId, action: 'auth.2fa_disable', ip: c.ip, userAgent: c.userAgent });
  }

  // ─── Sessions & tokens ───
  /** Signed-in browsers. `current` marks the one asking, so the panel can say "this browser" (and not offer to cut off its own branch by accident). */
  async listSessions(adminId: string, currentSessionId?: string) {
    const rows = await this.prisma.session.findMany({
      where: { adminId, revokedAt: null, expiresAt: { gt: new Date() } },
      orderBy: { lastUsedAt: 'desc' },
      select: { id: true, ip: true, userAgent: true, createdAt: true, lastUsedAt: true, expiresAt: true },
    });
    return rows.map((r) => ({ ...r, current: r.id === currentSessionId })).sort((a, b) => Number(b.current) - Number(a.current));
  }

  /** Signs out every browser except the one asking. */
  async revokeOtherSessions(adminId: string, currentSessionId: string | undefined, c: ClientInfo) {
    const r = await this.prisma.session.updateMany({ where: { adminId, revokedAt: null, ...(currentSessionId ? { id: { not: currentSessionId } } : {}) }, data: { revokedAt: new Date() } });
    await this.audit.record({ adminId, action: 'auth.session_revoke_others', ip: c.ip, metadata: { count: r.count } });
    return { revoked: r.count };
  }

  /** The last 50 sign-in attempts on this account, from the audit log: successes, wrong passwords and wrong 2FA codes. */
  async loginHistory(adminId: string) {
    const rows = await this.prisma.auditLog.findMany({ where: { adminId, action: { in: ['auth.login', 'auth.totp'] } }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 50, select: { id: true, action: true, success: true, ip: true, userAgent: true, createdAt: true, metadata: true } });
    return rows.map((r) => {
      const m = (r.metadata ?? {}) as { mfa?: string; locked?: boolean };
      const what = r.action === 'auth.totp' ? (r.success ? 'two-factor code accepted' : 'wrong two-factor code') : r.success ? (m.mfa === 'recovery' ? 'signed in (recovery code)' : m.mfa === 'totp' ? 'signed in (two-factor)' : m.mfa === 'passkey' ? 'signed in (passkey)' : 'signed in') : m.mfa === 'passkey' ? 'passkey refused' : m.locked ? 'refused: account locked' : 'wrong password';
      return { id: r.id, at: r.createdAt.toISOString(), success: r.success, what, ip: r.ip, userAgent: r.userAgent };
    });
  }

  async revokeSession(adminId: string, id: string, c: ClientInfo) {
    const r = await this.prisma.session.updateMany({ where: { id, adminId, revokedAt: null }, data: { revokedAt: new Date() } });
    if (!r.count) throw new NotFoundException('Session not found');
    await this.audit.record({ adminId, action: 'auth.session_revoke', targetType: 'session', targetId: id, ip: c.ip });
  }

  /** null permissions or servers: no limit of its own. */
  private tokenDto<T extends { allPermissions: boolean; permissions: string[]; allServers: boolean; serverIds: string[] }>({ allPermissions, allServers, ...t }: T) {
    return { ...t, permissions: allPermissions ? null : t.permissions, serverIds: allServers ? null : t.serverIds };
  }

  async listTokens(adminId: string) {
    const rows = await this.prisma.apiToken.findMany({
      where: { adminId, revokedAt: null },
      orderBy: { createdAt: 'desc' },
      select: { id: true, name: true, prefix: true, scopes: true, allPermissions: true, permissions: true, allServers: true, serverIds: true, readOnly: true, allowedIps: true, lastUsedAt: true, expiresAt: true, createdAt: true },
    });
    return rows.map((t) => this.tokenDto(t));
  }

  async createToken(adminId: string, dto: CreateTokenDto, c: ClientInfo) {
    const access = await this.access.load(adminId);
    if (!access) throw new ForbiddenException('This account is disabled');
    await this.assertPassword(adminId, dto.password, 'token.create', c);
    const permissions = dto.permissions && [...new Set(dto.permissions)];
    const beyond = permissions?.filter((p) => !this.access.has({ ...access, isOwner: false }, [p as Permission])) ?? [];
    if (beyond.length) throw new BadRequestException(`You do not have these permissions yourself, so a key cannot have them: ${beyond.join(', ')}`);
    const serverIds = dto.serverIds && [...new Set(dto.serverIds.map((s) => s.toLowerCase()))];
    if (serverIds) {
      const known = new Set((await this.prisma.server.findMany({ where: { id: { in: serverIds } }, select: { id: true } })).map((s) => s.id));
      for (const id of serverIds) if (!known.has(id) || !(await this.access.canServer(access, id))) throw new BadRequestException(`There is no server ${id} that you have access to`);
    }
    const ips = cleanEntries(dto.allowedIps ?? []);
    if (ips.bad !== null || (dto.allowedIps && !ips.entries.length)) throw new BadRequestException(`"${ips.bad ?? ''}" is not an IP address or range (use for example 203.0.113.7, 203.0.113.0/24 or 2001:db8::/32)`);
    const raw = `end_${this.crypto.token(32)}`;
    const row = await this.prisma.apiToken.create({
      data: {
        adminId,
        name: dto.name,
        prefix: raw.slice(0, 12),
        tokenHash: this.crypto.sha256(raw),
        scopes: ['*'],
        allPermissions: !permissions, permissions: permissions ?? [],
        allServers: !serverIds, serverIds: serverIds ?? [],
        readOnly: dto.readOnly ?? false,
        allowedIps: ips.entries,
        expiresAt: dto.expiresInDays ? new Date(Date.now() + dto.expiresInDays * 86400_000) : null,
      },
    });
    await this.audit.record({ adminId, action: 'token.create', targetType: 'api_token', targetId: row.id, ip: c.ip, metadata: { name: dto.name, ...(permissions ? { permissions } : {}), ...(serverIds ? { serverIds } : {}), ...(row.readOnly ? { readOnly: true } : {}), ...(ips.entries.length ? { allowedIps: ips.entries } : {}), ...(row.expiresAt ? { expiresAt: row.expiresAt.toISOString() } : {}) } });
    const { permissions: p, serverIds: s, readOnly, allowedIps } = this.tokenDto(row);
    return { id: row.id, name: row.name, prefix: row.prefix, expiresAt: row.expiresAt, permissions: p, serverIds: s, readOnly, allowedIps, token: raw };
  }

  async revokeToken(adminId: string, id: string, c: ClientInfo) {
    const r = await this.prisma.apiToken.updateMany({ where: { id, adminId, revokedAt: null }, data: { revokedAt: new Date() } });
    if (!r.count) throw new NotFoundException('Token not found');
    await this.audit.record({ adminId, action: 'token.revoke', targetType: 'api_token', targetId: id, ip: c.ip });
  }

  /** Used by the CLI to bootstrap the first administrator. Fails if any admin already exists unless `force`. */
  async createAdmin(username: string, password: string, opts: { allowIfExists?: boolean } = {}) {
    this.assertPasswordPolicy(password);
    if (!/^[a-z0-9_.-]{3,32}$/i.test(username)) throw new BadRequestException('A username has 3 to 32 characters: letters, digits, underscore, dot or hyphen');
    if (!opts.allowIfExists && (await this.prisma.admin.count()) > 0) throw new ForbiddenException('An administrator already exists');
    const first = (await this.prisma.admin.count()) === 0;
    const admin = await this.prisma.admin.create({ data: { username: username.toLowerCase(), passwordHash: await this.hashPassword(password), isOwner: first } });
    await this.audit.record({ adminId: admin.id, action: 'admin.create', targetType: 'admin', targetId: admin.id, metadata: { via: 'cli' } });
    return admin;
  }

  /**
   * Host-side recovery for an administrator who lost the password and the 2FA device (used by `cli reset-admin`, which needs
   * shell access to the panel machine). Sets a new password, turns 2FA off, clears the lockout and signs the account out everywhere
   * (sessions, API tokens and passkeys). The account's permissions are unchanged. Audited as via "cli".
   */
  async resetAdminFromCli(username: string, password: string) {
    this.assertPasswordPolicy(password);
    const admin = await this.prisma.admin.findUnique({ where: { username: username.toLowerCase() } });
    if (!admin) throw new NotFoundException(`No administrator named "${username}"`);
    const now = new Date();
    await this.prisma.$transaction([
      this.prisma.admin.update({ where: { id: admin.id }, data: { passwordHash: await this.hashPassword(password), totpEnabled: false, totpSecretEnc: null, totpLastStep: null, recoveryCodes: [], failedLogins: 0, lockedUntil: null, disabled: false } }),
      this.prisma.session.updateMany({ where: { adminId: admin.id, revokedAt: null }, data: { revokedAt: now } }),
      this.prisma.apiToken.updateMany({ where: { adminId: admin.id, revokedAt: null }, data: { revokedAt: now } }),
      this.prisma.passkey.deleteMany({ where: { adminId: admin.id } }),
    ]);
    await this.audit.record({ adminId: admin.id, action: 'admin.reset', targetType: 'admin', targetId: admin.id, metadata: { via: 'cli', twoFactorCleared: admin.totpEnabled } });
    return { username: admin.username, twoFactorCleared: admin.totpEnabled };
  }

  static hashToken(t: string) {
    return createHash('sha256').update(t).digest('hex');
  }
}
