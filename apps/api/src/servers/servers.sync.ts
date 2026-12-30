import { Prisma, Server, PowerState } from '@prisma/client';
import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { NodesService } from '../nodes/nodes.service';
import { LiveStats, ServersService } from './servers.service';
import { planFor } from './memory-plan';
import { CrashMemory, diagnoseOom } from '@enderite/shared';
import { reconcile } from './reconcile';
import { ServerMetricsService } from './servers.metrics';
import { BackupsService } from '../backups/backups.service';
import { AlertsService } from '../alerts/alerts.service';
import { CRASH_WINDOW_SEC, decideRecovery } from './recovery';
import { ServerEventsService } from './server-events';
import { sustainedHigh, throttlePercent } from './performance';

interface DaemonJob { status: 'running' | 'succeeded' | 'failed'; progress: number; log: string[]; error?: string; sha256?: string; verified: boolean }

/**
 * Keeps the database truthful about the outside world: follows install jobs on the daemons and reconciles each
 * server's state with its container. Runs every 3 s; `tick()` is public so tests can drive it deterministically.
 */
@Injectable()
export class ServersSyncService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger(ServersSyncService.name);
  private quickTimer?: NodeJS.Timeout;
  private quick: Promise<unknown> | null = null;
  private timer?: NodeJS.Timeout;
  private running = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly nodes: NodesService,
    private readonly servers: ServersService,
    private readonly audit: AuditService,
    private readonly metrics: ServerMetricsService,
    private readonly backups: BackupsService,
    private readonly alerts: AlertsService,
    private readonly events: ServerEventsService,
  ) {}

  /**
   * An install that was being handed to a node when the panel stopped has no job to follow; its server would stay
   * "installing" forever. Mark it failed so it can be retried. Called once when the API starts.
   */
  async recoverInterruptedInstalls(olderThanMs = 60_000) {
    const stuck = await this.prisma.installation.findMany({ where: { daemonJobId: null, status: { in: ['PENDING', 'RUNNING'] }, createdAt: { lt: new Date(Date.now() - olderThanMs) } } });
    for (const i of stuck) await this.servers.failInstall(i.id, i.serverId, 'Interrupted: the panel restarted before the node took the job. Retry the install.');
    return stuck.length;
  }
  async onApplicationBootstrap() {
    await this.recoverInterruptedInstalls().catch((e) => this.log.error(`install recovery failed: ${(e as Error).stack ?? e}`));
  }

  onModuleInit() {
    if (process.env.ENDERITE_DISABLE_POLLER === 'true') return;
    this.timer = setInterval(() => void this.tick(), 3000);
    this.timer.unref();
    this.quickTimer = setInterval(() => void this.quickTick(), 700);
    this.quickTimer.unref();
  }
  onModuleDestroy() { if (this.timer) clearInterval(this.timer); if (this.quickTimer) clearInterval(this.quickTimer); }

  /**
   * Between the full rounds, asks only about servers that are starting or stopping, so the panel shows "Running" or
   * "Offline" as soon as it is true. Never alongside a full round (both would act on the same answer), and a full
   * round that is due waits for it rather than being skipped, so a slow node cannot crowd the full rounds out.
   */
  async quickTick() {
    if (this.running || this.quick) return;
    this.quick = this.pollServers(['STARTING', 'STOPPING']).catch((e) => this.log.error(`quick sync failed: ${(e as Error).stack ?? e}`));
    try { await this.quick; } finally { this.quick = null; }
  }

  async tick() {
    if (this.running) return;
    this.running = true;
    try {
      await this.quick;
      await this.pollInstalls();
      await this.pollServers();
      await this.backups.poll();
      await this.processRecoveries();
    } catch (e) {
      this.log.error(`sync tick failed: ${(e as Error).stack ?? e}`);
    } finally {
      this.running = false;
    }
  }

  private async pollInstalls() {
    const active = await this.prisma.installation.findMany({ where: { status: 'RUNNING', daemonJobId: { not: null } }, include: { server: { include: { node: true } } } });
    await Promise.all(active.map(async (inst) => {
      const { server } = inst;
      let job: DaemonJob;
      try {
        job = await this.nodes.client(server.node).request<DaemonJob>('GET', `/v1/jobs/${inst.daemonJobId}`);
      } catch (e) {
        const status = (e as { statusCode?: number }).statusCode;
        if (status === 404) await this.servers.failInstall(inst.id, server.id, 'The node lost track of this install job (it may have restarted). Retry the install.');
        return; // node unreachable: keep waiting, the node poller reports it as offline
      }
      const log = (job.log ?? []).join('\n');
      if (job.status === 'running') {
        await this.prisma.installation.update({ where: { id: inst.id }, data: { progress: job.progress, log } });
        return;
      }
      if (job.status === 'failed') {
        await this.prisma.installation.update({ where: { id: inst.id }, data: { log } });
        await this.servers.failInstall(inst.id, server.id, job.error ?? 'unknown error');
        return;
      }
      // Succeeded: record it, then create the container so the server is startable.
      await this.prisma.$transaction([
        this.prisma.installation.update({ where: { id: inst.id }, data: { status: 'SUCCEEDED', progress: 100, log, sha256: job.sha256 || inst.sha256, verified: job.verified, finishedAt: new Date() } }),
        ...(inst.kind === 'download' || inst.kind === 'update'
          ? [this.prisma.server.update({ where: { id: server.id }, data: { mcVersion: inst.mcVersion, buildId: inst.buildId, ...(inst.launchFile ? { jarFileName: inst.launchFile } : {}) } })]
          : []),
      ]);
      try {
        await this.servers.ensureContainer(server.id);
        await this.prisma.server.update({ where: { id: server.id }, data: { state: 'OFFLINE', lastError: null } });
        await this.audit.record({ action: 'server.install', targetType: 'server', targetId: server.id, metadata: { kind: inst.kind, version: inst.mcVersion, verified: job.verified } });
      } catch (e) {
        await this.prisma.server.update({ where: { id: server.id }, data: { state: 'ERROR', lastError: `Installed, but the container could not be created: ${(e as Error).message}` } });
      }
    }));
  }

  private async pollServers(only?: PowerState[]) {
    const rows = await this.prisma.server.findMany({
      where: { state: only ? { in: only } : { not: 'INSTALLING' }, container: { isNot: null } },
      include: { node: true },
    });
    const todo = rows.filter((s) => !this.servers.isBusy(s.id));
    const queue = [...todo];
    const worker = async () => {
      for (let s = queue.shift(); s; s = queue.shift()) {
        if (this.servers.isBusy(s.id)) continue;
        try {
          let lastLive: LiveStats | undefined;
          const wantStats = s.state === 'RUNNING' || s.state === 'STARTING';
          const d = await this.servers.daemonStatus(s, wantStats);
          if (this.servers.isBusy(s.id)) continue; // a power action started while we were asking
          if (d.stats && d.running) {
            const live = { cpuPercent: d.stats.cpuPercent, memoryBytes: d.stats.memoryBytes, memoryLimitBytes: d.stats.memoryLimitBytes, netRxBytes: d.stats.netRxBytes, netTxBytes: d.stats.netTxBytes, diskUsedBytes: d.diskUsedBytes };
            const peak = Math.max(this.servers.peaks.get(s.id) ?? 0, d.stats.memoryBytes, d.stats.peakBytes ?? 0);
            this.servers.peaks.set(s.id, peak);
            const { anonBytes, shmemBytes, fileBytes, kernelBytes } = d.stats;
            const now = Date.now();
            let throttle: number | null = null;
            if (typeof d.stats.cpuPeriods === 'number' && typeof d.stats.cpuThrottledPeriods === 'number') {
              const hist = [...(this.servers.throttle.get(s.id) ?? []), { at: now, periods: d.stats.cpuPeriods, throttled: d.stats.cpuThrottledPeriods }].filter((x) => now - x.at <= 120_000);
              this.servers.throttle.set(s.id, hist);
              throttle = throttlePercent(hist, now);
            }
            this.servers.live.set(s.id, { at: now, ...live, diskHard: d.diskHard === true, anonBytes, shmemBytes, fileBytes, kernelBytes, peakMemoryBytes: peak, throttlePercent: throttle });
            const pct = live.memoryLimitBytes > 0 ? (live.memoryBytes / live.memoryLimitBytes) * 100 : 0;
            const sh = sustainedHigh(this.servers.high.get(s.id), pct, now);
            this.servers.high.set(s.id, sh.state);
            if (sh.fire) this.alerts.emit('server.memory_high', { key: `mem:${s.id}`, serverId: s.id, nodeId: s.node.id, title: `Server "${s.name}" has used over 90% of its memory limit for 5 minutes`, text: `It is using ${Math.round(live.memoryBytes / 1048576)} MiB of ${Math.round(live.memoryLimitBytes / 1048576)} MiB. Raise the memory limit or reduce plugins before it is killed for running out of memory.` });
            await this.metrics.record(s.id, live).catch((e) => this.log.warn(`metric sample failed: ${(e as Error).message}`));
          } else if (!d.running) { lastLive = this.servers.live.get(s.id); this.servers.live.delete(s.id); this.servers.peaks.delete(s.id); this.servers.throttle.delete(s.id); this.servers.high.delete(s.id); } else this.servers.live.delete(s.id);
          // Minecraft prints a "Done" line when it is ready; another program has no such signal, so a running process counts as running.
          const r = reconcile(s.state, s.desiredRunning, s.software === 'APP' ? { ...d, ready: d.running } : d);
          if (r.state !== s.state || r.desiredRunning !== s.desiredRunning) {
            await this.prisma.server.update({ where: { id: s.id }, data: { state: r.state, desiredRunning: r.desiredRunning, ...(r.error ? { lastError: r.error } : r.state === 'RUNNING' ? { lastError: null } : {}) } });
            if (r.state === 'RUNNING' && s.state !== 'RUNNING') this.events.emit({ type: 'SERVER_STARTED', serverId: s.id });
            if (r.state === 'OFFLINE' && ['STARTING', 'RUNNING', 'STOPPING'].includes(s.state)) this.events.emit({ type: 'SERVER_STOPPED', serverId: s.id });
          }
          if (r.diskExceeded) this.alerts.emit('server.disk_exceeded', { key: `disk:${s.id}`, serverId: s.id, nodeId: s.node.id, title: `Server "${s.name}" was stopped: disk limit exceeded`, text: `Its files use ${Math.round(d.diskUsedBytes / 1048576)} MiB, more than its limit. Free up space or raise the limit, then start it again.` });
          if (d.diskDetached) this.alerts.emit('server.disk_detached', { key: `detached:${s.id}`, serverId: s.id, nodeId: s.node.id, cooldownMs: 6 * 3600_000, title: `Server "${s.name}": its disk is not mounted`, text: 'Its folder does not show its files, so the file manager, SFTP and backups are refused until the disk is mounted again. Start the server (that mounts its disk) or restart the daemon on its node. If that fails, the daemon log on that node says why.' });
          if (r.crashed) {
            await this.recordCrash(s, d.exitCode, d.oomKilled, r.error ?? '', lastLive);
            this.events.emit({ type: 'SERVER_CRASHED', serverId: s.id });
          }
        } catch (e) {
          // node unreachable / daemon error: leave the state alone; the node poller flags the node itself
          this.log.debug(`status poll failed for ${s.id}: ${(e as Error).message}`);
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(8, queue.length) }, worker));
  }

  private async recordCrash(s: { id: string; name: string; node: import('@prisma/client').Node }, exitCode: number, oomKilled: boolean, reason: string, last?: LiveStats) {
    let tail = '';
    try { tail = (await this.nodes.client(s.node).request<{ lines: string[] }>('GET', `/v1/servers/${s.id}/logs?tail=60`)).lines.join('\n'); } catch { /* log tail is best-effort */ }
    const srv = await this.prisma.server.findUnique({ where: { id: s.id } });
    const inWindow = (await this.prisma.crash.count({ where: { serverId: s.id, createdAt: { gt: new Date(Date.now() - CRASH_WINDOW_SEC * 1000) } } })) + 1;
    const d = srv ? decideRecovery({ policy: srv.crashPolicy, maxRetries: srv.crashMaxRetries, backoffBaseSec: srv.crashBackoffBaseSec, backoffMaxSec: srv.crashBackoffMaxSec, crashesInWindow: inWindow }) : null;
    const memory = srv ? this.memorySnapshot(srv, s.node.daemonProtocol, tail, oomKilled, last) : null;
    await this.prisma.crash.create({ data: { serverId: s.id, exitCode, oomKilled, logTail: tail.slice(-20_000), memory: memory ? (memory as unknown as Prisma.InputJsonValue) : Prisma.JsonNull, attempt: d?.attempt ?? 0, nextRetryAt: d?.restart ? new Date(Date.now() + d.delaySec * 1000) : null } });
    // each record carries a log tail: keep the newest 50 per server so a server that crashes for months does not fill the database
    const keep = await this.prisma.crash.findMany({ where: { serverId: s.id }, orderBy: { createdAt: 'desc' }, skip: 50, take: 1, select: { createdAt: true } });
    if (keep[0]) await this.prisma.crash.deleteMany({ where: { serverId: s.id, createdAt: { lte: keep[0].createdAt } } }).catch(() => undefined);
    await this.audit.record({ action: 'server.crash', targetType: 'server', targetId: s.id, success: false, metadata: { exitCode, oomKilled, reason } });
    if (d) await this.audit.record({ action: d.restart ? 'server.auto_restart_scheduled' : 'server.crash_giveup', targetType: 'server', targetId: s.id, success: d.restart, metadata: { attempt: d.attempt, delaySec: d.delaySec, reason: d.reason } });
    const plan = !d ? '' : d.restart ? ` It will be restarted automatically in ${d.delaySec} s (attempt ${d.attempt}).` : srv?.crashPolicy === 'NEVER' ? ' Automatic restart is turned off for this server.' : ' Automatic restarts gave up; the server stays down until you start it.';
    this.alerts.emit('server.crashed', { key: `crash:${s.id}`, serverId: s.id, nodeId: s.node.id, title: `Server "${s.name}" crashed`, text: `Exit code ${exitCode}${oomKilled ? ' (out of memory)' : ''} on node ${s.node.name}.${plan}` });
    if (d && !d.restart && srv?.crashPolicy !== 'NEVER') this.alerts.emit('server.crash_loop', { key: `loop:${s.id}`, serverId: s.id, nodeId: s.node.id, title: `Server "${s.name}" keeps crashing`, text: `${inWindow} crashes in a short time; automatic restarts have stopped. Check the console log and the crash report.` });
  }

  /** Memory facts at the time of a crash plus a diagnosis; built from the last sample taken before the container went away. */
  private memorySnapshot(srv: Server, daemonProtocol: number | null, tail: string, oomKilled: boolean, last?: LiveStats): CrashMemory {
    const plan = planFor(srv, daemonProtocol);
    const mb = (b?: number) => (b == null ? null : Math.round(b / 1048576));
    const base = { limitMb: srv.memoryMb, heapMb: plan.heapMb, reserveMb: plan.reserveMb, tmpMb: plan.tmpMb, lastMb: mb(last?.memoryBytes), peakMb: mb(last?.peakMemoryBytes), anonMb: mb(last?.anonBytes), shmemMb: mb(last?.shmemBytes), fileMb: mb(last?.fileBytes), kernelMb: mb(last?.kernelBytes) };
    return { ...base, diagnosis: diagnoseOom({ oomKilled, logTail: tail, memory: base }) };
  }

  /** Starts crashed servers whose back-off has elapsed, provided the administrator has not touched them meanwhile. */
  async processRecoveries() {
    const due = await this.prisma.crash.findMany({ where: { nextRetryAt: { lte: new Date() }, restarted: false }, include: { server: true } });
    for (const c of due) {
      const s = c.server;
      const eligible = s.state === 'CRASHED' && s.desiredRunning && !this.servers.isBusy(s.id);
      await this.prisma.crash.update({ where: { id: c.id }, data: { nextRetryAt: null, restarted: eligible } });
      if (!eligible) continue;
      try {
        await this.servers.power(s.id, 'start', null, null, { kind: 'recovery' });
        await this.audit.record({ action: 'server.auto_restart', targetType: 'server', targetId: s.id, metadata: { attempt: c.attempt } });
      } catch (e) {
        this.log.warn(`automatic restart of ${s.id} failed: ${(e as Error).message}`);
        await this.audit.record({ action: 'server.auto_restart', targetType: 'server', targetId: s.id, success: false, metadata: { error: (e as Error).message } });
      }
    }
  }
}
