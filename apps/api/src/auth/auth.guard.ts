import { CanActivate, ExecutionContext, ForbiddenException, Inject, Injectable, UnauthorizedException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { PrismaService } from '../prisma/prisma.service';
import { CryptoService } from '../common/crypto.service';
import { ALLOW_PARTIAL_MFA, AuthedRequest, IS_PUBLIC, SESSION_COOKIE } from '../common/http';
import { ENV, Env } from '../config/env';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * Global guard. Accepts either an httpOnly session cookie (browser; CSRF + Origin enforced on unsafe methods)
 * or `Authorization: Bearer end_…` (API tokens; not CSRF-able because the credential is never sent automatically).
 */
@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly prisma: PrismaService,
    private readonly crypto: CryptoService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const targets = [ctx.getHandler(), ctx.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, targets)) return true;
    const allowPartial = !!this.reflector.getAllAndOverride<boolean>(ALLOW_PARTIAL_MFA, targets);
    const req = ctx.switchToHttp().getRequest<AuthedRequest>();

    const bearer = req.headers.authorization?.startsWith('Bearer ') ? req.headers.authorization.slice(7).trim() : null;
    if (bearer) return this.viaToken(req, bearer);

    const cookie = (req.cookies as Record<string, string> | undefined)?.[SESSION_COOKIE];
    if (!cookie) throw new UnauthorizedException('Authentication required');
    return this.viaSession(req, cookie, allowPartial);
  }

  private async viaToken(req: AuthedRequest, raw: string) {
    const t = await this.prisma.apiToken.findUnique({ where: { tokenHash: this.crypto.sha256(raw) }, include: { admin: true } });
    if (!t || t.revokedAt || (t.expiresAt && t.expiresAt < new Date())) throw new UnauthorizedException('Invalid API token');
    if (!t.lastUsedAt || Date.now() - t.lastUsedAt.getTime() > 60_000) {
      await this.prisma.apiToken.update({ where: { id: t.id }, data: { lastUsedAt: new Date() } });
    }
    req.auth = { adminId: t.adminId, username: t.admin.username, via: 'token', tokenId: t.id, mfaVerified: true };
    return true;
  }

  private async viaSession(req: AuthedRequest, raw: string, allowPartial: boolean) {
    const s = await this.prisma.session.findUnique({ where: { tokenHash: this.crypto.sha256(raw) }, include: { admin: true } });
    if (!s || s.revokedAt || s.expiresAt < new Date()) throw new UnauthorizedException('Session expired');
    if (!s.mfaVerified && !allowPartial) throw new UnauthorizedException('Two-factor verification required');

    if (!SAFE_METHODS.has(req.method)) {
      const origin = req.headers.origin;
      if (origin && origin !== this.env.panelOrigin) throw new ForbiddenException('Origin not allowed');
      const sent = req.headers['x-csrf-token'];
      const expected = this.crypto.hmacHex(s.csrfSecret, 'enderite-csrf-v1');
      if (typeof sent !== 'string' || !this.crypto.safeEqual(sent, expected)) throw new ForbiddenException('Invalid CSRF token');
    }
    if (Date.now() - s.lastUsedAt.getTime() > 60_000) {
      await this.prisma.session.update({ where: { id: s.id }, data: { lastUsedAt: new Date() } });
    }
    req.auth = { adminId: s.adminId, username: s.admin.username, via: 'session', sessionId: s.id, mfaVerified: s.mfaVerified };
    return true;
  }
}
