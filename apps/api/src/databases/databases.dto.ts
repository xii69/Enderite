import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsArray, IsBoolean, IsIn, IsInt, IsObject, IsOptional, IsString, IsUUID, Length, Matches, Max, MaxLength, Min, ArrayMaxSize, ValidateNested } from 'class-validator';
import { DB_NAME_RE, HOST_RE, USER_NAME_RE } from './sql/mysql';

export const INSTANCE_NAME_RE = /^[a-z0-9][a-z0-9-]{0,30}[a-z0-9]$/;
export const HOSTNAME_RE = /^(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*$|^[0-9a-fA-F:]+$/;
export const REDIS_POLICIES = ['noeviction', 'allkeys-lru', 'allkeys-lfu', 'volatile-lru', 'volatile-lfu', 'volatile-ttl', 'allkeys-random', 'volatile-random'] as const;

export class CreateInstanceDto {
  @ApiProperty({ enum: ['MANAGED', 'EXTERNAL'], description: 'MANAGED: Enderite runs the container on a node. EXTERNAL: connect to a server that already exists.' }) @IsIn(['MANAGED', 'EXTERNAL']) hosting: 'MANAGED' | 'EXTERNAL';
  @ApiProperty({ example: 'main', description: 'Lowercase letters, digits and dashes' }) @Matches(INSTANCE_NAME_RE, { message: 'Name: 2-32 lowercase letters, digits or dashes, not starting or ending with a dash' }) name: string;
  @ApiPropertyOptional({ description: 'Managed: the node that runs it (must be the node the panel runs on)' }) @IsOptional() @IsUUID() nodeId?: string;
  @ApiPropertyOptional({ description: 'Managed: memory limit in MB' }) @IsOptional() @IsInt() @Min(128) @Max(262144) memoryMb?: number;
  @ApiPropertyOptional({ description: 'MariaDB managed: most clients connected at once (10-10000, default 500)' }) @IsOptional() @IsInt() @Min(10) @Max(10000) maxConnections?: number;
  @ApiPropertyOptional({ description: 'Managed: CPU limit in percent of one core (default 100)' }) @IsOptional() @IsInt() @Min(10) @Max(6400) cpuPercent?: number;
  @ApiPropertyOptional({ description: 'Managed: image override (mariadb/redis/valkey only)' }) @IsOptional() @IsString() @MaxLength(120) image?: string;
  @ApiPropertyOptional({ enum: REDIS_POLICIES, description: 'Redis managed: what happens when memory is full' }) @IsOptional() @IsIn(REDIS_POLICIES as unknown as string[]) maxMemoryPolicy?: string;
  @ApiPropertyOptional({ description: 'Redis managed: persist writes to disk (append-only file)' }) @IsOptional() @IsBoolean() appendOnly?: boolean;
  @ApiPropertyOptional({ description: 'External: host name or IP address' }) @IsOptional() @Matches(HOSTNAME_RE, { message: 'Enter a host name or an IP address' }) @MaxLength(253) host?: string;
  @ApiPropertyOptional({ description: 'External: port' }) @IsOptional() @IsInt() @Min(1) @Max(65535) port?: number;
  @ApiPropertyOptional({ description: 'External: user that administers the server (MariaDB: needs CREATE USER and GRANT OPTION)' }) @IsOptional() @IsString() @Length(1, 64) adminUser?: string;
  @ApiPropertyOptional({ description: 'External: that user\'s password' }) @IsOptional() @IsString() @MaxLength(256) adminPassword?: string;
}

export class UpdateInstanceDto {
  @ApiPropertyOptional() @IsOptional() @Matches(INSTANCE_NAME_RE, { message: 'Name: 2-32 lowercase letters, digits or dashes' }) name?: string;
  @ApiPropertyOptional({ description: 'Managed: needs the instance stopped' }) @IsOptional() @IsInt() @Min(128) @Max(262144) memoryMb?: number;
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(10) @Max(6400) cpuPercent?: number;
  @ApiPropertyOptional({ description: 'MariaDB managed: most clients connected at once (10-10000); needs the instance stopped' }) @IsOptional() @IsInt() @Min(10) @Max(10000) maxConnections?: number;
  @ApiPropertyOptional() @IsOptional() @IsIn(REDIS_POLICIES as unknown as string[]) maxMemoryPolicy?: string;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() appendOnly?: boolean;
  @ApiPropertyOptional({ description: 'External: new address' }) @IsOptional() @Matches(HOSTNAME_RE) @MaxLength(253) host?: string;
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(1) @Max(65535) port?: number;
  @ApiPropertyOptional() @IsOptional() @IsString() @Length(1, 64) adminUser?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(256) adminPassword?: string;
}

export class PowerDto { @ApiProperty({ enum: ['start', 'stop', 'restart', 'kill'] }) @IsIn(['start', 'stop', 'restart', 'kill']) action: 'start' | 'stop' | 'restart' | 'kill'; }

export class ConfirmDto { @ApiPropertyOptional({ description: 'Type the name to confirm' }) @IsOptional() @IsString() @MaxLength(128) confirm?: string; }

// ───────── MariaDB administration ─────────
export class CreateSqlDatabaseDto {
  @ApiProperty() @Matches(DB_NAME_RE, { message: 'Database name: letters, digits, _ $ and - (up to 64)' }) name: string;
  @ApiPropertyOptional() @IsOptional() @Matches(/^[a-z0-9_]{1,32}$/) charset?: string;
  @ApiPropertyOptional() @IsOptional() @Matches(/^[a-z0-9_]{1,64}$/) collation?: string;
  @ApiPropertyOptional({ description: 'Also create a user with full access to this database and return its password once' }) @IsOptional() @IsBoolean() createUser?: boolean;
  @ApiPropertyOptional({ description: 'User name for createUser (default: the database name)' }) @IsOptional() @Matches(USER_NAME_RE) username?: string;
}
export class CreateSqlUserDto {
  @ApiProperty() @Matches(USER_NAME_RE, { message: 'User names: letters, digits and . _ $ - (up to 32)' }) user: string;
  @ApiPropertyOptional({ description: 'Hosts the user may connect from. % = anywhere (the default; the database is not published beyond this machine anyway).' }) @IsOptional() @Matches(HOST_RE) host?: string;
  @ApiPropertyOptional({ description: 'Leave empty to generate one' }) @IsOptional() @IsString() @Length(8, 128) password?: string;
  @ApiPropertyOptional() @IsOptional() @Matches(DB_NAME_RE) database?: string;
  @ApiPropertyOptional({ description: 'Several databases at once' }) @IsOptional() @IsArray() @ArrayMaxSize(200) @Matches(DB_NAME_RE, { each: true }) databases?: string[];
  @ApiPropertyOptional({ description: 'Every database that exists now (system schemas are never included)' }) @IsOptional() @IsBoolean() allDatabases?: boolean;
  @ApiPropertyOptional({ enum: ['all', 'readwrite', 'readonly'] }) @IsOptional() @IsIn(['all', 'readwrite', 'readonly']) access?: 'all' | 'readwrite' | 'readonly';
}
export class SqlUserRefDto { @ApiProperty() @Matches(USER_NAME_RE) user: string; @ApiPropertyOptional() @IsOptional() @Matches(HOST_RE) host?: string; }
export class SetSqlPasswordDto extends SqlUserRefDto { @ApiPropertyOptional({ description: 'Leave empty to generate one' }) @IsOptional() @IsString() @Length(8, 128) password?: string; }
export class GrantDto extends SqlUserRefDto {
  @ApiPropertyOptional() @IsOptional() @Matches(DB_NAME_RE) database?: string;
  @ApiPropertyOptional({ description: 'Several databases at once' }) @IsOptional() @IsArray() @ArrayMaxSize(200) @Matches(DB_NAME_RE, { each: true }) databases?: string[];
  @ApiPropertyOptional({ description: 'Every database that exists now (system schemas are never included)' }) @IsOptional() @IsBoolean() allDatabases?: boolean;
  @ApiProperty({ enum: ['all', 'readwrite', 'readonly', 'none'] }) @IsIn(['all', 'readwrite', 'readonly', 'none']) access: 'all' | 'readwrite' | 'readonly' | 'none';
}

// ───────── data editor ─────────
export class TableRefQuery {
  @ApiProperty() @Matches(DB_NAME_RE) database: string;
  @ApiProperty() @IsString() @Length(1, 64) table: string;
}
export class FilterDto {
  @ApiProperty() @IsString() @MaxLength(64) column: string;
  @ApiProperty() @IsIn(['eq', 'ne', 'lt', 'lte', 'gt', 'gte', 'contains', 'startswith', 'null', 'notnull']) op: 'eq' | 'ne' | 'lt' | 'lte' | 'gt' | 'gte' | 'contains' | 'startswith' | 'null' | 'notnull';
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(500) value?: string;
}
export class BrowseDto extends TableRefQuery {
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(1) @Max(1_000_000) page?: number;
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(1) @Max(500) pageSize?: number;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(64) sort?: string;
  @ApiPropertyOptional() @IsOptional() @IsIn(['asc', 'desc']) dir?: 'asc' | 'desc';
  @ApiPropertyOptional({ type: [FilterDto] }) @IsOptional() @IsArray() @ArrayMaxSize(10) @ValidateNested({ each: true }) @Type(() => FilterDto) filters?: FilterDto[];
}
export class InsertRowDto extends TableRefQuery { @ApiProperty() @IsObject() values: Record<string, unknown>; }
export class UpdateRowDto extends TableRefQuery { @ApiProperty() @IsObject() key: Record<string, unknown>; @ApiProperty() @IsObject() set: Record<string, unknown>; }
export class DeleteRowsDto extends TableRefQuery { @ApiProperty() @IsArray() @ArrayMaxSize(500) keys: Record<string, unknown>[]; }
export class RunSqlDto { @ApiPropertyOptional() @IsOptional() @Matches(DB_NAME_RE) database?: string; @ApiProperty() @IsString() @Length(1, 100_000) sql: string; }

// ───────── import / backup ─────────
export class ImportLiveDto {
  @ApiProperty({ description: 'Source server address' }) @Matches(HOSTNAME_RE) @MaxLength(253) host: string;
  @ApiProperty() @IsInt() @Min(1) @Max(65535) port: number;
  @ApiProperty() @IsString() @Length(1, 64) user: string;
  @ApiProperty() @IsString() @MaxLength(256) password: string;
  @ApiProperty({ type: [String], description: 'Source databases to copy' }) @IsArray() @ArrayMaxSize(50) @Matches(DB_NAME_RE, { each: true }) databases: string[];
  @ApiPropertyOptional({ description: 'Overwrite databases that already exist here and have tables' }) @IsOptional() @IsBoolean() overwrite?: boolean;
  @ApiPropertyOptional({ description: 'Also copy the users that have access to those databases, with their passwords' }) @IsOptional() @IsBoolean() copyUsers?: boolean;
  @ApiPropertyOptional({ description: 'Target database name when copying one database under a different name' }) @IsOptional() @Matches(DB_NAME_RE) targetName?: string;
}
export class ProbeDto {
  @ApiProperty() @Matches(HOSTNAME_RE) @MaxLength(253) host: string;
  @ApiProperty() @IsInt() @Min(1) @Max(65535) port: number;
  @ApiProperty() @IsString() @Length(1, 64) user: string;
  @ApiProperty() @IsString() @MaxLength(256) password: string;
  @ApiPropertyOptional({ description: 'Redis only: database number' }) @IsOptional() @IsInt() @Min(0) @Max(63) db?: number;
}
export class BackupNowDto {
  @ApiPropertyOptional({ type: [String], description: 'Databases to back up (empty = every user database)' }) @IsOptional() @IsArray() @ArrayMaxSize(50) @Matches(DB_NAME_RE, { each: true }) databases?: string[];
}
export class RestoreDto {
  @ApiProperty() @IsUUID() backupId: string;
  @ApiPropertyOptional({ description: 'Restore into this database (default: the one it was taken from)' }) @IsOptional() @Matches(DB_NAME_RE) targetName?: string;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() overwrite?: boolean;
}
export class ScheduleDto {
  @ApiPropertyOptional({ type: [String] }) @IsOptional() @IsArray() @ArrayMaxSize(50) @Matches(DB_NAME_RE, { each: true }) databases?: string[];
  @ApiProperty({ example: '0 4 * * *' }) @IsString() @Length(5, 100) cron: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(64) timezone?: string;
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(1) @Max(365) retainCount?: number;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() enabled?: boolean;
}
export class LockDto { @ApiProperty() @IsBoolean() locked: boolean; }
