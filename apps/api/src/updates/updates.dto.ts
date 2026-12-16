import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsOptional, IsString, Matches } from 'class-validator';

export class ApplyUpdateDto {
  @ApiProperty({ description: 'Version from the last check, e.g. 0.2.0' }) @IsString() @Matches(/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/) version: string;
  @ApiProperty({ description: 'Must be true: the panel, API and node daemon restart (running Minecraft servers keep running)' }) @IsBoolean() acknowledgeRestart: boolean;
}

export class PushDaemonDto {
  @ApiPropertyOptional({ description: 'Default: the latest signed release' }) @IsOptional() @IsString() @Matches(/^\d+\.\d+\.\d+(-[0-9A-Za-z.-]+)?$/) version?: string;
}
