import { AccessService } from '../../access/access.service';
import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Put, Query, Req, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiConsumes, ApiCookieAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { IsBoolean, IsOptional, IsString, MaxLength } from 'class-validator';
import { Transform } from 'class-transformer';
import type { Request, Response } from 'express';
import { createReadStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { AuthContext, AuthedRequest, CurrentAuth } from '../../common/http';
import { InstancesService } from '../instances.service';
import { DbTasksService } from '../tasks.service';
import { BackupNowDto, ConfirmDto, CreateInstanceDto, LockDto, PowerDto, ScheduleDto, UpdateInstanceDto } from '../databases.dto';
import { RedisDataService } from './redis.service';
import {
  RedisCommandDto, DbIndexQuery, DeleteKeysDto, FlushDto, ImportRedisLiveDto, KeyQuery, ProbeRedisDto, RedisBackupDto, RedisExportQuery, RedisRestoreDto, RedisUploadQuery, RedisRenameDto, ScanQuery, TtlDto, WriteKeyDto,
} from './redis.dto';

const asBool = ({ value }: { value: unknown }) => value === true || value === 'true' || value === '1';
class PurgeQuery { @IsOptional() @Transform(asBool) @IsBoolean() purge?: boolean; @IsOptional() @IsString() @MaxLength(128) confirm?: string }
class LogQuery { @IsOptional() @IsString() tail?: string }
void BackupNowDto; void ConfirmDto;

@ApiTags('redis') @ApiCookieAuth() @ApiBearerAuth()
@Controller('redis')
export class RedisController {
  constructor(private readonly inst: InstancesService, private readonly data: RedisDataService, private readonly tasks: DbTasksService, private readonly access: AccessService) {}
  private chk(id: string) { return this.inst.row(id, 'REDIS'); }

  // ── instances ──
  @Get() @ApiOperation({ summary: 'Redis instances: ones Enderite runs and ones it is connected to.' })
  async list(@Req() req: AuthedRequest) { return { instances: await this.inst.list('REDIS', await this.access.visibleDatabaseIds(req.access!)), defaults: this.inst.defaults('REDIS') }; }
  @Post() @HttpCode(201) create(@Body() dto: CreateInstanceDto, @CurrentAuth() a: AuthContext, @Req() req: AuthedRequest) { return this.inst.create('REDIS', dto, a.adminId, req.ip ?? null); }
  @Get(':id') get(@Param('id', ParseUUIDPipe) id: string) { return this.inst.get(id, 'REDIS'); }
  @Patch(':id') update(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateInstanceDto, @CurrentAuth() a: AuthContext, @Req() req: AuthedRequest) { return this.inst.update(id, 'REDIS', dto, a.adminId, req.ip ?? null); }
  @Post(':id/power') @HttpCode(200) power(@Param('id', ParseUUIDPipe) id: string, @Body() dto: PowerDto, @CurrentAuth() a: AuthContext, @Req() req: AuthedRequest) { return this.inst.power(id, 'REDIS', dto.action, a.adminId, req.ip ?? null); }
  @Get(':id/logs') logs(@Param('id', ParseUUIDPipe) id: string, @Query() q: LogQuery) { return this.inst.logs(id, 'REDIS', Number(q.tail) || 200); }
  @Get(':id/connection') async connection(@Param('id', ParseUUIDPipe) id: string, @Req() req: AuthedRequest) { return this.inst.connection(id, 'REDIS', await this.access.visibleServerIds(req.access!)); }
  @Get(':id/admin-credentials') adminCredentials(@Param('id', ParseUUIDPipe) id: string, @CurrentAuth() a: AuthContext, @Req() req: AuthedRequest) { return this.inst.adminCredentials(id, 'REDIS', a.adminId, req.ip ?? null); }
  @Delete(':id') @HttpCode(204) async remove(@Param('id', ParseUUIDPipe) id: string, @Query() q: PurgeQuery, @CurrentAuth() a: AuthContext, @Req() req: AuthedRequest) {
    await this.inst.remove(id, 'REDIS', !!q.purge, q.confirm, a.adminId, req.ip ?? null);
    await this.tasks.purgeFiles(id);
  }

  // ── dashboard, keys, console ──
  @Get(':id/info') info(@Param('id', ParseUUIDPipe) id: string) { return this.data.info(id); }
  @Get(':id/keys') scan(@Param('id', ParseUUIDPipe) id: string, @Query() q: ScanQuery) { return this.data.scan(id, q); }
  @Get(':id/key') read(@Param('id', ParseUUIDPipe) id: string, @Query() q: KeyQuery) { return this.data.read(id, q.db, q.key, q.offset ?? '0', q.count ?? 100); }
  @Post(':id/keys') @HttpCode(200) @ApiOperation({ summary: 'Create a key (give "type") or change one element of an existing key (give "op").' })
  write(@Param('id', ParseUUIDPipe) id: string, @Body() dto: WriteKeyDto, @CurrentAuth() a: AuthContext, @Req() req: AuthedRequest) { return this.data.write(id, dto, a.adminId, req.ip ?? null); }
  @Post(':id/keys/delete') @HttpCode(200) removeKeys(@Param('id', ParseUUIDPipe) id: string, @Body() dto: DeleteKeysDto, @CurrentAuth() a: AuthContext, @Req() req: AuthedRequest) { return this.data.remove(id, dto, a.adminId, req.ip ?? null); }
  @Post(':id/keys/ttl') @HttpCode(204) async ttl(@Param('id', ParseUUIDPipe) id: string, @Body() dto: TtlDto, @CurrentAuth() a: AuthContext, @Req() req: AuthedRequest) { await this.data.ttl(id, dto, a.adminId, req.ip ?? null); }
  @Post(':id/keys/rename') @HttpCode(204) async rename(@Param('id', ParseUUIDPipe) id: string, @Body() dto: RedisRenameDto, @CurrentAuth() a: AuthContext, @Req() req: AuthedRequest) { await this.data.rename(id, dto, a.adminId, req.ip ?? null); }
  @Post(':id/flush') @HttpCode(200) @ApiOperation({ summary: 'Delete every key of one database. Needs the instance name as confirmation.' })
  flush(@Param('id', ParseUUIDPipe) id: string, @Body() dto: FlushDto, @CurrentAuth() a: AuthContext, @Req() req: AuthedRequest) { return this.data.flush(id, dto.db, dto.confirm, a.adminId, req.ip ?? null); }
  @Post(':id/command') @HttpCode(200) @ApiOperation({ summary: 'Run one Redis command (audited). Commands that change the server itself are refused.' })
  command(@Param('id', ParseUUIDPipe) id: string, @Body() dto: RedisCommandDto, @CurrentAuth() a: AuthContext, @Req() req: AuthedRequest) { return this.data.command(id, dto, a.adminId, req.ip ?? null); }

  // ── import / export ──
  @Post('probe') @HttpCode(200) probe(@Body() dto: ProbeRedisDto) { return this.data.probe(dto); }
  @Post(':id/import/live') @HttpCode(202) importLive(@Param('id', ParseUUIDPipe) id: string, @Body() dto: ImportRedisLiveDto, @CurrentAuth() a: AuthContext, @Req() req: AuthedRequest) { return this.data.importLive(id, dto, a.adminId, req.ip ?? null); }
  @Post(':id/import/file') @HttpCode(202) @ApiConsumes('application/octet-stream') @ApiOperation({ summary: 'Import an Enderite Redis export (.jsonl or .jsonl.gz; raw body) into ?db=.' })
  importFile(@Param('id', ParseUUIDPipe) id: string, @Query() q: RedisUploadQuery, @CurrentAuth() a: AuthContext, @Req() req: Request & AuthedRequest) { return this.data.importUpload(id, q.db, q.overwrite, req, q.name, a.adminId, req.ip ?? null); }
  @Get(':id/export') async export(@Param('id', ParseUUIDPipe) id: string, @Query() q: RedisExportQuery, @Res() res: Response, @CurrentAuth() a: AuthContext, @Req() req: AuthedRequest) {
    res.setHeader('Content-Type', 'application/gzip'); res.setHeader('Content-Disposition', `attachment; filename="db${q.db ?? 0}.jsonl.gz"`);
    try { await this.data.exportTo(id, q.db, res); } catch (e) { if (!res.headersSent) throw e; res.destroy(e as Error); }
    await this.tasks.auditExport(id, `db${q.db ?? 0}`, a.adminId, req.ip ?? null);
  }

  // ── tasks, backups, schedules ──
  @Get(':id/tasks') async listTasks(@Param('id', ParseUUIDPipe) id: string) { await this.chk(id); return this.tasks.listTasks(id); }
  @Get(':id/tasks/:taskId') async task(@Param('id', ParseUUIDPipe) id: string, @Param('taskId', ParseUUIDPipe) t: string) { await this.chk(id); return this.tasks.getTask(id, t); }
  @Post(':id/tasks/:taskId/cancel') @HttpCode(200) async cancel(@Param('id', ParseUUIDPipe) id: string, @Param('taskId', ParseUUIDPipe) t: string) { await this.chk(id); return this.tasks.cancel(id, t); }
  @Get(':id/backups') async backups(@Param('id', ParseUUIDPipe) id: string) { await this.chk(id); return this.tasks.listBackups(id); }
  @Post(':id/backups') @HttpCode(202) async backupNow(@Param('id', ParseUUIDPipe) id: string, @Body() dto: RedisBackupDto, @CurrentAuth() a: AuthContext, @Req() req: AuthedRequest) { await this.chk(id); return this.tasks.backupNow(id, dto.databases?.map((d) => `db${d}`), a.adminId, 'manual', req.ip ?? null); }
  @Post(':id/backups/restore') @HttpCode(202) async restore(@Param('id', ParseUUIDPipe) id: string, @Body() dto: RedisRestoreDto, @CurrentAuth() a: AuthContext, @Req() req: AuthedRequest) { await this.chk(id); return this.tasks.restoreRedis(id, dto.backupId, dto.targetDb, dto.overwrite, a.adminId, req.ip ?? null); }
  @Get(':id/backups/:backupId/download') async download(@Param('id', ParseUUIDPipe) id: string, @Param('backupId', ParseUUIDPipe) b: string, @Res() res: Response) {
    await this.chk(id);
    const f = await this.tasks.backupFile(id, b);
    res.setHeader('Content-Type', 'application/gzip'); res.setHeader('Content-Length', String(f.size)); res.setHeader('Content-Disposition', `attachment; filename="${f.name}"`);
    await pipeline(createReadStream(f.path), res);
  }
  @Patch(':id/backups/:backupId') async lock(@Param('id', ParseUUIDPipe) id: string, @Param('backupId', ParseUUIDPipe) b: string, @Body() dto: LockDto) { await this.chk(id); return this.tasks.setLocked(id, b, dto.locked); }
  @Delete(':id/backups/:backupId') @HttpCode(204) async deleteBackup(@Param('id', ParseUUIDPipe) id: string, @Param('backupId', ParseUUIDPipe) b: string, @CurrentAuth() a: AuthContext, @Req() req: AuthedRequest) { await this.chk(id); await this.tasks.deleteBackup(id, b, a.adminId, req.ip ?? null); }
  @Get(':id/schedules') async schedules(@Param('id', ParseUUIDPipe) id: string) { await this.chk(id); return this.tasks.listSchedules(id); }
  @Post(':id/schedules') @HttpCode(201) async createSchedule(@Param('id', ParseUUIDPipe) id: string, @Body() dto: ScheduleDto, @CurrentAuth() a: AuthContext, @Req() req: AuthedRequest) { await this.chk(id); return this.tasks.createSchedule(id, dto, a.adminId, req.ip ?? null); }
  @Put(':id/schedules/:scheduleId') async updateSchedule(@Param('id', ParseUUIDPipe) id: string, @Param('scheduleId', ParseUUIDPipe) s: string, @Body() dto: ScheduleDto, @CurrentAuth() a: AuthContext, @Req() req: AuthedRequest) { await this.chk(id); return this.tasks.updateSchedule(id, s, dto, a.adminId, req.ip ?? null); }
  @Delete(':id/schedules/:scheduleId') @HttpCode(204) async deleteSchedule(@Param('id', ParseUUIDPipe) id: string, @Param('scheduleId', ParseUUIDPipe) s: string, @CurrentAuth() a: AuthContext, @Req() req: AuthedRequest) { await this.chk(id); await this.tasks.deleteSchedule(id, s, a.adminId, req.ip ?? null); }
}
void DbIndexQuery;
