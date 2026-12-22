import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsInt, IsIn, IsOptional, IsString, Matches, Max, MaxLength, Min, MinLength } from 'class-validator';

export class SearchQuery {
  @ApiPropertyOptional({ description: 'Folder to search below (default: the server root)' }) @IsOptional() @IsString() @MaxLength(1024) path?: string;
  @ApiPropertyOptional({ description: 'Words that must all occur in the name' }) @IsOptional() @IsString() @MaxLength(100) q?: string;
}

export class PathQuery {
  @ApiPropertyOptional({ description: 'Path inside the server directory ("" = its root). Climbing out is clamped, symlinks are never followed out.' })
  @IsOptional() @IsString() @MaxLength(1024) path?: string;
}
export class ReadFileQuery extends PathQuery {
  @ApiPropertyOptional({ description: 'Read only a part, starting at this byte (default 0). For files of any size; the answer has nextOffset while there is more' })
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(Number.MAX_SAFE_INTEGER) offset?: number;
  @ApiPropertyOptional({ description: 'How many bytes to read, 4 to 2097152 (default 262144 when offset is given)' })
  @IsOptional() @Type(() => Number) @IsInt() @Min(4) @Max(2 * 1024 * 1024) length?: number;
}
export class WriteFileDto {
  @ApiProperty() @IsString() @MaxLength(2 * 1024 * 1024) content: string;
  @ApiPropertyOptional({ description: 'The sha256 the file had when you read it. When it is different now (or the file is gone) nothing is written and the answer is 409.' })
  @IsOptional() @IsString() @Matches(/^[0-9a-f]{64}$/i, { message: 'expectedSha256 must be 64 hexadecimal digits' }) expectedSha256?: string;
}
export class MkdirDto { @ApiProperty() @IsString() @MaxLength(1024) path: string; }
export class RenameDto {
  @ApiProperty() @IsString() @MaxLength(1024) from: string;
  @ApiProperty() @IsString() @MaxLength(1024) to: string;
}
export class CommandDto {
  @ApiProperty() @IsString() @MaxLength(1000) command: string;
  @ApiPropertyOptional({ description: 'Wait this many milliseconds (100 to 10000) and return the lines the server printed meanwhile. They can include output that has nothing to do with the command, and miss a slow answer.' })
  @IsOptional() @IsInt() @Min(100) @Max(10_000) waitMs?: number;
}
export class LogTailQuery {
  @ApiPropertyOptional({ description: 'How many of the newest console lines (1 to 1000)', default: 500 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(1000) tail?: number;
}
export class LogShareDto {
  @ApiPropertyOptional({ example: 'latest.log', description: 'A log file as logs/files lists it (default: the newest console lines)' }) @IsOptional() @IsString() @MinLength(1) @MaxLength(255) file?: string;
}
const CLOCK = /^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/;
export class LogFileQuery {
  @ApiPropertyOptional({ description: 'First line to return, counted from 1', default: 1 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) fromLine?: number;
  @ApiPropertyOptional({ description: 'How many lines (1 to 5000)', default: 500 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(5000) lines?: number;
  @ApiPropertyOptional({ example: '14:30', description: 'Start at the first line printed at or after this time of day, as printed in the log (HH:MM or HH:MM:SS)' }) @IsOptional() @Matches(CLOCK, { message: 'from must be a time such as 14:30 or 14:30:15' }) from?: string;
  @ApiPropertyOptional({ example: '15:00', description: 'Stop after this time of day, as printed in the log' }) @IsOptional() @Matches(CLOCK, { message: 'to must be a time such as 14:30 or 14:30:15' }) to?: string;
}
export class GrepQuery extends PathQuery {
  @ApiProperty({ description: 'The text to find (literal, not a pattern), 1 to 200 characters' }) @IsString() @MinLength(1) @MaxLength(200) q: string;
  @ApiPropertyOptional({ example: '*.yml', description: 'Only files with this name; * and ? are wildcards. With a slash it is matched against the whole path (plugins/*/config.yml).' }) @IsOptional() @IsString() @MaxLength(200) glob?: string;
  @ApiPropertyOptional({ enum: ['true', 'false'], default: 'false' }) @IsOptional() @IsIn(['true', 'false']) ignoreCase?: 'true' | 'false';
  @ApiPropertyOptional({ description: 'Stop after this many matches (1 to 1000)', default: 200 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(1000) max?: number;
}
export class RestoreCopyDto {
  @ApiPropertyOptional({ type: [String], description: 'Only these files or folders of the copy (default: all of it)' }) @IsOptional() @IsArray() @ArrayMinSize(1) @ArrayMaxSize(1000) @IsString({ each: true }) @MaxLength(1024, { each: true }) paths?: string[];
  @ApiPropertyOptional({ default: false, description: 'Replace files that exist again. They are kept as a new copy first. Without this the answer is 409 when any exist.' }) @IsOptional() @IsBoolean() overwrite?: boolean;
}
export class MetricsQuery { @ApiPropertyOptional({ enum: ['1h', '6h', '24h', '7d'], default: '1h' }) @IsOptional() @IsString() range?: string; }

export class PathsDto {
  @ApiProperty({ type: [String] }) @IsArray() @ArrayMinSize(1) @ArrayMaxSize(1000) @IsString({ each: true }) @MaxLength(1024, { each: true }) paths: string[];
}
export class ArchiveDto extends PathsDto {
  @ApiProperty({ description: 'Where to write the .zip (a path inside the server directory)' }) @IsString() @MaxLength(1024) dest: string;
}
export class MoveCopyDto extends PathsDto {
  @ApiProperty({ description: 'Destination folder ("" = the server root)' }) @IsString() @MaxLength(1024) dest: string;
}
export class ExtractDto {
  @ApiProperty({ description: 'The .zip, .tar, .tar.gz or .tgz to unpack' }) @IsString() @MaxLength(1024) path: string;
  @ApiProperty({ description: 'Folder to unpack into (created if needed)' }) @IsString() @MaxLength(1024) dest: string;
  @ApiPropertyOptional({ description: 'Replace files that already exist; otherwise extraction is refused when any exist' }) @IsOptional() @IsBoolean() overwrite?: boolean;
  @ApiPropertyOptional({ description: 'Drop the single top-level folder that holds the whole archive (needs daemon protocol 15)' }) @IsOptional() @IsBoolean() strip?: boolean;
}
export class ShellDto {
  @ApiProperty({ description: 'One command line, run by `sh -c` in the server folder (or in workdir)', example: 'ls -la && sqlite3 data/license.db .tables' }) @IsString() @MinLength(1) @MaxLength(8192) command: string;
  @ApiPropertyOptional({ description: 'A folder inside the server folder, relative (default: the server folder itself)' }) @IsOptional() @IsString() @MaxLength(400) workdir?: string;
  @ApiPropertyOptional({ description: 'Seconds before the command is killed (1 to 600, default 60)' }) @IsOptional() @IsInt() @Min(1) @Max(600) timeoutSec?: number;
}
export class ImportNameDto {
  @ApiProperty({ description: 'Name of a folder in the node\'s import inbox' }) @IsString() @MinLength(1) @MaxLength(255) name: string;
}
