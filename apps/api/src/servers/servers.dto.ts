import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsBoolean, IsIn, IsInt, IsObject, IsOptional, IsString, IsUUID, Length, Matches, Max, MaxLength, Min, ValidateNested } from 'class-validator';
import { ICON_COLOR_PATTERN, ICON_NAMES } from '@enderite/shared';
import { PageQuery } from '../common/pagination';

export const SOFTWARE = ['VANILLA', 'SPIGOT', 'PAPER', 'PURPUR', 'LEAF', 'FOLIA', 'VELOCITY', 'FABRIC', 'FORGE', 'NEOFORGE', 'APP'] as const;
export const STATES = ['OFFLINE', 'STARTING', 'RUNNING', 'STOPPING', 'CRASHED', 'INSTALLING', 'ERROR'] as const;
export const VERSION_RE = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$/;

export class PortRequestDto {
  @ApiPropertyOptional({ description: 'Host port. Omit to auto-allocate from the node\'s range.' }) @IsOptional() @IsInt() @Min(1024) @Max(65535) hostPort?: number;
  @ApiProperty({
    enum: ['INTERNAL', 'HOST_LOCAL', 'LAN', 'PUBLIC'],
    description: 'INTERNAL: not published on the host. HOST_LOCAL: 127.0.0.1 only. LAN/PUBLIC: published on the node bind address — note that Docker publishing bypasses most host firewalls and is separate from router port forwarding.',
  }) @IsIn(['INTERNAL', 'HOST_LOCAL', 'LAN', 'PUBLIC']) scope: 'INTERNAL' | 'HOST_LOCAL' | 'LAN' | 'PUBLIC';
  @ApiPropertyOptional({ description: 'Specific host IP to bind (LAN/PUBLIC only). Defaults to the node bind address.' }) @IsOptional() @IsString() @Length(2, 45) bindIp?: string;
  @ApiPropertyOptional({ description: 'The port the program listens on inside the container (software APP only; default 8080). Minecraft software always uses its own port.' }) @IsOptional() @IsInt() @Min(1) @Max(65535) containerPort?: number;
}

export class CreateServerDto {
  @ApiProperty() @IsString() @Length(1, 64) name: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @Length(0, 500) description?: string;
  @ApiPropertyOptional({ description: 'Omit to let the panel choose (online, not cordoned, under its caps, most free memory)' }) @IsOptional() @IsUUID() nodeId?: string;
  @ApiProperty({ enum: SOFTWARE }) @IsIn(SOFTWARE as unknown as string[]) software: (typeof SOFTWARE)[number];
  @ApiPropertyOptional({ example: '1.21.4', description: 'Required for Minecraft software. Ignored for software APP (a Java app has no Minecraft version).' }) @IsOptional() @Matches(VERSION_RE) mcVersion?: string;
  @ApiPropertyOptional({ description: 'Build id: a number for Paper/Folia/Velocity, a loader or installer version for Fabric/Forge/NeoForge. Default: newest STABLE (Forge: recommended).' }) @IsOptional() @Matches(/^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$/) buildId?: string;
  @ApiPropertyOptional({ description: 'Java major version. Default: the recommended one for this Minecraft version.' }) @IsOptional() @IsInt() @IsIn([8, 11, 17, 21, 25]) javaVersion?: number;
  @ApiPropertyOptional({ description: 'A managed Java runtime (GET /java) on the same node, instead of a stock Java version.' }) @IsOptional() @IsUUID() javaRuntimeId?: string;
  @ApiPropertyOptional({ type: [String], description: 'Arguments after the jar (options of the Minecraft server itself)' }) @IsOptional() @IsArray() @IsString({ each: true }) programArgs?: string[];
  @ApiProperty() @IsInt() @Min(256) @Max(1048576) memoryMb: number;
  @ApiProperty({ description: '100 = one full core' }) @IsInt() @Min(10) @Max(6400) cpuPercent: number;
  @ApiProperty() @IsInt() @Min(128) @Max(10_485_760) diskMb: number;
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(0) @Max(1048576) swapMb?: number;
  @ApiPropertyOptional({ type: [String] }) @IsOptional() @IsArray() @IsString({ each: true }) jvmFlags?: string[];
  @ApiPropertyOptional({ description: 'Environment variables of the server process (no variables that inject code into the JVM)' }) @IsOptional() @IsObject() envVars?: Record<string, string>;
  @ApiPropertyOptional({ type: [String], description: 'Labels for finding and grouping servers (at most 8)' }) @IsOptional() @IsArray() @ArrayMaxSize(20) @IsString({ each: true }) @Length(0, 64, { each: true }) tags?: string[];
  @ApiPropertyOptional({ enum: ['MANUAL', 'AUTO', 'PERCENT', 'FIXED'], description: 'How the Java heap is sized. MANUAL: heapValue MiB is the server memory (-Xms = -Xmx) and memoryMb is the container limit; no other JVM area is capped. AUTO: whatever is left of the limit after the other memory areas. PERCENT: a share of the limit. FIXED: an exact size in MiB.' }) @IsOptional() @IsIn(['MANUAL', 'AUTO', 'PERCENT', 'FIXED']) heapMode?: 'MANUAL' | 'AUTO' | 'PERCENT' | 'FIXED';
  @ApiPropertyOptional({ nullable: true, description: 'Server memory in MiB (MANUAL or FIXED, at least 256) or percent of the limit (PERCENT, 25-90). Ignored for AUTO.' }) @IsOptional() @IsInt() @Min(1) @Max(1048576) heapValue?: number | null;
  @ApiPropertyOptional({ enum: ['NONE', 'RECOMMENDED'], description: 'RECOMMENDED adds the published tuned JVM flags for this kind of server (Aikar\'s flags, or Velocity\'s flags for proxies).' }) @IsOptional() @IsIn(['NONE', 'RECOMMENDED']) flagPreset?: 'NONE' | 'RECOMMENDED';
  @ApiProperty({ type: PortRequestDto }) @ValidateNested() @Type(() => PortRequestDto) port: PortRequestDto;
  @ApiPropertyOptional({ description: 'server.properties values applied at install' }) @IsOptional() @IsObject() properties?: Record<string, string>;
  @ApiPropertyOptional({ description: 'Must be true for Minecraft servers other than Velocity: accepts https://aka.ms/MinecraftEULA. Not used for software APP.' }) @IsOptional() @IsBoolean() eulaAccepted?: boolean;
  @ApiPropertyOptional({ description: 'Do not download software; the administrator will upload a JAR.' }) @IsOptional() @IsBoolean() manualJar?: boolean;
}

export class UpdateServerDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @Length(1, 64) name?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @Length(0, 500) description?: string;
  @ApiPropertyOptional({ description: 'The version Enderite records for this server (plugin compatibility). Use it when you run your own JAR; nothing is downloaded.' })
  @IsOptional() @IsString() @Matches(/^[0-9A-Za-z][0-9A-Za-z._+-]{0,39}$/, { message: 'Version: letters, digits, . _ + - (max 40 characters)' }) mcVersion?: string;
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(256) @Max(1048576) memoryMb?: number;
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(10) @Max(6400) cpuPercent?: number;
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(128) @Max(10_485_760) diskMb?: number;
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(0) @Max(1048576) swapMb?: number;
  @ApiPropertyOptional() @IsOptional() @IsInt() @IsIn([8, 11, 17, 21, 25]) javaVersion?: number;
  @ApiPropertyOptional({ nullable: true, description: 'A managed Java runtime on the server\'s node. null returns to the stock Java version.' }) @IsOptional() @IsUUID() javaRuntimeId?: string | null;
  @ApiPropertyOptional({ description: 'The file the server starts from: a .jar in its folder' }) @IsOptional() @IsString() @Length(1, 220) jarFileName?: string;
  @ApiPropertyOptional({ type: [String], description: 'Arguments after the jar (options of the Minecraft server itself)' }) @IsOptional() @IsArray() @IsString({ each: true }) programArgs?: string[];
  @ApiPropertyOptional({ type: [String] }) @IsOptional() @IsArray() @IsString({ each: true }) jvmFlags?: string[];
  @ApiPropertyOptional({ nullable: true, description: 'A regular expression for the console line that means the server is up, for forks that do not print the usual "Done (…)!" line. null or empty = the usual line. Needs daemon protocol 18.' }) @IsOptional() @IsString() @MaxLength(200) readyPattern?: string | null;
  @ApiPropertyOptional({ description: 'Environment variables of the server process (no variables that inject code into the JVM)' }) @IsOptional() @IsObject() envVars?: Record<string, string>;
  @ApiPropertyOptional({ type: [String], description: 'Labels for finding and grouping servers (at most 8)' }) @IsOptional() @IsArray() @ArrayMaxSize(20) @IsString({ each: true }) @Length(0, 64, { each: true }) tags?: string[];
  @ApiPropertyOptional({ nullable: true, enum: ICON_NAMES as unknown as string[], description: 'The server\'s icon in the panel. null: chosen automatically' }) @IsOptional() @IsIn(ICON_NAMES as unknown as string[]) icon?: string | null;
  @ApiPropertyOptional({ nullable: true, description: 'The icon\'s colour: a name that follows the theme (red, orange, yellow, lime, green, teal, cyan, blue, indigo, purple, pink, gray) or #rrggbb. null: chosen automatically' }) @IsOptional() @Matches(ICON_COLOR_PATTERN, { message: 'That colour does not exist: use a colour name or #rrggbb' }) iconColor?: string | null;
  @ApiPropertyOptional({ enum: ['MANUAL', 'AUTO', 'PERCENT', 'FIXED'], description: 'How the Java heap is sized. MANUAL: heapValue MiB is the server memory (-Xms = -Xmx) and memoryMb is the container limit; no other JVM area is capped. AUTO: whatever is left of the limit after the other memory areas. PERCENT: a share of the limit. FIXED: an exact size in MiB.' }) @IsOptional() @IsIn(['MANUAL', 'AUTO', 'PERCENT', 'FIXED']) heapMode?: 'MANUAL' | 'AUTO' | 'PERCENT' | 'FIXED';
  @ApiPropertyOptional({ nullable: true, description: 'Server memory in MiB (MANUAL or FIXED, at least 256) or percent of the limit (PERCENT, 25-90). Ignored for AUTO.' }) @IsOptional() @IsInt() @Min(1) @Max(1048576) heapValue?: number | null;
  @ApiPropertyOptional({ enum: ['NONE', 'RECOMMENDED'], description: 'RECOMMENDED adds the published tuned JVM flags for this kind of server (Aikar\'s flags, or Velocity\'s flags for proxies).' }) @IsOptional() @IsIn(['NONE', 'RECOMMENDED']) flagPreset?: 'NONE' | 'RECOMMENDED';
  @ApiPropertyOptional({ enum: ['NEVER', 'ONCE', 'RETRY_N', 'CONTINUOUS'], description: 'What to do when the server crashes (exits unexpectedly)' })
  @IsOptional() @IsIn(['NEVER', 'ONCE', 'RETRY_N', 'CONTINUOUS']) crashPolicy?: 'NEVER' | 'ONCE' | 'RETRY_N' | 'CONTINUOUS';
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(1) @Max(20) crashMaxRetries?: number;
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(1) @Max(3600) crashBackoffBaseSec?: number;
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(1) @Max(86400) crashBackoffMaxSec?: number;
}

export class PowerDto {
  @ApiProperty({ enum: ['start', 'stop', 'restart', 'kill'] }) @IsIn(['start', 'stop', 'restart', 'kill']) action: 'start' | 'stop' | 'restart' | 'kill';
}

export class TransferDto {
  @ApiProperty({ description: 'The node the server should move to' }) @IsUUID() targetNodeId: string;
  @ApiPropertyOptional({ description: 'Confirm that backups stored only on the old node are deleted with it' }) @IsOptional() @IsBoolean() discardLocalBackups?: boolean;
  @ApiPropertyOptional({ description: 'Confirm that Docker networks (which exist on one node only) are left behind' }) @IsOptional() @IsBoolean() dropNetworks?: boolean;
}

export class InstallDto {
  @ApiProperty({ enum: ['reinstall', 'update'], description: 'reinstall: re-download the current version. update: install a different version/build.' })
  @IsIn(['reinstall', 'update']) action: 'reinstall' | 'update';
  @ApiPropertyOptional() @IsOptional() @Matches(VERSION_RE) mcVersion?: string;
  @ApiPropertyOptional() @IsOptional() @Matches(/^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$/) buildId?: string;
  @ApiPropertyOptional({ description: 'Updates: take a backup now and wait for it before installing.' })
  @IsOptional() @IsBoolean() backupFirst?: boolean;
  @ApiPropertyOptional({ description: 'Updates need a backup from the last 24 h; this confirms you accept updating without one.' })
  @IsOptional() @IsBoolean() acknowledgeNoBackup?: boolean;
}

export class ServerListQuery extends PageQuery {
  @ApiPropertyOptional() @IsOptional() @IsString() @Length(0, 64) q?: string;
  @ApiPropertyOptional({ enum: STATES }) @IsOptional() @IsIn(STATES as unknown as string[]) state?: string;
  @ApiPropertyOptional({ enum: SOFTWARE }) @IsOptional() @IsIn(SOFTWARE as unknown as string[]) software?: string;
  @ApiPropertyOptional() @IsOptional() @IsUUID() nodeId?: string;
  @ApiPropertyOptional({ description: 'Only servers carrying this tag' }) @IsOptional() @IsString() @Length(1, 24) tag?: string;
}

export class CloneServerDto {
  @ApiProperty() @IsString() @Length(1, 64) name: string;
  @ApiPropertyOptional({ description: 'Another node for the copy. Default: the same node.' }) @IsOptional() @IsUUID() nodeId?: string;
  @ApiProperty({ type: PortRequestDto }) @ValidateNested() @Type(() => PortRequestDto) port: PortRequestDto;
  @ApiPropertyOptional({ description: 'Must be true for Minecraft servers other than Velocity.' }) @IsOptional() @IsBoolean() eulaAccepted?: boolean;
}

export class QuickCommandsDto {
  @ApiProperty({ type: [String] }) @IsArray() @ArrayMaxSize(20) commands: unknown[];
}

export class ServerViewsDto {
  @ApiProperty({ description: 'Every saved view, each { name, config: { q, state, tag, sort, groupBy, favoritesOnly } }', type: [Object] }) @IsArray() @ArrayMaxSize(20) views: unknown[];
}

export class ServerOrderDto {
  @ApiProperty({ description: 'Every server id of the list in the order you want it, first = top', type: [String] }) @IsArray() @ArrayMaxSize(5000) @IsUUID('all', { each: true }) ids: string[];
}
