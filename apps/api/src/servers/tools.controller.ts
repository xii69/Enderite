import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiCookieAuth, ApiOperation, ApiProperty, ApiTags } from '@nestjs/swagger';
import { IsInt, IsString, Max, MaxLength, Min } from 'class-validator';
import { AuthedRequest } from '../common/http';
import { ServerToolsService } from './tools.service';

export class ProfilerStartDto { @ApiProperty({ minimum: 10, maximum: 600 }) @IsInt() @Min(10) @Max(600) seconds: number; }

export class PlayerValueDto { @ApiProperty() @IsString() @MaxLength(64) name: string; }

@ApiTags('servers') @ApiCookieAuth() @ApiBearerAuth()
@Controller('servers/:id')
export class ServerToolsController {
  constructor(private readonly tools: ServerToolsService) {}

  @Post('performance/measure') @HttpCode(200) @ApiOperation({ summary: 'Ask the running server for its TPS / tick time and return what it answered' })
  measure(@Param('id', ParseUUIDPipe) id: string, @Req() req: AuthedRequest) { return this.tools.measure(id, req.access!.adminId, req.ip ?? null); }

  @Get('memory-advice') @ApiOperation({ summary: 'Memory-limit advice from the last 24 hours of samples' })
  advice(@Param('id', ParseUUIDPipe) id: string) { return this.tools.memoryAdvice(id); }

  @Get('profiler') @ApiOperation({ summary: 'Newest spark report link found in the console' })
  profiler(@Param('id', ParseUUIDPipe) id: string) { return this.tools.profiler(id); }

  @Post('profiler/start') @HttpCode(200) @ApiOperation({ summary: 'Start a spark profiler run (spark must be present on the server)' })
  start(@Param('id', ParseUUIDPipe) id: string, @Body() dto: ProfilerStartDto, @Req() req: AuthedRequest) { return this.tools.startProfiler(id, dto.seconds, req.access!.adminId, req.ip ?? null); }

  @Post('profiler/stop') @HttpCode(200)
  stop(@Param('id', ParseUUIDPipe) id: string, @Req() req: AuthedRequest) { return this.tools.stopProfiler(id, req.access!.adminId, req.ip ?? null); }

  @Get('players') @ApiOperation({ summary: 'Whitelist, operators and bans as stored in the server folder' })
  players(@Param('id', ParseUUIDPipe) id: string) { return this.tools.players(id); }

  @Post('players/:list') @HttpCode(200) @ApiOperation({ summary: 'Add to whitelist | ops | bans | banned-ips (the server must be running)' })
  addPlayer(@Param('id', ParseUUIDPipe) id: string, @Param('list') list: string, @Body() dto: PlayerValueDto, @Req() req: AuthedRequest) { return this.tools.addPlayer(id, list, dto.name, req.access!.adminId!, req.ip ?? null); }

  @Post('players/:list/remove') @HttpCode(200) @ApiOperation({ summary: 'Remove an entry (by command while running, by editing the file while stopped)' })
  removePlayer(@Param('id', ParseUUIDPipe) id: string, @Param('list') list: string, @Body() dto: PlayerValueDto, @Req() req: AuthedRequest) { return this.tools.removePlayer(id, list, dto.name, req.access!.adminId!, req.ip ?? null); }

  @Post('reachability') @HttpCode(200) @ApiOperation({ summary: 'Try a TCP connection to the published address from the panel machine' })
  reachability(@Param('id', ParseUUIDPipe) id: string) { return this.tools.reachability(id); }

  @Get('disk') @ApiOperation({ summary: 'Disk use of the server folder (or ?path=) by item' })
  disk(@Param('id', ParseUUIDPipe) id: string, @Query('path') path?: string) { return this.tools.disk(id, path); }
}
