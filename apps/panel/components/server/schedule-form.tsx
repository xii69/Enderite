'use client';
import { ArrowDown, ArrowUp, Plus, X } from 'lucide-react';
import type { RefObject } from 'react';
import { MAX_COOLDOWN_SEC, MAX_EMPTY_WAIT_MIN, MAX_STEP_WAIT_SEC, MAX_TASK_STEPS, PLAYER_TRIGGERS, type ServerDto, type TaskStepAction, type TaskTrigger } from '@enderite/shared';
import type { DestinationDto } from '@/lib/backups';
import { actionsFor, CRON_PRESETS, emptyStep, minCooldownMinutes, triggersFor, type StepForm, type TaskForm } from '@/lib/schedules';
import { Button } from '@/components/ui/button';
import { Input, Label } from '@/components/ui/input';
import { useT } from '@/components/appearance-provider';

const SELECT = 'h-9 w-full rounded-md border border-border bg-bg px-3 text-sm';
const ICON = 'rounded p-1.5 text-muted hover:bg-surface-2 hover:text-fg disabled:opacity-30';

function StepFields({ s, set, n, total, trigger, dests, move, remove }: { s: StepForm; set: (p: Partial<StepForm>) => void; n: number; total: number; trigger: TaskTrigger; dests: DestinationDto[]; move: (by: number) => void; remove: () => void }) {
  const { t } = useT();
  const id = (x: string) => `t-${x}-${s.key}`;
  const several = total > 1;
  const label = (a: TaskStepAction) => (a === 'WAIT' ? t('steps.wait') : t(`sched.action.${a}`));
  return (
    <div role={several ? 'group' : undefined} aria-label={several ? t('steps.step', { n }) : undefined} className={several ? 'space-y-3 rounded-md border border-border p-3' : 'space-y-3'} data-testid="task-step">
      {several && (
        <div className="flex items-center justify-between">
          <span className="text-xs font-medium">{t('steps.step', { n })}</span>
          <span className="flex">
            <button type="button" className={ICON} disabled={n === 1} onClick={() => move(-1)} aria-label={t('steps.up', { n })}><ArrowUp size={14} aria-hidden /></button>
            <button type="button" className={ICON} disabled={n === total} onClick={() => move(1)} aria-label={t('steps.down', { n })}><ArrowDown size={14} aria-hidden /></button>
            <button type="button" className={ICON} onClick={remove} aria-label={t('steps.remove', { n })}><X size={14} aria-hidden /></button>
          </span>
        </div>
      )}
      <div className="grid gap-3 md:grid-cols-3">
        <div><Label htmlFor={id('action')}>{t('sched.action')}</Label><select id={id('action')} className={SELECT} value={s.action} onChange={(e) => set({ action: e.target.value as TaskStepAction })}>
          {/* an action that does not fit the trigger stays visible until it is changed, instead of silently becoming another one */}
          {[...new Set([...actionsFor(trigger, several), s.action])].map((a) => <option key={a} value={a}>{label(a)}</option>)}</select></div>
        {s.action === 'COMMAND' && <div className="md:col-span-2"><Label htmlFor={id('cmd')}>{t('sched.command')}</Label><Input id={id('cmd')} required maxLength={1000} className="font-mono" placeholder={PLAYER_TRIGGERS.includes(trigger) ? 'say Welcome, {player}!' : 'say Restarting soon'} value={s.command} onChange={(e) => set({ command: e.target.value })} />
          {PLAYER_TRIGGERS.includes(trigger) && <p className="mt-1 text-xs text-muted">{t('steps.player', { token: '{player}' })}</p>}</div>}
        {s.action === 'POWER' && <div><Label htmlFor={id('pw')}>{t('sched.power')}</Label><select id={id('pw')} className={SELECT} value={s.power} onChange={(e) => set({ power: e.target.value })}>{(['start', 'stop', 'restart', 'kill'] as const).map((p) => <option key={p} value={p}>{t(`power.${p}`)}</option>)}</select></div>}
        {s.action === 'WAIT' && <div><Label htmlFor={id('sec')}>{t('steps.seconds')}</Label><Input id={id('sec')} type="number" required min={1} max={MAX_STEP_WAIT_SEC} step={1} value={s.seconds} onChange={(e) => set({ seconds: e.target.value })} /></div>}
        {s.action === 'BACKUP' && <>
          <div><Label htmlFor={id('dest')}>{t('sched.storeIn')}</Label><select id={id('dest')} className={SELECT} value={s.destinationId} onChange={(e) => set({ destinationId: e.target.value })}><option value="">{t('sched.theNode')}</option>{dests.map((d) => <option key={d.id} value={d.id}>{t('sched.s3', { name: d.name })}</option>)}</select></div>
          <div><Label htmlFor={id('ex')}>{t('sched.exclude')}</Label><Input id={id('ex')} className="font-mono" value={s.exclude} onChange={(e) => set({ exclude: e.target.value })} placeholder="logs/, cache/" /></div>
        </>}
      </div>
      {several && n < total && s.action !== 'WAIT' && <label className="flex items-center gap-2 text-xs text-muted"><input type="checkbox" checked={s.goOn} onChange={(e) => set({ goOn: e.target.checked })} />{t('steps.goOn')}</label>}
    </div>
  );
}

/** Name, what starts it, the steps and the condition. The buttons below it belong to the tab. */
export function ScheduleFields({ f, setF, server, dests, nameInput }: { f: TaskForm; setF: (f: TaskForm) => void; server: ServerDto; dests: DestinationDto[]; nameInput: RefObject<HTMLInputElement | null> }) {
  const { t } = useT();
  const clock = f.trigger === 'SCHEDULE', least = minCooldownMinutes(f);
  const setSteps = (steps: StepForm[]) => setF({ ...f, steps });
  const move = (i: number, by: number) => { const s = [...f.steps]; const [x] = s.splice(i, 1); s.splice(i + by, 0, x!); setSteps(s); };
  const add = () => setSteps([...f.steps, emptyStep('COMMAND')]);
  return (
    <>
      <div className="grid gap-3 md:grid-cols-3">
        <div><Label htmlFor="t-name">{t('sched.name')}</Label><Input id="t-name" ref={nameInput} required maxLength={64} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></div>
        <div><Label htmlFor="t-trigger">{t('steps.trigger')}</Label><select id="t-trigger" className={SELECT} value={f.trigger} onChange={(e) => setF({ ...f, trigger: e.target.value as TaskTrigger })}>{triggersFor(server.software).map((x) => <option key={x} value={x}>{t(`steps.on.${x}`)}</option>)}</select></div>
        {!clock && <div><Label htmlFor="t-cooldown">{t('steps.cooldown')}</Label><Input id="t-cooldown" type="number" min={0} max={MAX_COOLDOWN_SEC / 60} step={1} required value={f.cooldown} onChange={(e) => setF({ ...f, cooldown: e.target.value })} />{least > 0 && <p className="mt-1 text-xs text-muted">{t('steps.cooldownMin', { n: least })}</p>}</div>}
      </div>
      {clock && <div className="grid gap-3 md:grid-cols-3">
        <div><Label htmlFor="t-cron">{t('sched.cron')}</Label><Input id="t-cron" required className="font-mono" value={f.cron} onChange={(e) => setF({ ...f, cron: e.target.value })} /></div>
        <div><Label htmlFor="t-tz">{t('sched.timezone')}</Label><Input id="t-tz" required value={f.timezone} onChange={(e) => setF({ ...f, timezone: e.target.value })} /></div>
        <div className="flex flex-wrap items-end gap-1.5">{CRON_PRESETS.map((p) => <button key={p.cron} type="button" onClick={() => setF({ ...f, cron: p.cron })} className="rounded-md border border-border px-2 py-1 text-xs hover:bg-surface-2">{t(`sched.preset.${p.id}` as 'sched.preset.1h')}</button>)}</div>
      </div>}
      <div className="space-y-3">{f.steps.map((s, i) => (
        <StepFields key={s.key} s={s} n={i + 1} total={f.steps.length} trigger={f.trigger} dests={dests} move={(by) => move(i, by)} remove={() => setSteps(f.steps.filter((x) => x.key !== s.key))} set={(p) => setSteps(f.steps.map((x) => (x.key === s.key ? { ...x, ...p } : x)))} />))}
      </div>
      <div className="space-y-1.5">
        <Button type="button" size="sm" variant="secondary" onClick={add} disabled={f.steps.length >= MAX_TASK_STEPS}><Plus size={13} aria-hidden />{t('steps.add')}</Button>
        {f.steps.length > 1 && <p className="text-xs text-muted">{t('steps.order')}</p>}
      </div>
      {server.software !== 'APP' && <div className="space-y-2">
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={f.onlyWhenEmpty} onChange={(e) => setF({ ...f, onlyWhenEmpty: e.target.checked })} />{t('steps.onlyEmpty')}</label>
        {f.onlyWhenEmpty && <div className="max-w-md"><Label htmlFor="t-empty">{t('steps.emptyWait')}</Label><Input id="t-empty" type="number" min={0} max={MAX_EMPTY_WAIT_MIN} step={1} required value={f.emptyWait} onChange={(e) => setF({ ...f, emptyWait: e.target.value })} /><p className="mt-1 text-xs text-muted">{t('steps.emptyHelp')}</p></div>}
      </div>}
    </>
  );
}
