import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Post, Put, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiCookieAuth, ApiOperation, ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { IsBoolean, IsOptional, IsString, MaxLength } from 'class-validator';
import { AuthedRequest } from '../common/http';
import { SftpService } from './sftp.service';

export class SftpConfigureDto {
  @ApiProperty() @IsBoolean() enabled!: boolean;
  @ApiPropertyOptional({ description: 'Read-only accounts can list and download but not change anything' }) @IsOptional() @IsBoolean() readOnly?: boolean;
}
export class SftpPasswordDto {
  @ApiPropertyOptional({ description: 'Your own password (12-128 characters). Leave out to have a strong one generated and shown once.' }) @IsOptional() @IsString() @MaxLength(128) password?: string;
}

@ApiTags('servers') @ApiCookieAuth() @ApiBearerAuth()
@Controller('servers/:id/sftp')
export class SftpController {
  constructor(private readonly sftp: SftpService) {}

  @Get() @ApiOperation({ summary: 'The server\'s SFTP account and how to connect (never the password)' })
  get(@Param('id', ParseUUIDPipe) id: string, @Req() req: AuthedRequest) { return this.sftp.get(id, req.hostname ?? null); }

  @Put() @ApiOperation({ summary: 'Turn SFTP on or off, or make the account read-only. The first time it is turned on, the generated password is in the answer (shown once).' })
  configure(@Param('id', ParseUUIDPipe) id: string, @Body() dto: SftpConfigureDto, @Req() req: AuthedRequest) { return this.sftp.configure(id, dto, req.access!.adminId, req.ip ?? null, req.hostname ?? null); }

  @Post('password') @HttpCode(200) @ApiOperation({ summary: 'Set a new SFTP password (yours, or a generated one that is shown once)' })
  password(@Param('id', ParseUUIDPipe) id: string, @Body() dto: SftpPasswordDto, @Req() req: AuthedRequest) { return this.sftp.setPassword(id, dto.password, req.access!.adminId, req.ip ?? null, req.hostname ?? null); }

  @Delete() @ApiOperation({ summary: 'Remove the SFTP account (a new one gets a new password)' })
  remove(@Param('id', ParseUUIDPipe) id: string, @Req() req: AuthedRequest) { return this.sftp.remove(id, req.access!.adminId, req.ip ?? null); }
}
