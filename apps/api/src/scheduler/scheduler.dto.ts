import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsIn, IsObject, IsOptional, IsString, Length } from 'class-validator';

export const TASK_ACTIONS = ['COMMAND', 'POWER', 'BACKUP'] as const;

export class CreateTaskDto {
  @ApiProperty() @IsString() @Length(1, 64) name: string;
  @ApiProperty({ enum: TASK_ACTIONS }) @IsIn(TASK_ACTIONS as unknown as string[]) action: (typeof TASK_ACTIONS)[number];
  @ApiProperty({ example: '0 4 * * *', description: '5-field cron: minute hour day-of-month month day-of-week' }) @IsString() @Length(9, 100) cron: string;
  @ApiPropertyOptional({ example: 'Asia/Tehran', description: 'IANA time zone the cron is evaluated in (default UTC)' }) @IsOptional() @IsString() @Length(1, 64) timezone?: string;
  @ApiPropertyOptional({ description: 'COMMAND: {command}. POWER: {action: start|stop|restart|kill}. BACKUP: {destinationId?, exclude?, keepLocal?}' }) @IsOptional() @IsObject() payload?: Record<string, unknown>;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() enabled?: boolean;
}

export class UpdateTaskDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @Length(1, 64) name?: string;
  @ApiPropertyOptional({ enum: TASK_ACTIONS, description: 'Changing the action needs a new payload that fits it.' }) @IsOptional() @IsIn(TASK_ACTIONS as unknown as string[]) action?: (typeof TASK_ACTIONS)[number];
  @ApiPropertyOptional() @IsOptional() @IsString() @Length(9, 100) cron?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @Length(1, 64) timezone?: string;
  @ApiPropertyOptional() @IsOptional() @IsObject() payload?: Record<string, unknown>;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() enabled?: boolean;
}
