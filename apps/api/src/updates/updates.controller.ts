import { BadRequestException, Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiCookieAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AuthContext, AuthedRequest, CurrentAuth } from '../common/http';
import { UpdatesService } from './updates.service';
import { ApplyUpdateDto, PushDaemonDto } from './updates.dto';

@ApiTags('updates') @ApiCookieAuth() @ApiBearerAuth()
@Controller('updates')
export class UpdatesController {
  constructor(private readonly updates: UpdatesService) {}
  @Get() status() { return this.updates.status(); }
  @Post('check') @HttpCode(200) @ApiOperation({ summary: 'Fetch the release manifest and verify its Ed25519 signature. Unsigned or wrongly signed releases are never shown.' })
  check() { return this.updates.check(); }
  @Post('apply') @HttpCode(202) @ApiOperation({ summary: 'Download the signed release, verify it, and hand it to the root-owned updater, which backs up the database, applies it and rolls back automatically if the health check fails.' })
  apply(@Body() dto: ApplyUpdateDto, @CurrentAuth() a: AuthContext, @Req() req: AuthedRequest) {
    if (dto.acknowledgeRestart !== true) throw new BadRequestException('Confirm that the panel, API and daemon will restart');
    return this.updates.apply(dto.version, a.adminId, req.ip ?? null);
  }
  @Post('nodes/:nodeId/daemon') @HttpCode(200) @ApiOperation({ summary: 'Push the signed daemon binary to a node with self-update enabled; the node verifies and rolls back by itself.' })
  daemon(@Param('nodeId', ParseUUIDPipe) id: string, @Body() dto: PushDaemonDto, @CurrentAuth() a: AuthContext, @Req() req: AuthedRequest) { return this.updates.pushDaemon(id, dto.version, a.adminId, req.ip ?? null); }
}
