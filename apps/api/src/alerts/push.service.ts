import { Inject, Injectable, Logger } from '@nestjs/common';
import webpush from 'web-push';
import { noteHref } from '@enderite/shared';
import { AccessService } from '../access/access.service';
import { CryptoService } from '../common/crypto.service';
import { ENV, Env } from '../config/env';
import { PrismaService } from '../prisma/prisma.service';
import { NoteRow, visibleNotes } from './notifications';

const VAPID_KEY = 'push.vapid';
/** Failures in a row before a subscription that the push service did not call gone is dropped. */
const MAX_FAILURES = 5;

export interface PushPayload { title: string; body: string; url: string; tag: string }

/** Web Push to the phones and browsers that asked for it. The keys are generated on first use and stored encrypted. */
@Injectable()
export class PushService {
  private readonly log = new Logger(PushService.name);
  private keys: { publicKey: string; privateKey: string } | null = null;

  constructor(private readonly prisma: PrismaService, private readonly crypto: CryptoService, private readonly access: AccessService, @Inject(ENV) private readonly env: Env) {}

  async vapid() {
    if (this.keys) return this.keys;
    const row = await this.prisma.setting.findUnique({ where: { key: VAPID_KEY } });
    if (row) { this.keys = JSON.parse(this.crypto.decrypt(row.value as string)) as { publicKey: string; privateKey: string }; return this.keys; }
    const k = webpush.generateVAPIDKeys();
    // Two instances starting together may both generate; the first write wins and both then read it back.
    await this.prisma.setting.upsert({ where: { key: VAPID_KEY }, create: { key: VAPID_KEY, value: this.crypto.encrypt(JSON.stringify(k)), secret: true }, update: {} });
    const again = await this.prisma.setting.findUniqueOrThrow({ where: { key: VAPID_KEY } });
    this.keys = JSON.parse(this.crypto.decrypt(again.value as string)) as { publicKey: string; privateKey: string };
    return this.keys;
  }

  async publicKey() { return (await this.vapid()).publicKey; }

  /** The contact that push services may use to reach the operator: the panel's own address when it is https. */
  subject(): string { return this.env.panelOrigin.startsWith('https://') ? this.env.panelOrigin : 'mailto:enderite@example.invalid'; }

  async subscribe(adminId: string, s: { endpoint: string; p256dh: string; auth: string }, userAgent: string | null) {
    if (!/^https:\/\//.test(s.endpoint)) throw new Error('Push endpoints are https URLs');
    await this.prisma.pushSubscription.upsert({
      where: { endpoint: s.endpoint },
      create: { adminId, endpoint: s.endpoint, p256dh: s.p256dh, auth: s.auth, userAgent: userAgent?.slice(0, 200) ?? null },
      update: { adminId, p256dh: s.p256dh, auth: s.auth, userAgent: userAgent?.slice(0, 200) ?? null, failures: 0 },
    });
  }
  async unsubscribe(adminId: string, endpoint: string) { await this.prisma.pushSubscription.deleteMany({ where: { adminId, endpoint } }); }
  async isSubscribed(adminId: string, endpoint: string) { return (await this.prisma.pushSubscription.count({ where: { adminId, endpoint } })) > 0; }

  payload(n: NoteRow): PushPayload {
    return { title: n.title.slice(0, 120), body: n.text.slice(0, 160), url: noteHref(n), tag: `${n.event}:${n.serverId ?? n.nodeId ?? ''}` };
  }

  /** Pushes a new notification to every subscription whose administrator may see it. Never throws. */
  async notify(n: NoteRow): Promise<void> {
    try {
      const subs = await this.prisma.pushSubscription.findMany();
      if (subs.length === 0) return;
      const byAdmin = new Map<string, typeof subs>();
      for (const s of subs) byAdmin.set(s.adminId, [...(byAdmin.get(s.adminId) ?? []), s]);
      const payload = this.payload(n);
      for (const [adminId, list] of byAdmin) {
        const a = await this.access.load(adminId);
        if (!a) continue;
        const visible = await this.access.visibleServerIds(a);
        const ok = visibleNotes([n], { servers: visible === null ? 'all' : new Set(visible), canViewServers: this.access.has(a, ['servers.view']), canViewNodes: this.access.has(a, ['nodes.view', 'nodes.manage', 'alerts.manage']) }).length > 0;
        if (!ok) continue;
        await Promise.all(list.map((s) => this.deliverTo(s, payload)));
      }
    } catch (e) { this.log.warn(`push failed: ${(e as Error).message}`); }
  }

  private async deliverTo(s: { id: string; endpoint: string; p256dh: string; auth: string; failures: number }, payload: PushPayload) {
    try {
      await this.deliver(s, payload);
      await this.prisma.pushSubscription.update({ where: { id: s.id }, data: { lastSentAt: new Date(), failures: 0 } });
    } catch (e) {
      const code = (e as { statusCode?: number }).statusCode;
      if (code === 404 || code === 410 || s.failures + 1 >= MAX_FAILURES) await this.prisma.pushSubscription.deleteMany({ where: { id: s.id } });
      else await this.prisma.pushSubscription.updateMany({ where: { id: s.id }, data: { failures: { increment: 1 } } });
    }
  }

  /** The one place that talks to the push service (replaced in tests). */
  async deliver(s: { endpoint: string; p256dh: string; auth: string }, payload: PushPayload): Promise<void> {
    const k = await this.vapid();
    await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, JSON.stringify(payload), { vapidDetails: { subject: this.subject(), publicKey: k.publicKey, privateKey: k.privateKey }, TTL: 3600, urgency: 'high', timeout: 10_000 });
  }
}
