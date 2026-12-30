import { Controller, Get, Query, Req, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiCookieAuth, ApiTags } from '@nestjs/swagger';
import type { Prisma } from '@prisma/client';
import type { Response } from 'express';
import { AccessService } from '../access/access.service';
import { PrismaService } from '../prisma/prisma.service';
import { AuthedRequest } from '../common/http';
import { AuditService } from './audit.service';
import { AuditFilter, AuditListQuery, auditWhere, csvCell } from './audit.query';

const EXPORT_LIMIT = 50_000;
const BATCH = 1000;

@ApiTags('audit')
@ApiCookieAuth() @ApiBearerAuth()
@Controller('audit-logs')
export class AuditController {
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService, private readonly access: AccessService) {}

  /** An administrator limited to some servers reads what happened to those, and what they did themselves. */
  private async scope(req: AuthedRequest): Promise<Prisma.AuditLogWhereInput> {
    const visible = await this.access.visibleServerIds(req.access!);
    const dbs = await this.access.visibleDatabaseIds(req.access!);
    // what happened to databases they may not use is left out, except what they did themselves
    const noOtherDbs: Prisma.AuditLogWhereInput = dbs ? { OR: [{ adminId: req.access!.adminId }, { targetType: null }, { targetType: { not: 'database' } }, { targetId: { in: dbs } }] } : {};
    if (!visible) return noOtherDbs;
    const tasks = await this.prisma.scheduledTask.findMany({ where: { serverId: { in: visible } }, select: { id: true } });
    return { OR: [{ adminId: req.access!.adminId }, { targetType: 'server', targetId: { in: visible } }, { targetType: 'task', targetId: { in: tasks.map((t) => t.id) } }] };
  }

  @Get()
  async list(@Query() q: AuditListQuery, @Req() req: AuthedRequest) {
    const where = { AND: [auditWhere(q), await this.scope(req)] };
    const [items, total] = await Promise.all([
      this.prisma.auditLog.findMany({ where, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], skip: (q.page - 1) * q.pageSize, take: q.pageSize, include: { admin: { select: { username: true } } } }),
      this.prisma.auditLog.count({ where }),
    ]);
    return { items, page: q.page, pageSize: q.pageSize, total };
  }

  /** Values for the filter drop-downs. */
  @Get('facets')
  async facets(@Req() req: AuthedRequest) {
    const scope = await this.scope(req);
    const [actions, admins, targetTypes] = await Promise.all([
      // groupBy runs in the database; Prisma's `distinct` would load the whole log to pick the values out of it
      this.prisma.auditLog.groupBy({ by: ['action'], where: scope, orderBy: { action: 'asc' }, take: 500 }),
      this.prisma.admin.findMany({ ...(Object.keys(scope).length ? { where: { auditLogs: { some: scope } } } : {}), select: { username: true }, orderBy: { username: 'asc' }, take: 500 }),
      this.prisma.auditLog.groupBy({ by: ['targetType'], where: { AND: [scope, { targetType: { not: null } }] }, orderBy: { targetType: 'asc' }, take: 100 }),
    ]);
    return { actions: actions.map((a) => a.action), admins: admins.map((a) => a.username), targetTypes: targetTypes.map((t) => t.targetType as string) };
  }

  /** CSV of everything matching the filters (newest first, at most 50,000 rows). The export itself is audited. */
  @Get('export')
  async export(@Query() f: AuditFilter, @Req() req: AuthedRequest, @Res() res: Response) {
    const where = { AND: [auditWhere(f), await this.scope(req)] };
    await this.audit.record({ adminId: req.auth!.adminId, action: 'audit.export', targetType: 'audit_log', ip: req.ip ?? null, metadata: JSON.parse(JSON.stringify(f)) });
    res.status(200);
    res.setHeader('content-type', 'text/csv; charset=utf-8');
    res.setHeader('content-disposition', `attachment; filename="enderite-audit-${new Date().toISOString().slice(0, 10)}.csv"`);
    res.setHeader('cache-control', 'no-store');
    res.write('time,administrator,action,success,target type,target id,ip address,details,api key,api key id\r\n');
    let cursor: { id: string } | undefined;
    let sent = 0;
    while (sent < EXPORT_LIMIT) {
      const rows = await this.prisma.auditLog.findMany({
        where, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: Math.min(BATCH, EXPORT_LIMIT - sent),
        ...(cursor ? { cursor, skip: 1 } : {}), include: { admin: { select: { username: true } } },
      });
      if (!rows.length) break;
      res.write(rows.map((r) => [r.createdAt.toISOString(), r.admin?.username ?? '', r.action, r.success ? 'yes' : 'no', r.targetType, r.targetId, r.ip, r.metadata, r.tokenName, r.tokenId].map(csvCell).join(',')).join('\r\n') + '\r\n');
      sent += rows.length;
      cursor = { id: rows[rows.length - 1]!.id };
      if (rows.length < BATCH) break;
    }
    res.end();
  }
}
