import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsArray, IsBoolean, IsIn, IsInt, IsNumber, IsOptional, IsString, Length, Matches, Max, MaxLength, Min, ArrayMaxSize, ArrayMinSize } from 'class-validator';
import { HOSTNAME_RE } from '../databases.dto';

export const DB_INDEX = (d: object) => d;
export class DbIndexQuery { @ApiPropertyOptional({ description: 'Redis database number (default 0)' }) @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(63) db?: number }
export class ScanQuery extends DbIndexQuery {
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(10) cursor?: string;
  @ApiPropertyOptional({ description: 'Glob pattern, e.g. user:*' }) @IsOptional() @IsString() @MaxLength(200) match?: string;
  @ApiPropertyOptional() @IsOptional() @IsIn(['string', 'hash', 'list', 'set', 'zset', 'stream']) type?: string;
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() @Min(10) @Max(1000) count?: number;
}
export class KeyQuery extends DbIndexQuery {
  @ApiProperty() @IsString() @Length(1, 2000) key: string;
  @ApiPropertyOptional({ description: 'List/zset: element offset. Hash/set: the cursor from the previous page.' }) @IsOptional() @IsString() @MaxLength(20) offset?: string;
  @ApiPropertyOptional() @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(500) count?: number;
}
export class WriteKeyDto extends DbIndexQuery {
  @ApiProperty() @IsString() @Length(1, 2000) key: string;
  @ApiPropertyOptional({ description: 'Set to create a new key' }) @IsOptional() @IsIn(['string', 'hash', 'list', 'set', 'zset']) type?: 'string' | 'hash' | 'list' | 'set' | 'zset';
  @ApiPropertyOptional() @IsOptional() @IsIn(['set', 'hset', 'hdel', 'lset', 'lpush', 'rpush', 'lrem', 'sadd', 'srem', 'zadd', 'zrem']) op?: 'set' | 'hset' | 'hdel' | 'lset' | 'lpush' | 'rpush' | 'lrem' | 'sadd' | 'srem' | 'zadd' | 'zrem';
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(1_048_576) field?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(1_048_576) value?: string;
  @ApiPropertyOptional() @IsOptional() @IsInt() index?: number;
  @ApiPropertyOptional() @IsOptional() @IsNumber() score?: number;
  @ApiPropertyOptional({ description: 'Seconds until the new key expires' }) @IsOptional() @IsInt() @Min(1) @Max(31_536_000 * 10) ttl?: number;
}
export class DeleteKeysDto extends DbIndexQuery { @ApiProperty() @IsArray() @ArrayMinSize(1) @ArrayMaxSize(500) @IsString({ each: true }) keys: string[]; }
export class TtlDto extends DbIndexQuery {
  @ApiProperty() @IsString() @Length(1, 2000) key: string;
  @ApiProperty({ description: 'Seconds; null removes the expiry' }) @IsOptional() @IsInt() @Min(1) seconds: number | null;
}
export class RedisRenameDto extends DbIndexQuery {
  @ApiProperty() @IsString() @Length(1, 2000) key: string;
  @ApiProperty() @IsString() @Length(1, 2000) to: string;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() overwrite?: boolean;
}
export class RedisCommandDto extends DbIndexQuery {
  @ApiProperty({ example: 'GET mykey' }) @IsString() @Length(1, 20_000) command: string;
  @ApiPropertyOptional({ description: 'FLUSHALL/FLUSHDB need the instance name here' }) @IsOptional() @IsString() @MaxLength(128) confirm?: string;
}
export class FlushDto extends DbIndexQuery { @ApiProperty() @IsString() @MaxLength(128) confirm: string; }
export class ImportRedisLiveDto {
  @ApiProperty() @Matches(HOSTNAME_RE) @MaxLength(253) host: string;
  @ApiProperty() @IsInt() @Min(1) @Max(65535) port: number;
  @ApiPropertyOptional({ description: 'Leave empty for the default user' }) @IsOptional() @IsString() @MaxLength(64) user?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(256) password?: string;
  @ApiPropertyOptional({ description: 'Source database number (default 0)' }) @IsOptional() @IsInt() @Min(0) @Max(63) sourceDb?: number;
  @ApiPropertyOptional({ description: 'Database number to write into here (default: same as the source)' }) @IsOptional() @IsInt() @Min(0) @Max(63) targetDb?: number;
  @ApiPropertyOptional({ description: 'Only keys matching this glob pattern' }) @IsOptional() @IsString() @MaxLength(200) match?: string;
  @ApiPropertyOptional({ description: 'Replace keys that already exist here (default: leave them and count them as skipped)' }) @IsOptional() @IsBoolean() overwrite?: boolean;
}
export class ProbeRedisDto {
  @ApiProperty() @Matches(HOSTNAME_RE) @MaxLength(253) host: string;
  @ApiProperty() @IsInt() @Min(1) @Max(65535) port: number;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(64) user?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(256) password?: string;
}
export class RedisBackupDto { @ApiPropertyOptional({ type: [Number], description: 'Database numbers (empty = every database that has keys)' }) @IsOptional() @IsArray() @ArrayMaxSize(64) @IsInt({ each: true }) @Min(0, { each: true }) @Max(63, { each: true }) databases?: number[]; }
export class RedisRestoreDto {
  @ApiProperty() @IsString() @Length(36, 36) backupId: string;
  @ApiPropertyOptional({ description: 'Database number to restore into (default: where it came from)' }) @IsOptional() @IsInt() @Min(0) @Max(63) targetDb?: number;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() overwrite?: boolean;
}
export class RedisUploadQuery extends DbIndexQuery {
  @ApiProperty() @IsString() @MaxLength(255) name: string;
  @ApiPropertyOptional() @IsOptional() @Type(() => Boolean) overwrite?: boolean;
}
export class RedisExportQuery extends DbIndexQuery {}
