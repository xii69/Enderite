import { Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiCookieAuth, ApiOperation, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { IsOptional, Matches } from 'class-validator';
import { AuthedRequest } from '../common/http';
import { SoftwareUpdateService } from './software-update.service';

export class UpdateCheckQuery { @ApiPropertyOptional({ description: 'Also report what updating to this Minecraft version would change' }) @IsOptional() @Matches(/^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$/) target?: string; }

@ApiTags('servers') @ApiCookieAuth() @ApiBearerAuth()
@Controller('servers/:id')
export class SoftwareUpdateController {
  constructor(private readonly updates: SoftwareUpdateService) {}

  @Get('software-update') @ApiOperation({ summary: 'Newer builds and versions of this server\'s software, what a version change would do to Java and plugins, and whether a rollback is possible' })
  check(@Param('id', ParseUUIDPipe) id: string, @Query() q: UpdateCheckQuery) { return this.updates.check(id, q.target); }

  @Post('install/rollback') @HttpCode(200) @ApiOperation({ summary: 'Put back the jar that the last update replaced' })
  rollback(@Param('id', ParseUUIDPipe) id: string, @Req() req: AuthedRequest) { return this.updates.rollback(id, req.access!.adminId, req.ip ?? null); }
}
