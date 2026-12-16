import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Post, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiCookieAuth, ApiOperation, ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { IsBoolean, IsOptional, IsString, Length } from 'class-validator';
import { AuthedRequest } from '../common/http';
import { PluginProfilesService } from './profiles.service';

export class SaveProfileDto { @ApiProperty() @IsString() @Length(1, 60) name: string; }
export class ApplyProfileDto { @ApiPropertyOptional() @IsOptional() @IsBoolean() acknowledgeUnverified?: boolean; }

@ApiTags('plugins') @ApiCookieAuth() @ApiBearerAuth()
@Controller()
export class PluginProfilesController {
  constructor(private readonly profiles: PluginProfilesService) {}

  @Get('plugin-profiles') @ApiOperation({ summary: 'Saved plugin sets' })
  list() { return this.profiles.list(); }

  @Delete('plugin-profiles/:pid') remove(@Param('pid', ParseUUIDPipe) pid: string, @Req() req: AuthedRequest) { return this.profiles.remove(pid, req.access!.adminId!, req.ip ?? null); }

  @Post('servers/:id/plugin-profiles') @HttpCode(200) @ApiOperation({ summary: 'Save this server\'s Enderite-installed plugins as a profile' })
  save(@Param('id', ParseUUIDPipe) id: string, @Body() dto: SaveProfileDto, @Req() req: AuthedRequest) { return this.profiles.saveFromServer(id, dto.name, req.access!.adminId!, req.ip ?? null); }

  @Post('servers/:id/plugin-profiles/:pid/apply') @HttpCode(200) @ApiOperation({ summary: 'Install a profile\'s plugins on this server (newest compatible release of each)' })
  apply(@Param('id', ParseUUIDPipe) id: string, @Param('pid', ParseUUIDPipe) pid: string, @Body() dto: ApplyProfileDto, @Req() req: AuthedRequest) { return this.profiles.apply(id, pid, dto.acknowledgeUnverified === true, req.access!.adminId!, req.ip ?? null); }
}
