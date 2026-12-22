import { Controller, Get, Query, Req, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiCookieAuth, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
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
  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService) {}

  @Get()
  async list(@Query() q: AuditListQuery) {
    const where = auditWhere(q);
    const [items, total] = await Promise.all([
      this.prisma.auditLog.findMany({ where, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], skip: (q.page - 1) * q.pageSize, take: q.pageSize, include: { admin: { select: { username: true } } } }),
      this.prisma.auditLog.count({ where }),
    ]);
    return { items, page: q.page, pageSize: q.pageSize, total };
  }

  /** Values for the filter drop-downs. */
  @Get('facets')
  async facets() {
    const [actions, admins, targetTypes] = await Promise.all([
      this.prisma.auditLog.findMany({ distinct: ['action'], select: { action: true }, orderBy: { action: 'asc' }, take: 500 }),
      this.prisma.admin.findMany({ select: { username: true }, orderBy: { username: 'asc' }, take: 500 }),
      this.prisma.auditLog.findMany({ distinct: ['targetType'], where: { targetType: { not: null } }, select: { targetType: true }, orderBy: { targetType: 'asc' }, take: 100 }),
    ]);
    return { actions: actions.map((a) => a.action), admins: admins.map((a) => a.username), targetTypes: targetTypes.map((t) => t.targetType as string) };
  }

  /** CSV of everything matching the filters (newest first, at most 50,000 rows). The export itself is audited. */
  @Get('export')
  async export(@Query() f: AuditFilter, @Req() req: AuthedRequest, @Res() res: Response) {
    const where = auditWhere(f);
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
