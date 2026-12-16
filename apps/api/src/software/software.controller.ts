import { Controller, Get, Param, ParseEnumPipe, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiCookieAuth, ApiTags } from '@nestjs/swagger';
import { SoftwareService } from './software.service';
import { SOFTWARE } from '../servers/servers.dto';

type T = (typeof SOFTWARE)[number];
const Type = () => new ParseEnumPipe(Object.fromEntries(SOFTWARE.map((s) => [s, s])));

@ApiTags('software') @ApiCookieAuth() @ApiBearerAuth()
@Controller('software')
export class SoftwareController {
  constructor(private readonly software: SoftwareService) {}

  @Get() list() { return this.software.list(); }

  @Get(':type/versions') versions(@Param('type', Type()) type: T, @Query('snapshots') snapshots?: string) {
    return this.software.versions(type).then((v) => (snapshots === 'true' ? v : v.filter((x) => x.kind === 'release')));
  }

  @Get(':type/versions/:version/builds') builds(@Param('type', Type()) type: T, @Param('version') version: string, @Query('channel') channel?: string) {
    return this.software.builds(type, version, channel);
  }

  @Get(':type/versions/:version/java') java(@Param('type', Type()) type: T, @Param('version') version: string) {
    return this.software.java(type, version);
  }
}
