import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Post, Req } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { IsBoolean, IsIn, IsOptional } from 'class-validator';
import { AccessService } from '../access/access.service';
import { AuthedRequest, CurrentAuth, AuthContext } from '../common/http';
import { StorageService } from './storage.service';

class ScanDto { @IsOptional() @IsBoolean() host?: boolean }
class PruneDto { @IsIn(['images', 'buildcache']) what!: 'images' | 'buildcache' }

@ApiTags('storage')
@Controller('nodes')
export class StorageController {
  constructor(private readonly storage: StorageService, private readonly access: AccessService) {}

  @Get(':id/storage') @ApiOperation({ summary: 'Disk use on a node: filesystems, Enderite data by purpose, Docker, and (after a scan) the rest of the machine.' })
  async get(@Param('id', ParseUUIDPipe) id: string, @Req() req: AuthedRequest) { return this.storage.get(id, await this.access.visibleServerIds(req.access!), await this.access.visibleDatabaseIds(req.access!)); }

  @Post(':id/storage/scan') @HttpCode(202) @ApiOperation({ summary: 'Start a background scan of the node (read only). host=true also looks through the whole machine.' })
  scan(@Param('id', ParseUUIDPipe) id: string, @Body() dto: ScanDto, @CurrentAuth() a: AuthContext, @Req() req: AuthedRequest) { return this.storage.scan(id, dto.host === true, a.adminId, req.ip ?? null); }

  @Post(':id/storage/docker/prune') @HttpCode(200) @ApiOperation({ summary: 'Remove untagged Docker images (what: images) or unused build cache (what: buildcache). Nothing a server uses is touched.' })
  prune(@Param('id', ParseUUIDPipe) id: string, @Body() dto: PruneDto, @CurrentAuth() a: AuthContext, @Req() req: AuthedRequest) { return this.storage.prune(id, dto.what, a.adminId, req.ip ?? null); }

  @Delete(':id/storage/leftover/:serverId') @HttpCode(200) @ApiOperation({ summary: 'Delete the folder, hard disk limit image and backups of a server this panel does not have (refused with 409 when a server of this panel uses the id).' })
  removeLeftover(@Param('id', ParseUUIDPipe) id: string, @Param('serverId', ParseUUIDPipe) serverId: string, @CurrentAuth() a: AuthContext, @Req() req: AuthedRequest) {
    return this.storage.removeLeftover(id, serverId.toLowerCase(), a.adminId, req.ip ?? null);
  }
}
