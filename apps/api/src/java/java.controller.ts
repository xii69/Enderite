import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Post, Query, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiCookieAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { IsOptional, IsUUID } from 'class-validator';
import { AuthContext, AuthedRequest, CurrentAuth } from '../common/http';
import { InstallJavaDto } from './java.dto';
import { JavaService } from './java.service';

class JavaQuery { @IsOptional() @IsUUID() nodeId?: string }

@ApiTags('java') @ApiCookieAuth() @ApiBearerAuth()
@Controller('java')
export class JavaController {
  constructor(private readonly java: JavaService) {}

  @Get() @ApiOperation({ summary: 'Java runtimes installed on the nodes, and what can be downloaded.' })
  async list(@Query() q: JavaQuery) { return { runtimes: await this.java.list(q.nodeId), catalog: this.java.catalog() }; }

  @Post() @HttpCode(202) @ApiOperation({ summary: 'Download a Java runtime onto a node (Amazon Corretto, Eclipse Temurin, or a custom https URL with its sha256). Returns at once; poll GET /java.' })
  install(@Body() dto: InstallJavaDto, @CurrentAuth() a: AuthContext, @Req() req: AuthedRequest) { return this.java.install(dto, a.adminId, req.ip ?? null); }

  @Post(':id/update') @HttpCode(202) @ApiOperation({ summary: 'Fetch the newest release again and replace the files. Servers using it must be stopped.' })
  update(@Param('id', ParseUUIDPipe) id: string, @CurrentAuth() a: AuthContext, @Req() req: AuthedRequest) { return this.java.reinstall(id, a.adminId, req.ip ?? null); }

  @Delete(':id') @HttpCode(204) @ApiOperation({ summary: 'Delete a runtime that no server uses.' })
  async remove(@Param('id', ParseUUIDPipe) id: string, @CurrentAuth() a: AuthContext, @Req() req: AuthedRequest) { await this.java.remove(id, a.adminId, req.ip ?? null); }
}
