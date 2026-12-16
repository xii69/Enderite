import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Put, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiCookieAuth, ApiTags } from '@nestjs/swagger';
import { AuthedRequest } from '../common/http';
import { AlertsService } from './alerts.service';
import { CreateChannelDto, NetworkPolicyDto, UpdateChannelDto } from './alerts.dto';

@ApiTags('alerts') @ApiCookieAuth() @ApiBearerAuth()
@Controller('alerts')
export class AlertsController {
  constructor(private readonly alerts: AlertsService) {}
  @Get('events') events() { return this.alerts.events(); }
  @Get('network-policy') async policy() { return { allowPrivateHosts: await this.alerts.allowList() }; }
  @Put('network-policy') setPolicy(@Body() d: NetworkPolicyDto, @Req() r: AuthedRequest) { return this.alerts.setAllowList(d.allowPrivateHosts, r.auth!.adminId, r.ip ?? null); }
  @Get('channels') list() { return this.alerts.list(); }
  @Post('channels') create(@Body() d: CreateChannelDto, @Req() r: AuthedRequest) { return this.alerts.create(d, r.auth!.adminId, r.ip ?? null); }
  @Patch('channels/:id') update(@Param('id', ParseUUIDPipe) id: string, @Body() d: UpdateChannelDto, @Req() r: AuthedRequest) { return this.alerts.update(id, d, r.auth!.adminId, r.ip ?? null); }
  @Delete('channels/:id') @HttpCode(204) async remove(@Param('id', ParseUUIDPipe) id: string, @Req() r: AuthedRequest) { await this.alerts.remove(id, r.auth!.adminId, r.ip ?? null); }
  @Post('channels/:id/test') @HttpCode(200) test(@Param('id', ParseUUIDPipe) id: string, @Req() r: AuthedRequest) { return this.alerts.test(id, r.auth!.adminId, r.ip ?? null); }
}
