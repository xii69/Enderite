'use client';
import { useAuth } from '@/components/auth-provider';
import { FormEvent, useCallback, useEffect, useRef, useState } from 'react';
import { History, Pencil, Play, Square, Trash2 } from 'lucide-react';
import type { ServerDto } from '@enderite/shared';
import { api } from '@/lib/api';
import type { DestinationDto } from '@/lib/backups';
import { cronShapeError, describeAction, emptyForm, formFromTask, isEditable, statusLabel, taskBody, type TaskDto, type TaskForm } from '@/lib/schedules';
import { Button } from '@/components/ui/button';
import { Card, CardTitle } from '@/components/ui/card';
import { ErrorText } from '@/components/ui/input';
import { ScheduleFields } from '@/components/server/schedule-form';
import { cn, timeAgo } from '@/lib/utils';
import { useDialogs } from '@/components/ui/dialogs';
import { useUrlOpen } from '@/lib/url-state';
import { useT } from '@/components/appearance-provider';

interface Hist { at: string; success: boolean; metadata: { status?: string; error?: string; player?: string } }

export function SchedulesTab({ server }: { server: ServerDto }) {
  const { canOn } = useAuth();
  const mayEdit = canOn(server.id, 'servers.schedules.edit');
  const { confirm: ask } = useDialogs();
  const { t, locale } = useT();
  const [tasks, setTasks] = useState<TaskDto[] | null>(null);
  const [dests, setDests] = useState<DestinationDto[]>([]);
  const [error, setError] = useState('');
  const [hist, setHist] = useState<{ id: string; rows: Hist[] } | null>(null);
  const tz = () => Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  const [f, setF] = useState<TaskForm>(() => emptyForm(tz()));
  /** The task being edited, or null when the form adds a new one. */
  const [editId, setEditId] = useUrlOpen('task');
  const editing = tasks?.find((x) => x.id === editId && isEditable(x)) ?? null;
  const nameInput = useRef<HTMLInputElement>(null);
  const base = `/servers/${server.id}/tasks`;
  const load = useCallback(() => api<TaskDto[]>('GET', base).then(setTasks).catch((e) => setError((e as Error).message)), [base]);
  useEffect(() => { void load(); api<DestinationDto[]>('GET', '/backup-destinations').then(setDests).catch(() => setDests([])); }, [load]);
  // steps go on in the background: look again while something runs, and now and then for what an event has started
  const anyRunning = tasks?.some((x) => x.running) ?? false, anyEvent = tasks?.some((x) => x.enabled && x.trigger !== 'SCHEDULE') ?? false;
  useEffect(() => {
    if (!anyRunning && !anyEvent) return;
    const timer = setInterval(() => { if (!document.hidden) void api<TaskDto[]>('GET', base).then(setTasks).catch(() => undefined); }, anyRunning ? 2000 : 15_000);
    return () => clearInterval(timer);
  }, [anyRunning, anyEvent, base]);
  const act = async (fn: () => Promise<unknown>): Promise<boolean> => { setError(''); try { await fn(); await load(); return true; } catch (e) { setError((e as Error).message); return false; } };

  // The form follows the address, so going back leaves the task. It is filled in the same render that opens it (not in an effect), so
  // nothing typed can land in the old form; the list is read again now and then, which must not touch what is typed.
  const [filledFor, setFilledFor] = useState('');
  const editingId = editing?.id ?? '';
  if (filledFor !== editingId) {
    setFilledFor(editingId);
    setError(''); setF(editing ? formFromTask(editing, emptyForm(tz())) : emptyForm(tz()));
  }
  useEffect(() => {
    // the form is above the list: bring it into view and put the cursor in the first field
    if (!editingId) return;
    nameInput.current?.focus({ preventScroll: true });
    nameInput.current?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }, [editingId]);
  const stopEdit = () => setEditId('');

  async function submit(e: FormEvent) {
    e.preventDefault(); setError('');
    const shape = f.trigger === 'SCHEDULE' ? cronShapeError(f.cron) : null; if (shape) return setError(shape);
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
      {mayEdit && <Card><form onSubmit={submit} className="space-y-4" aria-label={editing ? t('sched.formEdit') : t('sched.formNew')} data-testid="task-form" data-editing={editing?.id ?? ''}>
        <CardTitle>{editing ? t('sched.editTitle', { name: editing.name }) : t('sched.newTitle')}</CardTitle>
        <ScheduleFields f={f} setF={setF} server={server} dests={dests} nameInput={nameInput} />
        <div className="flex flex-wrap items-center gap-2">
          <Button type="submit">{editing ? t('sched.saveChanges') : t('sched.schedule')}</Button>
          {editing && <Button type="button" variant="secondary" onClick={stopEdit}>{t('sched.cancelEdit')}</Button>}
          <span className="text-xs text-muted">{t('sched.note')}</span>
        </div>
      </form></Card>}

      <Card className="space-y-2"><CardTitle>{t('sched.list')}</CardTitle>
        {tasks === null ? <p className="text-sm text-muted">{t('common.loading')}</p> : tasks.length === 0 ? <p className="text-sm text-muted">{t('sched.empty')}</p> : (
          <ul className="divide-y divide-border">{tasks.map((task) => (
            <li key={task.id} className={cn('space-y-1 py-2 text-sm', editing?.id === task.id && 'rounded-md bg-accent/5 px-2')}>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <span className="font-medium">{task.name}</span><span className="min-w-0 break-words text-xs text-muted">{describeAction(task)}</span>
                {task.trigger === 'SCHEDULE' ? <><code className="rounded bg-surface-2 px-1.5 text-xs">{task.cron}</code><span className="text-xs text-muted">{task.timezone}</span></> : <span className="rounded bg-accent/10 px-1.5 py-0.5 text-xs text-accent">{t(`steps.on.${task.trigger}`)}</span>}
                <span className={cn('rounded px-1.5 py-0.5 text-[10px]', task.enabled ? 'bg-ok/15 text-ok' : 'bg-surface-2 text-muted')}>{task.enabled ? t('common.enabled') : t('common.paused')}</span>
                <span className="ms-auto flex flex-wrap gap-1.5">
                  {mayEdit && (task.running ? <Button size="sm" variant="secondary" onClick={() => void act(() => api('POST', `${base}/${task.id}/cancel`, {}))} aria-label={t('steps.stopLabel', { name: task.name })}><Square size={13} aria-hidden /> {t('steps.stop')}</Button>
                    : <Button size="sm" variant="secondary" onClick={() => void act(() => api('POST', `${base}/${task.id}/run`, {}))} aria-label={t('sched.runNowLabel', { name: task.name })}><Play size={13} aria-hidden /> {t('sched.runNow')}</Button>)}
                  {mayEdit && isEditable(task) && <Button size="sm" variant="secondary" onClick={() => { if (task.id !== editId) setEditId(task.id); }} aria-label={t('sched.edit', { name: task.name })}><Pencil size={13} aria-hidden /> {t('common.edit')}</Button>}
                  {mayEdit && <Button size="sm" variant="secondary" onClick={() => void act(() => api('PATCH', `${base}/${task.id}`, { enabled: !task.enabled }))}>{task.enabled ? t('sched.pause') : t('sched.resume')}</Button>}
                  <Button size="sm" variant="secondary" onClick={() => void showHistory(task.id)} aria-label={t('sched.history', { name: task.name })}><History size={13} aria-hidden /></Button>
                  {mayEdit && <Button size="sm" variant="danger" onClick={() => void ask({ title: t('sched.deleteTitle'), body: `“${task.name}”`, confirm: t('common.delete'), danger: true }).then((yes) => { if (yes) { if (editing?.id === task.id) stopEdit(); void act(() => api('DELETE', `${base}/${task.id}`)); } })} aria-label={t('sched.delete', { name: task.name })}><Trash2 size={13} aria-hidden /></Button>}
                </span>
              </div>
              {task.running && <p role="status" className="text-xs text-accent">{task.running.phase === 'empty' ? t('steps.waitingEmpty') : t('steps.running', { step: task.running.step, total: task.running.total })}</p>}
              {task.onlyWhenEmpty && <p className="text-xs text-muted">{t('steps.onlyEmpty')}</p>}
              <p className="text-xs text-muted">{task.trigger === 'SCHEDULE' && <>{t('sched.next')}: {task.nextRunAt ? when(task.nextRunAt) : '—'} · </>}{t('sched.last')}: {task.lastRunAt ? `${timeAgo(task.lastRunAt)} (${statusLabel(task.lastStatus)})` : t('time.never')}{task.lastError ? ` — ${task.lastError}` : ''}</p>
              {hist?.id === task.id && <ul className="rounded-md border border-border bg-bg p-2 text-xs">{hist.rows.length === 0 ? <li className="text-muted">{t('sched.noRuns')}</li> : hist.rows.map((h, i) => <li key={i} className={h.success ? 'text-ok' : 'text-danger'}>{when(h.at)} — {statusLabel(h.metadata.status)}{h.metadata.player ? ` (${h.metadata.player})` : ''}{h.metadata.error ? `: ${h.metadata.error}` : ''}</li>)}</ul>}
            </li>))}</ul>
        )}
      </Card>
    </div>
  );
}
