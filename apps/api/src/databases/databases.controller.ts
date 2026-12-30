import { AccessService } from '../access/access.service';
import { BadRequestException, Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Put, Query, Req, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiConsumes, ApiCookieAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { IsBoolean, IsOptional, IsString, Matches, MaxLength } from 'class-validator';
import { Transform } from 'class-transformer';
import type { Request, Response } from 'express';
import { createReadStream } from 'node:fs';
import { pipeline } from 'node:stream/promises';
import { AuthContext, AuthedRequest, CurrentAuth } from '../common/http';
import { DB_NAME_RE } from './sql/mysql';
import { InstancesService } from './instances.service';
import { SqlService } from './sql.service';
import { DbTasksService } from './tasks.service';
import {
  BackupNowDto, BrowseDto, CreateInstanceDto, CreateSqlDatabaseDto, CreateSqlUserDto, DeleteRowsDto, GrantDto, ImportLiveDto, InsertRowDto, LockDto, PowerDto,
  ProbeDto, RestoreDto, RunSqlDto, ScheduleDto, SetSqlPasswordDto, SqlUserRefDto, TableRefQuery, UpdateInstanceDto, UpdateRowDto,
} from './databases.dto';

const asBool = ({ value }: { value: unknown }) => value === true || value === 'true' || value === '1';
class PurgeQuery { @IsOptional() @Transform(asBool) @IsBoolean() purge?: boolean; @IsOptional() @IsString() @MaxLength(128) confirm?: string }
class DbNameQuery { @Matches(DB_NAME_RE) database: string }
class DropDbQuery extends DbNameQuery { @IsOptional() @IsString() @MaxLength(128) confirm?: string }
class ExportQuery extends DbNameQuery { @IsOptional() @Transform(asBool) @IsBoolean() structureOnly?: boolean }
class UserQuery { @IsString() @MaxLength(64) user: string }
class UploadQuery extends DbNameQuery { @IsOptional() @Transform(asBool) @IsBoolean() overwrite?: boolean; @IsString() @MaxLength(255) name: string }
class LogQuery { @IsOptional() @IsString() tail?: string }

@ApiTags('databases') @ApiCookieAuth() @ApiBearerAuth()
@Controller('databases')
export class DatabasesController {
  constructor(private readonly inst: InstancesService, private readonly sql: SqlService, private readonly tasks: DbTasksService, private readonly access: AccessService) {}

  private chk(id: string) { return this.inst.row(id, 'MARIADB'); }

  // ── instances ──
  @Get() @ApiOperation({ summary: 'MariaDB instances: ones Enderite runs and ones it is connected to.' })
  async list(@Req() req: AuthedRequest) { return { instances: await this.inst.list('MARIADB', await this.access.visibleDatabaseIds(req.access!)), defaults: this.inst.defaults('MARIADB') }; }

  @Post() @HttpCode(201) @ApiOperation({ summary: 'Create a managed MariaDB container, or connect to an existing server (hosting: EXTERNAL).' })
  create(@Body() dto: CreateInstanceDto, @CurrentAuth() a: AuthContext, @Req() req: AuthedRequest) { return this.inst.create('MARIADB', dto, a.adminId, req.ip ?? null); }

  @Get(':id') get(@Param('id', ParseUUIDPipe) id: string) { return this.inst.get(id, 'MARIADB'); }
  @Patch(':id') update(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateInstanceDto, @CurrentAuth() a: AuthContext, @Req() req: AuthedRequest) { return this.inst.update(id, 'MARIADB', dto, a.adminId, req.ip ?? null); }
  @Post(':id/power') @HttpCode(200) power(@Param('id', ParseUUIDPipe) id: string, @Body() dto: PowerDto, @CurrentAuth() a: AuthContext, @Req() req: AuthedRequest) { return this.inst.power(id, 'MARIADB', dto.action, a.adminId, req.ip ?? null); }
  @Get(':id/logs') logs(@Param('id', ParseUUIDPipe) id: string, @Query() q: LogQuery) { return this.inst.logs(id, 'MARIADB', Number(q.tail) || 200); }
  @Get(':id/connection') @ApiOperation({ summary: 'How servers reach it: address, port, shared network and the servers already on it.' })
  async connection(@Param('id', ParseUUIDPipe) id: string, @Req() req: AuthedRequest) { return this.inst.connection(id, 'MARIADB', await this.access.visibleServerIds(req.access!)); }
  @Get(':id/admin-credentials') @ApiOperation({ summary: 'Administrator login of a managed instance (audited).' })
  adminCredentials(@Param('id', ParseUUIDPipe) id: string, @CurrentAuth() a: AuthContext, @Req() req: AuthedRequest) { return this.inst.adminCredentials(id, 'MARIADB', a.adminId, req.ip ?? null); }
  @Delete(':id') @HttpCode(204) @ApiOperation({ summary: 'Remove an instance. Managed: the container goes; ?purge=true also deletes its data. Needs ?confirm=<name>.' })
  async remove(@Param('id', ParseUUIDPipe) id: string, @Query() q: PurgeQuery, @CurrentAuth() a: AuthContext, @Req() req: AuthedRequest) {
    await this.inst.remove(id, 'MARIADB', !!q.purge, q.confirm, a.adminId, req.ip ?? null);
    await this.tasks.purgeFiles(id);
  }

  // ── databases and users ──
  @Get(':id/databases') databases(@Param('id', ParseUUIDPipe) id: string) { return this.sql.listDatabases(id); }
  @Get(':id/collations') collations(@Param('id', ParseUUIDPipe) id: string) { return this.sql.collations(id); }
  @Post(':id/databases') @HttpCode(201) createDatabase(@Param('id', ParseUUIDPipe) id: string, @Body() dto: CreateSqlDatabaseDto, @CurrentAuth() a: AuthContext, @Req() req: AuthedRequest) { return this.sql.createDatabase(id, dto, a.adminId, req.ip ?? null); }
  @Delete(':id/databases') @HttpCode(204) async dropDatabase(@Param('id', ParseUUIDPipe) id: string, @Query() q: DropDbQuery, @CurrentAuth() a: AuthContext, @Req() req: AuthedRequest) { await this.sql.dropDatabase(id, q.database, q.confirm, a.adminId, req.ip ?? null); }
  @Get(':id/users') users(@Param('id', ParseUUIDPipe) id: string) { return this.sql.listUsers(id); }
  @Post(':id/users') @HttpCode(201) createUser(@Param('id', ParseUUIDPipe) id: string, @Body() dto: CreateSqlUserDto, @CurrentAuth() a: AuthContext, @Req() req: AuthedRequest) { return this.sql.createUser(id, dto, a.adminId, req.ip ?? null); }
  @Post(':id/users/password') @HttpCode(200) setPassword(@Param('id', ParseUUIDPipe) id: string, @Body() dto: SetSqlPasswordDto, @CurrentAuth() a: AuthContext, @Req() req: AuthedRequest) { return this.sql.setPassword(id, dto, a.adminId, req.ip ?? null); }
  @Get(':id/users/password') @ApiOperation({ summary: 'Show the password of a user Enderite created (audited).' })
  revealPassword(@Param('id', ParseUUIDPipe) id: string, @Query() q: UserQuery, @CurrentAuth() a: AuthContext, @Req() req: AuthedRequest) { return this.sql.revealPassword(id, q.user, a.adminId, req.ip ?? null); }
  @Post(':id/users/grant') @HttpCode(200) async grant(@Param('id', ParseUUIDPipe) id: string, @Body() dto: GrantDto, @CurrentAuth() a: AuthContext, @Req() req: AuthedRequest) { return this.sql.grant(id, dto, a.adminId, req.ip ?? null); }
  @Post(':id/users/drop') @HttpCode(204) async dropUser(@Param('id', ParseUUIDPipe) id: string, @Body() dto: SqlUserRefDto, @CurrentAuth() a: AuthContext, @Req() req: AuthedRequest) { await this.sql.dropUser(id, dto, a.adminId, req.ip ?? null); }

  // ── data editor ──
  @Get(':id/tables') tables(@Param('id', ParseUUIDPipe) id: string, @Query() q: DbNameQuery) { return this.sql.tables(id, q.database); }
  @Get(':id/table') describe(@Param('id', ParseUUIDPipe) id: string, @Query() q: TableRefQuery) { return this.sql.describe(id, q.database, q.table); }
  @Post(':id/rows/browse') @HttpCode(200) browse(@Param('id', ParseUUIDPipe) id: string, @Body() dto: BrowseDto) { return this.sql.browse(id, dto); }
  @Post(':id/rows') @HttpCode(201) insert(@Param('id', ParseUUIDPipe) id: string, @Body() dto: InsertRowDto, @CurrentAuth() a: AuthContext, @Req() req: AuthedRequest) { return this.sql.insert(id, dto, a.adminId, req.ip ?? null); }
  @Put(':id/rows') update2(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateRowDto, @CurrentAuth() a: AuthContext, @Req() req: AuthedRequest) { return this.sql.update(id, dto, a.adminId, req.ip ?? null); }
  @Post(':id/rows/delete') @HttpCode(200) removeRows(@Param('id', ParseUUIDPipe) id: string, @Body() dto: DeleteRowsDto, @CurrentAuth() a: AuthContext, @Req() req: AuthedRequest) { return this.sql.remove(id, dto, a.adminId, req.ip ?? null); }
  @Post(':id/sql') @HttpCode(200) @ApiOperation({ summary: 'Run one SQL statement as the administrator (audited).' })
  console(@Param('id', ParseUUIDPipe) id: string, @Body() dto: RunSqlDto, @CurrentAuth() a: AuthContext, @Req() req: AuthedRequest) { return this.sql.console(id, dto, a.adminId, req.ip ?? null); }

  // ── import / export ──
  @Post('probe') @HttpCode(200) @ApiOperation({ summary: 'Connect to a source server with the given login and list its databases.' })
  probe(@Body() dto: ProbeDto) { return this.tasks.probeSource(dto); }
  @Post(':id/import/live') @HttpCode(202) importLive(@Param('id', ParseUUIDPipe) id: string, @Body() dto: ImportLiveDto, @CurrentAuth() a: AuthContext, @Req() req: AuthedRequest) { return this.tasks.importLive(id, dto, a.adminId, req.ip ?? null); }
  @Post(':id/import/file') @HttpCode(202) @ApiConsumes('application/octet-stream') @ApiOperation({ summary: 'Import a .sql or .sql.gz file (raw body, Content-Length required, up to 8 GiB) into ?database=.' })
  importFile(@Param('id', ParseUUIDPipe) id: string, @Query() q: UploadQuery, @CurrentAuth() a: AuthContext, @Req() req: Request & AuthedRequest) { return this.tasks.importUpload(id, q.database, q.overwrite, req, q.name, a.adminId, req.ip ?? null); }
  @Get(':id/export') @ApiOperation({ summary: 'Download a gzip-compressed SQL dump of one database.' })
  async export(@Param('id', ParseUUIDPipe) id: string, @Query() q: ExportQuery, @Res() res: Response, @CurrentAuth() a: AuthContext, @Req() req: AuthedRequest) {
    res.setHeader('Content-Type', 'application/gzip');
    res.setHeader('Content-Disposition', `attachment; filename="${q.database}.sql.gz"`);
    try { await this.tasks.exportTo(id, q.database, res, !q.structureOnly); }
    catch (e) { if (!res.headersSent) throw e; res.destroy(e as Error); }
    await this.tasks.auditExport(id, q.database, a.adminId, req.ip ?? null);
  }

  // ── tasks, backups, schedules ──
  @Get(':id/tasks') async listTasks(@Param('id', ParseUUIDPipe) id: string) { await this.chk(id); return this.tasks.listTasks(id); }
  @Get(':id/tasks/:taskId') async task(@Param('id', ParseUUIDPipe) id: string, @Param('taskId', ParseUUIDPipe) t: string) { await this.chk(id); return this.tasks.getTask(id, t); }
  @Post(':id/tasks/:taskId/cancel') @HttpCode(200) async cancel(@Param('id', ParseUUIDPipe) id: string, @Param('taskId', ParseUUIDPipe) t: string) { await this.chk(id); return this.tasks.cancel(id, t); }
  @Get(':id/backups') async backups(@Param('id', ParseUUIDPipe) id: string) { await this.chk(id); return this.tasks.listBackups(id); }
  @Post(':id/backups') @HttpCode(202) async backupNow(@Param('id', ParseUUIDPipe) id: string, @Body() dto: BackupNowDto, @CurrentAuth() a: AuthContext, @Req() req: AuthedRequest) { await this.chk(id); return this.tasks.backupNow(id, dto.databases, a.adminId, 'manual', req.ip ?? null); }
  @Post(':id/backups/restore') @HttpCode(202) async restore(@Param('id', ParseUUIDPipe) id: string, @Body() dto: RestoreDto, @CurrentAuth() a: AuthContext, @Req() req: AuthedRequest) { await this.chk(id); return this.tasks.restore(id, dto.backupId, dto.targetName, dto.overwrite, a.adminId, req.ip ?? null); }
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
