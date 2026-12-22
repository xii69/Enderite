import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { CONSOLE_TRIGGERS } from '@enderite/shared';
import { createInterface } from 'node:readline';
import { PrismaService } from '../prisma/prisma.service';
import { NodesService } from '../nodes/nodes.service';
import { SOFTWARE_META } from '../software/software.service';
import { ServersService } from './servers.service';
import { FilesService } from './files.service';
import { ServerEventsService } from './server-events';
import { parsePlayerLine } from './player-lines';
import { parseProperties } from '../templates/templates.service';

const sleep = (ms: number, signal: AbortSignal) => new Promise<void>((r) => { if (signal.aborted) return r(); const t = setTimeout(done, ms); function done() { clearTimeout(t); signal.removeEventListener('abort', done); r(); } signal.addEventListener('abort', done, { once: true }); });

/** What is remembered while one run of a server is read. */
interface Seen { uuids: Map<string, string>; stopping: boolean }
const STOPPING = /\]: Stopping (?:the )?server\b/;

/**
 * Follows the console of the servers that have a schedule waiting for players, and reports joins, first joins, leaves and
 * "nobody is online any more". Servers without such a schedule are not followed at all.
 */
@Injectable()
export class PlayerWatchService implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger(PlayerWatchService.name);
  private readonly followers = new Map<string, AbortController>();
  private timer?: NodeJS.Timeout;

  constructor(private readonly prisma: PrismaService, private readonly nodes: NodesService, private readonly servers: ServersService, private readonly files: FilesService, private readonly events: ServerEventsService) {}

  onModuleInit() {
    if (process.env.ENDERITE_DISABLE_POLLER === 'true') return;
    this.timer = setInterval(() => void this.refresh().catch((e) => this.log.error(`could not see which servers to follow: ${(e as Error).message}`)), 10_000);
    this.timer.unref();
  }
  onModuleDestroy() { if (this.timer) clearInterval(this.timer); for (const f of this.followers.values()) f.abort(); this.followers.clear(); }

  /** Starts and stops following so that it fits the schedules there are. Called by the timer and when a schedule changes. */
  async refresh() {
    const rows = await this.prisma.scheduledTask.findMany({ where: { enabled: true, trigger: { in: [...CONSOLE_TRIGGERS] } }, select: { serverId: true }, distinct: ['serverId'] });
    const want = new Set(rows.map((r) => r.serverId));
    for (const [id, f] of this.followers) if (!want.has(id)) { f.abort(); this.followers.delete(id); }
    for (const id of want) {
      if (this.followers.has(id)) continue;
      const ac = new AbortController();
      this.followers.set(id, ac);
      void this.follow(id, ac.signal).catch((e) => this.log.warn(`stopped following ${id}: ${(e as Error).message}`)).finally(() => { if (this.followers.get(id) === ac) this.followers.delete(id); });
    }
  }

  private async follow(id: string, signal: AbortSignal) {
    let lastRun: string | null | undefined; // undefined: not looked yet; null: looked, and it was not running
    while (!signal.aborted) {
      const s = await this.prisma.server.findUnique({ where: { id }, include: { node: true } }).catch(() => undefined);
      if (s === null) return; // deleted
      try {
        const st = s && await this.servers.daemonStatus(s);
        if (!s || !st?.exists || !st.running) { if (st) lastRun = null; await sleep(3000, signal); continue; }
        const run = st.startedAt ?? '';
        // A run that began while we were watching is read from its first line; one that was going on already only from now on.
        const fromStart = lastRun !== undefined && lastRun !== run;
        lastRun = run;
        const seen: Seen = { uuids: new Map(), stopping: false };
        await this.nodes.client(s.node).stream('GET', `/v1/servers/${id}/console?${fromStart ? 'tail=-1&fromStart=1' : 'tail=0'}`, async (res) => {
          for await (const raw of createInterface({ input: res, crlfDelay: Infinity })) {
            if (signal.aborted) break;
            let o: { line?: string; end?: boolean };
            try { o = JSON.parse(raw) as typeof o; } catch { continue; }
            if (typeof o.line === 'string') this.handle(id, o.line, seen, SOFTWARE_META[s.software].isProxy, signal);
            if (o.end) break;
          }
        }, { signal });
        await sleep(300, signal);
      } catch (e) {
        if (!signal.aborted) this.log.debug(`console of ${id}: ${(e as Error).message}`);
        await sleep(5000, signal);
      }
    }
  }

  private handle(serverId: string, line: string, seen: Seen, proxy: boolean, signal: AbortSignal) {
    const p = parsePlayerLine(line);
    if (!p) { if (STOPPING.test(line)) seen.stopping = true; return; }
    const { uuids } = seen;
    if (p.kind === 'uuid') { if (uuids.size > 500) uuids.clear(); uuids.set(p.name, p.uuid); return; }
    if (p.kind === 'join') {
      this.events.emit({ type: 'PLAYER_JOIN', serverId, player: p.name });
      const uuid = uuids.get(p.name);
      uuids.delete(p.name);
      if (uuid && !proxy) void this.isNew(serverId, uuid).then((n) => { if (n && !signal.aborted) this.events.emit({ type: 'PLAYER_FIRST_JOIN', serverId, player: p.name }); }).catch((e) => this.log.warn(`could not tell whether ${p.name} is new on ${serverId}: ${(e as Error).message}`));
      return;
    }
    if (seen.stopping) return;
    void this.left(serverId, p.name, signal).catch((e) => this.log.warn(`handling a leave on ${serverId} failed: ${(e as Error).message}`));
  }

  /** When a server stops, everyone "leaves": that is not reported, only leaves while it keeps running are. */
  private async left(serverId: string, player: string, signal: AbortSignal) {
    const running = async () => !this.servers.isBusy(serverId) && (await this.prisma.server.findUnique({ where: { id: serverId }, select: { state: true } }))?.state === 'RUNNING';
    if (!(await running())) return;
    this.events.emit({ type: 'PLAYER_LEAVE', serverId, player });
    await sleep(3000, signal); // the player is still counted for a moment, and a reconnect is not an empty server
    if (signal.aborted || !(await running())) return;
    if ((await this.servers.onlineNow(serverId)) === 0) this.events.emit({ type: 'SERVER_EMPTY', serverId });
  }

  /** A player is new when the world has no file for them yet; the server writes it when they leave or at the next save. */
  private async isNew(serverId: string, uuid: string): Promise<boolean> {
    let world = 'world';
    const props = await this.files.read(serverId, 'server.properties').catch(() => null);
    const name = props && !props.binary ? parseProperties(props.content)['level-name']?.trim() : '';
    if (name) world = name;
    for (const dir of ['playerdata', 'players/data']) { // the second one since Minecraft 26.1
      try { await this.files.read(serverId, `${world}/${dir}/${uuid}.dat`); return false; }
      catch (e) { if ((e as { getStatus?: () => number }).getStatus?.() !== 404) throw e; }
    }
    return true;
  }
}
