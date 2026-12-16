import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { ArrayMaxSize, IsArray, IsBoolean, IsIn, IsObject, IsOptional, IsString, Length } from 'class-validator';
import { ALERT_EVENTS } from '@enderite/shared';

const EVENTS = ALERT_EVENTS.map(([k]) => k) as string[];
export class CreateChannelDto {
  @ApiProperty() @IsString() @Length(1, 64) name: string;
  @ApiProperty({ enum: ['WEBHOOK', 'DISCORD', 'TELEGRAM', 'EMAIL'] }) @IsIn(['WEBHOOK', 'DISCORD', 'TELEGRAM', 'EMAIL']) kind: 'WEBHOOK' | 'DISCORD' | 'TELEGRAM' | 'EMAIL';
  @ApiProperty({ description: 'Kind-specific settings; secrets are stored encrypted and never returned' }) @IsObject() config: Record<string, unknown>;
  @ApiProperty({ isArray: true }) @IsArray() @ArrayMaxSize(20) @IsIn(EVENTS, { each: true }) events: string[];
  @ApiPropertyOptional() @IsOptional() @IsBoolean() enabled?: boolean;
}
export class UpdateChannelDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @Length(1, 64) name?: string;
  @ApiPropertyOptional({ description: 'Replaces the whole configuration. Omitted secrets keep their stored value.' }) @IsOptional() @IsObject() config?: Record<string, unknown>;
  @ApiPropertyOptional({ isArray: true }) @IsOptional() @IsArray() @ArrayMaxSize(20) @IsIn(EVENTS, { each: true }) events?: string[];
  @ApiPropertyOptional() @IsOptional() @IsBoolean() enabled?: boolean;
}

export class NetworkPolicyDto {
  @ApiProperty({ description: 'Host names, IPs or CIDR blocks that alert channels may reach even though they are internal', isArray: true })
  @IsArray() @ArrayMaxSize(50) @IsString({ each: true }) @Length(1, 255, { each: true }) allowPrivateHosts: string[];
}
