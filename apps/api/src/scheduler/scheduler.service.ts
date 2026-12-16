import { BadRequestException, Injectable, Logger, NotFoundException, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import type { ScheduledTask } from '@prisma/client';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { ServersService } from '../servers/servers.service';
import { BackupsService } from '../backups/backups.service';
import { CronError, minGapSeconds, nextRun, parseCron, validTimezone } from '../common/cron';
import { CreateTaskDto, TASK_ACTIONS, UpdateTaskDto } from './scheduler.dto';

const MAX_TASKS = 50;
/** A run that is more than this late (API was down, host asleep) is skipped instead of firing at a surprising time. */
const MISSED_GRACE_MS = 5 * 60_000;
const MIN_BACKUP_GAP_SEC = 15 * 60;
const POWER = ['start', 'stop', 'restart', 'kill'] as const;

@Injectable()
export class SchedulerService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger(SchedulerService.name);
  private timer?: NodeJS.Timeout;
  private running = false;

  constructor(private readonly prisma: PrismaService, private readonly servers: ServersService, private readonly backups: BackupsService, private readonly audit: AuditService) {}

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

  async create(serverId: string, dto: CreateTaskDto, adminId: string, ip: string | null) {
    await this.servers.getFull(serverId);
    if (await this.prisma.scheduledTask.count({ where: { serverId } }) >= MAX_TASKS) throw new BadRequestException(`At most ${MAX_TASKS} tasks per server`);
    const tz = dto.timezone ?? 'UTC';
    const next = this.schedule(dto.cron, tz, dto.action);
    const t = await this.prisma.scheduledTask.create({ data: { serverId, name: dto.name, action: dto.action, cron: dto.cron.trim(), timezone: tz, payload: this.cleanPayload(dto.action, dto.payload), enabled: dto.enabled ?? true, nextRunAt: next } });
    await this.audit.record({ adminId, action: 'task.create', targetType: 'server', targetId: serverId, ip, metadata: { taskId: t.id, name: t.name, cron: t.cron } });
    return this.dto(t);
  }

  async update(serverId: string, taskId: string, dto: UpdateTaskDto, adminId: string, ip: string | null) {
    const t = await this.owned(serverId, taskId);
    const action = dto.action ?? t.action;
    if (action !== t.action && !dto.payload) throw new BadRequestException('Changing the action needs the settings for the new action (payload)');
    const name = dto.name === undefined ? t.name : dto.name.trim();
    if (!name) throw new BadRequestException('The name cannot be empty');
    const cron = dto.cron?.trim() ?? t.cron, tz = dto.timezone ?? t.timezone;
    const next = this.schedule(cron, tz, action);
    const enabled = dto.enabled ?? t.enabled;
    // the stored payload is checked again when only the schedule changes, so a task cannot be saved into a state it could not be created in
    const payload = (TASK_ACTIONS as readonly string[]).includes(action) ? this.cleanPayload(action, dto.payload ?? (t.payload as Record<string, unknown>)) : (t.payload as Prisma.InputJsonObject);
    const u = await this.prisma.scheduledTask.update({ where: { id: t.id }, data: { name, action, cron, timezone: tz, enabled, payload, nextRunAt: enabled ? next : null } });
    await this.audit.record({ adminId, action: 'task.update', targetType: 'server', targetId: serverId, ip, metadata: { taskId, fields: Object.keys(dto) } });
    return this.dto(u);
  }

  async remove(serverId: string, taskId: string, adminId: string, ip: string | null) {
    const t = await this.owned(serverId, taskId);
    await this.prisma.scheduledTask.delete({ where: { id: t.id } });
    await this.audit.record({ adminId, action: 'task.delete', targetType: 'server', targetId: serverId, ip, metadata: { taskId, name: t.name } });
  }

  async runNow(serverId: string, taskId: string, adminId: string, ip: string | null) {
    const t = await this.owned(serverId, taskId);
    return this.dto(await this.execute(t, adminId, ip));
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
          await this.execute(task, null, null);
        } catch (e) { this.log.warn(`scheduled task ${task.id} (${task.name}) could not be completed: ${(e as Error).message}`); }
      }
    } finally { this.running = false; }
  }

  private async execute(t: ScheduledTask, adminId: string | null, ip: string | null): Promise<ScheduledTask> {
    const p = t.payload as Record<string, unknown>;
    let status = 'ok', error: string | null = null;
    try {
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
