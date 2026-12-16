import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { PROTOCOL_SHELL } from '../nodes/daemon.client';
import { NodesService } from '../nodes/nodes.service';
import { AuditService } from '../audit/audit.service';
import { mapDaemonError } from './files.service';
import { ServersService } from './servers.service';

/** The states in which a command may run in the folder: nothing is replacing or installing the files. */
export const SHELL_STATES = ['OFFLINE', 'CRASHED', 'ERROR', 'RUNNING'];

export interface ShellJobDto {
  status: 'running' | 'succeeded' | 'failed';
  /** Output so far (stdout and stderr, in order; at most the last 500 lines). */
  output: string[];
  exitCode: number | null;
  timedOut: boolean;
  /** Output beyond what is kept was dropped. */
  truncated: boolean;
  /** Why the command could not be run at all (not the same as a non-zero exit code). */
  error: string | null;
}

/**
 * One command at a time in the folder of a Java app, run by the node's daemon in a throw-away container made from the server's
 * own image and limits. It works while the server is stopped. The daemon does the sandboxing; this layer decides who may
 * use it (permission servers.shell), keeps it to Java apps and writes the audit record.
 */
@Injectable()
export class ShellService {
  constructor(private readonly servers: ServersService, private readonly nodes: NodesService, private readonly audit: AuditService) {}

  async start(id: string, dto: { command: string; workdir?: string; timeoutSec?: number }, adminId: string, ip: string | null) {
    const full = await this.servers.getFull(id);
    if (full.software !== 'APP') throw new BadRequestException('The shell is only available for Java apps');
    if (!SHELL_STATES.includes(full.state)) throw new ConflictException(`A command cannot run while the server is ${full.state.toLowerCase()}`);
    await this.nodes.assertProtocol(full.node, PROTOCOL_SHELL, 'running commands in the server folder');
    const node = await this.nodes.withProtocol(full.node);
    const spec = this.servers.buildSpec({ ...full, node } as typeof full, node, [], []);
    const body = {
      image: spec.image, ...(spec.javaRuntime ? { javaRuntime: spec.javaRuntime } : {}), env: spec.env,
      memoryMb: spec.memoryMb, cpuPercent: spec.cpuPercent, diskMb: spec.diskMb, ...(spec.tmpMb ? { tmpMb: spec.tmpMb } : {}),
      command: dto.command, ...(dto.workdir ? { workdir: dto.workdir } : {}), ...(dto.timeoutSec ? { timeoutSec: dto.timeoutSec } : {}),
    };
    const r = await this.nodes.client(full.node).request<{ jobId: string }>('POST', `/v1/servers/${id}/shell`, body).catch((e) => { throw mapDaemonError(e); });
    await this.audit.record({ adminId, action: 'server.shell', targetType: 'server', targetId: id, ip, metadata: { command: dto.command.slice(0, 500), workdir: dto.workdir ?? '', timeoutSec: dto.timeoutSec ?? 60, running: full.state === 'RUNNING' } });
    return { jobId: r.jobId };
  }

  async job(id: string, jobId: string): Promise<ShellJobDto> {
    const full = await this.servers.getFull(id);
    const j = await this.nodes.client(full.node).request<{ serverId: string; kind: string; status: ShellJobDto['status']; log: string[]; error?: string; detail?: string }>('GET', `/v1/jobs/${encodeURIComponent(jobId)}`).catch((e) => { throw mapDaemonError(e); });
    if (j.serverId !== id || j.kind !== 'shell') throw new NotFoundException('Job not found');
    let res: { exitCode?: number; timedOut?: boolean; truncated?: boolean } = {};
    try { res = j.detail ? JSON.parse(j.detail) : {}; } catch { /* no result yet */ }
    return { status: j.status, output: j.log ?? [], exitCode: typeof res.exitCode === 'number' ? res.exitCode : null, timedOut: res.timedOut === true, truncated: res.truncated === true, error: j.error ?? null };
  }
}
