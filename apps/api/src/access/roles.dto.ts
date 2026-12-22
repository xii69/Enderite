import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { ArrayMaxSize, IsArray, IsIn, IsOptional, IsString, Length, MaxLength } from 'class-validator';
import { ALL_PERMISSIONS } from '@enderite/shared';

export class CreateRoleDto {
  @ApiProperty({ example: 'Moderator' }) @IsString() @Length(1, 40) name: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(200) description?: string;
  @ApiProperty({ isArray: true }) @IsArray() @ArrayMaxSize(64) @IsIn(ALL_PERMISSIONS as string[], { each: true }) permissions: string[];
}
export class UpdateRoleDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @Length(1, 40) name?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(200) description?: string;
  @ApiPropertyOptional({ isArray: true, description: 'Changes what every administrator with this role may do, at once' }) @IsOptional() @IsArray() @ArrayMaxSize(64) @IsIn(ALL_PERMISSIONS as string[], { each: true }) permissions?: string[];
}
