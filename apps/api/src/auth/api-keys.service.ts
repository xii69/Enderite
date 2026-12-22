import { ForbiddenException, HttpException, HttpStatus, Inject, Injectable, UnauthorizedException } from '@nestjs/common';
import type { ApiToken } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { CryptoService } from '../common/crypto.service';
import { AuditService } from '../audit/audit.service';
import { ENV, Env } from '../config/env';
import { parseIp, parseRange, RangeSet } from '../access/ip-policy';
import type { KeyLimits } from '../access/access.service';

const WINDOW_MS = 60_000;
const DENIED_EVERY_MS = 600_000;

export function limitsOf(t: ApiToken): KeyLimits {
  return {
    id: t.id, name: t.name, readOnly: t.readOnly,
    permissions: t.allPermissions ? null : new Set(t.permissions),
    serverIds: t.allServers ? null : new Set(t.serverIds),
    narrowed: t.readOnly || !t.allPermissions || !t.allServers,
  };
}

/** True when the key has no address list, or the address is on it. An address that cannot be read is refused. */
export function addressAllowed(allowed: string[], ip: string | null | undefined): boolean {
  if (!allowed.length) return true;
  const a = ip ? parseIp(ip) : null;
  if (!a) return false;
  const set = new RangeSet();
  for (const e of allowed) { const r = parseRange(e); if (r) set.add(r); }
  return set.has(a);
}

/** Checks API keys for everything that accepts one: the HTTP API, the live console and the API description. */
@Injectable()
export class ApiKeysService {
  private readonly windows = new Map<string, { from: number; count: number }>();
  private readonly denied = new Map<string, number>();

  constructor(private readonly prisma: PrismaService, private readonly crypto: CryptoService, private readonly audit: AuditService, @Inject(ENV) private readonly env: Env) {}

  /** Finds the key and checks that it is valid, used from an allowed address, and within its rate limit. Throws 401, 403 or 429. */
  async authenticate(raw: string, ip: string | null): Promise<{ adminId: string; username: string; adminDisabled: boolean; limits: KeyLimits }> {
    const t = await this.prisma.apiToken.findUnique({ where: { tokenHash: this.crypto.sha256(raw) }, include: { admin: true } });
    if (!t || t.revokedAt || (t.expiresAt && t.expiresAt < new Date())) throw new UnauthorizedException('Invalid API token');
    if (!addressAllowed(t.allowedIps, ip)) {
      this.noteDenied(t, ip);
      throw new ForbiddenException('This API key cannot be used from this address');
    }
    this.count(t.id);
    if (!t.lastUsedAt || Date.now() - t.lastUsedAt.getTime() > 60_000) {
      await this.prisma.apiToken.updateMany({ where: { id: t.id }, data: { lastUsedAt: new Date() } });
    }
    return { adminId: t.adminId, username: t.admin.username, adminDisabled: t.admin.disabled, limits: limitsOf(t) };
  }

  /** The limits of a key that is still valid (not revoked, not expired), or null. `ip` is checked when it is given. */
  async stillValid(id: string, ip?: string | null): Promise<KeyLimits | null> {
    const t = await this.prisma.apiToken.findUnique({ where: { id } });
    if (!t || t.revokedAt || (t.expiresAt && t.expiresAt < new Date())) return null;
    if (ip !== undefined && !addressAllowed(t.allowedIps, ip)) return null;
    return limitsOf(t);
  }

  /** Counts one request in the key's current minute. In memory: one API process serves the panel, and Redis being down must not stop keys. */
  private count(id: string) {
    const max = this.env.apiKeyRatePerMinute;
    if (!max) return;
    const now = Date.now();
    let w = this.windows.get(id);
    if (!w || now - w.from >= WINDOW_MS) {
      if (this.windows.size > 1000) for (const [k, v] of this.windows) if (now - v.from >= WINDOW_MS) this.windows.delete(k);
      w = { from: now, count: 0 };
      this.windows.set(id, w);
    }
    w.count++;
    if (w.count > max) {
      const wait = Math.max(1, Math.ceil((w.from + WINDOW_MS - now) / 1000));
      throw new HttpException({ statusCode: 429, message: `This API key has made more than ${max} requests in a minute. Try again in ${wait} second(s).`, retryAfter: wait }, HttpStatus.TOO_MANY_REQUESTS);
    }
  }

  /** One audit entry per key and address in 10 minutes: enough to notice a stolen key, not enough to fill the log. */
  private noteDenied(t: ApiToken, ip: string | null) {
    const k = `${t.id} ${ip}`;
    const now = Date.now();
    if ((this.denied.get(k) ?? 0) > now - DENIED_EVERY_MS) return;
    if (this.denied.size > 5000) this.denied.clear();
    this.denied.set(k, now);
    void this.audit.record({ adminId: t.adminId, action: 'token.ip_denied', targetType: 'api_token', targetId: t.id, ip, success: false, key: { id: t.id, name: t.name } });
  }
}
