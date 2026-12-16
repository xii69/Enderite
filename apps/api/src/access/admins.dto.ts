import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { ArrayMaxSize, IsArray, IsBoolean, IsIn, IsOptional, IsString, IsUUID, Length, Matches } from 'class-validator';
import { ALL_PERMISSIONS } from '@enderite/shared';

export class CreateAdminDto {
  @ApiProperty() @IsString() @Matches(/^[a-z0-9_.-]{3,32}$/i, { message: 'A username has 3 to 32 characters: letters, digits, underscore, dot or hyphen' }) username: string;
  @ApiProperty() @IsString() @Length(12, 200) password: string;
  @ApiProperty({ isArray: true }) @IsArray() @ArrayMaxSize(64) @IsIn(ALL_PERMISSIONS as string[], { each: true }) permissions: string[];
  @ApiProperty() @IsBoolean() allServers: boolean;
  @ApiPropertyOptional({ isArray: true }) @IsOptional() @IsArray() @ArrayMaxSize(1000) @IsUUID('all', { each: true }) serverIds?: string[];
}

export class UpdateAdminDto {
  @ApiPropertyOptional({ isArray: true }) @IsOptional() @IsArray() @ArrayMaxSize(64) @IsIn(ALL_PERMISSIONS as string[], { each: true }) permissions?: string[];
  @ApiPropertyOptional() @IsOptional() @IsBoolean() allServers?: boolean;
  @ApiPropertyOptional({ isArray: true }) @IsOptional() @IsArray() @ArrayMaxSize(1000) @IsUUID('all', { each: true }) serverIds?: string[];
  @ApiPropertyOptional() @IsOptional() @IsBoolean() disabled?: boolean;
  @ApiPropertyOptional({ description: 'Sets a new password and signs the administrator out everywhere' }) @IsOptional() @IsString() @Length(12, 200) newPassword?: string;
}
