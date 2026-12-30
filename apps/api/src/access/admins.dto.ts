import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { ArrayMaxSize, IsArray, IsBoolean, IsIn, IsObject, IsOptional, IsString, IsUUID, Length, Matches } from 'class-validator';
import { ALL_PERMISSIONS } from '@enderite/shared';

export class CreateAdminDto {
  @ApiProperty() @IsString() @Matches(/^[a-z0-9_.-]{3,32}$/i, { message: 'A username has 3 to 32 characters: letters, digits, underscore, dot or hyphen' }) username: string;
  @ApiProperty() @IsString() @Length(12, 200) password: string;
  @ApiPropertyOptional({ isArray: true, description: 'Needed unless a role is given' }) @IsOptional() @IsArray() @ArrayMaxSize(64) @IsIn(ALL_PERMISSIONS as string[], { each: true }) permissions?: string[];
  @ApiPropertyOptional({ description: 'The role the permissions come from, instead of permissions' }) @IsOptional() @IsUUID() roleId?: string;
  @ApiProperty() @IsBoolean() allServers: boolean;
  @ApiPropertyOptional({ isArray: true }) @IsOptional() @IsArray() @ArrayMaxSize(1000) @IsUUID('all', { each: true }) serverIds?: string[];
  @ApiPropertyOptional({ description: 'Other permissions for some of the chosen servers: server id to permissions', type: 'object', additionalProperties: { type: 'array', items: { type: 'string' } } }) @IsOptional() @IsObject() serverPermissions?: Record<string, string[]>;
  @ApiPropertyOptional({ description: 'May use every MariaDB and Redis instance; omit for what you have yourself' }) @IsOptional() @IsBoolean() allDatabases?: boolean;
  @ApiPropertyOptional({ isArray: true }) @IsOptional() @IsArray() @ArrayMaxSize(1000) @IsUUID('all', { each: true }) databaseIds?: string[];
}

export class UpdateAdminDto {
  @ApiPropertyOptional({ isArray: true }) @IsOptional() @IsArray() @ArrayMaxSize(64) @IsIn(ALL_PERMISSIONS as string[], { each: true }) permissions?: string[];
  @ApiPropertyOptional({ nullable: true, type: String, description: 'Give a role, instead of permissions. null takes the role away and leaves the permissions as they are.' }) @IsOptional() @IsUUID() roleId?: string | null;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() allServers?: boolean;
  @ApiPropertyOptional({ isArray: true }) @IsOptional() @IsArray() @ArrayMaxSize(1000) @IsUUID('all', { each: true }) serverIds?: string[];
  @ApiPropertyOptional({ description: 'Other permissions for some of the chosen servers: server id to permissions. Replaces all of them; leave out to keep them.', type: 'object', additionalProperties: { type: 'array', items: { type: 'string' } } }) @IsOptional() @IsObject() serverPermissions?: Record<string, string[]>;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() allDatabases?: boolean;
  @ApiPropertyOptional({ isArray: true }) @IsOptional() @IsArray() @ArrayMaxSize(1000) @IsUUID('all', { each: true }) databaseIds?: string[];
  @ApiPropertyOptional() @IsOptional() @IsBoolean() disabled?: boolean;
  @ApiPropertyOptional({ description: 'Sets a new password and signs the administrator out everywhere' }) @IsOptional() @IsString() @Length(12, 200) newPassword?: string;
}
