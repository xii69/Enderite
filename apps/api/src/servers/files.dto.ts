import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsInt, IsOptional, IsString, Max, MaxLength, Min, MinLength } from 'class-validator';

export class SearchQuery {
  @ApiPropertyOptional({ description: 'Folder to search below (default: the server root)' }) @IsOptional() @IsString() @MaxLength(1024) path?: string;
  @ApiPropertyOptional({ description: 'Words that must all occur in the name' }) @IsOptional() @IsString() @MaxLength(100) q?: string;
}

export class PathQuery {
  @ApiPropertyOptional({ description: 'Path inside the server directory ("" = its root). Climbing out is clamped, symlinks are never followed out.' })
  @IsOptional() @IsString() @MaxLength(1024) path?: string;
}
export class WriteFileDto { @ApiProperty() @IsString() @MaxLength(2 * 1024 * 1024) content: string; }
export class MkdirDto { @ApiProperty() @IsString() @MaxLength(1024) path: string; }
export class RenameDto {
  @ApiProperty() @IsString() @MaxLength(1024) from: string;
  @ApiProperty() @IsString() @MaxLength(1024) to: string;
}
export class CommandDto { @ApiProperty() @IsString() @MaxLength(1000) command: string; }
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
