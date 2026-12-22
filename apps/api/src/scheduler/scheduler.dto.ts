import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { MAX_COOLDOWN_SEC, MAX_EMPTY_WAIT_MIN, MAX_TASK_STEPS, TASK_STEP_ACTIONS, TASK_TRIGGERS, type TaskStepAction, type TaskTrigger } from '@enderite/shared';
import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsIn, IsInt, IsObject, IsOptional, IsString, Length, Max, Min, ValidateNested } from 'class-validator';

/** What a schedule with a single step can do (several steps are given in `steps`). */
export const TASK_ACTIONS = ['COMMAND', 'POWER', 'BACKUP'] as const;

const PAYLOAD = 'COMMAND: {command}. POWER: {action: start|stop|restart|kill}. BACKUP: {destinationId?, exclude?, keepLocal?}';
const STEPS = `Several steps, done one after the other (at most ${MAX_TASK_STEPS}); instead of action and payload. A power step waits until the server is running or stopped, a backup step until the backup has finished.`;
const TRIGGER = 'What starts it: SCHEDULE (the cron expression) or an event on the server';

export class TaskStepDto {
  @ApiProperty({ enum: TASK_STEP_ACTIONS }) @IsIn(TASK_STEP_ACTIONS as unknown as string[]) action: TaskStepAction;
  @ApiPropertyOptional({ description: `${PAYLOAD}. WAIT: {seconds}` }) @IsOptional() @IsObject() payload?: Record<string, unknown>;
  @ApiPropertyOptional({ enum: ['stop', 'continue'], description: 'When this step fails: leave out the rest (default) or go on' }) @IsOptional() @IsIn(['stop', 'continue']) onError?: 'stop' | 'continue';
}

class TaskOptionsDto {
  @ApiPropertyOptional({ example: 'Asia/Tehran', description: 'IANA time zone the cron is evaluated in (default UTC)' }) @IsOptional() @IsString() @Length(1, 64) timezone?: string;
  @ApiPropertyOptional({ enum: TASK_TRIGGERS, description: TRIGGER }) @IsOptional() @IsIn(TASK_TRIGGERS as unknown as string[]) trigger?: TaskTrigger;
  @ApiPropertyOptional({ description: PAYLOAD }) @IsOptional() @IsObject() payload?: Record<string, unknown>;
  @ApiPropertyOptional({ type: [TaskStepDto], description: STEPS }) @IsOptional() @IsArray() @ArrayMinSize(1) @ArrayMaxSize(MAX_TASK_STEPS) @ValidateNested({ each: true }) @Type(() => TaskStepDto) steps?: TaskStepDto[];
  @ApiPropertyOptional({ description: 'Run only while no player is online' }) @IsOptional() @IsBoolean() onlyWhenEmpty?: boolean;
  @ApiPropertyOptional({ description: 'With onlyWhenEmpty: wait up to this many minutes for the last player to leave (0: skip the run at once)' }) @IsOptional() @IsInt() @Min(0) @Max(MAX_EMPTY_WAIT_MIN) emptyWaitMinutes?: number;
  @ApiPropertyOptional({ description: 'For events: the shortest time between two starts, in seconds. At least 300 with a power step and 900 with a backup step.' }) @IsOptional() @IsInt() @Min(0) @Max(MAX_COOLDOWN_SEC) cooldownSec?: number;
  @ApiPropertyOptional() @IsOptional() @IsBoolean() enabled?: boolean;
}

export class CreateTaskDto extends TaskOptionsDto {
  @ApiProperty() @IsString() @Length(1, 64) name: string;
  @ApiPropertyOptional({ enum: TASK_ACTIONS, description: 'Needed unless steps are given' }) @IsOptional() @IsIn(TASK_ACTIONS as unknown as string[]) action?: (typeof TASK_ACTIONS)[number];
  @ApiPropertyOptional({ example: '0 4 * * *', description: '5-field cron: minute hour day-of-month month day-of-week. Needed unless an event starts it.' }) @IsOptional() @IsString() @Length(9, 100) cron?: string;
}

export class UpdateTaskDto extends TaskOptionsDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @Length(1, 64) name?: string;
  @ApiPropertyOptional({ enum: TASK_ACTIONS, description: 'Changing the action needs a new payload that fits it.' }) @IsOptional() @IsIn(TASK_ACTIONS as unknown as string[]) action?: (typeof TASK_ACTIONS)[number];
  @ApiPropertyOptional() @IsOptional() @IsString() @Length(9, 100) cron?: string;
}
