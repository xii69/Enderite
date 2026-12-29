import { ALL_PERMISSIONS } from '@enderite/shared';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsIn, IsInt, IsOptional, IsString, IsUUID, Length, Matches, Max, Min, MinLength, MaxLength } from 'class-validator';

export class LoginDto {
  @ApiProperty() @IsString() @Length(1, 64) username: string;
  @ApiProperty() @IsString() @Length(1, 256) password: string;
}
export class TotpLoginDto {
  @ApiPropertyOptional({ description: '6-digit TOTP code' }) @IsOptional() @Matches(/^\d{6}$/) code?: string;
  @ApiPropertyOptional({ description: 'Single-use recovery code' }) @IsOptional() @IsString() @Length(8, 32) recoveryCode?: string;
}
export class TotpCodeDto {
  @ApiProperty() @Matches(/^\d{6}$/) code: string;
}
export class DisableTotpDto {
  @ApiProperty() @IsString() @Length(1, 256) password: string;
  @ApiProperty() @Matches(/^\d{6}$/) code: string;
}
export class ChangePasswordDto {
  @ApiProperty() @IsString() @Length(1, 256) currentPassword: string;
  @ApiProperty({ minLength: 12 }) @IsString() @MinLength(12) @MaxLength(256) newPassword: string;
  @ApiPropertyOptional({ default: false, description: 'Also remove all your passkeys' }) @IsOptional() @IsBoolean() removePasskeys?: boolean;
  @ApiPropertyOptional({ default: false, description: 'Also revoke all your API keys' }) @IsOptional() @IsBoolean() revokeKeys?: boolean;
}
export class PasswordDto {
  @ApiProperty() @IsString() @Length(1, 256) password: string;
}
export class CreateTokenDto {
  @ApiProperty() @IsString() @Length(1, 64) name: string;
  @ApiProperty({ description: 'Your current password' }) @IsString() @Length(1, 256) password: string;
  @ApiPropertyOptional({ description: 'Days until expiry; omit for no expiry' }) @IsOptional() @IsInt() @Min(1) @Max(3650) expiresInDays?: number;
  @ApiPropertyOptional({ enum: ALL_PERMISSIONS, isArray: true, description: 'What the key may do; omit for everything you may do. A key never gets more than its administrator has at that moment.' })
  @IsOptional() @IsArray() @ArrayMinSize(1, { message: 'Choose at least one permission, or leave permissions out' }) @ArrayMaxSize(100) @IsIn(ALL_PERMISSIONS, { each: true }) permissions?: string[];
  @ApiPropertyOptional({ type: [String], format: 'uuid', description: 'The servers the key may use; omit for every server you may see. A key with a server list cannot use things that belong to no server, such as databases, nodes and administrators.' })
  @IsOptional() @IsArray() @ArrayMinSize(1, { message: 'Choose at least one server, or leave serverIds out' }) @ArrayMaxSize(500) @IsUUID(undefined, { each: true }) serverIds?: string[];
  @ApiPropertyOptional({ default: false, description: 'The key can look but not change anything: no file changes, console commands, power actions or SQL, and no calls that return a password.' })
  @IsOptional() @IsBoolean() readOnly?: boolean;
  @ApiPropertyOptional({ type: [String], example: ['203.0.113.7', '2001:db8::/32'], description: 'Addresses and ranges the key works from; omit for anywhere. The IP access policy of the panel applies as well.' })
  @IsOptional() @IsArray() @ArrayMinSize(1, { message: 'Give at least one address, or leave allowedIps out' }) @ArrayMaxSize(50) @IsString({ each: true }) @MaxLength(64, { each: true }) allowedIps?: string[];
  @ApiPropertyOptional({ default: ['*'], deprecated: true, description: 'Has no effect; use permissions, serverIds and readOnly' }) @IsOptional() @IsArray() @IsIn(['*'], { each: true }) scopes?: string[];
}
