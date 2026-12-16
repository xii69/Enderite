import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsArray, IsBoolean, IsIn, IsInt, IsOptional, IsString, IsUUID, Length, Matches, Max, Min, ValidateNested } from 'class-validator';

export const SCOPES = ['INTERNAL', 'HOST_LOCAL', 'LAN', 'PUBLIC'] as const;
export type Scope = (typeof SCOPES)[number];

export class AddPortDto {
  @ApiProperty({ example: 'Dynmap' }) @IsString() @Length(1, 40) label: string;
  @ApiProperty({ enum: ['TCP', 'UDP'] }) @IsIn(['TCP', 'UDP']) protocol: 'TCP' | 'UDP';
  @ApiProperty({ description: 'Port the plugin/mod listens on inside the container.' }) @IsInt() @Min(1) @Max(65535) containerPort: number;
  @ApiProperty({ enum: SCOPES, description: 'INTERNAL: nothing is published (reachable only from servers on a shared network). HOST_LOCAL: 127.0.0.1. LAN/PUBLIC: published on the node bind address; Docker publishing bypasses most host firewalls and is separate from router port forwarding.' })
  @IsIn(SCOPES as unknown as string[]) scope: Scope;
  @ApiPropertyOptional({ description: 'Host port. Omit to auto-allocate from the node range.' }) @IsOptional() @IsInt() @Min(1024) @Max(65535) hostPort?: number;
  @ApiPropertyOptional({ description: 'Specific host IP (LAN/PUBLIC only).' }) @IsOptional() @IsString() @Length(2, 45) bindIp?: string;
}

export class UpdatePortDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @Length(1, 40) label?: string;
  @ApiPropertyOptional({ enum: SCOPES }) @IsOptional() @IsIn(SCOPES as unknown as string[]) scope?: Scope;
  @ApiPropertyOptional() @IsOptional() @IsInt() @Min(1024) @Max(65535) hostPort?: number;
  @ApiPropertyOptional() @IsOptional() @IsString() @Length(2, 45) bindIp?: string;
}

export class CheckPortQuery {
  @ApiProperty() @IsUUID() nodeId: string;
  @ApiProperty() @Type(() => Number) @IsInt() @Min(1) @Max(65535) port: number;
  @ApiPropertyOptional({ enum: ['TCP', 'UDP'] }) @IsOptional() @IsIn(['TCP', 'UDP']) protocol?: 'TCP' | 'UDP';
  @ApiPropertyOptional() @IsOptional() @IsString() @Length(2, 45) bindIp?: string;
}

export class NodeQuery {
  @ApiPropertyOptional() @IsOptional() @IsUUID() nodeId?: string;
}

export class CreateNetworkDto {
  @ApiProperty() @IsUUID() nodeId: string;
  @ApiProperty({ example: 'network-a', description: 'Lower-case letters, digits, - and _.' }) @Matches(/^[a-z0-9][a-z0-9_-]{0,38}$/) name: string;
  @ApiProperty({ enum: ['SHARED', 'ISOLATED'], description: 'ISOLATED networks are created Docker-internal (no gateway to the outside through them).' }) @IsIn(['SHARED', 'ISOLATED']) kind: 'SHARED' | 'ISOLATED';
  @ApiPropertyOptional({ description: 'IPv4 CIDR, e.g. 172.30.0.0/24. Omit to let Docker choose.' }) @IsOptional() @Matches(/^(\d{1,3}\.){3}\d{1,3}\/(1[6-9]|2[0-9])$/) subnet?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @Length(0, 200) description?: string;
}

export class ServerNetworkDto {
  @ApiProperty() @IsUUID() networkId: string;
  @ApiPropertyOptional({ type: [String], description: 'Extra DNS names inside this network (the container name always works).' })
  @IsOptional() @IsArray() @IsString({ each: true }) @Matches(/^[a-z0-9][a-z0-9-]{0,62}$/, { each: true }) aliases?: string[];
}

export class SetServerNetworksDto {
  @ApiProperty({ type: [ServerNetworkDto] }) @IsArray() @ValidateNested({ each: true }) @Type(() => ServerNetworkDto) networks: ServerNetworkDto[];
}

export class DeleteConfirm {
  @ApiPropertyOptional() @IsOptional() @IsBoolean() force?: boolean;
}
