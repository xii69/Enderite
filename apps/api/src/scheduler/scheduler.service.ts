import { MAX_STEP_WAIT_SEC, MAX_TASK_STEPS, MAX_TOTAL_WAIT_SEC, CONSOLE_TRIGGERS, minCooldownSec, PLAYER_TRIGGERS, triggerConflict, type Permission, type TaskStep, type TaskTrigger } from '@enderite/shared';
import { BadRequestException, ConflictException, ForbiddenException, Injectable, Logger, NotFoundException, OnApplicationBootstrap, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import type { ScheduledTask, TaskAction } from '@prisma/client';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { ServersService } from '../servers/servers.service';
import { ServerEventsService, type ServerEvent } from '../servers/server-events';
import { PlayerWatchService } from '../servers/player-watch.service';
import { SOFTWARE_META } from '../software/software.service';
import { BackupsService } from '../backups/backups.service';
import { CronError, minGapSeconds, nextRun, parseCron, validTimezone } from '../common/cron';
import { Access, AccessService } from '../access/access.service';
import { ApiKeysService } from '../auth/api-keys.service';
import { withActingKey } from '../common/request-context';
import { CreateTaskDto, UpdateTaskDto } from './scheduler.dto';

const MAX_TASKS = 50;
/** A run that is more than this late (API was down, host asleep) is skipped instead of firing at a surprising time. */
const MISSED_GRACE_MS = 5 * 60_000;
const MIN_BACKUP_GAP_SEC = 15 * 60;
/** A schedule is not a way around the permissions: what it does needs the same one as doing it by hand. */
function needOf(s: TaskStep): { perm: Permission; what: string } | null {
  if (s.action === 'COMMAND') return { perm: 'servers.console.command', what: 'send console commands' };
  if (s.action === 'POWER') return (s.payload as { action?: string })?.action === 'kill' ? { perm: 'servers.kill', what: 'kill this server' } : { perm: 'servers.power', what: 'start, stop or restart this server' };
  if (s.action === 'BACKUP') return { perm: 'servers.backups', what: 'make backups' };
  return null;
}
const POWER = ['start', 'stop', 'restart', 'kill'] as const;
/** How long a power step may take until the server is running or stopped, and a backup step until the backup has finished. */
const POWER_TIMEOUT_MS = 10 * 60_000;
const BACKUP_TIMEOUT_MS = 6 * 3600_000;
/** How often "only while nobody is online" looks again while it waits. */
const EMPTY_CHECK_MS = 20_000;
/** Runs of one schedule at the same time, when it only sends commands: several players can join within a few seconds. */
const MAX_PARALLEL = 20;

interface Run { ac: AbortController; step: number; total: number; phase: 'steps' | 'empty'; since: Date }
/** Who a run answers for: the administrator who saved the schedule, or who pressed "Run now". */
interface Who { adminId: string | null; tokenId: string | null; verb: 'saved' | 'started' }
interface Start { by: TaskTrigger | 'MANUAL'; who: Who; adminId: string | null; ip: string | null; player?: string }
interface StepResult { action: string; status: 'ok' | 'failed'; error?: string }
interface Outcome { status: 'ok' | 'failed' | 'skipped' | 'cancelled'; error: string | null; steps: StepResult[] }

/** A step that is done as asked but did not lead where it should, or a run that must not go on. */
class Skipped extends Error {}

const sleep = (ms: number, signal: AbortSignal) => new Promise<void>((resolve, reject) => {
  if (signal.aborted) return reject(new Error('Cancelled'));
  const stop = () => { clearTimeout(t); reject(new Error('Cancelled')); };
  const t = setTimeout(() => { signal.removeEventListener('abort', stop); resolve(); }, ms);
  signal.addEventListener('abort', stop, { once: true });
});
const message = (e: unknown) => ((e as Error).message ?? String(e)).slice(0, 500);

/** The steps of a stored schedule; one that was saved with a single action has one step. */
export function stepsOf(t: Pick<ScheduledTask, 'action' | 'payload' | 'steps'>): TaskStep[] {
  if (t.action === 'SEQUENCE') return t.steps as unknown as TaskStep[];
  return [{ action: t.action as TaskStep['action'], payload: t.payload as Record<string, unknown> }];
}

@Injectable()
export class SchedulerService implements OnModuleInit, OnApplicationBootstrap, OnModuleDestroy {
  private readonly log = new Logger(SchedulerService.name);
  private timer?: NodeJS.Timeout;
  private running = false;
  private closing = false;
  /** Runs that go on in the background, per schedule. */
  private readonly runs = new Map<string, Set<Run>>();

  constructor(private readonly prisma: PrismaService, private readonly servers: ServersService, private readonly backups: BackupsService, private readonly audit: AuditService, private readonly access: AccessService, private readonly keys: ApiKeysService, private readonly events: ServerEventsService, private readonly watch: PlayerWatchService) {}

  onModuleInit() {
    this.events.listen((e) => this.onEvent(e));
    if (process.env.ENDERITE_DISABLE_POLLER === 'true') return;
    this.timer = setInterval(() => void this.tick().catch((e) => this.log.error(`scheduler tick failed: ${(e as Error).stack ?? e}`)), 15_000);
    this.timer.unref();
  }
  async onApplicationBootstrap() { await this.recoverInterrupted().catch((e) => this.log.error(`schedule recovery failed: ${(e as Error).stack ?? e}`)); }
  onModuleDestroy() {
    this.closing = true;
    if (this.timer) clearInterval(this.timer);
    for (const set of this.runs.values()) for (const r of set) r.ac.abort();
  }

  /** Runs that were going on when the panel stopped are not picked up again: say so instead of showing them as running. */
  async recoverInterrupted() {
    const cut = await this.prisma.scheduledTask.findMany({ where: { runningSince: { not: null } } });
    for (const t of cut) {
      const error = 'Interrupted: the panel restarted while this was running. The steps that were left have not been done; check that the server is in the state you want.';
      await this.prisma.scheduledTask.update({ where: { id: t.id }, data: { runningSince: null, lastRunAt: t.runningSince, lastStatus: 'failed', lastError: error } });
      await this.audit.record({ action: 'task.run', targetType: 'task', targetId: t.id, success: false, metadata: { name: t.name, action: t.action, status: 'failed', error } });
    }
    return cut.length;
  }

  dto(t: ScheduledTask) {
    const run = [...(this.runs.get(t.id) ?? [])][0];
    return {
      id: t.id, serverId: t.serverId, name: t.name, action: t.action, cron: t.cron, timezone: t.timezone, payload: t.payload, enabled: t.enabled, lastRunAt: t.lastRunAt, lastStatus: t.lastStatus, lastError: t.lastError, nextRunAt: t.nextRunAt, createdAt: t.createdAt,
      trigger: t.trigger as TaskTrigger, steps: stepsOf(t), onlyWhenEmpty: t.onlyWhenEmpty, emptyWaitMinutes: t.emptyWaitMinutes, cooldownSec: t.cooldownSec,
      running: run ? { step: run.step, total: run.total, phase: run.phase, since: run.since } : null,
    };
  }

  /** Validates the schedule and returns the next run time. */
  private schedule(cron: string, tz: string, steps: readonly TaskStep[], from = new Date()): Date {
    if (!validTimezone(tz)) throw new BadRequestException(`Unknown time zone "${tz}"`);
    let spec; try { spec = parseCron(cron); } catch (e) { if (e instanceof CronError) throw new BadRequestException(e.message); throw e; }
    const next = nextRun(spec, tz, from);
    if (!next) throw new BadRequestException('This schedule never fires');
    if (steps.some((s) => s.action === 'BACKUP') && minGapSeconds(spec, tz, from) < MIN_BACKUP_GAP_SEC) throw new BadRequestException('Backups can be scheduled at most every 15 minutes');
    return next;
  }

  private cleanPayload(action: string, p: Record<string, unknown> = {}): Prisma.InputJsonObject {
    if (action === 'COMMAND') {
      const c = typeof p.command === 'string' ? p.command.trim() : '';
      if (!c || c.length > 1000 || /[\r\n\0]/.test(c)) throw new BadRequestException('The command must be one non-empty line of at most 1000 characters');
      return { command: c };
    }
    if (action === 'POWER') {
      if (!POWER.includes(p.action as never)) throw new BadRequestException('The power action must be start, stop, restart or kill');
      return { action: p.action as string };
    }
    if (action === 'WAIT') {
      const n = p.seconds;
      if (typeof n !== 'number' || !Number.isInteger(n) || n < 1 || n > MAX_STEP_WAIT_SEC) throw new BadRequestException(`A pause must be 1 to ${MAX_STEP_WAIT_SEC} whole seconds`);
      return { seconds: n };
    }
    const out: Prisma.InputJsonObject = {};
    if (p.destinationId !== undefined) { if (typeof p.destinationId !== 'string') throw new BadRequestException('The backup destination is not valid'); (out as Record<string, unknown>).destinationId = p.destinationId; }
    if (p.keepLocal !== undefined) (out as Record<string, unknown>).keepLocal = !!p.keepLocal;
    if (p.exclude !== undefined) {
      if (!Array.isArray(p.exclude) || p.exclude.length > 100 || p.exclude.some((x) => typeof x !== 'string' || x.length > 200)) throw new BadRequestException('The excluded paths must be a list of at most 100 patterns, each up to 200 characters');
      (out as Record<string, unknown>).exclude = p.exclude;
    }
    return out;
  }

  /** What the steps (or the single action) of a request are stored as. */
  private cleanSteps(raw: readonly { action: string; payload?: Record<string, unknown>; onError?: string }[]): { steps: TaskStep[]; data: { action: TaskAction; payload: Prisma.InputJsonObject; steps: Prisma.InputJsonValue } } {
    if (raw.length > MAX_TASK_STEPS) throw new BadRequestException(`At most ${MAX_TASK_STEPS} steps`);
    const steps = raw.map((s, i) => {
      try { return { action: s.action, payload: this.cleanPayload(s.action, s.payload), ...(s.onError === 'continue' ? { onError: 'continue' } : {}) } as TaskStep; }
      catch (e) { if (raw.length > 1 && e instanceof BadRequestException) throw new BadRequestException(`Step ${i + 1}: ${e.message}`); throw e; }
    });
    if (!steps.some((s) => s.action !== 'WAIT')) throw new BadRequestException('Add a step that does something besides waiting');
    if (steps.reduce((n, s) => n + (s.action === 'WAIT' ? Number(s.payload.seconds) : 0), 0) > MAX_TOTAL_WAIT_SEC) throw new BadRequestException('The pauses add up to more than 4 hours');
    const one = steps.length === 1 ? steps[0]! : null;
    return { steps, data: one ? { action: one.action as TaskAction, payload: one.payload as Prisma.InputJsonObject, steps: [] } : { action: 'SEQUENCE', payload: {}, steps: steps as unknown as Prisma.InputJsonValue } };
  }

  /** Checks what starts it. Returns the cron expression to store and the next run of a timed schedule. */
  private async checkTrigger(serverId: string, trigger: TaskTrigger, cron: string | undefined, tz: string, steps: readonly TaskStep[]): Promise<{ cron: string; next: Date | null }> {
    if (trigger === 'SCHEDULE') {
      if (!cron?.trim()) throw new BadRequestException('Say when it runs: a cron expression is needed unless an event starts it');
      return { cron: cron.trim(), next: this.schedule(cron, tz, steps) };
    }
    if (!validTimezone(tz)) throw new BadRequestException(`Unknown time zone "${tz}"`);
    const conflict = triggerConflict(trigger, steps);
    if (conflict === 'POWER_AFTER_START') throw new BadRequestException('A schedule that starts when the server has started cannot start, stop or restart it: that would go round in circles');
    if (conflict === 'BACKUP_AFTER_BACKUP') throw new BadRequestException('A schedule that starts after a backup cannot make a backup: that would go round in circles');
    if (CONSOLE_TRIGGERS.includes(trigger)) {
      const meta = SOFTWARE_META[(await this.servers.getFull(serverId)).software];
      if (meta.isApp) throw new BadRequestException('A Java app has no players, so this event cannot happen there');
      if (meta.isProxy && trigger === 'PLAYER_FIRST_JOIN') throw new BadRequestException('A proxy does not store players, so it cannot tell who is new. Use this event on a server behind the proxy.');
    }
    return { cron: '', next: null };
  }

  async list(serverId: string) {
    await this.servers.getFull(serverId);
    return (await this.prisma.scheduledTask.findMany({ where: { serverId }, orderBy: { createdAt: 'asc' } })).map((t) => this.dto(t));
  }

  private async owned(serverId: string, taskId: string) {
    const t = await this.prisma.scheduledTask.findFirst({ where: { id: taskId, serverId } });
    if (!t) throw new NotFoundException('Task not found');
    return t;
  }

  /** Throws unless the caller may do by hand what the steps do. */
  private async assertMay(access: Access, serverId: string, steps: readonly TaskStep[]) {
    for (const s of steps) {
      const need = needOf(s);
      if (need && (!this.access.hasOn(access, serverId, [need.perm]) || !(await this.access.canServer(access, serverId)))) throw new ForbiddenException(`You need the permission to ${need.what} to do that with a schedule`);
    }
  }

  /**
   * Why a run may not do these steps, or null. The administrator who last saved the schedule (and the API key they used) must
   * still be allowed to do them. Schedules saved before this was recorded have nobody to check and keep running.
   */
  private async refusal(who: Who, serverId: string, steps: readonly TaskStep[]): Promise<{ reason: string | null; key?: { id: string; name: string } }> {
    if (!who.adminId) return { reason: null };
    const again = who.verb === 'saved' ? ' Someone who may do this has to save the schedule again.' : '';
    let limits = null;
    if (who.tokenId) {
      limits = await this.keys.stillValid(who.tokenId);
      if (!limits) return { reason: `Not run: the API key that ${who.verb} this schedule was revoked or has expired.${again}` };
      if (limits.readOnly) return { reason: `Not run: the API key that ${who.verb} this schedule is read-only.${again}` };
    }
    const key = limits ? { id: limits.id, name: limits.name } : undefined;
    const acc = await this.access.load(who.adminId, limits);
    if (!acc) return { reason: `Not run: the administrator who ${who.verb} this schedule no longer exists or is disabled.${again}`, key };
    const server = await this.access.canServer(acc, serverId);
    if (!server || !this.access.hasOn(acc, serverId, ['servers.schedules.edit'])) return { reason: `Not run: the administrator or API key that ${who.verb} this schedule no longer has the permission to ${server ? 'manage schedules' : 'use this server'}.${again}`, key };
    for (const s of steps) {
      const need = needOf(s);
      if (need && !this.access.hasOn(acc, serverId, [need.perm])) return { reason: `Not run: the administrator or API key that ${who.verb} this schedule no longer has the permission to ${need.what}.${again}`, key };
    }
    return { reason: null, key };
  }

  async create(serverId: string, dto: CreateTaskDto, access: Access, ip: string | null) {
    const adminId = access.adminId;
    await this.servers.getFull(serverId);
    if (!dto.steps && !dto.action) throw new BadRequestException('Say what it does: action or steps');
    if (dto.steps && dto.action) throw new BadRequestException('Give either action and payload or steps, not both');
    const raw = dto.steps ?? [{ action: dto.action as string, payload: dto.payload }];
    await this.assertMay(access, serverId, raw as TaskStep[]);
    const { steps, data } = this.cleanSteps(raw);
    if (await this.prisma.scheduledTask.count({ where: { serverId } }) >= MAX_TASKS) throw new BadRequestException(`At most ${MAX_TASKS} tasks per server`);
    const tz = dto.timezone ?? 'UTC', trigger = dto.trigger ?? 'SCHEDULE';
    const { cron, next } = await this.checkTrigger(serverId, trigger, dto.cron, tz, steps);
    const enabled = dto.enabled ?? true;
    const t = await this.prisma.scheduledTask.create({ data: { serverId, name: dto.name, ...data, trigger, cron, timezone: tz, onlyWhenEmpty: dto.onlyWhenEmpty ?? false, emptyWaitMinutes: dto.emptyWaitMinutes ?? 0, cooldownSec: dto.cooldownSec ?? 0, enabled, nextRunAt: next, savedById: adminId, savedByTokenId: access.key?.id ?? null } });
    await this.audit.record({ adminId, action: 'task.create', targetType: 'server', targetId: serverId, ip, metadata: { taskId: t.id, name: t.name, ...(trigger === 'SCHEDULE' ? { cron } : { trigger }), ...(steps.length > 1 ? { steps: steps.length } : {}) } });
    this.followPlayers();
    return this.dto(t);
  }

  async update(serverId: string, taskId: string, dto: UpdateTaskDto, access: Access, ip: string | null) {
    const adminId = access.adminId;
    const t = await this.owned(serverId, taskId);
    if (dto.steps && (dto.action || dto.payload)) throw new BadRequestException('Give either action and payload or steps, not both');
    if (dto.action && dto.action !== t.action && !dto.payload) throw new BadRequestException('Changing the action needs the settings for the new action (payload)');
    if (t.action === 'SEQUENCE' && dto.payload && !dto.action) throw new BadRequestException('This schedule has several steps: send all of them in steps');
    // the stored steps are checked again when only the schedule changes, so a task cannot be saved into a state it could not be created in
    const raw = dto.steps ?? (dto.action || dto.payload ? [{ action: dto.action ?? t.action, payload: dto.payload ?? (t.payload as Record<string, unknown>) }] : stepsOf(t));
    await this.assertMay(access, serverId, raw as TaskStep[]);
    const { steps, data } = this.cleanSteps(raw);
    const name = dto.name === undefined ? t.name : dto.name.trim();
    if (!name) throw new BadRequestException('The name cannot be empty');
    const tz = dto.timezone ?? t.timezone, trigger = dto.trigger ?? (t.trigger as TaskTrigger);
    const { cron, next } = await this.checkTrigger(serverId, trigger, dto.cron ?? t.cron, tz, steps);
    const enabled = dto.enabled ?? t.enabled;
    const u = await this.prisma.scheduledTask.update({ where: { id: t.id }, data: { name, ...data, trigger, cron, timezone: tz, enabled, onlyWhenEmpty: dto.onlyWhenEmpty, emptyWaitMinutes: dto.emptyWaitMinutes, cooldownSec: dto.cooldownSec, nextRunAt: enabled ? next : null, savedById: adminId, savedByTokenId: access.key?.id ?? null } });
    await this.audit.record({ adminId, action: 'task.update', targetType: 'server', targetId: serverId, ip, metadata: { taskId, fields: Object.keys(dto) } });
    this.followPlayers();
    return this.dto(u);
  }

  async remove(serverId: string, taskId: string, adminId: string, ip: string | null) {
    const t = await this.owned(serverId, taskId);
    await this.prisma.scheduledTask.delete({ where: { id: t.id } });
    for (const r of this.runs.get(t.id) ?? []) r.ac.abort();
    await this.audit.record({ adminId, action: 'task.delete', targetType: 'server', targetId: serverId, ip, metadata: { taskId, name: t.name } });
    this.followPlayers();
  }

  /** The console is only followed where a schedule waits for players. Not needed in tests, which call it themselves. */
  private followPlayers() { if (this.timer) void this.watch.refresh().catch((e) => this.log.warn(`following players failed: ${message(e)}`)); }

  async runNow(serverId: string, taskId: string, access: Access, ip: string | null) {
    const t = await this.owned(serverId, taskId);
    const steps = stepsOf(t);
    await this.assertMay(access, serverId, steps);
    if (this.runs.has(t.id)) throw new ConflictException('This schedule is already running');
    const who: Who = { adminId: access.adminId, tokenId: access.key?.id ?? null, verb: 'started' };
    return this.dto(await this.start(t, { by: 'MANUAL', who, adminId: access.adminId, ip }));
  }

  /** Stops a run before its next step. What a step has already begun (a backup, a restart) is not undone. */
  async cancel(serverId: string, taskId: string, adminId: string, ip: string | null) {
    const t = await this.owned(serverId, taskId);
    const runs = this.runs.get(t.id);
    if (!runs) throw new ConflictException('This schedule is not running');
    for (const r of runs) r.ac.abort();
    await this.audit.record({ adminId, action: 'task.cancel', targetType: 'server', targetId: serverId, ip, metadata: { taskId, name: t.name } });
    return { ok: true };
  }

  async history(serverId: string, taskId: string) {
    await this.owned(serverId, taskId);
    const rows = await this.prisma.auditLog.findMany({ where: { targetType: 'task', targetId: taskId }, orderBy: { createdAt: 'desc' }, take: 50 });
    return rows.map((r) => ({ at: r.createdAt, success: r.success, metadata: r.metadata }));
  }

  /** Claims every due task (row locks make this safe with several API processes) and runs them. */
  async tick(now = new Date()) {
    if (this.running) return;
    this.running = true;
    try {
      const claimed = await this.prisma.$transaction(async (tx) => {
        const due = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "ScheduledTask" WHERE enabled = true AND "trigger" = 'SCHEDULE' AND "nextRunAt" IS NOT NULL AND "nextRunAt" <= ${now} ORDER BY "nextRunAt" FOR UPDATE SKIP LOCKED LIMIT 50`;
        const out: { task: ScheduledTask; late: boolean }[] = [];
        for (const { id } of due) {
          const t = await tx.scheduledTask.findUniqueOrThrow({ where: { id } });
          const late = now.getTime() - (t.nextRunAt as Date).getTime() > MISSED_GRACE_MS;
          let next: Date | null = null;
          try { next = nextRun(parseCron(t.cron), t.timezone, now); } catch { /* invalid stored cron: disable below */ }
          await tx.scheduledTask.update({ where: { id }, data: { nextRunAt: next, enabled: next ? t.enabled : false } });
          out.push({ task: t, late });
        }
        return out;
      });
      for (const { task, late } of claimed) {
        // one task that cannot be recorded (deleted while it ran, a database hiccup) must not take the other due tasks with it:
        // their next run is already scheduled, so skipping them here would silently drop this run
        try {
          if (late) {
            await this.prisma.scheduledTask.update({ where: { id: task.id }, data: { lastStatus: 'skipped', lastError: 'The run was missed (the panel was not running at the scheduled time)', lastRunAt: now } });
            await this.audit.record({ action: 'task.run', targetType: 'task', targetId: task.id, success: false, metadata: { status: 'skipped', name: task.name } });
            continue;
          }
          await this.startSaved(task, 'SCHEDULE');
        } catch (e) { this.log.warn(`scheduled task ${task.id} (${task.name}) could not be completed: ${(e as Error).message}`); }
      }
    } finally { this.running = false; }
  }

  /** Starts every schedule that waits for this event, unless it was started too short a time ago. */
  async onEvent(e: ServerEvent) {
    if (this.closing) return;
    const tasks = await this.prisma.scheduledTask.findMany({ where: { serverId: e.serverId, enabled: true, trigger: e.type } });
    await Promise.all(tasks.map(async (t) => {
      try {
        const gap = Math.max(t.cooldownSec, minCooldownSec(stepsOf(t)));
        // checked and taken in one statement, so two events at the same moment cannot both get through
        const taken = await this.prisma.scheduledTask.updateMany({ where: { id: t.id, ...(gap ? { OR: [{ lastStartedAt: null }, { lastStartedAt: { lte: new Date(Date.now() - gap * 1000) } }] } : {}) }, data: { lastStartedAt: new Date() } });
        if (taken.count) await this.startSaved(t, e.type, e.player);
      } catch (err) { this.log.warn(`schedule ${t.id} (${t.name}) could not be started by ${e.type}: ${message(err)}`); }
    }));
  }

  /** Starts a schedule in the name of whoever saved it. */
  private async startSaved(t: ScheduledTask, by: TaskTrigger, player?: string) {
    const who: Who = { adminId: t.savedById, tokenId: t.savedByTokenId, verb: 'saved' };
    const { reason, key } = await this.refusal(who, t.serverId, stepsOf(t));
    const s: Start = { by, who, adminId: null, ip: null, player };
    await withActingKey(key, () => (reason ? this.finish(t, s, { status: 'failed', error: reason, steps: [] }) : this.start(t, s)));
  }

  /**
   * Runs a schedule. A single action is done right away and the result is final; several steps, or waiting for the players to
   * leave, go on in the background and the schedule is returned as it is at the start.
   */
  private async start(t: ScheduledTask, s: Start): Promise<ScheduledTask> {
    const steps = stepsOf(t);
    const going = this.runs.get(t.id);
    const parallel = PLAYER_TRIGGERS.includes(s.by as TaskTrigger) && steps.every((x) => x.action === 'COMMAND' || x.action === 'WAIT');
    if (going && going.size >= (parallel ? MAX_PARALLEL : 1)) return this.finish(t, s, { status: 'skipped', error: 'Skipped: the run before this one was still going on', steps: [] });
    const run: Run = { ac: new AbortController(), step: 0, total: steps.length, phase: 'steps', since: new Date() };
    // "Run now" answers at once whether players are online instead of waiting for them
    const waitMs = t.onlyWhenEmpty && s.by !== 'MANUAL' ? t.emptyWaitMinutes * 60_000 : 0;
    const work = () => this.work(t, steps, s, run, waitMs);
    if (steps.length === 1 && !waitMs) return this.finish(t, s, await work());
    this.runs.set(t.id, (going ?? new Set()).add(run));
    let row: ScheduledTask;
    try { row = await this.prisma.scheduledTask.update({ where: { id: t.id }, data: { runningSince: run.since } }); }
    catch (e) { this.ended(t.id, run); throw e; }
    void work().then(async (o) => {
      this.ended(t.id, run);
      if (!this.closing) await this.finish(t, s, o); // at shutdown runningSince stays, and the next start reports it
    }).catch((e) => this.log.warn(`schedule ${t.id} (${t.name}) could not be recorded: ${message(e)}`)); // deleted while it ran
    return row;
  }

  private ended(taskId: string, run: Run) {
    const set = this.runs.get(taskId);
    set?.delete(run);
    if (!set?.size) this.runs.delete(taskId);
  }

  /** Does the steps and says how it went. Never throws. */
  private async work(t: ScheduledTask, steps: readonly TaskStep[], s: Start, run: Run, waitMs: number): Promise<Outcome> {
    const { signal } = run.ac;
    const done: StepResult[] = [];
    const cancelled = (): Outcome => ({ status: 'cancelled', error: steps.length > 1 ? `Cancelled at step ${Math.max(1, run.step)} of ${steps.length}` : 'Cancelled', steps: done });
    try {
      if (t.onlyWhenEmpty) { run.phase = 'empty'; await this.untilEmpty(t.serverId, waitMs, signal); run.phase = 'steps'; }
    } catch (e) {
      if (signal.aborted) return cancelled();
      return { status: e instanceof Skipped ? 'skipped' : 'failed', error: message(e), steps: done };
    }
    let firstError: string | null = null;
    for (const [i, step] of steps.entries()) {
      if (signal.aborted) return cancelled();
      run.step = i + 1;
      // what was allowed when it started may have been taken away while it ran
      const { reason } = i ? await this.refusal(s.who, t.serverId, [step]).catch((e) => ({ reason: message(e) })) : { reason: null };
      if (reason) return { status: 'failed', error: `Step ${i + 1}: ${reason}`, steps: done };
      try {
        await this.step(t, step, s, signal, steps.length > 1);
        done.push({ action: step.action, status: 'ok' });
      } catch (e) {
        if (signal.aborted) return cancelled();
        const error = message(e);
        done.push({ action: step.action, status: 'failed', error });
        firstError ??= steps.length > 1 ? `Step ${i + 1}: ${error}` : error;
        if (step.onError !== 'continue') break;
      }
    }
    return { status: firstError ? 'failed' : 'ok', error: firstError, steps: done };
  }

  /** Returns once nobody is online. A count that cannot be read counts as "somebody may be there". */
  private async untilEmpty(serverId: string, waitMs: number, signal: AbortSignal) {
    const end = Date.now() + waitMs;
    for (;;) {
      const n = await this.servers.onlineNow(serverId);
      if (n === 0) return;
      const left = end - Date.now();
      if (left <= 0) {
        const still = waitMs ? ` after ${Math.round(waitMs / 60_000)} minute(s) of waiting` : '';
        throw new Skipped(n === null ? `Skipped: could not tell whether players are online${still}` : `Skipped: ${n} player(s) online${still}`);
      }
      await sleep(Math.min(EMPTY_CHECK_MS, left), signal);
    }
  }

  /** One step. In a schedule with several steps it returns when the step has had its effect, so the next one can build on it. */
  private async step(t: ScheduledTask, step: TaskStep, s: Start, signal: AbortSignal, settle: boolean) {
    const p = step.payload;
    switch (step.action) {
      case 'WAIT': return sleep(Number(p.seconds) * 1000, signal);
      case 'COMMAND': {
        const command = s.player ? String(p.command).replaceAll('{player}', s.player) : String(p.command);
        await this.servers.sendCommand(t.serverId, command, s.adminId, s.ip);
        return;
      }
      case 'POWER': {
        await this.servers.power(t.serverId, p.action as 'start', s.adminId, s.ip, { kind: 'schedule', label: t.name });
        if (settle) await this.settled(t.serverId, p.action === 'start' || p.action === 'restart', signal);
        return;
      }
      case 'BACKUP': {
        const b = await this.backups.create(t.serverId, { name: `${t.name} ${new Date().toISOString().slice(0, 16).replace('T', ' ')}`, destinationId: p.destinationId as string | undefined, keepLocal: p.keepLocal as boolean | undefined, exclude: p.exclude as string[] | undefined }, s.adminId, s.ip, 'scheduled');
        if (settle) await this.backups.waitFor(b.id, BACKUP_TIMEOUT_MS, signal);
        return;
      }
      default: throw new Error(`Unsupported action ${String(step.action)}`);
    }
  }

  /** Waits until a power action has led to a running (or stopped) server. */
  private async settled(serverId: string, up: boolean, signal: AbortSignal) {
    const end = Date.now() + POWER_TIMEOUT_MS;
    while (Date.now() < end) {
      await sleep(1000, signal);
      if (this.servers.isBusy(serverId)) continue;
      const s = await this.prisma.server.findUnique({ where: { id: serverId }, select: { state: true, lastError: true } });
      if (!s) throw new Error('The server no longer exists');
      if (s.state === (up ? 'RUNNING' : 'OFFLINE')) { if (!up && s.lastError) throw new Error(s.lastError); return; }
      if (s.state === 'CRASHED' || s.state === 'ERROR' || (up && s.state === 'OFFLINE')) throw new Error(s.lastError ?? `The server is ${s.state.toLowerCase()} instead of ${up ? 'running' : 'stopped'}`);
    }
    throw new Error(`The server was not ${up ? 'running' : 'stopped'} after ${POWER_TIMEOUT_MS / 60_000} minutes`);
  }

  private async finish(t: ScheduledTask, s: Start, o: Outcome): Promise<ScheduledTask> {
    await this.audit.record({ adminId: s.adminId, action: 'task.run', targetType: 'task', targetId: t.id, ip: s.ip, success: o.status === 'ok', metadata: { name: t.name, action: t.action, status: o.status, ...(s.by !== 'SCHEDULE' ? { by: s.by } : {}), ...(s.player ? { player: s.player } : {}), ...(o.steps.length && t.action === 'SEQUENCE' ? { steps: o.steps as unknown as Prisma.InputJsonValue } : {}), ...(o.error ? { error: o.error } : {}) } });
    return this.prisma.scheduledTask.update({ where: { id: t.id }, data: { lastRunAt: new Date(), lastStatus: o.status, lastError: o.error, ...(this.runs.has(t.id) ? {} : { runningSince: null }) } });
  }
}
