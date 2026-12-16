import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { ArrayMaxSize, IsArray, IsBoolean, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';

export class NoteIdsDto {
  @ApiPropertyOptional({ type: [String], description: 'Notification ids (every id of a grouped entry)' }) @IsOptional() @IsArray() @ArrayMaxSize(500) @IsUUID('all', { each: true }) ids?: string[];
  @ApiPropertyOptional({ description: 'Every notification this administrator can see' }) @IsOptional() @IsBoolean() all?: boolean;
}

export class PushSubscribeDto {
  @ApiProperty() @IsString() @MaxLength(2048) endpoint!: string;
  @ApiProperty() @IsString() @MaxLength(256) p256dh!: string;
  @ApiProperty() @IsString() @MaxLength(128) auth!: string;
}
export class PushUnsubscribeDto {
  @ApiProperty() @IsString() @MaxLength(2048) endpoint!: string;
}
