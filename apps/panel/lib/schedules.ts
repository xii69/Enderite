import { getLocale, translate, type Vars, type MessageKey } from '@/lib/i18n';

export type TaskAction = 'COMMAND' | 'POWER' | 'BACKUP';
export interface TaskDto {
  id: string; name: string; action: TaskAction | 'UPDATE' | 'MAINTENANCE'; cron: string; timezone: string; payload: Record<string, unknown>;
  enabled: boolean; lastRunAt: string | null; lastStatus: string | null; lastError: string | null; nextRunAt: string | null;
}

/** What the form holds: one set of fields for all three actions, of which only the chosen action's are sent. */
export interface TaskForm { name: string; action: TaskAction; cron: string; timezone: string; command: string; power: string; destinationId: string; exclude: string }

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

export function describeAction(t: Pick<TaskDto, 'action' | 'payload'>): string {
  switch (t.action) {
    case 'COMMAND': return tr('sched.desc.command', { command: String(t.payload.command ?? '') });
    case 'POWER': return tr('sched.desc.power', { action: String(t.payload.action ?? '') });
    case 'BACKUP': return t.payload.destinationId ? tr('sched.desc.backupS3') : tr('sched.desc.backupNode');
    default: return t.action;
  }
}

export function buildPayload(action: TaskAction, v: Pick<TaskForm, 'command' | 'power' | 'destinationId' | 'exclude'>): Record<string, unknown> {
  if (action === 'COMMAND') return { command: v.command.trim() };
  if (action === 'POWER') return { action: v.power };
  const exclude = v.exclude.split(/[\n,]/).map((x) => x.trim()).filter(Boolean);
  return { ...(v.destinationId ? { destinationId: v.destinationId } : {}), ...(exclude.length ? { exclude } : {}) };
}

export const emptyForm = (timezone: string): TaskForm => ({ name: '', action: 'BACKUP', cron: '0 4 * * *', timezone, command: '', power: 'restart', destinationId: '', exclude: '' });

/** Tasks the form can edit: the three actions it offers. */
export const isEditable = (t: Pick<TaskDto, 'action'>): t is { action: TaskAction } => t.action === 'COMMAND' || t.action === 'POWER' || t.action === 'BACKUP';

/** Puts a task's values into the form, so an edit starts from what is there. */
export function formFromTask(t: TaskDto, fallback: TaskForm = emptyForm('UTC')): TaskForm {
  const p = t.payload ?? {};
  const base = { ...fallback, name: t.name, cron: t.cron, timezone: t.timezone };
  if (t.action === 'COMMAND') return { ...base, action: 'COMMAND', command: String(p.command ?? '') };
  if (t.action === 'POWER') return { ...base, action: 'POWER', power: String(p.action ?? 'restart') };
  return { ...base, action: 'BACKUP', destinationId: typeof p.destinationId === 'string' ? p.destinationId : '', exclude: Array.isArray(p.exclude) ? p.exclude.join(', ') : '' };
}

/** The request body for creating a task or for saving an edit (the same fields; an edit always sends the action's settings with it). */
export function taskBody(f: TaskForm) {
  return { name: f.name.trim(), action: f.action, cron: f.cron.trim(), timezone: f.timezone.trim() || 'UTC', payload: buildPayload(f.action, f) };
}
