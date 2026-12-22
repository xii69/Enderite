import type { Request } from 'express';
import type { Access, KeyLimits } from '../access/access.service';
import { createParamDecorator, ExecutionContext, SetMetadata } from '@nestjs/common';

export interface AuthContext {
  adminId: string;
  username: string;
  via: 'session' | 'token';
  sessionId?: string;
  tokenId?: string;
  /** what the API key is limited to (only with via 'token') */
  key?: KeyLimits;
  mfaVerified: boolean;
}
export type AuthedRequest = Request & { auth?: AuthContext; access?: Access };

export const IS_PUBLIC = 'isPublic';
export const Public = () => SetMetadata(IS_PUBLIC, true);
/** Allows a session that has passed the password step but not yet TOTP. */
export const ALLOW_PARTIAL_MFA = 'allowPartialMfa';
export const AllowPartialMfa = () => SetMetadata(ALLOW_PARTIAL_MFA, true);

export const CurrentAuth = createParamDecorator((_d: unknown, ctx: ExecutionContext): AuthContext => {
  const req = ctx.switchToHttp().getRequest<AuthedRequest>();
  if (!req.auth) throw new Error('CurrentAuth used on an unauthenticated route');
  return req.auth;
});

export const clientIp = (req: Request): string | null => req.ip ?? null;
export const SESSION_COOKIE = 'enderite_session';
