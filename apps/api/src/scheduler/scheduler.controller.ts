import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiCookieAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AuthContext, AuthedRequest, CurrentAuth } from '../common/http';
import { SchedulerService } from './scheduler.service';
import { CreateTaskDto, UpdateTaskDto } from './scheduler.dto';

@ApiTags('schedules') @ApiCookieAuth() @ApiBearerAuth()
@Controller('servers/:id/tasks')
export class SchedulerController {
  constructor(private readonly tasks: SchedulerService) {}
  @Get() list(@Param('id', ParseUUIDPipe) id: string) { return this.tasks.list(id); }
  @Post() @ApiOperation({ summary: 'Schedule console commands, power actions and backups: one, or several steps in a row, started by a cron expression or by an event on the server. Needs the permission for what it does (servers.console, servers.power or servers.backups) as well as servers.schedules, also each time it runs.' })
  create(@Param('id', ParseUUIDPipe) id: string, @Body() dto: CreateTaskDto, @Req() req: AuthedRequest) { return this.tasks.create(id, dto, req.access!, req.ip ?? null); }
  @Patch(':taskId') update(@Param('id', ParseUUIDPipe) id: string, @Param('taskId', ParseUUIDPipe) t: string, @Body() dto: UpdateTaskDto, @Req() req: AuthedRequest) { return this.tasks.update(id, t, dto, req.access!, req.ip ?? null); }
  @Delete(':taskId') @HttpCode(204) async remove(@Param('id', ParseUUIDPipe) id: string, @Param('taskId', ParseUUIDPipe) t: string, @CurrentAuth() a: AuthContext, @Req() req: AuthedRequest) { await this.tasks.remove(id, t, a.adminId, req.ip ?? null); }
  @Post(':taskId/run') @HttpCode(200) @ApiOperation({ summary: 'Run the task now, outside its schedule. A single action is finished when this answers; several steps go on in the background (see `running`).' })
  run(@Param('id', ParseUUIDPipe) id: string, @Param('taskId', ParseUUIDPipe) t: string, @Req() req: AuthedRequest) { return this.tasks.runNow(id, t, req.access!, req.ip ?? null); }
  @Post(':taskId/cancel') @HttpCode(200) @ApiOperation({ summary: 'Stop a run before its next step. What a step has already begun is not undone.' })
  cancel(@Param('id', ParseUUIDPipe) id: string, @Param('taskId', ParseUUIDPipe) t: string, @CurrentAuth() a: AuthContext, @Req() req: AuthedRequest) { return this.tasks.cancel(id, t, a.adminId, req.ip ?? null); }
  @Get(':taskId/history') history(@Param('id', ParseUUIDPipe) id: string, @Param('taskId', ParseUUIDPipe) t: string) { return this.tasks.history(id, t); }
}
