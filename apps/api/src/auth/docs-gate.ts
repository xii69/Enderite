import { HttpException } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import { PrismaService } from '../prisma/prisma.service';
import { CryptoService } from '../common/crypto.service';
import { ApiKeysService } from './api-keys.service';
import { SESSION_COOKIE } from '../common/http';

/** The interactive API description (Swagger UI and its JSON/YAML), served outside Nest's guards. */
export const DOCS_PATH = /^\/api\/docs(?:[-/.]|$)/;

/**
 * Only signed-in administrators may read the API description: it is a map of every route, which a stranger
 * who can reach the panel has no need for. Accepts the same credentials as the API itself: a session cookie whose two-factor step
 * is done, or an API token. Disabled accounts, expired and revoked credentials are refused. Read-only, so no CSRF check.
 */
export function docsGate(prisma: PrismaService, crypto: CryptoService, keys: ApiKeysService) {
  const ok = async (req: Request): Promise<boolean> => {
    const h = req.headers.authorization;
    const bearer = h?.startsWith('Bearer ') ? h.slice(7).trim() : '';
    const now = new Date();
    if (bearer) {
      return keys.authenticate(bearer, req.ip ?? null).then((k) => !k.adminDisabled, (e) => { if (e instanceof HttpException) return false; throw e; });
    }
    const cookie = (req.cookies as Record<string, string> | undefined)?.[SESSION_COOKIE];
    if (!cookie) return false;
    const s = await prisma.session.findUnique({ where: { tokenHash: crypto.sha256(cookie) }, include: { admin: true } });
    return !!s && !s.revokedAt && s.expiresAt >= now && s.mfaVerified && !s.admin.disabled;
  };
  return (req: Request, res: Response, next: NextFunction) => {
    if (!DOCS_PATH.test(req.path)) return next();
    ok(req).then((allowed) => {
      if (allowed) return next();
      res.status(401).type('text/plain').send('Sign in to the panel first: the API description is only shown to signed-in administrators.');
    }, next);
  };
}
