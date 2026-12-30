import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiCookieAuth, ApiTags } from '@nestjs/swagger';
import { AuthedRequest } from '../common/http';
import { AdminsService } from './admins.service';
import { CreateAdminDto, UpdateAdminDto } from './admins.dto';

@ApiTags('admins') @ApiCookieAuth() @ApiBearerAuth()
@Controller('admins')
export class AdminsController {
  constructor(private readonly admins: AdminsService) {}
  @Get() list() { return this.admins.list(); }
  @Get('databases') databases(@Req() req: AuthedRequest) { return this.admins.grantableDatabases(req.access!); }
  @Post() create(@Body() dto: CreateAdminDto, @Req() req: AuthedRequest) { return this.admins.create(dto, req.access!, req.ip ?? null); }
  @Patch(':id') update(@Param('id', ParseUUIDPipe) id: string, @Body() dto: UpdateAdminDto, @Req() req: AuthedRequest) { return this.admins.update(id, dto, req.access!, req.ip ?? null); }
  @Delete(':id') @HttpCode(204) async remove(@Param('id', ParseUUIDPipe) id: string, @Req() req: AuthedRequest) { await this.admins.remove(id, req.access!, req.ip ?? null); }
}
