import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsArray, IsBoolean, IsIn, IsInt, IsObject, IsOptional, IsString, IsUUID, Length, Matches, Max, Min, ValidateNested } from 'class-validator';
import { PortRequestDto, SOFTWARE } from '../servers/servers.dto';

export class CreateTemplateDto {
  @ApiProperty() @IsString() @Length(1, 64) name: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @Length(0, 500) description?: string;
  @ApiProperty({ enum: SOFTWARE }) @IsIn(SOFTWARE as unknown as string[]) software: string;
  @ApiPropertyOptional() @IsOptional() @Matches(/^[0-9A-Za-z._-]{1,32}$/) mcVersion?: string;
  @ApiProperty() @IsInt() @Min(256) @Max(1048576) memoryMb: number;
  @ApiProperty() @IsInt() @Min(10) @Max(6400) cpuPercent: number;
  @ApiProperty() @IsInt() @Min(128) @Max(10_485_760) diskMb: number;
  @ApiPropertyOptional() @IsOptional() @IsInt() @IsIn([8, 11, 17, 21, 25]) javaVersion?: number;
  @ApiPropertyOptional({ type: [String] }) @IsOptional() @IsArray() @IsString({ each: true }) jvmFlags?: string[];
  @ApiPropertyOptional() @IsOptional() @IsObject() properties?: Record<string, string>;
}

export class UpdateTemplateDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @Length(1, 64) name?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @Length(0, 500) description?: string;
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(256) @Max(1048576) memoryMb?: number;
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(10) @Max(6400) cpuPercent?: number;
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(128) @Max(10_485_760) diskMb?: number;
  @ApiPropertyOptional() @IsOptional() @IsArray() @IsString({ each: true }) jvmFlags?: string[];
  @ApiPropertyOptional() @IsOptional() @IsObject() properties?: Record<string, string>;
}

export class FromServerDto {
  @ApiProperty() @IsString() @Length(1, 64) name: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @Length(0, 500) description?: string;
}

export class CreateFromTemplateDto {
  @ApiProperty() @IsString() @Length(1, 64) name: string;
  @ApiPropertyOptional({ description: "Omit for automatic placement" }) @IsOptional() @IsUUID() nodeId?: string;
  @ApiProperty({ type: PortRequestDto }) @ValidateNested() @Type(() => PortRequestDto) port: PortRequestDto;
  @ApiProperty() @IsBoolean() eulaAccepted: boolean;
  @ApiPropertyOptional({ description: 'Minecraft version; defaults to the template\'s' }) @IsOptional() @Matches(/^[0-9A-Za-z._-]{1,32}$/) mcVersion?: string;
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(256) @Max(1048576) memoryMb?: number;
  @ApiPropertyOptional() @IsOptional() @IsObject() properties?: Record<string, string>;
}
