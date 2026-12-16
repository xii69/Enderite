import { BadRequestException, ConflictException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import type { AlertChannel } from '@prisma/client';
import { ALERT_EVENTS, type AlertChannelDto, type AlertEventType } from '@enderite/shared';
import { PrismaService } from '../prisma/prisma.service';
import { CryptoService } from '../common/crypto.service';
import { AuditService } from '../audit/audit.service';
import { BlockedAddressError, parseAllowList, resolveSafe, systemResolver, type AllowEntry, type Resolver } from './ssrf';
import { AlertMessage, AlertSendError, Config, parseConfig, send, summarize } from './senders';
import { CreateChannelDto, UpdateChannelDto } from './alerts.dto';

const COOLDOWN_MS = 10 * 60_000;
import { PushService } from './push.service';
import { NOTE_MIN_REPEAT_MS, NOTE_RETENTION_DAYS, noteKey } from './notifications';

@Injectable()
export class AlertsService {
  private readonly log = new Logger(AlertsService.name);
  private readonly lastSent = new Map<string, number>();
  /** Overridable in tests so Telegram calls do not leave the machine. */
  telegramBase?: string;
  /** Overridable in tests (DNS). */
  resolver: Resolver = systemResolver;

  constructor(private readonly prisma: PrismaService, private readonly crypto: CryptoService, private readonly audit: AuditService, private readonly push: PushService) {}

  private config(c: AlertChannel): Config { return { kind: c.kind, ...(JSON.parse(this.crypto.decrypt(c.configEnc)) as object) } as Config; }
  private toDto(c: AlertChannel): AlertChannelDto {
    let summary = '';
    try { summary = summarize(this.config(c)); } catch { summary = 'unreadable configuration'; }
    return { id: c.id, name: c.name, kind: c.kind, enabled: c.enabled, events: c.events as AlertEventType[], summary, lastSentAt: c.lastSentAt?.toISOString() ?? null, lastError: c.lastError };
  }
  private seal(cfg: Config): string { const { kind: _k, ...rest } = cfg; return this.crypto.encrypt(JSON.stringify(rest)); }

  private static readonly ALLOW_KEY = 'alerts.allowPrivateHosts';
  async allowList(): Promise<string[]> {
    const row = await this.prisma.setting.findUnique({ where: { key: AlertsService.ALLOW_KEY } });
    return Array.isArray(row?.value) ? (row!.value as unknown[]).filter((x): x is string => typeof x === 'string') : [];
  }
  private async allowEntries(): Promise<AllowEntry[]> { return parseAllowList(await this.allowList()).ok; }
  async setAllowList(entries: string[], adminId: string, ip: string | null) {
    const clean = [...new Set(entries.map((e) => e.trim().toLowerCase()).filter(Boolean))];
    const parsed = parseAllowList(clean);
    if (parsed.error) throw new BadRequestException(parsed.error);
    await this.prisma.setting.upsert({ where: { key: AlertsService.ALLOW_KEY }, update: { value: clean }, create: { key: AlertsService.ALLOW_KEY, value: clean } });
    await this.audit.record({ adminId, action: 'alert.network_policy.update', targetType: 'setting', targetId: AlertsService.ALLOW_KEY, ip, metadata: { entries: clean } });
    return { allowPrivateHosts: clean };
  }
  /** Rejects a channel whose destination is internal and not allow-listed; an unresolvable name is allowed (it simply fails when sent). */
  private async assertDestination(cfg: Config) {
    const host = cfg.kind === 'WEBHOOK' || cfg.kind === 'DISCORD' ? new URL(cfg.url).hostname : cfg.kind === 'EMAIL' ? cfg.host : null;
    if (!host) return;
    try { await resolveSafe(host, await this.allowEntries(), this.resolver); }
    catch (e) { if (e instanceof BlockedAddressError && e.internal) throw new BadRequestException(e.message); }
  }
  private async sendOpts() { return { telegramBase: this.telegramBase, allow: await this.allowEntries(), resolver: this.resolver }; }

  events() { return ALERT_EVENTS.map(([id, label]) => ({ id, label })); }
  async list() { return (await this.prisma.alertChannel.findMany({ orderBy: { createdAt: 'asc' } })).map((c) => this.toDto(c)); }

  private parse(kind: string, raw: Record<string, unknown>): Config {
    try { return parseConfig(kind, raw); } catch (e) { if (e instanceof AlertSendError) throw new BadRequestException(e.message); throw e; }
  }

  async create(d: CreateChannelDto, adminId: string, ip: string | null) {
    const cfg = this.parse(d.kind, d.config);
    await this.assertDestination(cfg);
    if (await this.prisma.alertChannel.findUnique({ where: { name: d.name } })) throw new ConflictException('A channel with that name already exists');
    const c = await this.prisma.alertChannel.create({ data: { name: d.name, kind: d.kind, configEnc: this.seal(cfg), events: [...new Set(d.events)], enabled: d.enabled ?? true } });
    await this.audit.record({ adminId, action: 'alert.channel.create', targetType: 'alert_channel', targetId: c.id, ip, metadata: { name: c.name, kind: c.kind } });
    return this.toDto(c);
  }

  async update(id: string, d: UpdateChannelDto, adminId: string, ip: string | null) {
    const c = await this.prisma.alertChannel.findUnique({ where: { id } });
    if (!c) throw new NotFoundException('Channel not found');
    let configEnc: string | undefined;
    if (d.config) {
      // secrets the form left blank keep their stored value
      const old = this.config(c) as unknown as Record<string, unknown>;
      const merged = { ...d.config };
      for (const k of ['secret', 'pass', 'botToken']) if (merged[k] === undefined || merged[k] === '') { if (old[k] !== undefined) merged[k] = old[k]; }
      if (c.kind === 'DISCORD' && !merged.url) merged.url = old.url;
      if (c.kind === 'WEBHOOK' && !merged.url) merged.url = old.url;
      const next = this.parse(c.kind, merged);
      await this.assertDestination(next);
      configEnc = this.seal(next);
    }
    if (d.name && d.name !== c.name && (await this.prisma.alertChannel.findUnique({ where: { name: d.name } }))) throw new ConflictException('A channel with that name already exists');
    const u = await this.prisma.alertChannel.update({ where: { id }, data: { name: d.name, configEnc, events: d.events ? [...new Set(d.events)] : undefined, enabled: d.enabled } });
    await this.audit.record({ adminId, action: 'alert.channel.update', targetType: 'alert_channel', targetId: id, ip, metadata: { name: u.name, enabled: u.enabled } });
    return this.toDto(u);
  }

  async remove(id: string, adminId: string, ip: string | null) {
    const c = await this.prisma.alertChannel.findUnique({ where: { id } });
    if (!c) throw new NotFoundException('Channel not found');
    await this.prisma.alertChannel.delete({ where: { id } });
    await this.audit.record({ adminId, action: 'alert.channel.delete', targetType: 'alert_channel', targetId: id, ip, metadata: { name: c.name } });
  }

  /** Sends a real message through the channel and reports exactly what happened. */
  async test(id: string, adminId: string, ip: string | null) {
    const c = await this.prisma.alertChannel.findUnique({ where: { id } });
    if (!c) throw new NotFoundException('Channel not found');
    const msg: AlertMessage = { event: 'test', title: 'Enderite test alert', text: 'If you can read this, the channel works.', at: new Date().toISOString() };
    try {
      await send(this.config(c), msg, await this.sendOpts());
      await this.prisma.alertChannel.update({ where: { id }, data: { lastSentAt: new Date(), lastError: null } });
      await this.audit.record({ adminId, action: 'alert.channel.test', targetType: 'alert_channel', targetId: id, ip });
      return { ok: true as const };
    } catch (e) {
      const error = (e as Error).message;
      await this.prisma.alertChannel.update({ where: { id }, data: { lastError: error.slice(0, 300) } });
      await this.audit.record({ adminId, action: 'alert.channel.test', targetType: 'alert_channel', targetId: id, ip, success: false, metadata: { error: error.slice(0, 200) } });
      return { ok: false as const, error };
    }
  }

  /**
   * Delivers an event to every enabled channel subscribed to it. Never throws and never blocks the caller for long.
   * `key` limits repeats: the same key is sent to a channel at most once per 10 minutes.
   */
  emit(event: AlertEventType, m: { title: string; text: string; key: string; serverId?: string; nodeId?: string; cooldownMs?: number }): void {
    void this.note(event, m).catch((e) => this.log.warn(`notification ${event} failed: ${(e as Error).message}`));
    void this.deliver(event, m).catch((e) => this.log.warn(`alert ${event} failed: ${(e as Error).message}`));
  }

  private readonly noted = new Map<string, number>();
  private lastPrune = 0;
  /** Keeps the event for the bell in the panel. Independent of the channels: it is recorded even when none is configured. */
  async note(event: AlertEventType, m: { title: string; text: string; key: string; serverId?: string; nodeId?: string; cooldownMs?: number }) {
    const k = noteKey(event, m);
    const now = Date.now();
    if (now - (this.noted.get(k) ?? 0) < Math.max(m.cooldownMs ?? 0, NOTE_MIN_REPEAT_MS)) return;
    this.noted.set(k, now);
    if (this.noted.size > 2000) for (const [kk, t] of this.noted) if (now - t > 6 * 3600_000) this.noted.delete(kk);
    const created = await this.prisma.notification.create({ data: { event, title: m.title.slice(0, 200), text: m.text.slice(0, 1000), serverId: m.serverId ?? null, nodeId: m.nodeId ?? null } });
    void this.push.notify(created);
    if (now - this.lastPrune > 3_600_000) {
      this.lastPrune = now;
      await this.prisma.notification.deleteMany({ where: { createdAt: { lt: new Date(now - NOTE_RETENTION_DAYS * 86_400_000) } } });
    }
  }

  async deliver(event: AlertEventType, m: { title: string; text: string; key: string; serverId?: string; nodeId?: string; cooldownMs?: number }) {
    const channels = await this.prisma.alertChannel.findMany({ where: { enabled: true, events: { has: event } } });
    const msg: AlertMessage = { event, title: m.title, text: m.text, at: new Date().toISOString(), serverId: m.serverId, nodeId: m.nodeId };
    await Promise.all(channels.map(async (c) => {
      const k = `${c.id}:${m.key}`;
      if (Date.now() - (this.lastSent.get(k) ?? 0) < (m.cooldownMs ?? COOLDOWN_MS)) return;
      this.lastSent.set(k, Date.now());
      if (this.lastSent.size > 5000) for (const [kk, t] of this.lastSent) if (Date.now() - t > COOLDOWN_MS) this.lastSent.delete(kk);
      try {
        await send(this.config(c), msg, await this.sendOpts());
        await this.prisma.alertChannel.update({ where: { id: c.id }, data: { lastSentAt: new Date(), lastError: null } });
      } catch (e) {
        await this.prisma.alertChannel.update({ where: { id: c.id }, data: { lastError: (e as Error).message.slice(0, 300) } }).catch(() => undefined);
      }
    }));
  }
}
