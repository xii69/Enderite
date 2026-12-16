import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsArray, IsIn, IsInt, IsOptional, IsString, Length, Matches, Max, Min, MinLength, MaxLength } from 'class-validator';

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
}
export class CreateTokenDto {
  @ApiProperty() @IsString() @Length(1, 64) name: string;
  @ApiPropertyOptional({ description: 'Days until expiry; omit for no expiry' }) @IsOptional() @IsInt() @Min(1) @Max(3650) expiresInDays?: number;
  @ApiPropertyOptional({ default: ['*'] }) @IsOptional() @IsArray() @IsIn(['*'], { each: true }) scopes?: string[];
}
