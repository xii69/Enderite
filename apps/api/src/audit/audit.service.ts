import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { ActingKey, actingKey } from '../common/request-context';

export interface AuditEntry {
  adminId?: string | null;
  action: string;
  targetType?: string;
  targetId?: string;
  ip?: string | null;
  userAgent?: string | null;
  metadata?: Prisma.InputJsonValue;
  success?: boolean;
  /** the API key, when it is not the one the current request came with */
  key?: ActingKey;
}

@Injectable()
export class AuditService {
  private readonly log = new Logger('Audit');
  constructor(private readonly prisma: PrismaService) {}

  /** Audit failures must be visible: they are logged loudly, never swallowed. */
  async record(e: AuditEntry): Promise<void> {
    const key = e.key ?? actingKey();
    try {
      await this.prisma.auditLog.create({
        data: {
          adminId: e.adminId ?? null,
          action: e.action,
          targetType: e.targetType,
          targetId: e.targetId,
          ip: e.ip ?? null,
          userAgent: e.userAgent?.slice(0, 300) ?? null,
          metadata: e.metadata,
          success: e.success ?? true,
          tokenId: key?.id ?? null,
          tokenName: key?.name ?? null,
        },
      });
    } catch (err) {
      this.log.error(`Failed to write audit log for ${e.action}: ${(err as Error).message}`);
    }
  }
}
