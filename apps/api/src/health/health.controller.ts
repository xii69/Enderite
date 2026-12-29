import { Controller, Get, Logger, Req, ServiceUnavailableException } from '@nestjs/common';
import { ApiBearerAuth, ApiCookieAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AccessService } from '../access/access.service';
import { AuthedRequest, Public } from '../common/http';
import { PrismaService } from '../prisma/prisma.service';
import { RedisService } from '../redis/redis.service';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { PanelHealthService } from './panel-health.service';

/** From apps/api/package.json (two levels above src/health and dist/health), the single source of the version. */
export const API_VERSION: string = (JSON.parse(readFileSync(join(__dirname, '..', '..', 'package.json'), 'utf8')) as { version: string }).version;

@ApiTags('health')
@Controller('health')
export class HealthController {
  private readonly log = new Logger(HealthController.name);
  constructor(private readonly prisma: PrismaService, private readonly redis: RedisService, private readonly panel: PanelHealthService, private readonly access: AccessService) {}

  @Public() @Get()
  async health() {
    const checks: Record<string, 'ok' | string> = {};
    // This route is public: the caller learns only whether the panel is up. Which part failed, and why, goes to the log
    // (driver errors name hosts, users and databases); the version is for signed-in administrators (Settings, API docs).
    try { await this.prisma.$queryRaw`SELECT 1`; checks.database = 'ok'; } catch (e) { checks.database = 'unavailable'; this.log.error(`health: database: ${(e as Error).message}`); }
    try { await this.redis.client.ping(); checks.redis = 'ok'; } catch (e) { checks.redis = 'unavailable'; this.log.error(`health: redis: ${(e as Error).message}`); }
    const healthy = Object.values(checks).every((v) => v === 'ok');
    if (!healthy) throw new ServiceUnavailableException({ status: 'degraded' });
    return { status: 'ok' };
  }

  /** The detailed report for administrators: nodes, disks, backups and certificates. (The public route above only says whether the panel itself is up.) */
  @Get('panel') @ApiCookieAuth() @ApiBearerAuth() @ApiOperation({ summary: 'Things worth a look: offline or outdated nodes, full disks, failing backups, certificates about to expire' })
  async report(@Req() req: AuthedRequest) { return this.panel.report(await this.access.visibleServerIds(req.access!)); }
}
