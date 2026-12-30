import { BadRequestException, Body, Controller, Get, HttpCode, Post, Query, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiCookieAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { AccessService } from '../access/access.service';
import { AuthedRequest, CurrentAuth, AuthContext } from '../common/http';
import { PrismaService } from '../prisma/prisma.service';
import { NoteIdsDto, PushSubscribeDto, PushUnsubscribeDto } from './notifications.dto';
import { groupNotes, isUnread, NoteRow, visibleNotes } from './notifications';
import { PushService } from './push.service';

@ApiTags('alerts') @ApiCookieAuth() @ApiBearerAuth()
@Controller('notifications')
export class NotificationsController {
  constructor(private readonly prisma: PrismaService, private readonly access: AccessService, private readonly push: PushService) {}

  /** Everything this administrator may see and has not deleted, newest first. */
  private async visible(req: AuthedRequest) {
    const a = req.access!;
    const visible = await this.access.visibleServerIds(a);
    const rows = await this.prisma.notification.findMany({ orderBy: { createdAt: 'desc' }, take: 2000 });
    const notes = visibleNotes(rows, { servers: visible === null ? 'all' : new Set(visible), canViewServers: this.access.has(a, ['servers.view']), canViewNodes: this.access.has(a, ['nodes.view', 'nodes.manage', 'alerts.manage']) });
    const [states, me] = await Promise.all([
      this.prisma.notificationState.findMany({ where: { adminId: req.auth!.adminId, notificationId: { in: notes.map((n) => n.id) } } }),
      this.prisma.admin.findUniqueOrThrow({ where: { id: req.auth!.adminId }, select: { notificationsSeenAt: true } }),
    ]);
    const st = new Map(states.map((s) => [s.notificationId, s]));
    return { notes: notes.filter((n) => !st.get(n.id)?.deletedAt), st, seenAt: me.notificationsSeenAt };
  }

  @Get() @ApiOperation({ summary: 'The recent events (crashes, failed backups, offline nodes…) this administrator may see, newest first; repeats of one event are grouped. `unread` filters, `server` and `event` narrow the list.' })
  async list(@Req() req: AuthedRequest, @Query('limit') limit?: string, @Query('offset') offset?: string, @Query('unread') unread?: string, @Query('server') server?: string, @Query('event') event?: string) {
    const { notes, st, seenAt } = await this.visible(req);
    const filtered = notes.filter((n) => (!server || n.serverId === server) && (!event || n.event === event));
    const byId = new Map(notes.map((n) => [n.id, n])); // up to 2000 notes: looking each up by scanning the list took most of the request
    const anyUnread = (ids: string[]) => ids.some((id) => isUnread(byId.get(id)!, seenAt, st.get(id)));
    const groups = groupNotes(filtered).map((g) => ({ g, unread: anyUnread(g.ids) }));
    const unreadTotal = groupNotes(notes).filter((g) => anyUnread(g.ids)).length;
    const shown = unread === '1' ? groups.filter((x) => x.unread) : groups;
    const take = Math.min(200, Math.max(1, Number(limit) || 30));
    const skip = Math.max(0, Number(offset) || 0);
    return {
      items: shown.slice(skip, skip + take).map(({ g, unread: u }) => ({ id: g.row.id, ids: g.ids, count: g.count, event: g.row.event, title: g.row.title, text: g.row.text, serverId: g.row.serverId, nodeId: g.row.nodeId, createdAt: g.row.createdAt, firstAt: g.firstAt, unread: u })),
      total: shown.length,
      unread: unreadTotal,
      events: [...new Set(notes.map((n) => n.event))].sort(),
    };
  }

  private async pick(req: AuthedRequest, dto: NoteIdsDto): Promise<NoteRow[]> {
    if (!dto.all && !(dto.ids && dto.ids.length)) throw new BadRequestException('Give ids or all');
    const { notes } = await this.visible(req);
    if (dto.all) return notes;
    const want = new Set(dto.ids);
    return notes.filter((n) => want.has(n.id));
  }

  @Post('read') @HttpCode(200) @ApiOperation({ summary: 'Mark notifications as read (all of them, or the given ids)' })
  async read(@Req() req: AuthedRequest, @CurrentAuth() a: AuthContext, @Body() dto: NoteIdsDto) {
    if (dto.all) {
      await this.prisma.admin.update({ where: { id: a.adminId }, data: { notificationsSeenAt: new Date() } });
      return { ok: true };
    }
    const rows = await this.pick(req, dto);
    const now = new Date();
    await this.prisma.$transaction(rows.map((n) => this.prisma.notificationState.upsert({ where: { adminId_notificationId: { adminId: a.adminId, notificationId: n.id } }, create: { adminId: a.adminId, notificationId: n.id, readAt: now }, update: { readAt: now } })));
    return { ok: true, changed: rows.length };
  }

  @Post('delete') @HttpCode(200) @ApiOperation({ summary: 'Hide notifications for this administrator (all of them, or the given ids); other administrators keep theirs' })
  async del(@Req() req: AuthedRequest, @CurrentAuth() a: AuthContext, @Body() dto: NoteIdsDto) {
    const rows = await this.pick(req, dto);
    const now = new Date();
    await this.prisma.$transaction(rows.map((n) => this.prisma.notificationState.upsert({ where: { adminId_notificationId: { adminId: a.adminId, notificationId: n.id } }, create: { adminId: a.adminId, notificationId: n.id, readAt: now, deletedAt: now }, update: { deletedAt: now } })));
    return { ok: true, changed: rows.length };
  }

  // ───────── Web Push ─────────
  @Get('push') @ApiOperation({ summary: 'The public key a browser needs to subscribe to push notifications, and whether the given endpoint is already subscribed' })
  async pushInfo(@CurrentAuth() a: AuthContext, @Query('endpoint') endpoint?: string) {
    return { publicKey: await this.push.publicKey(), subscribed: endpoint ? await this.push.isSubscribed(a.adminId, endpoint) : false };
  }
  @Post('push/subscribe') @HttpCode(204) @ApiOperation({ summary: 'Register this browser or phone for push notifications' })
  async subscribe(@CurrentAuth() a: AuthContext, @Req() req: AuthedRequest, @Body() dto: PushSubscribeDto) {
    try { await this.push.subscribe(a.adminId, dto, req.get('user-agent') ?? null); } catch (e) { throw new BadRequestException((e as Error).message); }
  }
  @Post('push/unsubscribe') @HttpCode(204) @ApiOperation({ summary: 'Stop push notifications to this browser or phone' })
  async unsubscribe(@CurrentAuth() a: AuthContext, @Body() dto: PushUnsubscribeDto) { await this.push.unsubscribe(a.adminId, dto.endpoint); }
}
