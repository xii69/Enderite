import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { BadRequestException, Injectable, PipeTransform } from '@nestjs/common';
import { Transform } from 'class-transformer';
import { IsBoolean, IsIn, IsInt, IsOptional, IsString, Length, Matches, Max, Min } from 'class-validator';
import { PLUGIN_SOURCES, PluginSource } from './types';

const bool = ({ value }: { value: unknown }) => (value === 'true' || value === true ? true : value === 'false' || value === false ? false : value);

export class LinkPluginDto {
  @ApiProperty({ description: 'The jar in plugins/ (or mods/)' }) @IsString() @Length(1, 128) fileName: string;
  @ApiProperty({ enum: PLUGIN_SOURCES }) @IsIn(PLUGIN_SOURCES as unknown as string[]) source: PluginSource;
  @ApiProperty({ description: 'Modrinth project id, Hangar slug or Spiget resource id' }) @IsString() @Matches(/^[A-Za-z0-9._~-]{1,100}$/) externalId: string;
}

export class SearchPluginsQuery {
  @ApiProperty({ enum: PLUGIN_SOURCES }) @IsIn(PLUGIN_SOURCES as unknown as string[]) source: (typeof PLUGIN_SOURCES)[number];
  @ApiPropertyOptional({ description: 'Search text. Empty lists the most downloaded plugins.' }) @IsOptional() @IsString() @Length(0, 80) q?: string;
  @ApiPropertyOptional() @IsOptional() @Transform(({ value }) => Number(value)) @IsInt() @Min(0) @Max(10_000) offset?: number;
  @ApiPropertyOptional({ description: 'Also search plugins not listed as compatible with this server\'s Minecraft version.' })
  @IsOptional() @Transform(bool) @IsBoolean() includeIncompatible?: boolean;
}

export class VersionsQuery {
  @ApiPropertyOptional({ description: 'Include versions not listed as compatible (marked compatible=false).' })
  @IsOptional() @Transform(bool) @IsBoolean() all?: boolean;
}

export class InstallPluginDto {
  @ApiProperty({ enum: PLUGIN_SOURCES }) @IsIn(PLUGIN_SOURCES as unknown as string[]) source: (typeof PLUGIN_SOURCES)[number];
  @ApiProperty({ description: 'Modrinth project id, Hangar slug or Spigot resource id (as returned by search).' })
  @Matches(/^[A-Za-z0-9_.-]{1,100}$/) externalId: string;
  @ApiPropertyOptional({ description: 'Version id from the versions list. Default: newest release compatible with this server.' })
  @IsOptional() @Matches(/^[A-Za-z0-9_.+-]{1,100}$/) versionId?: string;
  @ApiPropertyOptional({ description: 'Install even though the repository does not list the version as compatible.' }) @IsOptional() @IsBoolean() allowIncompatible?: boolean;
  @ApiPropertyOptional({ description: 'Install required dependencies Modrinth lists for this version first (default true).' }) @IsOptional() @IsBoolean() installDependencies?: boolean;
  @ApiPropertyOptional({ description: 'Required for repositories that publish no checksum (SpigotMC via Spiget): the jar cannot be verified.' }) @IsOptional() @IsBoolean() acknowledgeUnverified?: boolean;
}

export class TogglePluginDto {
  @ApiProperty() @IsBoolean() enabled: boolean;
}

export const PLUGIN_FILE_RE = /^[A-Za-z0-9][A-Za-z0-9._+() -]{0,120}\.jar$/;

/** Only plain jar file names reach the daemon: no separators, no leading dot, no ".." sequences. */
@Injectable()
export class PluginFileNamePipe implements PipeTransform<string, string> {
  transform(v: string): string {
    if (!PLUGIN_FILE_RE.test(v) || v.includes('..')) throw new BadRequestException('Invalid plugin file name');
    return v;
  }
}

export class SearchModpacksQuery {
  @ApiPropertyOptional({ description: 'Search text. Empty lists the most downloaded modpacks.' }) @IsOptional() @IsString() @Length(0, 80) q?: string;
  @ApiPropertyOptional() @IsOptional() @Transform(({ value }) => Number(value)) @IsInt() @Min(0) @Max(10_000) offset?: number;
  @ApiPropertyOptional({ description: 'Also list packs for other Minecraft versions.' }) @IsOptional() @Transform(bool) @IsBoolean() includeIncompatible?: boolean;
}

export class InstallModpackDto {
  @ApiProperty({ description: 'Modrinth project id' }) @IsString() @Matches(/^[A-Za-z0-9]{1,16}$/) projectId: string;
  @ApiProperty({ description: 'Modrinth version id' }) @IsString() @Matches(/^[A-Za-z0-9]{1,16}$/) versionId: string;
}
