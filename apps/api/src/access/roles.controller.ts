import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiCookieAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AuthedRequest } from '../common/http';
import { CreateRoleDto, UpdateRoleDto } from './roles.dto';
import { RolesService } from './roles.service';

@ApiTags('admins') @ApiCookieAuth() @ApiBearerAuth()
@Controller('roles')
export class RolesController {
  constructor(private readonly roles: RolesService) {}
  @Get() @ApiOperation({ summary: 'Named sets of permissions that administrators can be given' }) list() { return this.roles.list(); }
  @Post() create(@Body() dto: CreateRoleDto, @Req() req: AuthedRequest) { return this.roles.create(dto, req.access!, req.ip ?? null); }
  @Patch(':id') @ApiOperation({ summary: 'Change a role. New permissions apply at once to every administrator who has it.' })
  update(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateRoleDto, @Req() req: AuthedRequest) { return this.roles.update(id, dto, req.access!, req.ip ?? null); }
  @Delete(':id') @HttpCode(204) @ApiOperation({ summary: 'Delete a role. Its members keep the permissions they have now.' })
  async remove(@Param('id', ParseUUIDPipe) id: string, @Req() req: AuthedRequest) { await this.roles.remove(id, req.access!, req.ip ?? null); }
}
