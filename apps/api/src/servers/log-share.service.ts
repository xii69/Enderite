import { BadGatewayException, BadRequestException, HttpException, HttpStatus, Inject, Injectable } from '@nestjs/common';
import { AuditService } from '../audit/audit.service';
import { ENV, Env } from '../config/env';
import { postJson } from '../software/http';
import { UpstreamError } from '../software/types';
import { FilesService } from './files.service';
import { SHARE_MAX_LINES, shareText } from './log-share';
import { ServersService } from './servers.service';

const CONSOLE_LINES = 5000;
const PAGE = 5000;
/** A log file is read from its start to find its end; past this it is not worth the wait. */
const MAX_PAGES = 60;
const PER_MINUTE = 6;

/** Puts a log on mclo.gs, the site Minecraft support usually asks for, and answers with its link. */
@Injectable()
export class LogShareService {
  private readonly recent = new Map<string, number[]>();
  constructor(private readonly servers: ServersService, private readonly files: FilesService, private readonly audit: AuditService, @Inject(ENV) private readonly env: Env) {}

  async share(serverId: string, file: string | undefined, adminId: string, ip: string | null) {
    this.limit(adminId);
    const raw = file ? await this.fileLines(serverId, file) : (await this.servers.logTail(serverId, CONSOLE_LINES)).lines;
    const t = shareText(raw);
    if (!t.text.trim()) throw new BadRequestException('There is nothing in this log to share');
    let r: { success?: boolean; id?: unknown; url?: unknown; error?: unknown };
    try { r = await postJson(`${this.env.upstream.mclogsApi}/1/log`, { content: t.text, source: 'Enderite' }, 30_000); }
    catch (e) { throw e instanceof UpstreamError ? new BadGatewayException(`The log could not be shared: ${e.message}`) : e; }
    let url: URL | null = null;
    try { url = new URL(String(r.url)); } catch { /* checked below */ }
    if (!r.success || typeof r.id !== 'string' || !url || !/^https?:$/.test(url.protocol)) throw new BadGatewayException(`mclo.gs did not take the log${typeof r.error === 'string' ? `: ${r.error.slice(0, 200)}` : ''}`);
    await this.audit.record({ adminId, action: 'server.log_share', targetType: 'server', targetId: serverId, ip, metadata: { url: url.href, source: file ?? 'console', lines: t.lines } });
    return { url: url.href, lines: t.lines, leftOut: t.leftOut };
  }

  /** The newest lines of a log file. */
  private async fileLines(serverId: string, name: string): Promise<string[]> {
    let lines: string[] = [], from: number | null = 1;
    for (let i = 0; from !== null; i++) {
      if (i >= MAX_PAGES) throw new BadRequestException('This log file is too long to share. Download it from the Files tab instead.');
      const p: Awaited<ReturnType<FilesService['logFile']>> = await this.files.logFile(serverId, name, { fromLine: from, lines: PAGE });
      if (p.incomplete) throw new BadRequestException(`This log file cannot be read to its end: ${p.incomplete}`);
      lines = lines.concat(p.lines);
      if (lines.length > SHARE_MAX_LINES) lines = lines.slice(-SHARE_MAX_LINES);
      from = p.nextLine;
    }
    return lines;
  }

  /** mclo.gs counts requests per address, and that is the whole panel's. */
  private limit(adminId: string) {
    const now = Date.now(), mine = (this.recent.get(adminId) ?? []).filter((at) => now - at < 60_000);
    if (mine.length >= PER_MINUTE) throw new HttpException('Too many logs shared in a minute; wait a moment', HttpStatus.TOO_MANY_REQUESTS);
    this.recent.set(adminId, [...mine, now]);
  }
}
