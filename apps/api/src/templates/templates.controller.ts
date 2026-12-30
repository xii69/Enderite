import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiCookieAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AuthContext, AuthedRequest, CurrentAuth } from '../common/http';
import { AccessService } from '../access/access.service';
import { forViewer } from '../servers/servers.service';
import { TemplatesService } from './templates.service';
import { CreateFromTemplateDto, CreateTemplateDto, FromServerDto, UpdateTemplateDto } from './templates.dto';

@ApiTags('templates') @ApiCookieAuth() @ApiBearerAuth()
@Controller('templates')
export class TemplatesController {
  constructor(private readonly templates: TemplatesService, private readonly access: AccessService) {}
  @Get() list() { return this.templates.list(); }
  @Post() create(@Body() dto: CreateTemplateDto, @CurrentAuth() a: AuthContext, @Req() req: AuthedRequest) { return this.templates.create(dto, a.adminId, req.ip ?? null); }
  @Post('from-server/:serverId') @ApiOperation({ summary: 'Capture a server\'s software, resources, JVM flags and server.properties (minus port/RCON keys) as a template. Plugins and world data are not captured. Without servers.settings the JVM flags are left out.' })
  fromServer(@Param('serverId', ParseUUIDPipe) id: string, @Body() dto: FromServerDto, @CurrentAuth() a: AuthContext, @Req() req: AuthedRequest) { return this.templates.fromServer(id, dto, a.adminId, req.ip ?? null, this.access.hasOn(req.access!, id, ['servers.settings'])); }
  @Patch(':id') update(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateTemplateDto, @CurrentAuth() a: AuthContext, @Req() req: AuthedRequest) { return this.templates.update(id, dto, a.adminId, req.ip ?? null); }
  @Delete(':id') @HttpCode(204) async remove(@Param('id', ParseUUIDPipe) id: string, @CurrentAuth() a: AuthContext, @Req() req: AuthedRequest) { await this.templates.remove(id, a.adminId, req.ip ?? null); }
  @Post(':id/create-server') @ApiOperation({ summary: 'Create a new server from a template.' })
  async createServer(@Param('id', ParseUUIDPipe) id: string, @Body() dto: CreateFromTemplateDto, @CurrentAuth() a: AuthContext, @Req() req: AuthedRequest) { return forViewer(await this.templates.createServer(id, dto, a.adminId, req.ip ?? null), req.access!.isOwner || req.access!.permissions.has('servers.settings')); }
}
