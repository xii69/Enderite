import { Body, Controller, Delete, Get, HttpCode, Param, ParseBoolPipe, DefaultValuePipe, ParseUUIDPipe, Patch, Post, Put, Query, Req, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiCookieAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { AuthContext, AuthedRequest, CurrentAuth } from '../common/http';
import { BackupsService } from './backups.service';
import { CreateBackupDto, CreateDestinationDto, RestoreBackupDto, RetentionDto, TestDestinationDto, UpdateBackupDto, UpdateDestinationDto } from './backups.dto';

@ApiTags('backups') @ApiCookieAuth() @ApiBearerAuth()
@Controller()
export class BackupsController {
  constructor(private readonly backups: BackupsService) {}

  // ── destinations ──
  @Get('backup-destinations') @ApiOperation({ summary: 'S3-compatible backup destinations (secrets are never returned).' })
  destinations() { return this.backups.listDestinations(); }

  @Post('backup-destinations') @ApiOperation({ summary: 'Add an S3 destination. The bucket is tested through an online node first.' })
  createDestination(@Body() dto: CreateDestinationDto, @CurrentAuth() a: AuthContext, @Req() req: AuthedRequest) { return this.backups.createDestination(dto, a.adminId, req.ip ?? null); }

  @Patch('backup-destinations/:id')
  updateDestination(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateDestinationDto, @CurrentAuth() a: AuthContext, @Req() req: AuthedRequest) { return this.backups.updateDestination(id, dto, a.adminId, req.ip ?? null); }

  @Delete('backup-destinations/:id') @HttpCode(204)
  async deleteDestination(@Param('id', ParseUUIDPipe) id: string, @CurrentAuth() a: AuthContext, @Req() req: AuthedRequest) { await this.backups.deleteDestination(id, a.adminId, req.ip ?? null); }

  @Post('backup-destinations/:id/test') @HttpCode(200) @ApiOperation({ summary: 'Check credentials and bucket access from a node.' })
  testDestination(@Param('id', ParseUUIDPipe) id: string, @Body() dto: TestDestinationDto) { return this.backups.testDestination(id, dto.nodeId); }

  // ── backups ──
  @Get('servers/:id/backups') @ApiOperation({ summary: 'Backups of a server, newest first, with the retention settings.' })
  list(@Param('id', ParseUUIDPipe) id: string) { return this.backups.list(id); }

  @Post('servers/:id/backups') @HttpCode(202) @ApiOperation({ summary: 'Start a backup (tar.gz of the server directory) on the node and optionally upload it to S3.' })
  create(@Param('id', ParseUUIDPipe) id: string, @Body() dto: CreateBackupDto, @CurrentAuth() a: AuthContext, @Req() req: AuthedRequest) { return this.backups.create(id, dto, a.adminId, req.ip ?? null); }

  @Put('servers/:id/backup-retention') @ApiOperation({ summary: 'Retention: keep the newest N unlocked backups and/or drop those older than D days.' })
  retention(@Param('id', ParseUUIDPipe) id: string, @Body() dto: RetentionDto, @CurrentAuth() a: AuthContext, @Req() req: AuthedRequest) { return this.backups.setRetention(id, dto.backupRetainCount, dto.backupRetainDays, a.adminId, req.ip ?? null); }

  @Patch('servers/:id/backups/:backupId') @ApiOperation({ summary: 'Lock/unlock (locked backups are exempt from retention and cannot be deleted) or rename.' })
  update(@Param('id', ParseUUIDPipe) id: string, @Param('backupId', ParseUUIDPipe) backupId: string, @Body() dto: UpdateBackupDto, @CurrentAuth() a: AuthContext, @Req() req: AuthedRequest) { return this.backups.update(id, backupId, dto, a.adminId, req.ip ?? null); }

  @Post('servers/:id/backups/:backupId/restore') @HttpCode(202) @ApiOperation({ summary: 'Replace the server data with this backup. The server must be stopped; a local safety backup is taken first unless disabled.' })
  restore(@Param('id', ParseUUIDPipe) id: string, @Param('backupId', ParseUUIDPipe) backupId: string, @Body() dto: RestoreBackupDto, @CurrentAuth() a: AuthContext, @Req() req: AuthedRequest) { return this.backups.restore(id, backupId, dto, a.adminId, req.ip ?? null); }

  @Get('servers/:id/backups/:backupId/download') @ApiOperation({ summary: 'Download the archive (only when it is stored on the node).' })
  async download(@Param('id', ParseUUIDPipe) id: string, @Param('backupId', ParseUUIDPipe) backupId: string, @Res() res: Response, @CurrentAuth() a: AuthContext, @Req() req: AuthedRequest) { await this.backups.download(id, backupId, res, a.adminId, req.ip ?? null); }

  @Delete('servers/:id/backups/:backupId') @HttpCode(204)
  async remove(@Param('id', ParseUUIDPipe) id: string, @Param('backupId', ParseUUIDPipe) backupId: string, @Query('force', new DefaultValuePipe(false), ParseBoolPipe) force: boolean, @CurrentAuth() a: AuthContext, @Req() req: AuthedRequest) { await this.backups.remove(id, backupId, a.adminId, req.ip ?? null, force); }
}
