'use client';
import { FormEvent, useCallback, useEffect, useState } from 'react';
import { Plus } from 'lucide-react';
import type { Paginated, Permission, ServerDto } from '@enderite/shared';
import { api } from '@/lib/api';
import { timeAgo } from '@/lib/utils';
import { useAuth } from '@/components/auth-provider';
import { useUrlOpen } from '@/lib/url-state';
import { useT } from '@/components/appearance-provider';
import { allPermissionsOf } from '@/lib/permissions';
import { PermissionList, ServerChoice } from '@/components/permission-picker';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { ErrorText, Input, Label } from '@/components/ui/input';

/** `permissions` and `serverIds` are null when the token is not limited in that respect. */
interface TokenRow { id: string; name: string; prefix: string; permissions: string[] | null; serverIds: string[] | null; readOnly: boolean; allowedIps: string[]; lastUsedAt: string | null; expiresAt: string | null }

const FIELD = 'w-full rounded-md border border-border bg-bg px-3 text-sm';
const DAYS = [7, 30, 90, 180, 365];
const EMPTY = { name: '', password: '', days: '', readOnly: false, allPermissions: true, permissions: new Set<Permission>(['servers.view']), allServers: true, serverIds: new Set<string>(), ips: '' };

export function TokensCard() {
  const { t, tn, locale } = useT();
  const { me } = useAuth();
  const [rows, setRows] = useState<TokenRow[]>([]);
  const [servers, setServers] = useState<ServerDto[]>([]);
  const [open, setOpen] = useUrlOpen('token');
  const [f, setF] = useState(EMPTY);
  const [err, setErr] = useState(''), [fresh, setFresh] = useState(''), [busy, setBusy] = useState(false);
  const load = useCallback(() => api<TokenRow[]>('GET', '/auth/tokens').then(setRows).catch((e) => setErr((e as Error).message)), []);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => { if (open) api<Paginated<ServerDto>>('GET', '/servers?pageSize=100').then((r) => setServers(r.items)).catch(() => setServers([])); }, [open]);

  async function create(e: FormEvent) {
    e.preventDefault(); setErr('');
    const permissions = [...f.permissions].filter((p) => allPermissionsOf(me).includes(p));
    if (!f.allPermissions && permissions.length === 0) { setErr(t('tokens-card.pickPermission')); return; }
    if (!f.allServers && f.serverIds.size === 0) { setErr(t('tokens-card.pickServer')); return; }
    const allowedIps = f.ips.split(/[\s,]+/).filter(Boolean);
    setBusy(true);
    try {
      const r = await api<{ token: string }>('POST', '/auth/tokens', {
        name: f.name.trim(),
        password: f.password,
        ...(f.days ? { expiresInDays: Number(f.days) } : {}),
        ...(f.readOnly ? { readOnly: true } : {}),
        ...(f.allPermissions ? {} : { permissions }),
        ...(f.allServers ? {} : { serverIds: [...f.serverIds] }),
        ...(allowedIps.length ? { allowedIps } : {}),
      });
      setFresh(r.token); setF(EMPTY); setOpen(false); await load();
    } catch (x) { setErr((x as Error).message); } finally { setBusy(false); }
  }
  const days = (n: number) => new Intl.NumberFormat(locale, { style: 'unit', unit: 'day', unitDisplay: 'long' }).format(n);
  const limits = (r: TokenRow) => [
    r.permissions ? tn('admins-page.permissions', r.permissions.length) : t('tokens-card.fullAccess'),
    ...(r.serverIds ? [tn('admins-page.servers', r.serverIds.length)] : []),
    ...(r.readOnly ? [t('tokens-card.readOnly')] : []),
    ...(r.allowedIps.length ? [t('tokens-card.onlyFrom', { list: r.allowedIps.join(', ') })] : []),
    ...(r.expiresAt ? [t('tokens-card.expiresOn', { date: new Date(r.expiresAt).toLocaleDateString() })] : []),
  ].join(' · ');

  return (
    <Card data-testid="tokens-card">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <h2 className="font-medium">{t('settings-page.apiTokens')}</h2>
        <Button size="sm" variant="secondary" aria-expanded={!!open} onClick={() => { setOpen(!open); setErr(''); }}><Plus size={14} aria-hidden />{t('tokens-card.new')}</Button>
      </div>
      <p className="mb-4 mt-0.5 text-sm text-muted">{t('tokens-card.desc')}</p>
      {fresh && <div className="mb-4 rounded-md border border-accent/40 bg-accent/5 p-3" role="status"><p className="mb-1 text-sm">{t('settings-page.copyYourTokenNow')}</p><code className="break-all font-mono text-xs">{fresh}</code><div><Button size="sm" variant="ghost" className="mt-2" onClick={() => setFresh('')}>{t('common.done')}</Button></div></div>}
      {open && (
        <form onSubmit={(e) => void create(e)} aria-label={t('tokens-card.new')} className="mb-4 space-y-4 rounded-md border border-border p-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <div><Label htmlFor="tk-name">{t('settings-page.tokenName')}</Label><Input id="tk-name" required maxLength={64} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></div>
            <div><Label htmlFor="tk-days">{t('tokens-card.expires')}</Label>
              <select id="tk-days" className={`${FIELD} h-9`} value={f.days} onChange={(e) => setF({ ...f, days: e.target.value })}>
                <option value="">{t('tokens-card.never')}</option>
                {DAYS.map((d) => <option key={d} value={d}>{days(d)}</option>)}
              </select></div>
          </div>
          <label className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-1" checked={f.readOnly} onChange={(e) => setF({ ...f, readOnly: e.target.checked })} />
            <span>{t('tokens-card.readOnly')}<span className="block text-xs text-muted">{t('tokens-card.readOnlyHelp')}</span></span></label>
          <div className="space-y-2">
            <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={f.allPermissions} onChange={(e) => setF({ ...f, allPermissions: e.target.checked })} />{t('tokens-card.allPermissions')}</label>
            {!f.allPermissions && <PermissionList value={f.permissions} onChange={(permissions) => setF({ ...f, permissions })} mine={allPermissionsOf(me)} />}
          </div>
          <div>
            <ServerChoice all={f.allServers} ids={f.serverIds} allLabel={t('tokens-card.allServers')} servers={servers} onAll={(allServers) => setF({ ...f, allServers })} onIds={(serverIds) => setF({ ...f, serverIds })} />
            {!f.allServers && <p className="mt-1.5 text-xs text-muted">{t('tokens-card.serversHelp')}</p>}
          </div>
          <div><Label htmlFor="tk-ips">{t('tokens-card.ips')}</Label>
            <textarea id="tk-ips" rows={2} dir="ltr" className={`${FIELD} py-2 font-mono`} value={f.ips} onChange={(e) => setF({ ...f, ips: e.target.value })} />
            <p className="mt-1 text-xs text-muted">{t('tokens-card.ipsHelp')}</p></div>
          <div className="max-w-md"><Label htmlFor="tk-pw">{t('settings-page.currentPassword')}</Label><Input id="tk-pw" type="password" autoComplete="current-password" required value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} /></div>
          <Button type="submit" disabled={busy}>{t('tokens-card.create')}</Button>
        </form>
      )}
      <ul className="divide-y divide-border">
        {rows.length === 0 && <li className="py-2 text-sm text-muted">{t('settings-page.noTokens')}</li>}
        {rows.map((r) => (
          <li key={r.id} className="flex items-center justify-between gap-3 py-2.5 text-sm">
            <span className="min-w-0"><span className="break-words font-medium">{r.name}</span> <code className="font-mono text-xs text-muted">{r.prefix}…</code>
              <span className="block break-words text-xs text-muted">{limits(r)}</span>
              <span className="block text-xs text-muted">{t('settings-page.lastUsed', { timeAgo: timeAgo(r.lastUsedAt) })}</span></span>
            <Button size="sm" variant="danger" onClick={() => void api('DELETE', `/auth/tokens/${r.id}`).then(load).catch((e) => setErr((e as Error).message))}>{t('common.revoke')}</Button>
          </li>
        ))}
      </ul>
      <ErrorText>{err}</ErrorText>
    </Card>
  );
}
