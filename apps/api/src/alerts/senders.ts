import { createHmac } from 'node:crypto';
import http from 'node:http';
import https from 'node:https';
import nodemailer from 'nodemailer';
import { parseAllowList, AllowEntry, BlockedAddressError, resolveSafe, Resolver, systemResolver } from './ssrf';

export type Config =
  | { kind: 'WEBHOOK'; url: string; secret?: string }
  | { kind: 'DISCORD'; url: string }
  | { kind: 'TELEGRAM'; botToken: string; chatId: string }
  | { kind: 'EMAIL'; host: string; port: number; secure: boolean; user?: string; pass?: string; from: string; to: string };

export interface AlertMessage { event: string; title: string; text: string; at: string; serverId?: string; nodeId?: string }

const TIMEOUT_MS = 10_000;
const DISCORD_HOST = /^(?:canary\.|ptb\.)?(?:discord|discordapp)\.com$/;

export class AlertSendError extends Error {}

/** Validates a channel configuration and returns a normalised copy. Throws a message fit for the administrator. */
export function parseConfig(kind: string, raw: Record<string, unknown>): Config {
  const str = (k: string, max = 500) => { const v = raw[k]; if (typeof v !== 'string' || !v.trim() || v.length > max) throw new AlertSendError(`"${k}" is required`); return v.trim(); };
  const opt = (k: string, max = 500) => { const v = raw[k]; if (v === undefined || v === null || v === '') return undefined; if (typeof v !== 'string' || v.length > max) throw new AlertSendError(`"${k}" is not valid`); return v; };
  const url = (k: string) => { const v = str(k, 600); let u: URL; try { u = new URL(v); } catch { throw new AlertSendError(`"${k}" is not a valid URL`); } if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new AlertSendError(`"${k}" must be an http(s) URL`); return u; };
  switch (kind) {
    case 'WEBHOOK': { const u = url('url'); return { kind, url: u.toString(), secret: opt('secret', 200) }; }
    case 'DISCORD': {
      const u = url('url');
      if (u.protocol !== 'https:' || !DISCORD_HOST.test(u.hostname) || !u.pathname.startsWith('/api/webhooks/')) throw new AlertSendError('That is not a Discord webhook URL (https://discord.com/api/webhooks/…)');
      return { kind, url: u.toString() };
    }
    case 'TELEGRAM': {
      const botToken = str('botToken', 200), chatId = str('chatId', 100);
      if (!/^\d{5,}:[A-Za-z0-9_-]{20,}$/.test(botToken)) throw new AlertSendError('The bot token looks wrong (expected 123456:ABC…, from @BotFather)');
      if (!/^-?\d{1,20}$|^@[A-Za-z0-9_]{4,}$/.test(chatId)) throw new AlertSendError('The chat id must be a number (or @channelname)');
      return { kind, botToken, chatId };
    }
    case 'EMAIL': {
      const host = str('host', 255), from = str('from', 255), to = str('to', 500);
      const port = Number(raw.port);
      if (!Number.isInteger(port) || port < 1 || port > 65535) throw new AlertSendError('"port" must be 1-65535');
      const addr = /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/;
      if (!addr.test(from.replace(/^.*<(.+)>$/, '$1'))) throw new AlertSendError('"from" is not an email address');
      const recipients = to.split(',').map((x) => x.trim()).filter(Boolean);
      if (!recipients.length || recipients.length > 10 || recipients.some((r) => !addr.test(r))) throw new AlertSendError('"to" must be 1-10 comma-separated email addresses');
      return { kind, host, port, secure: raw.secure === true, user: opt('user', 255), pass: opt('pass', 500), from, to: recipients.join(', ') };
    }
    default: throw new AlertSendError('Unknown channel kind');
  }
}

/** What an administrator may see about a channel: never a URL token, password or secret. */
export function summarize(c: Config): string {
  switch (c.kind) {
    case 'WEBHOOK': { const u = new URL(c.url); return `${u.origin}${u.pathname === '/' ? '' : '/…'}${c.secret ? ' · signed' : ''}`; }
    case 'DISCORD': return 'Discord webhook';
    case 'TELEGRAM': return `chat ${c.chatId}`;
    case 'EMAIL': return `${c.host}:${c.port} → ${c.to}`;
  }
}

export interface SendOpts { telegramBase?: string; allow?: readonly AllowEntry[]; resolver?: Resolver }

/** POSTs JSON to a URL after checking where it really points; the connection goes to the address that passed the check. */
async function post(url: string, body: unknown, headers: Record<string, string>, opts: SendOpts) {
  const u = new URL(url);
  let ip: string;
  try { ip = await resolveSafe(u.hostname, opts.allow ?? [], opts.resolver ?? systemResolver); }
  catch (e) { if (e instanceof BlockedAddressError) throw new AlertSendError(e.message); throw e; }
  const payload = Buffer.from(JSON.stringify(body));
  const tls = u.protocol === 'https:';
  await new Promise<void>((resolve, reject) => {
    const req = (tls ? https : http).request({
      host: ip, port: u.port || (tls ? 443 : 80), method: 'POST', path: `${u.pathname}${u.search}`, timeout: TIMEOUT_MS,
      servername: tls ? u.hostname : undefined,
      headers: { host: u.host, 'content-type': 'application/json', 'content-length': payload.length, ...headers },
    }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => { if (Buffer.concat(chunks).length < 1000) chunks.push(c); });
      res.on('end', () => {
        const status = res.statusCode ?? 0;
        if (status >= 200 && status < 300) resolve();
        else reject(new AlertSendError(`the endpoint answered ${status}${status >= 300 && status < 400 ? ' (redirects are not followed)' : ''}: ${Buffer.concat(chunks).toString('utf8').slice(0, 200)}`));
      });
    });
    req.on('timeout', () => req.destroy(new Error('timed out')));
    req.on('error', (e) => reject(new AlertSendError(`could not reach the endpoint: ${e.message}`)));
    req.end(payload);
  });
}

export const signBody = (secret: string, body: string) => `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`;

export async function send(c: Config, m: AlertMessage, opts: SendOpts = {}): Promise<void> {
  switch (c.kind) {
    case 'WEBHOOK': {
      const body = JSON.stringify(m);
      await post(c.url, JSON.parse(body), c.secret ? { 'x-enderite-signature': signBody(c.secret, body) } : {}, opts);
      return;
    }
    case 'DISCORD':
      await post(c.url, { username: 'Enderite', embeds: [{ title: m.title.slice(0, 250), description: m.text.slice(0, 3500), timestamp: m.at, color: 0x3b82f6 }], allowed_mentions: { parse: [] } }, {}, opts);
      return;
    case 'TELEGRAM':
      await post(`${opts.telegramBase ?? 'https://api.telegram.org'}/bot${c.botToken}/sendMessage`, { chat_id: c.chatId, text: `${m.title}\n\n${m.text}`.slice(0, 4000), disable_web_page_preview: true }, {}, opts.telegramBase ? { ...opts, allow: [...(opts.allow ?? []), ...parseAllow(new URL(opts.telegramBase).hostname)] } : opts);
      return;
    case 'EMAIL': {
      let ip: string;
      try { ip = await resolveSafe(c.host, opts.allow ?? [], opts.resolver ?? systemResolver); }
      catch (e) { if (e instanceof BlockedAddressError) throw new AlertSendError(e.message); throw e; }
      const tr = nodemailer.createTransport({ host: ip, name: 'enderite', tls: { servername: c.host }, port: c.port, secure: c.secure, auth: c.user ? { user: c.user, pass: c.pass ?? '' } : undefined, connectionTimeout: TIMEOUT_MS, greetingTimeout: TIMEOUT_MS, socketTimeout: TIMEOUT_MS });
      try { await tr.sendMail({ from: c.from, to: c.to, subject: `[Enderite] ${m.title}`.slice(0, 200), text: m.text }); }
      catch (e) { throw new AlertSendError(`email failed: ${(e as Error).message}`); }
      finally { tr.close(); }
    }
  }
}

const parseAllow = (h: string): AllowEntry[] => parseAllowList([h]).ok;
