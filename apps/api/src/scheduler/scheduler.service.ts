import type { Permission } from '@enderite/shared';
import { BadRequestException, ForbiddenException, Injectable, Logger, NotFoundException, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import type { ScheduledTask } from '@prisma/client';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { ServersService } from '../servers/servers.service';
import { BackupsService } from '../backups/backups.service';
import { CronError, minGapSeconds, nextRun, parseCron, validTimezone } from '../common/cron';
import { Access, AccessService } from '../access/access.service';
import { ApiKeysService } from '../auth/api-keys.service';
import { withActingKey } from '../common/request-context';
import { CreateTaskDto, TASK_ACTIONS, UpdateTaskDto } from './scheduler.dto';

const MAX_TASKS = 50;
/** A run that is more than this late (API was down, host asleep) is skipped instead of firing at a surprising time. */
const MISSED_GRACE_MS = 5 * 60_000;
const MIN_BACKUP_GAP_SEC = 15 * 60;
/** A schedule is not a way around the permissions: what it does needs the same one as doing it by hand. */
const NEEDS: Record<string, { perm: Permission; what: string }> = {
  COMMAND: { perm: 'servers.console', what: 'send console commands' },
  POWER: { perm: 'servers.power', what: 'start, stop or restart this server' },
  BACKUP: { perm: 'servers.backups', what: 'make backups' },
};
const POWER = ['start', 'stop', 'restart', 'kill'] as const;

@Injectable()
export class SchedulerService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger(SchedulerService.name);
  private timer?: NodeJS.Timeout;
  private running = false;

  constructor(private readonly prisma: PrismaService, private readonly servers: ServersService, private readonly backups: BackupsService, private readonly audit: AuditService, private readonly access: AccessService, private readonly keys: ApiKeysService) {}

  onModuleInit() {
    if (process.env.ENDERITE_DISABLE_POLLER === 'true') return;
    this.timer = setInterval(() => void this.tick().catch((e) => this.log.error(`scheduler tick failed: ${(e as Error).stack ?? e}`)), 15_000);
    this.timer.unref();
  }
  onModuleDestroy() { if (this.timer) clearInterval(this.timer); }

  dto(t: ScheduledTask) {
    return { id: t.id, serverId: t.serverId, name: t.name, action: t.action, cron: t.cron, timezone: t.timezone, payload: t.payload, enabled: t.enabled, lastRunAt: t.lastRunAt, lastStatus: t.lastStatus, lastError: t.lastError, nextRunAt: t.nextRunAt, createdAt: t.createdAt };
  }

  /** Validates the schedule and returns the next run time. */
  private schedule(cron: string, tz: string, action: string, from = new Date()): Date {
    if (!validTimezone(tz)) throw new BadRequestException(`Unknown time zone "${tz}"`);
    let spec; try { spec = parseCron(cron); } catch (e) { if (e instanceof CronError) throw new BadRequestException(e.message); throw e; }
    const next = nextRun(spec, tz, from);
    if (!next) throw new BadRequestException('This schedule never fires');
    if (action === 'BACKUP' && minGapSeconds(spec, tz, from) < MIN_BACKUP_GAP_SEC) throw new BadRequestException('Backups can be scheduled at most every 15 minutes');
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
    const out: Prisma.InputJsonObject = {};
    if (p.destinationId !== undefined) { if (typeof p.destinationId !== 'string') throw new BadRequestException('The backup destination is not valid'); (out as Record<string, unknown>).destinationId = p.destinationId; }
    if (p.keepLocal !== undefined) (out as Record<string, unknown>).keepLocal = !!p.keepLocal;
    if (p.exclude !== undefined) {
      if (!Array.isArray(p.exclude) || p.exclude.length > 100 || p.exclude.some((x) => typeof x !== 'string' || x.length > 200)) throw new BadRequestException('The excluded paths must be a list of at most 100 patterns, each up to 200 characters');
      (out as Record<string, unknown>).exclude = p.exclude;
    }
    return out;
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

  /** Throws unless the caller may do by hand what the task does. */
  private async assertMay(access: Access, serverId: string, action: string) {
    const need = NEEDS[action];
    if (!need) return;
    if (!this.access.has(access, [need.perm]) || !(await this.access.canServer(access, serverId))) throw new ForbiddenException(`You need the permission to ${need.what} to do that with a schedule`);
  }

  /**
   * Why a timed run may not happen, or null. The administrator who last saved the task (and the API key they used) must still be
   * allowed to do it. Tasks saved before this was recorded have nobody to check and keep running.
   */
  private async runRefusal(t: ScheduledTask): Promise<{ reason: string | null; key?: { id: string; name: string } }> {
    if (!t.savedById) return { reason: null };
    const again = 'Someone who may do this has to save the schedule again.';
    let limits = null;
    if (t.savedByTokenId) {
      limits = await this.keys.stillValid(t.savedByTokenId);
      if (!limits) return { reason: `Not run: the API key that saved this schedule was revoked or has expired. ${again}` };
      if (limits.readOnly) return { reason: `Not run: the API key that saved this schedule is read-only. ${again}` };
    }
    const key = limits ? { id: limits.id, name: limits.name } : undefined;
    const acc = await this.access.load(t.savedById, limits);
    if (!acc) return { reason: `Not run: the administrator who saved this schedule no longer exists or is disabled. ${again}`, key };
    const need = NEEDS[t.action];
    if (!this.access.has(acc, ['servers.schedules']) || (need && !this.access.has(acc, [need.perm])) || !(await this.access.canServer(acc, t.serverId))) return { reason: `Not run: the administrator or API key that saved this schedule no longer has the permission to ${need?.what ?? 'do this'}. ${again}`, key };
    return { reason: null, key };
  }

  async create(serverId: string, dto: CreateTaskDto, access: Access, ip: string | null) {
    const adminId = access.adminId;
    await this.servers.getFull(serverId);
    await this.assertMay(access, serverId, dto.action);
    if (await this.prisma.scheduledTask.count({ where: { serverId } }) >= MAX_TASKS) throw new BadRequestException(`At most ${MAX_TASKS} tasks per server`);
    const tz = dto.timezone ?? 'UTC';
    const next = this.schedule(dto.cron, tz, dto.action);
    const t = await this.prisma.scheduledTask.create({ data: { serverId, name: dto.name, action: dto.action, cron: dto.cron.trim(), timezone: tz, payload: this.cleanPayload(dto.action, dto.payload), enabled: dto.enabled ?? true, nextRunAt: next, savedById: adminId, savedByTokenId: access.key?.id ?? null } });
    await this.audit.record({ adminId, action: 'task.create', targetType: 'server', targetId: serverId, ip, metadata: { taskId: t.id, name: t.name, cron: t.cron } });
    return this.dto(t);
  }

  async update(serverId: string, taskId: string, dto: UpdateTaskDto, access: Access, ip: string | null) {
    const adminId = access.adminId;
    const t = await this.owned(serverId, taskId);
    const action = dto.action ?? t.action;
    await this.assertMay(access, serverId, action);
    if (action !== t.action && !dto.payload) throw new BadRequestException('Changing the action needs the settings for the new action (payload)');
    const name = dto.name === undefined ? t.name : dto.name.trim();
    if (!name) throw new BadRequestException('The name cannot be empty');
    const cron = dto.cron?.trim() ?? t.cron, tz = dto.timezone ?? t.timezone;
    const next = this.schedule(cron, tz, action);
    const enabled = dto.enabled ?? t.enabled;
    // the stored payload is checked again when only the schedule changes, so a task cannot be saved into a state it could not be created in
    const payload = (TASK_ACTIONS as readonly string[]).includes(action) ? this.cleanPayload(action, dto.payload ?? (t.payload as Record<string, unknown>)) : (t.payload as Prisma.InputJsonObject);
    const u = await this.prisma.scheduledTask.update({ where: { id: t.id }, data: { name, action, cron, timezone: tz, enabled, payload, nextRunAt: enabled ? next : null, savedById: adminId, savedByTokenId: access.key?.id ?? null } });
    await this.audit.record({ adminId, action: 'task.update', targetType: 'server', targetId: serverId, ip, metadata: { taskId, fields: Object.keys(dto) } });
    return this.dto(u);
  }

  async remove(serverId: string, taskId: string, adminId: string, ip: string | null) {
    const t = await this.owned(serverId, taskId);
    await this.prisma.scheduledTask.delete({ where: { id: t.id } });
    await this.audit.record({ adminId, action: 'task.delete', targetType: 'server', targetId: serverId, ip, metadata: { taskId, name: t.name } });
  }

  async runNow(serverId: string, taskId: string, access: Access, ip: string | null) {
    const t = await this.owned(serverId, taskId);
    await this.assertMay(access, serverId, t.action);
    return this.dto(await this.execute(t, access.adminId, ip));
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
        const due = await tx.$queryRaw<{ id: string }[]>`SELECT id FROM "ScheduledTask" WHERE enabled = true AND "nextRunAt" IS NOT NULL AND "nextRunAt" <= ${now} ORDER BY "nextRunAt" FOR UPDATE SKIP LOCKED LIMIT 50`;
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
          const { reason, key } = await this.runRefusal(task);
          await withActingKey(key, () => this.execute(task, null, null, reason));
        } catch (e) { this.log.warn(`scheduled task ${task.id} (${task.name}) could not be completed: ${(e as Error).message}`); }
      }
    } finally { this.running = false; }
  }

  private async execute(t: ScheduledTask, adminId: string | null, ip: string | null, refusal: string | null = null): Promise<ScheduledTask> {
    const p = t.payload as Record<string, unknown>;
    let status = 'ok', error: string | null = null;
    try {
      if (refusal) throw new Error(refusal);
      if (t.action === 'COMMAND') await this.servers.sendCommand(t.serverId, String(p.command), adminId, ip);
      else if (t.action === 'POWER') await this.servers.power(t.serverId, p.action as 'start', adminId, ip, { kind: 'schedule', label: t.name });
      else if (t.action === 'BACKUP') {
        await this.backups.create(t.serverId, { name: `${t.name} ${new Date().toISOString().slice(0, 16).replace('T', ' ')}`, destinationId: p.destinationId as string | undefined, keepLocal: p.keepLocal as boolean | undefined, exclude: p.exclude as string[] | undefined }, adminId, ip, 'scheduled');
      } else throw new Error(`Unsupported action ${t.action}`);
    } catch (e) { status = 'failed'; error = ((e as Error).message ?? String(e)).slice(0, 500); }
    await this.audit.record({ adminId, action: 'task.run', targetType: 'task', targetId: t.id, ip, success: status === 'ok', metadata: { name: t.name, action: t.action, status, ...(error ? { error } : {}) } });
    return this.prisma.scheduledTask.update({ where: { id: t.id }, data: { lastRunAt: new Date(), lastStatus: status, lastError: error } });
  }
}
