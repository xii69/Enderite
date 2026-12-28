import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Put, Query, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiCookieAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AccessService } from '../access/access.service';
import { AuthContext, AuthedRequest, CurrentAuth } from '../common/http';
import { AddPortDto, CheckPortQuery, CreateNetworkDto, NodeQuery, SetServerNetworksDto, UpdatePortDto } from './networking.dto';
import { NetworkingService } from './networking.service';

@ApiTags('networking') @ApiCookieAuth() @ApiBearerAuth()
@Controller()
export class NetworkingController {
  constructor(private readonly net: NetworkingService, private readonly access: AccessService) {}

  private visible(req: AuthedRequest) { return this.access.visibleServerIds(req.access!); }

  // ── port manager ──
  @Get('servers/:id/ports') @ApiOperation({ summary: 'Ports declared by a server (primary + additional).' })
  ports(@Param('id', ParseUUIDPipe) id: string) { return this.net.listPorts(id); }

  @Get('servers/:id/ports/detected') @ApiOperation({ summary: 'Ports the running server has open that are not declared yet (read from its container). Add them with POST /servers/:id/ports while the server is stopped.' })
  detected(@Param('id', ParseUUIDPipe) id: string) { return this.net.detectedPorts(id); }

  @Post('servers/:id/ports') @ApiOperation({ summary: 'Add a port (e.g. Dynmap TCP 8123, Geyser UDP 19132). The server must be stopped; conflicts are detected against other servers and the host.' })
  addPort(@Param('id', ParseUUIDPipe) id: string, @Body() dto: AddPortDto, @CurrentAuth() a: AuthContext, @Req() req: AuthedRequest) { return this.net.addPort(id, dto, a.adminId, req.ip ?? null); }

  @Patch('servers/:id/ports/:portId') @ApiOperation({ summary: 'Change a port\'s exposure scope/host port/label. Works on the primary port too.' })
  updatePort(@Param('id', ParseUUIDPipe) id: string, @Param('portId', ParseUUIDPipe) portId: string, @Body() dto: UpdatePortDto, @CurrentAuth() a: AuthContext, @Req() req: AuthedRequest) { return this.net.updatePort(id, portId, dto, a.adminId, req.ip ?? null); }

  @Delete('servers/:id/ports/:portId') @ApiOperation({ summary: 'Remove an additional port (the primary port cannot be removed).' })
  removePort(@Param('id', ParseUUIDPipe) id: string, @Param('portId', ParseUUIDPipe) portId: string, @CurrentAuth() a: AuthContext, @Req() req: AuthedRequest) { return this.net.removePort(id, portId, a.adminId, req.ip ?? null); }

  @Get('ports') @ApiOperation({ summary: 'Port manager overview: every allocation on a node with its owner.' })
  async nodePorts(@Query() q: NodeQuery, @Req() req: AuthedRequest) { return this.net.nodePorts(q.nodeId ?? '', await this.visible(req)); }

  @Get('ports/check') @ApiOperation({ summary: 'Is a host port free on a node? Checks Enderite allocations and the host itself.' })
  async check(@Query() q: CheckPortQuery, @Req() req: AuthedRequest) { return this.net.checkPort(q.nodeId, q.port, q.protocol ?? 'TCP', q.bindIp, await this.visible(req)); }

  // ── docker networks ──
  @Get('networks') async list(@Query() q: NodeQuery, @Req() req: AuthedRequest) { return this.net.listNetworks(q.nodeId, await this.visible(req)); }
  @Post('networks') @ApiOperation({ summary: 'Create a user-defined Docker bridge network on a node.' })
  create(@Body() dto: CreateNetworkDto, @CurrentAuth() a: AuthContext, @Req() req: AuthedRequest) { return this.net.createNetwork(dto, a.adminId, req.ip ?? null); }
  @Delete('networks/:id') @HttpCode(204) @ApiOperation({ summary: 'Delete a network that has no member servers.' })
  async remove(@Param('id', ParseUUIDPipe) id: string, @CurrentAuth() a: AuthContext, @Req() req: AuthedRequest) { await this.net.deleteNetwork(id, a.adminId, req.ip ?? null, await this.visible(req)); }

  @Get('servers/:id/networks') async serverNetworks(@Param('id', ParseUUIDPipe) id: string, @Req() req: AuthedRequest) { return this.net.serverNetworks(id, await this.visible(req)); }
  @Put('servers/:id/networks') @ApiOperation({ summary: 'Replace the networks a server joins (with DNS aliases). The server must be stopped.' })
  async setNetworks(@Param('id', ParseUUIDPipe) id: string, @Body() dto: SetServerNetworksDto, @CurrentAuth() a: AuthContext, @Req() req: AuthedRequest) { return this.net.setServerNetworks(id, dto.networks, a.adminId, req.ip ?? null, await this.visible(req)); }
}
