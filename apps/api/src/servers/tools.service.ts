import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { NodesService } from '../nodes/nodes.service';
import { ServersService } from './servers.service';
import { planFor } from './memory-plan';
import { PROTOCOL_DISK } from '../nodes/daemon.client';
import { FilesService, mapDaemonError } from './files.service';
import { LIST_COMMANDS, LIST_FILE, PLAYER_LISTS, PlayerEntry, PlayerList, checkValue, parseList, removeFromFile } from './players';
import { tcpProbe } from './probe';
import { adviseMemory, parsePerformance, parseSparkUrl, PerfReading } from './performance';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Reads from and talks to a running server: performance numbers, spark profiling, memory advice. Everything shown comes from the server's own output. */
@Injectable()
export class ServerToolsService {
  constructor(private readonly prisma: PrismaService, private readonly nodes: NodesService, private readonly servers: ServersService, private readonly files: FilesService) {}

  private async tail(id: string, n: number): Promise<string[]> {
    const s = await this.servers.getFull(id);
    const r = await this.nodes.client(s.node).request<{ lines: string[] | null }>('GET', `/v1/servers/${id}/logs?tail=${n}`, undefined, { timeoutMs: 15_000 }).catch(() => ({ lines: null }));
    return r.lines ?? [];
  }

  /** Asks the server for its tick rate and reads the answer from the console. Paper-family: /tps and /mspt; vanilla: /tick query. */
  async measure(id: string, adminId: string | null, ip: string | null): Promise<PerfReading & { commands: string[]; note: string | null }> {
    const s = await this.servers.getFull(id);
    const commands = s.software === 'VANILLA' ? ['tick query'] : s.software === 'PAPER' || s.software === 'PURPUR' || s.software === 'LEAF' || s.software === 'FOLIA' || s.software === 'SPIGOT' ? ['tps', 'mspt'] : ['tps'];
    for (const c of commands) await this.servers.sendCommand(id, c, adminId, ip);
    let reading: PerfReading = parsePerformance([]);
    for (let i = 0; i < 6; i++) {
      await sleep(500);
      reading = parsePerformance(await this.tail(id, 60));
      if (reading.source) break;
    }
    return { ...reading, commands, note: reading.source ? null : `The server did not answer ${commands.map((c) => `/${c}`).join(' or ')} in a form Enderite understands. This software may not have that command; its output is in the console.` };
  }

  async startProfiler(id: string, seconds: number, adminId: string | null, ip: string | null) {
    await this.servers.sendCommand(id, `spark profiler start --timeout ${seconds}`, adminId, ip);
    return { ok: true, seconds };
  }
  async stopProfiler(id: string, adminId: string | null, ip: string | null) {
    await this.servers.sendCommand(id, 'spark profiler stop', adminId, ip);
    return { ok: true };
  }
  /** The newest spark report link in the console, and whether spark answered at all. */
  async profiler(id: string) {
    const lines = await this.tail(id, 400);
    const text = lines.join('\n');
    return { url: parseSparkUrl(lines), running: /Profiler is now running/.test(text) && !/Profiler stopped|stopped & upload complete|profiler has been stopped/i.test(text.slice(text.lastIndexOf('Profiler is now running'))), sparkMissing: /Unknown (or incomplete )?command/i.test(text) && /spark/i.test(text) };
  }

  /** Limit advice from the stored samples of the last 24 h. */
  async memoryAdvice(id: string) {
    const s = await this.servers.getFull(id);
    const since = new Date(Date.now() - 86_400_000);
    const rows = await this.prisma.serverMetricSample.findMany({ where: { serverId: id, at: { gte: since } }, orderBy: { at: 'asc' }, select: { at: true, memoryBytes: true }, take: 5000 });
    const plan = planFor(s, s.node.daemonProtocol);
    const span = rows.length > 1 ? rows[rows.length - 1]!.at.getTime() - rows[0]!.at.getTime() : 0;
    return adviseMemory(rows.map((r) => Number(r.memoryBytes)), span, s.memoryMb, plan.heapMb, plan.reserveMb);
  }

  // ───────────── whitelist, operators, bans ─────────────
  private async readList(id: string, list: PlayerList): Promise<{ entries: PlayerEntry[]; error: string | null }> {
    const f = await this.files.read(id, LIST_FILE[list]).catch((e) => { if (e instanceof NotFoundException) return null; throw e; });
    if (!f) return { entries: [], error: null };
    const r = parseList(list, f.content);
    return 'error' in r ? { entries: [], error: r.error } : { entries: r.entries, error: null };
  }

  /** The four lists as stored in the server folder. While the server runs, Minecraft keeps them current on every change. */
  async players(id: string) {
    const s = await this.servers.getFull(id);
    const lists: Record<string, { entries: PlayerEntry[]; error: string | null }> = {};
    for (const l of PLAYER_LISTS) lists[l] = await this.readList(id, l);
    return { running: s.state === 'RUNNING', lists };
  }

  private cleanList(list: string): PlayerList {
    if (!(PLAYER_LISTS as readonly string[]).includes(list)) throw new NotFoundException(`Unknown list "${list}"`);
    return list as PlayerList;
  }

  /** Adding needs the running server: it looks the name up (and learns the UUID) itself, so Enderite never invents one. */
  async addPlayer(id: string, listName: string, raw: string, adminId: string, ip: string | null) {
    const list = this.cleanList(listName);
    const v = checkValue(list, raw);
    if ('error' in v) throw new BadRequestException(v.error);
    const s = await this.servers.getFull(id);
    if (s.state !== 'RUNNING') throw new ConflictException('Start the server to add entries: it looks the player up and records the identifier itself. Entries can be removed while it is stopped.');
    await this.servers.sendCommand(id, `${LIST_COMMANDS[list].add} ${v.value}`, adminId, ip);
    return { ok: true, via: 'command' as const };
  }

  async removePlayer(id: string, listName: string, raw: string, adminId: string, ip: string | null) {
    const list = this.cleanList(listName);
    const v = checkValue(list, raw);
    if ('error' in v) throw new BadRequestException(v.error);
    const s = await this.servers.getFull(id);
    if (s.state === 'RUNNING') {
      await this.servers.sendCommand(id, `${LIST_COMMANDS[list].remove} ${v.value}`, adminId, ip);
      return { ok: true, via: 'command' as const };
    }
    if (!['OFFLINE', 'CRASHED', 'ERROR'].includes(s.state)) throw new ConflictException(`The server is ${s.state.toLowerCase()}; wait until it is running or stopped`);
    const f = await this.files.read(id, LIST_FILE[list]).catch((e) => { if (e instanceof NotFoundException) return null; throw e; });
    if (!f) throw new NotFoundException(`${LIST_FILE[list]} does not exist`);
    let out: { content: string; removed: boolean };
    try { out = removeFromFile(list, f.content, v.value); } catch { throw new ConflictException(`${LIST_FILE[list]} is not valid; fix it in the Files tab`); }
    if (!out.removed) throw new NotFoundException(`"${v.value}" is not in ${LIST_FILE[list]}`);
    await this.files.write(id, LIST_FILE[list], out.content, adminId, ip);
    return { ok: true, via: 'file' as const };
  }

  // ───────────── reachability ─────────────
  /** Connects to the server's published address from the panel's machine. This does not prove players on the internet can join. */
  async reachability(id: string) {
    const s = await this.servers.get(id);
    const p = s.primaryPort;
    if (!s.address || !p?.hostPort) throw new ConflictException('This server has no port published on the host');
    if (p.scope === 'HOST_LOCAL') throw new ConflictException('This port is bound to the node itself (localhost) and cannot be tested from here');
    const [host] = s.address.split(':');
    const r = await tcpProbe(host!, p.hostPort);
    return { address: s.address, from: 'the machine running the panel' as const, ...r, serverState: s.state, note: r.open ? 'The port accepts connections from the panel machine. Whether players on the internet can reach it also depends on your router and firewall.' : s.state === 'RUNNING' ? 'The server is running but this address does not answer from the panel machine.' : 'The server is not running, so nothing is expected to answer.' };
  }

  // ───────────── disk use ─────────────
  /** Disk use of a folder (the whole server by default) split by its direct children, measured by the daemon. */
  async disk(id: string, path: string | undefined) {
    const s = await this.servers.getFull(id);
    await this.nodes.assertProtocol(s.node, PROTOCOL_DISK, 'the disk breakdown');
    return this.nodes.client(s.node).request<{ path: string; bytes: number; files: number; truncated: boolean; entries: Array<{ name: string; type: 'file' | 'dir'; bytes: number; files: number }> }>('GET', `/v1/servers/${id}/disk?path=${encodeURIComponent(path ?? '')}`, undefined, { timeoutMs: 40_000 }).catch((e) => { throw mapDaemonError(e); });
  }
}
