import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsArray, IsBoolean, IsInt, IsOptional, IsString, IsUUID, Length, Matches, Max, MaxLength, Min, ArrayMaxSize } from 'class-validator';

export class CreateDestinationDto {
  @ApiProperty() @IsString() @Length(1, 64) name: string;
  @ApiPropertyOptional({ description: 'Custom endpoint such as https://minio.example.com:9000. Empty for AWS S3.' }) @IsOptional() @IsString() @MaxLength(300) endpoint?: string;
  @ApiProperty({ example: 'us-east-1' }) @Matches(/^[a-z0-9-]{2,40}$/) region: string;
  @ApiProperty() @Matches(/^[a-zA-Z0-9][a-zA-Z0-9._-]{1,253}$/) bucket: string;
  @ApiPropertyOptional({ description: 'Key prefix inside the bucket, e.g. enderite/' }) @IsOptional() @Matches(/^[A-Za-z0-9._\-/]{0,200}$/) prefix?: string;
  @ApiPropertyOptional({ description: 'Path-style addressing (default for custom endpoints)' }) @IsOptional() @IsBoolean() pathStyle?: boolean;
  @ApiProperty() @IsString() @Length(1, 512) accessKey: string;
  @ApiProperty() @IsString() @Length(1, 512) secretKey: string;
  @ApiPropertyOptional({ description: 'Skip the connection test (the test needs an online node)' }) @IsOptional() @IsBoolean() skipTest?: boolean;
}

export class UpdateDestinationDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @Length(1, 64) name?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(300) endpoint?: string;
  @ApiPropertyOptional() @IsOptional() @Matches(/^[a-z0-9-]{2,40}$/) region?: string;
  @ApiPropertyOptional() @IsOptional() @Matches(/^[a-zA-Z0-9][a-zA-Z0-9._-]{1,253}$/) bucket?: string;
  @ApiPropertyOptional() @IsOptional() @Matches(/^[A-Za-z0-9._\-/]{0,200}$/) prefix?: string;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() pathStyle?: boolean;
  @ApiPropertyOptional({ description: 'Both keys must be given to replace the credentials' }) @IsOptional() @IsString() @Length(1, 512) accessKey?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @Length(1, 512) secretKey?: string;
}

export class TestDestinationDto {
  @ApiPropertyOptional({ description: 'Node that performs the test (default: first online node)' }) @IsOptional() @IsUUID() nodeId?: string;
}

export class CreateBackupDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @Length(1, 80) name?: string;
  @ApiPropertyOptional({ description: 'S3 destination. Omit to store on the node itself.' }) @IsOptional() @IsUUID() destinationId?: string;
  @ApiPropertyOptional({ description: 'With an S3 destination: also keep the archive on the node (default false)' }) @IsOptional() @IsBoolean() keepLocal?: boolean;
  @ApiPropertyOptional({ type: [String], description: 'Glob patterns to leave out, relative to the server directory, e.g. logs/ or *.tmp' })
  @IsOptional() @IsArray() @ArrayMaxSize(100) @IsString({ each: true }) @MaxLength(200, { each: true }) exclude?: string[];
  @ApiPropertyOptional() @IsOptional() @IsBoolean() locked?: boolean;
}

export class RestoreBackupDto {
  @ApiPropertyOptional({ description: 'Take a local safety backup of the current data first (default true)' }) @IsOptional() @IsBoolean() snapshotFirst?: boolean;
}

export class UpdateBackupDto {
  @ApiPropertyOptional() @IsOptional() @IsBoolean() locked?: boolean;
  @ApiPropertyOptional() @IsOptional() @IsString() @Length(1, 80) name?: string;
}

export class RetentionDto {
  @ApiProperty({ description: 'Keep at most this many unlocked backups (0 = unlimited)' }) @IsInt() @Min(0) @Max(1000) backupRetainCount: number;
  @ApiProperty({ description: 'Delete unlocked backups older than this many days (0 = never)' }) @IsInt() @Min(0) @Max(3650) backupRetainDays: number;
}
