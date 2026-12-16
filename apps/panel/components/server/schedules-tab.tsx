'use client';
import { FormEvent, useCallback, useEffect, useRef, useState } from 'react';
import { History, Pencil, Play, Trash2 } from 'lucide-react';
import type { ServerDto } from '@enderite/shared';
import { api } from '@/lib/api';
import type { DestinationDto } from '@/lib/backups';
import { CRON_PRESETS, cronShapeError, describeAction, emptyForm, formFromTask, isEditable, taskBody, type TaskDto, type TaskForm } from '@/lib/schedules';
import { Button } from '@/components/ui/button';
import { Card, CardTitle } from '@/components/ui/card';
import { ErrorText, Input, Label } from '@/components/ui/input';
import { cn, timeAgo } from '@/lib/utils';
import { useDialogs } from '@/components/ui/dialogs';
import { useT } from '@/components/appearance-provider';

const SELECT = 'h-9 w-full rounded-md border border-border bg-bg px-3 text-sm';
interface Hist { at: string; success: boolean; metadata: { status?: string; error?: string } }

export function SchedulesTab({ server }: { server: ServerDto }) {
  const { confirm: ask } = useDialogs();
  const { t, locale } = useT();
  const [tasks, setTasks] = useState<TaskDto[] | null>(null);
  const [dests, setDests] = useState<DestinationDto[]>([]);
  const [error, setError] = useState('');
  const [hist, setHist] = useState<{ id: string; rows: Hist[] } | null>(null);
  const tz = () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  const [f, setF] = useState<TaskForm>(() => emptyForm(tz()));
  /** The task being edited, or null when the form adds a new one. */
  const [editing, setEditing] = useState<TaskDto | null>(null);
  const nameInput = useRef<HTMLInputElement>(null);
  const base = `/servers/${server.id}/tasks`;
  const load = useCallback(() => api<TaskDto[]>('GET', base).then(setTasks).catch((e) => setError((e as Error).message)), [base]);
  useEffect(() => { void load(); api<DestinationDto[]>('GET', '/backup-destinations').then(setDests).catch(() => setDests([])); }, [load]);
  const act = async (fn: () => Promise<unknown>): Promise<boolean> => { setError(''); try { await fn(); await load(); return true; } catch (e) { setError((e as Error).message); return false; } };

  function startEdit(task: TaskDto) {
    setError(''); setEditing(task); setF(formFromTask(task, emptyForm(tz())));
    // the form is above the list: bring it into view and put the cursor in the first field
    requestAnimationFrame(() => { nameInput.current?.scrollIntoView({ block: 'center', behavior: 'smooth' }); nameInput.current?.focus(); });
  }
  const stopEdit = () => { setEditing(null); setF(emptyForm(tz())); setError(''); };

  async function submit(e: FormEvent) {
    e.preventDefault(); setError('');
    const shape = cronShapeError(f.cron); if (shape) return setError(shape);
    const body = taskBody(f);
    const saved = await act(() => (editing ? api('PATCH', `${base}/${editing.id}`, body) : api('POST', base, body)));
    if (saved) { if (editing) stopEdit(); else setF((p) => ({ ...p, name: '' })); }
  }
  async function showHistory(id: string) {
    if (hist?.id === id) return setHist(null);
    try { setHist({ id, rows: await api<Hist[]>('GET', `${base}/${id}/history`) }); } catch (e) { setError((e as Error).message); }
  }
  const when = (iso: string) => new Date(iso).toLocaleString(locale);

  return (
    <div className="space-y-4">
      <ErrorText>{error}</ErrorText>
      <Card><form onSubmit={submit} className="grid gap-3 md:grid-cols-3" aria-label={editing ? t('sched.formEdit') : t('sched.formNew')} data-testid="task-form" data-editing={editing?.id ?? ''}>
        <CardTitle className="md:col-span-3">{editing ? t('sched.editTitle', { name: editing.name }) : t('sched.newTitle')}</CardTitle>
        <div><Label htmlFor="t-name">{t('sched.name')}</Label><Input id="t-name" ref={nameInput} required maxLength={64} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></div>
        <div><Label htmlFor="t-action">{t('sched.action')}</Label><select id="t-action" className={SELECT} value={f.action} onChange={(e) => setF({ ...f, action: e.target.value as TaskForm['action'] })}><option value="BACKUP">{t('sched.action.BACKUP')}</option><option value="COMMAND">{t('sched.action.COMMAND')}</option><option value="POWER">{t('sched.action.POWER')}</option></select></div>
        {f.action === 'COMMAND' && <div><Label htmlFor="t-cmd">{t('sched.command')}</Label><Input id="t-cmd" required className="font-mono" placeholder="say Restarting soon" value={f.command} onChange={(e) => setF({ ...f, command: e.target.value })} /></div>}
        {f.action === 'POWER' && <div><Label htmlFor="t-pw">{t('sched.power')}</Label><select id="t-pw" className={SELECT} value={f.power} onChange={(e) => setF({ ...f, power: e.target.value })}>{(['start', 'stop', 'restart', 'kill'] as const).map((p) => <option key={p} value={p}>{t(`power.${p}`)}</option>)}</select></div>}
        {f.action === 'BACKUP' && <div><Label htmlFor="t-dest">{t('sched.storeIn')}</Label><select id="t-dest" className={SELECT} value={f.destinationId} onChange={(e) => setF({ ...f, destinationId: e.target.value })}><option value="">{t('sched.theNode')}</option>{dests.map((d) => <option key={d.id} value={d.id}>{t('sched.s3', { name: d.name })}</option>)}</select></div>}
        <div><Label htmlFor="t-cron">{t('sched.cron')}</Label><Input id="t-cron" required className="font-mono" value={f.cron} onChange={(e) => setF({ ...f, cron: e.target.value })} /></div>
        <div><Label htmlFor="t-tz">{t('sched.timezone')}</Label><Input id="t-tz" required value={f.timezone} onChange={(e) => setF({ ...f, timezone: e.target.value })} /></div>
        <div className="flex flex-wrap items-end gap-1.5">{CRON_PRESETS.map((p) => <button key={p.cron} type="button" onClick={() => setF({ ...f, cron: p.cron })} className="rounded-md border border-border px-2 py-1 text-xs hover:bg-surface-2">{t(`sched.preset.${p.id}` as 'sched.preset.1h')}</button>)}</div>
        {f.action === 'BACKUP' && <div className="md:col-span-3"><Label htmlFor="t-ex">{t('sched.exclude')}</Label><Input id="t-ex" className="font-mono" value={f.exclude} onChange={(e) => setF({ ...f, exclude: e.target.value })} placeholder="logs/, cache/" /></div>}
        <div className="flex flex-wrap items-center gap-2 md:col-span-3">
          <Button type="submit">{editing ? t('sched.saveChanges') : t('sched.schedule')}</Button>
          {editing && <Button type="button" variant="secondary" onClick={stopEdit}>{t('sched.cancelEdit')}</Button>}
          <span className="text-xs text-muted">{t('sched.note')}</span>
        </div>
      </form></Card>

      <Card className="space-y-2"><CardTitle>{t('sched.list')}</CardTitle>
        {tasks === null ? <p className="text-sm text-muted">{t('common.loading')}</p> : tasks.length === 0 ? <p className="text-sm text-muted">{t('sched.empty')}</p> : (
          <ul className="divide-y divide-border">{tasks.map((task) => (
            <li key={task.id} className={cn('space-y-1 py-2 text-sm', editing?.id === task.id && 'rounded-md bg-accent/5 px-2')}>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <span className="font-medium">{task.name}</span><span className="text-xs text-muted">{describeAction(task)}</span>
                <code className="rounded bg-surface-2 px-1.5 text-xs">{task.cron}</code><span className="text-xs text-muted">{task.timezone}</span>
                <span className={cn('rounded px-1.5 py-0.5 text-[10px]', task.enabled ? 'bg-ok/15 text-ok' : 'bg-surface-2 text-muted')}>{task.enabled ? t('common.enabled') : t('common.paused')}</span>
                <span className="ms-auto flex flex-wrap gap-1.5">
                  <Button size="sm" variant="secondary" onClick={() => void act(() => api('POST', `${base}/${task.id}/run`, {}))} aria-label={t('sched.runNowLabel', { name: task.name })}><Play size={13} aria-hidden /> {t('sched.runNow')}</Button>
                  {isEditable(task) && <Button size="sm" variant="secondary" onClick={() => startEdit(task)} aria-label={t('sched.edit', { name: task.name })}><Pencil size={13} aria-hidden /> {t('common.edit')}</Button>}
                  <Button size="sm" variant="secondary" onClick={() => void act(() => api('PATCH', `${base}/${task.id}`, { enabled: !task.enabled }))}>{task.enabled ? t('sched.pause') : t('sched.resume')}</Button>
                  <Button size="sm" variant="secondary" onClick={() => void showHistory(task.id)} aria-label={t('sched.history', { name: task.name })}><History size={13} aria-hidden /></Button>
                  <Button size="sm" variant="danger" onClick={() => void ask({ title: t('sched.deleteTitle'), body: `“${task.name}”`, confirm: t('common.delete'), danger: true }).then((yes) => { if (yes) { if (editing?.id === task.id) stopEdit(); void act(() => api('DELETE', `${base}/${task.id}`)); } })} aria-label={t('sched.delete', { name: task.name })}><Trash2 size={13} aria-hidden /></Button>
                </span>
              </div>
              <p className="text-xs text-muted">{t('sched.next')}: {task.nextRunAt ? when(task.nextRunAt) : '—'} · {t('sched.last')}: {task.lastRunAt ? `${timeAgo(task.lastRunAt)} (${task.lastStatus})` : t('time.never')}{task.lastError ? ` — ${task.lastError}` : ''}</p>
              {hist?.id === task.id && <ul className="rounded-md border border-border bg-bg p-2 text-xs">{hist.rows.length === 0 ? <li className="text-muted">{t('sched.noRuns')}</li> : hist.rows.map((h, i) => <li key={i} className={h.success ? 'text-ok' : 'text-danger'}>{when(h.at)} — {h.metadata.status}{h.metadata.error ? `: ${h.metadata.error}` : ''}</li>)}</ul>}
            </li>))}</ul>
        )}
      </Card>
    </div>
  );
}
