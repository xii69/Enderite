import { BadRequestException, BadGatewayException, Inject, Injectable, Logger } from '@nestjs/common';
import type { NextFunction, Request, Response } from 'express';
import { PrismaService } from '../prisma/prisma.service';
import { AuditService } from '../audit/audit.service';
import { Env, ENV } from '../config/env';
import { getText } from '../software/http';
import { CountryRanges, Compiled, cleanEntries, compilePolicy, decide, Decision, IpPolicy, OPEN_POLICY, parseIp, parseRange } from './ip-policy';

const KEY = 'access.ipPolicy';
const CACHE_MS = 5_000;
const MAX_ENTRIES = 200;
const MAX_COUNTRIES = 30;
const MAX_ZONE_LINES = 200_000;

export interface IpPolicyView {
  mode: IpPolicy['mode']; allow: string[];
  countries: Array<{ code: string; v4Count: number; v6Count: number; fetchedAt: string; v6Missing: boolean }>;
  /** The address Enderite sees for this request, and what the policy says about it */
  yourIp: string | null; yourAccess: Decision['why'] | 'denied';
  /** Your address is private or loopback: either you are on the same network/machine, or the reverse proxy does not pass the visitor's address on */
  yourIpIsLocal: boolean;
}

function isLocal(ip: string | null): boolean {
  const a = ip ? parseIp(ip) : null;
  if (!a) return false;
  const inAny = (...cidr: string[]) => cidr.some((c) => { const r = parseRange(c)!; return r.family === a.family && a.value >= r.start && a.value <= r.end; });
  return a.family === 4 ? inAny('127.0.0.0/8', '10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', '169.254.0.0/16', '100.64.0.0/10') : inAny('::1/128', 'fc00::/7', 'fe80::/10');
}

/** Who may reach the panel's API at all: everyone, or only listed addresses and chosen countries (plus the machine itself). */
@Injectable()
export class IpPolicyService {
  private readonly log = new Logger('IpPolicy');
  private policy: IpPolicy = OPEN_POLICY;
  private compiled: Compiled = compilePolicy(OPEN_POLICY);
  private loadedAt = 0;
  private readonly denied = new Map<string, number>();

  constructor(private readonly prisma: PrismaService, private readonly audit: AuditService, @Inject(ENV) private readonly env: Env) {}

  private apply(p: IpPolicy) { this.policy = p; this.compiled = compilePolicy(p); this.loadedAt = Date.now(); }

  /** Reads the stored policy. A row that cannot be read is logged and treated as "open": the alternative locks everyone out of a panel they cannot repair from the browser. */
  private async read(): Promise<IpPolicy> {
    const row = await this.prisma.setting.findUnique({ where: { key: KEY } });
    const v = row?.value as Partial<IpPolicy> | undefined;
    if (!v) return OPEN_POLICY;
    if ((v.mode !== 'all' && v.mode !== 'restricted') || !Array.isArray(v.allow) || !Array.isArray(v.countries)) { this.log.error('The stored IP policy is unreadable; treating access as open. Save a new one in Settings.'); return OPEN_POLICY; }
    return v as IpPolicy;
  }
  private async fresh() {
    if (Date.now() - this.loadedAt < CACHE_MS) return;
    try { this.apply(await this.read()); } catch (e) { this.log.warn(`Could not refresh the IP policy (keeping the last one): ${(e as Error).message}`); this.loadedAt = Date.now(); }
  }

  /** Express middleware, registered before everything else. */
  middleware() {
    return (req: Request, res: Response, next: NextFunction) => {
      void this.fresh().then(() => {
        if (decide(this.compiled, req.ip).allowed) return next();
        this.noteDenied(req.ip ?? null, req.path, req.get('user-agent') ?? null);
        res.status(403).json({ statusCode: 403, message: 'Access from this address is not allowed' });
      }).catch(next);
    };
  }

  /** The same check for the live console, whose connections do not pass through the middleware. */
  async allows(ip: string | null, path: string, userAgent: string | null): Promise<boolean> {
    await this.fresh();
    if (decide(this.compiled, ip).allowed) return true;
    this.noteDenied(ip, path, userAgent);
    return false;
  }

  /** One audit row per address per 10 minutes: enough to see it happened, not enough to fill the log under a flood. */
  private noteDenied(address: string | null, path: string, userAgent: string | null) {
    const ip = address ?? 'unknown';
    const now = Date.now();
    if ((this.denied.get(ip) ?? 0) > now - 600_000) return;
    if (this.denied.size > 5000) this.denied.clear();
    this.denied.set(ip, now);
    void this.audit.record({ action: 'access.ip_denied', ip: address, userAgent, success: false, metadata: { path: path.slice(0, 200) } });
  }

  private view(p: IpPolicy, yourIp: string | null): IpPolicyView {
    const d = decide(compilePolicy(p), yourIp);
    return {
      mode: p.mode, allow: p.allow,
      countries: p.countries.map((c) => ({ code: c.code, v4Count: c.v4.length, v6Count: c.v6.length, fetchedAt: c.fetchedAt, v6Missing: !!c.v6Missing })),
      yourIp, yourAccess: d.allowed ? d.why : d.why, yourIpIsLocal: isLocal(yourIp),
    };
  }

  async get(yourIp: string | null): Promise<IpPolicyView> { return this.view(await this.read(), yourIp); }

  /** What the saved policy says about an address (for testing before relying on it). */
  async check(ip: string): Promise<{ ip: string; allowed: boolean; why: Decision['why'] }> {
    if (!parseIp(ip)) throw new BadRequestException('That is not an IPv4 or IPv6 address');
    const d = decide(compilePolicy(await this.read()), ip);
    return { ip, allowed: d.allowed, why: d.why };
  }

  private async zone(code: string, family: 4 | 6): Promise<string[]> {
    const lc = code.toLowerCase();
    const url = family === 4 ? `${this.env.upstream.ipdeny}/ipblocks/data/aggregated/${lc}-aggregated.zone` : `${this.env.upstream.ipdeny}/ipv6/ipaddresses/aggregated/${lc}-aggregated.zone`;
    const text = await getText(url, 30_000);
    const lines = text.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
    if (lines.length > MAX_ZONE_LINES) throw new BadGatewayException(`The range list for ${code} is unexpectedly large (${lines.length} lines); refusing it`);
    const good = lines.filter((l) => { const r = parseRange(l); return r && r.family === family; });
    if (!good.length) throw new BadGatewayException(`The range list for ${code} contained no usable IPv${family} ranges`);
    return good;
  }

  private async ranges(code: string): Promise<CountryRanges> {
    let v4: string[];
    try { v4 = await this.zone(code, 4); }
    catch (e) { throw new BadGatewayException(`No IP ranges could be fetched for country ${code}: ${(e as Error).message}. Check the two-letter code, or try again later.`); }
    let v6: string[] = []; let v6Missing = false;
    try { v6 = await this.zone(code, 6); } catch { v6Missing = true; }
    return { code, v4, v6, fetchedAt: new Date().toISOString(), ...(v6Missing ? { v6Missing } : {}) };
  }

  async set(dto: { mode: 'all' | 'restricted'; allow: string[]; countries: string[]; refreshCountries?: boolean }, yourIp: string | null, adminId: string, ip: string | null): Promise<IpPolicyView> {
    const { entries, bad } = cleanEntries(dto.allow);
    if (bad) throw new BadRequestException(`"${bad}" is not an IP address or range (use for example 203.0.113.7, 203.0.113.0/24 or 2001:db8::/32)`);
    if (entries.length > MAX_ENTRIES) throw new BadRequestException(`At most ${MAX_ENTRIES} addresses or ranges`);
    const codes = [...new Set(dto.countries.map((c) => c.trim().toUpperCase()).filter(Boolean))];
    if (codes.length > MAX_COUNTRIES) throw new BadRequestException(`At most ${MAX_COUNTRIES} countries`);
    if (codes.some((c) => !/^[A-Z]{2}$/.test(c))) throw new BadRequestException('Countries are two-letter codes such as NL or US');

    const current = await this.read();
    const countries: CountryRanges[] = [];
    for (const code of codes) {
      const have = current.countries.find((c) => c.code === code);
      countries.push(have && !dto.refreshCountries ? have : await this.ranges(code));
    }
    const next: IpPolicy = { mode: dto.mode, allow: entries, countries };
    const d = decide(compilePolicy(next), yourIp);
    if (!d.allowed) {
      throw new BadRequestException(`This would lock you out: your address ${yourIp ?? '(unknown)'} is not in the list or in a chosen country. Add it (or the network it belongs to) first. Saving was refused and nothing changed.`);
    }
    await this.prisma.setting.upsert({ where: { key: KEY }, create: { key: KEY, value: next as never }, update: { value: next as never } });
    this.apply(next);
    await this.audit.record({
      adminId, action: 'access.ip_policy.update', targetType: 'setting', targetId: KEY, ip,
      metadata: { mode: next.mode, allow: entries, countries: countries.map((c) => ({ code: c.code, v4: c.v4.length, v6: c.v6.length, v6Missing: !!c.v6Missing })) },
    });
    return this.view(next, yourIp);
  }

  /** For the command line: back to "everyone". */
  async reset(): Promise<boolean> {
    const was = await this.read();
    await this.prisma.setting.upsert({ where: { key: KEY }, create: { key: KEY, value: { ...was, mode: 'all' } as never }, update: { value: { ...was, mode: 'all' } as never } });
    this.apply({ ...was, mode: 'all' });
    await this.audit.record({ action: 'access.ip_policy.reset', targetType: 'setting', targetId: KEY, metadata: { by: 'command line' } });
    return was.mode === 'restricted';
  }
}
