/** Schedules: what starts them and what they do. The API checks with these lists and the panel builds its form from them. */

/** What starts a schedule: the clock (a cron expression) or something that happens on the server. */
export const TASK_TRIGGERS = [
  'SCHEDULE', 'PLAYER_JOIN', 'PLAYER_FIRST_JOIN', 'PLAYER_LEAVE', 'SERVER_EMPTY',
  'SERVER_STARTED', 'SERVER_STOPPED', 'SERVER_CRASHED', 'BACKUP_SUCCEEDED', 'BACKUP_FAILED',
] as const;
export type TaskTrigger = (typeof TASK_TRIGGERS)[number];
export type TaskEvent = Exclude<TaskTrigger, 'SCHEDULE'>;

/** Events about one player: {player} in a command becomes their name. */
export const PLAYER_TRIGGERS: readonly TaskTrigger[] = ['PLAYER_JOIN', 'PLAYER_FIRST_JOIN', 'PLAYER_LEAVE'];
/** Events that are read from the console, so they need a Minecraft server or proxy. */
export const CONSOLE_TRIGGERS: readonly TaskTrigger[] = [...PLAYER_TRIGGERS, 'SERVER_EMPTY'];

export const TASK_STEP_ACTIONS = ['COMMAND', 'POWER', 'BACKUP', 'WAIT'] as const;
export type TaskStepAction = (typeof TASK_STEP_ACTIONS)[number];

/** COMMAND {command}, POWER {action}, BACKUP {destinationId?, keepLocal?, exclude?}, WAIT {seconds} */
export interface TaskStep {
  action: TaskStepAction;
  payload: Record<string, unknown>;
  /** What happens when this step fails: leave out the rest (the default), or go on with the next step. */
  onError?: 'stop' | 'continue';
}

export const MAX_TASK_STEPS = 20;
export const MAX_STEP_WAIT_SEC = 3600;
export const MAX_TOTAL_WAIT_SEC = 4 * 3600;
export const MAX_EMPTY_WAIT_MIN = 24 * 60;
export const MAX_COOLDOWN_SEC = 7 * 86400;

/** An event can lead to itself (a restart ends in "started"), so what weighs on a server has a shortest time between two starts. */
export function minCooldownSec(steps: readonly { action: string }[]): number {
  if (steps.some((s) => s.action === 'BACKUP')) return 15 * 60;
  return steps.some((s) => s.action === 'POWER') ? 5 * 60 : 0;
}

/** Why these steps cannot follow this trigger, or null. */
export type TriggerConflict = 'POWER_AFTER_START' | 'BACKUP_AFTER_BACKUP' | null;
export function triggerConflict(trigger: TaskTrigger, steps: readonly { action: string }[]): TriggerConflict {
  if (trigger === 'SERVER_STARTED' && steps.some((s) => s.action === 'POWER')) return 'POWER_AFTER_START';
  if ((trigger === 'BACKUP_SUCCEEDED' || trigger === 'BACKUP_FAILED') && steps.some((s) => s.action === 'BACKUP')) return 'BACKUP_AFTER_BACKUP';
  return null;
}
