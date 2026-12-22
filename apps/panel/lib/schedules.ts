import { CONSOLE_TRIGGERS, minCooldownSec, TASK_TRIGGERS, triggerConflict, type TaskStep, type TaskStepAction, type TaskTrigger } from '@enderite/shared';
import { getLocale, translate, type Vars, type MessageKey } from '@/lib/i18n';

export type TaskAction = 'COMMAND' | 'POWER' | 'BACKUP';
export interface TaskDto {
  id: string; name: string; action: TaskAction | 'SEQUENCE' | 'UPDATE' | 'MAINTENANCE'; cron: string; timezone: string; payload: Record<string, unknown>;
  enabled: boolean; lastRunAt: string | null; lastStatus: string | null; lastError: string | null; nextRunAt: string | null;
  trigger: TaskTrigger; steps: TaskStep[]; onlyWhenEmpty: boolean; emptyWaitMinutes: number; cooldownSec: number;
  /** set while a run goes on in the background */
  running: { step: number; total: number; phase: 'steps' | 'empty'; since: string } | null;
}

/** One step in the form: one set of fields for every action, of which only the chosen action's are sent. `key` tells React which is which. */
export interface StepForm { key: number; action: TaskStepAction; command: string; power: string; destinationId: string; exclude: string; seconds: string; goOn: boolean }
export interface TaskForm { name: string; trigger: TaskTrigger; cron: string; timezone: string; cooldown: string; onlyWhenEmpty: boolean; emptyWait: string; steps: StepForm[] }

export const CRON_PRESETS: { id: string; cron: string }[] = [
  { id: '30m', cron: '*/30 * * * *' },
  { id: '1h', cron: '0 * * * *' },
  { id: '6h', cron: '0 */6 * * *' },
  { id: 'daily', cron: '0 4 * * *' },
  { id: 'weekly', cron: '0 4 * * 0' },
];

const tr = (key: MessageKey, vars?: Vars) => translate(getLocale(), key, vars);

/** Cheap client-side shape check so obvious typos are caught before the request; the API validates for real. */
export function cronShapeError(expr: string): string | null {
  const f = expr.trim().split(/\s+/);
  if (f.length !== 5) return tr('sched.cronShape');
  if (!f.every((x) => /^[0-9*/,\-A-Za-z]+$/.test(x))) return tr('sched.cronChar');
  return null;
}

export function describeStep(s: { action: string; payload: Record<string, unknown> }): string {
  switch (s.action) {
    case 'COMMAND': return tr('sched.desc.command', { command: String(s.payload.command ?? '') });
    case 'POWER': return tr('sched.desc.power', { action: String(s.payload.action ?? '') });
    case 'BACKUP': return s.payload.destinationId ? tr('sched.desc.backupS3') : tr('sched.desc.backupNode');
    case 'WAIT': return tr('steps.descWait', { seconds: String(s.payload.seconds ?? '') });
    default: return s.action;
  }
}
export const describeAction = (t: Pick<TaskDto, 'action' | 'payload'> & { steps?: TaskDto['steps'] }): string => (t.steps?.length ? t.steps : [t]).map(describeStep).join(' → ');

const STATUS = ['ok', 'failed', 'skipped', 'cancelled'] as const;
export const statusLabel = (s: string | null | undefined): string => (STATUS.includes(s as 'ok') ? tr(`steps.status.${s as 'ok'}`) : s ?? '');

export function buildPayload(action: TaskStepAction, v: Pick<StepForm, 'command' | 'power' | 'destinationId' | 'exclude'> & { seconds?: string }): Record<string, unknown> {
  if (action === 'COMMAND') return { command: v.command.trim() };
  if (action === 'POWER') return { action: v.power };
  if (action === 'WAIT') return { seconds: Number(v.seconds) };
  const exclude = v.exclude.split(/[\n,]/).map((x) => x.trim()).filter(Boolean);
  return { ...(v.destinationId ? { destinationId: v.destinationId } : {}), ...(exclude.length ? { exclude } : {}) };
}

let nextKey = 1;
export const emptyStep = (action: TaskStepAction = 'BACKUP'): StepForm => ({ key: nextKey++, action, command: '', power: 'restart', destinationId: '', exclude: '', seconds: '30', goOn: false });
export const emptyForm = (timezone: string): TaskForm => ({ name: '', trigger: 'SCHEDULE', cron: '0 4 * * *', timezone, cooldown: '0', onlyWhenEmpty: false, emptyWait: '0', steps: [emptyStep()] });

/** Tasks the form can edit: everything it can also make. */
export const isEditable = (t: Pick<TaskDto, 'action'>): boolean => t.action !== 'UPDATE' && t.action !== 'MAINTENANCE';

function stepForm(s: TaskStep): StepForm {
  const p = s.payload ?? {}, base = { ...emptyStep(s.action), goOn: s.onError === 'continue' };
  if (s.action === 'COMMAND') return { ...base, command: String(p.command ?? '') };
  if (s.action === 'POWER') return { ...base, power: String(p.action ?? 'restart') };
  if (s.action === 'WAIT') return { ...base, seconds: String(p.seconds ?? '') };
  return { ...base, destinationId: typeof p.destinationId === 'string' ? p.destinationId : '', exclude: Array.isArray(p.exclude) ? p.exclude.join(', ') : '' };
}

/** Puts a task's values into the form, so an edit starts from what is there. */
export function formFromTask(t: TaskDto, fallback: TaskForm = emptyForm('UTC')): TaskForm {
  return {
    name: t.name, trigger: t.trigger, cron: t.cron || fallback.cron, timezone: t.timezone, cooldown: String(Math.ceil(t.cooldownSec / 60)),
    onlyWhenEmpty: t.onlyWhenEmpty, emptyWait: String(t.emptyWaitMinutes), steps: t.steps.map(stepForm),
  };
}

/** The request body for creating a task or for saving an edit (the same fields; an edit always sends every step with it). */
export function taskBody(f: TaskForm) {
  const steps = f.steps.map((s) => ({ action: s.action, payload: buildPayload(s.action, s), ...(s.goOn ? { onError: 'continue' as const } : {}) }));
  const clock = f.trigger === 'SCHEDULE';
  return {
    name: f.name.trim(), trigger: f.trigger, ...(clock ? { cron: f.cron.trim() } : { cooldownSec: Math.round(Number(f.cooldown) * 60) || 0 }), timezone: f.timezone.trim() || 'UTC',
    onlyWhenEmpty: f.onlyWhenEmpty, emptyWaitMinutes: f.onlyWhenEmpty ? Number(f.emptyWait) || 0 : 0, steps,
  };
}

/** What can start a schedule on this kind of server: a Java app has no players, and a proxy cannot tell who is new. */
export const triggersFor = (software: string): TaskTrigger[] => TASK_TRIGGERS.filter((t) => (software === 'APP' ? !CONSOLE_TRIGGERS.includes(t) : software === 'VELOCITY' ? t !== 'PLAYER_FIRST_JOIN' : true));

/** The actions a step may have after this trigger (the API refuses the others, because they would go round in circles). */
export const actionsFor = (trigger: TaskTrigger, several: boolean): TaskStepAction[] =>
  (['BACKUP', 'COMMAND', 'POWER', 'WAIT'] as const).filter((action) => !triggerConflict(trigger, [{ action }]) && (several || action !== 'WAIT'));

export const minCooldownMinutes = (f: Pick<TaskForm, 'steps'>): number => minCooldownSec(f.steps) / 60;
