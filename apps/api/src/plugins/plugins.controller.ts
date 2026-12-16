import { Body, Controller, Delete, Get, HttpCode, Param, ParseEnumPipe, ParseUUIDPipe, Patch, Post, Query, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiCookieAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AuthContext, AuthedRequest, CurrentAuth } from '../common/http';
import { InstallPluginDto, LinkPluginDto, PluginFileNamePipe, SearchPluginsQuery, TogglePluginDto, VersionsQuery } from './plugins.dto';
import { PluginsService } from './plugins.service';
import { PLUGIN_SOURCES, PluginSource } from './types';

@ApiTags('plugins') @ApiCookieAuth() @ApiBearerAuth()
@Controller('servers/:id/plugins')
export class PluginsController {
  constructor(private readonly plugins: PluginsService) {}

  @Get() @ApiOperation({ summary: 'Plugins in the server\'s plugins/ folder (enabled and disabled), joined with what Enderite installed.' })
  list(@Param('id', ParseUUIDPipe) id: string) { return this.plugins.list(id); }

  @Get('search') @ApiOperation({ summary: 'Search a plugin repository (Modrinth, Hangar or SpigotMC via Spiget), filtered for this server\'s software and Minecraft version.' })
  search(@Param('id', ParseUUIDPipe) id: string, @Query() q: SearchPluginsQuery) { return this.plugins.search(id, q.source, q.q ?? '', q.offset ?? 0, q.includeIncompatible ?? false); }

  @Get('repo/:source/:externalId/versions') @ApiOperation({ summary: 'Versions of a repository project with their checksum availability.' })
  versions(@Param('id', ParseUUIDPipe) id: string, @Param('source', new ParseEnumPipe(PLUGIN_SOURCES as unknown as Record<string, string>)) source: PluginSource, @Param('externalId') externalId: string, @Query() q: VersionsQuery) {
    return this.plugins.versions(id, source, externalId, q.all ?? false);
  }

  @Get('updates') @ApiOperation({ summary: 'Check Enderite-installed plugins for newer compatible releases.' })
  updates(@Param('id', ParseUUIDPipe) id: string) { return this.plugins.updates(id); }

  @Post('detect') @HttpCode(200) @ApiOperation({ summary: 'Recognise jars Enderite did not install: an exact checksum match on Modrinth is recorded (and gets update checks); everything else is only described, with suggested projects to choose from.' })
  detect(@Param('id', ParseUUIDPipe) id: string, @CurrentAuth() a: AuthContext, @Req() req: AuthedRequest) { return this.plugins.detect(id, a.adminId, req.ip ?? null); }

  @Post('link') @HttpCode(200) @ApiOperation({ summary: 'Say which repository project a jar is. The version is found by checksum, then by the jar\'s own version number; otherwise it stays unknown.' })
  link(@Param('id', ParseUUIDPipe) id: string, @Body() dto: LinkPluginDto, @CurrentAuth() a: AuthContext, @Req() req: AuthedRequest) { return this.plugins.link(id, dto, a.adminId, req.ip ?? null); }

  @Delete(':fileName/link') @ApiOperation({ summary: 'Forget which repository project a jar was linked to (the jar is kept).' })
  unlink(@Param('id', ParseUUIDPipe) id: string, @Param('fileName', PluginFileNamePipe) fileName: string, @CurrentAuth() a: AuthContext, @Req() req: AuthedRequest) { return this.plugins.unlink(id, fileName, a.adminId, req.ip ?? null); }

  @Post() @HttpCode(200) @ApiOperation({ summary: 'Install (or update) a plugin. The daemon downloads it from the repository and verifies the published checksum.' })
  install(@Param('id', ParseUUIDPipe) id: string, @Body() dto: InstallPluginDto, @CurrentAuth() a: AuthContext, @Req() req: AuthedRequest) { return this.plugins.install(id, dto, a.adminId, req.ip ?? null); }

  @Patch(':fileName') @ApiOperation({ summary: 'Enable or disable a plugin (renames the jar to/from .jar.disabled; applies on the next restart).' })
  toggle(@Param('id', ParseUUIDPipe) id: string, @Param('fileName', PluginFileNamePipe) fileName: string, @Body() dto: TogglePluginDto, @CurrentAuth() a: AuthContext, @Req() req: AuthedRequest) { return this.plugins.toggle(id, fileName, dto.enabled, a.adminId, req.ip ?? null); }

  @Delete(':fileName') @ApiOperation({ summary: 'Remove a plugin jar (its data folder is kept).' })
  remove(@Param('id', ParseUUIDPipe) id: string, @Param('fileName', PluginFileNamePipe) fileName: string, @CurrentAuth() a: AuthContext, @Req() req: AuthedRequest) { return this.plugins.remove(id, fileName, a.adminId, req.ip ?? null); }
}
