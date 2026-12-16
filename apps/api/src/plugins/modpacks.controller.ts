import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiCookieAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AuthContext, AuthedRequest, CurrentAuth } from '../common/http';
import { InstallModpackDto, SearchModpacksQuery, VersionsQuery } from './plugins.dto';
import { ModpacksService } from './modpacks.service';

@ApiTags('modpacks') @ApiCookieAuth() @ApiBearerAuth()
@Controller('servers/:id/modpack')
export class ModpacksController {
  constructor(private readonly packs: ModpacksService) {}

  @Get() @ApiOperation({ summary: 'The modpack Enderite last installed on this server (null when none).' })
  async current(@Param('id', ParseUUIDPipe) id: string) { return { modpack: await this.packs.current(id), install: this.packs.status(id) }; }

  @Get('search') @ApiOperation({ summary: 'Search Modrinth modpacks that run on a server with this loader (and Minecraft version).' })
  search(@Param('id', ParseUUIDPipe) id: string, @Query() q: SearchModpacksQuery) { return this.packs.search(id, q.q ?? '', q.offset ?? 0, q.includeIncompatible ?? false); }

  @Get('projects/:projectId/versions') @ApiOperation({ summary: 'Versions of a modpack, each with the reason it cannot be installed on this server (if any).' })
  versions(@Param('id', ParseUUIDPipe) id: string, @Param('projectId') projectId: string, @Query() q: VersionsQuery) { return this.packs.versions(id, projectId, q.all ?? false); }

  @Post() @HttpCode(202) @ApiOperation({ summary: 'Install a modpack: the daemon verifies every file, then replaces what the previous pack placed. The server must be stopped.' })
  install(@Param('id', ParseUUIDPipe) id: string, @Body() dto: InstallModpackDto, @CurrentAuth() a: AuthContext, @Req() req: AuthedRequest) { return this.packs.install(id, dto, a.adminId, req.ip ?? null); }
}
