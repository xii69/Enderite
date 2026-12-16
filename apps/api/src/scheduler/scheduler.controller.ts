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
  @Post() @ApiOperation({ summary: 'Schedule a console command, a power action or a backup with a cron expression.' })
  create(@Param('id', ParseUUIDPipe) id: string, @Body() dto: CreateTaskDto, @CurrentAuth() a: AuthContext, @Req() req: AuthedRequest) { return this.tasks.create(id, dto, a.adminId, req.ip ?? null); }
  @Patch(':taskId') update(@Param('id', ParseUUIDPipe) id: string, @Param('taskId', ParseUUIDPipe) t: string, @Body() dto: UpdateTaskDto, @CurrentAuth() a: AuthContext, @Req() req: AuthedRequest) { return this.tasks.update(id, t, dto, a.adminId, req.ip ?? null); }
  @Delete(':taskId') @HttpCode(204) async remove(@Param('id', ParseUUIDPipe) id: string, @Param('taskId', ParseUUIDPipe) t: string, @CurrentAuth() a: AuthContext, @Req() req: AuthedRequest) { await this.tasks.remove(id, t, a.adminId, req.ip ?? null); }
  @Post(':taskId/run') @HttpCode(200) @ApiOperation({ summary: 'Run the task now, outside its schedule.' })
  run(@Param('id', ParseUUIDPipe) id: string, @Param('taskId', ParseUUIDPipe) t: string, @CurrentAuth() a: AuthContext, @Req() req: AuthedRequest) { return this.tasks.runNow(id, t, a.adminId, req.ip ?? null); }
  @Get(':taskId/history') history(@Param('id', ParseUUIDPipe) id: string, @Param('taskId', ParseUUIDPipe) t: string) { return this.tasks.history(id, t); }
}
