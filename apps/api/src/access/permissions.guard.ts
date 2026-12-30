import { CanActivate, ExecutionContext, ForbiddenException, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ALLOW_PARTIAL_MFA, AuthedRequest, IS_PUBLIC } from '../common/http';
import { AccessService } from './access.service';
import { keyRefusal, ruleFor } from './route-permissions';

/** Runs after AuthGuard. Looks the route up in route-permissions.ts; unknown routes are owner-only. */
@Injectable()
export class PermissionsGuard implements CanActivate {
  constructor(private readonly reflector: Reflector, private readonly access: AccessService) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const targets = [ctx.getHandler(), ctx.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, targets)) return true;
    const req = ctx.switchToHttp().getRequest<AuthedRequest & { route?: { path?: string } }>();
    if (!req.auth) return true; // AuthGuard has already refused unauthenticated requests
    const acc = await this.access.load(req.auth.adminId, req.auth.key ?? null);
    if (!acc) throw new ForbiddenException('This account is disabled');
    req.access = acc;
    if (this.reflector.getAllAndOverride<boolean>(ALLOW_PARTIAL_MFA, targets)) return true;

    const path = (req.route?.path ?? '').replace(/^\/api\/v1/, '').replace(/\/+$/, '') || '/';
    const rule = ruleFor(req.method, path);
    const refusal = acc.key && keyRefusal(rule, acc.key);
    if (refusal) throw new ForbiddenException(refusal);
    const need = rule.need;
    if (need === 'any') return true;
    if (need === 'owner') { if (acc.isOwner) return true; throw new ForbiddenException('Only the owner can do that'); }
    if (!this.access.has(acc, need.perms)) throw new ForbiddenException('You do not have permission to do that');
    // database permissions are further limited to the instances assigned to the administrator
    if (!acc.allDatabases && /^\/(databases|redis)(\/|$)/.test(path)) {
      const id = /^\/(databases|redis)\/:id(\/|$)/.test(path) ? req.params.id : null;
      if (typeof id === 'string' && !(await this.access.canDatabase(acc, id))) throw new ForbiddenException('You do not have access to this database');
      if (req.method === 'POST' && (path === '/databases' || path === '/redis')) throw new ForbiddenException('Only an administrator with access to all databases can add one');
    }
    if (need.server) {
      const id = req.params[need.server];
      if (typeof id === 'string') {
        if (!(await this.access.canServer(acc, id))) throw new ForbiddenException('You do not have access to this server');
        if (!this.access.hasOn(acc, id, need.perms)) throw new ForbiddenException('You do not have permission to do that on this server');
      }
    }
    return true;
  }
}
