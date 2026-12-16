import { Body, Controller, Get, Put, Query, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiCookieAuth, ApiOperation, ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { ArrayMaxSize, IsArray, IsBoolean, IsIn, IsOptional, IsString, Length } from 'class-validator';
import { AuthedRequest } from '../common/http';
import { IpPolicyService } from './ip-policy.service';

export class IpPolicyDto {
  @ApiProperty({ enum: ['all', 'restricted'], description: 'all: anyone may reach the panel. restricted: only the listed addresses, the chosen countries and the machine itself.' })
  @IsIn(['all', 'restricted']) mode: 'all' | 'restricted';
  @ApiProperty({ description: 'Addresses and ranges, e.g. 203.0.113.7, 203.0.113.0/24, 2001:db8::/32' })
  @IsArray() @ArrayMaxSize(400) @IsString({ each: true }) @Length(1, 60, { each: true }) allow: string[];
  @ApiProperty({ description: 'Two-letter country codes whose address ranges are allowed' })
  @IsArray() @ArrayMaxSize(60) @IsString({ each: true }) @Length(2, 2, { each: true }) countries: string[];
  @ApiPropertyOptional({ description: 'Fetch the ranges of already chosen countries again' }) @IsOptional() @IsBoolean() refreshCountries?: boolean;
}
export class IpCheckQuery { @ApiProperty() @IsString() @Length(2, 60) ip: string; }

@ApiTags('settings') @ApiCookieAuth() @ApiBearerAuth()
@Controller('settings/ip-policy')
export class IpPolicyController {
  constructor(private readonly policy: IpPolicyService) {}

  @Get() @ApiOperation({ summary: 'Who may reach the panel, and what the policy says about the address you are using' })
  get(@Req() req: AuthedRequest) { return this.policy.get(req.ip ?? null); }

  @Put() @ApiOperation({ summary: 'Set the access policy. Refused when it would lock out the address you are using.' })
  set(@Body() dto: IpPolicyDto, @Req() req: AuthedRequest) { return this.policy.set(dto, req.ip ?? null, req.auth!.adminId, req.ip ?? null); }

  @Get('check') @ApiOperation({ summary: 'What the saved policy says about an address' })
  check(@Query() q: IpCheckQuery) { return this.policy.check(q.ip); }
}
