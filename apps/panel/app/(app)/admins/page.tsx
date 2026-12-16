'use client';
import { FormEvent, useCallback, useEffect, useState } from 'react';
import { Plus, ShieldCheck } from 'lucide-react';
import { PERMISSIONS, type AdminAccountDto, type Paginated, type Permission, type ServerDto } from '@enderite/shared';
import { api } from '@/lib/api';
import { useAuth } from '@/components/auth-provider';
import { Button } from '@/components/ui/button';
import { Card, CardTitle } from '@/components/ui/card';
import { ErrorText, Input, Label } from '@/components/ui/input';
import { timeAgo } from '@/lib/utils';
import { useDialogs } from '@/components/ui/dialogs';
import { useT } from '@/components/appearance-provider';
import { rich } from '@/lib/i18n/rich';

type Draft = { permissions: Set<Permission>; allServers: boolean; serverIds: Set<string> };

function PermissionPicker({ draft, setDraft, mine, servers }: { draft: Draft; setDraft: (d: Draft) => void; mine: readonly Permission[]; servers: ServerDto[] }) {
  const { t } = useT();
  const toggle = <T,>(set: Set<T>, v: T) => { const n = new Set(set); if (n.has(v)) n.delete(v); else n.add(v); return n; };
  return (
    <div className="space-y-4">
      <fieldset>
        <legend className="mb-1.5 text-xs font-medium text-muted">{rich(t('admins-page.permissionsSpanYouOnly'), { span: (c) => <span className="font-normal">{c}</span> })}</legend>
        <div className="grid gap-x-4 gap-y-1 sm:grid-cols-2 2xl:grid-cols-3">
          {PERMISSIONS.map(([key, desc]) => (
            <label key={key} className="flex items-start gap-2 rounded px-1 py-1 text-sm hover:bg-surface-2">
              <input type="checkbox" className="mt-1" checked={draft.permissions.has(key)} disabled={!mine.includes(key)} onChange={() => setDraft({ ...draft, permissions: toggle(draft.permissions, key) })} />
              <span><span className="font-mono text-xs">{key}</span><span className="block text-xs text-muted">{desc}</span></span>
            </label>
          ))}
        </div>
      </fieldset>
      <fieldset>
        <legend className="mb-1.5 text-xs font-medium text-muted">{t('admins-page.serverAccess')}</legend>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={draft.allServers} onChange={(e) => setDraft({ ...draft, allServers: e.target.checked })} />{t('admins-page.allServersIncludingOnes')}</label>
        {!draft.allServers && (
          <div className="mt-2 grid max-h-48 gap-1 overflow-auto rounded-md border border-border p-2 sm:grid-cols-2">
            {servers.length === 0 ? <p className="text-xs text-muted">{t('admins-page.noServersExistYet')}</p> : servers.map((s) => (
              <label key={s.id} className="flex items-center gap-2 text-sm"><input type="checkbox" checked={draft.serverIds.has(s.id)} onChange={() => setDraft({ ...draft, serverIds: toggle(draft.serverIds, s.id) })} />{s.name}</label>
            ))}
          </div>
        )}
      </fieldset>
    </div>
  );
}

const body = (d: Draft) => ({ permissions: [...d.permissions], allServers: d.allServers, serverIds: d.allServers ? [] : [...d.serverIds] });

function Row({ a, servers, mine, selfId, reload }: { a: AdminAccountDto; servers: ServerDto[]; mine: readonly Permission[]; selfId: string; reload: () => void }) {
  const { t, tn } = useT();
  const { confirm: ask } = useDialogs();
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<Draft>({ permissions: new Set(a.permissions), allServers: a.allServers, serverIds: new Set(a.serverIds) });
  const [pw, setPw] = useState('');
  const [err, setErr] = useState(''); const [ok, setOk] = useState('');
  const locked = a.isOwner || a.id === selfId;
  async function run(fn: () => Promise<unknown>, msg = t('admins-page.saved')) { setErr(''); setOk(''); try { await fn(); setOk(msg); reload(); } catch (e) { setErr((e as Error).message); } }
  return (
    <Card className="space-y-3">
      <div className="flex flex-wrap items-center gap-3">
        <div className="min-w-0 flex-1">
          <p className="flex flex-wrap items-center gap-2 font-medium">{a.username}
            {a.isOwner && <span className="inline-flex items-center gap-1 rounded-full bg-accent/15 px-2 py-0.5 text-xs text-accent"><ShieldCheck size={12} aria-hidden />{t('admins-page.owner')}</span>}
            {a.id === selfId && <span className="text-xs text-muted">{t('admins-page.you')}</span>}
            {a.disabled && <span className="rounded-full bg-danger/15 px-2 py-0.5 text-xs text-danger">{t('admins-page.disabled')}</span>}
          </p>
          <p className="text-xs text-muted">{a.isOwner ? t('admins-page.fullAccessEverything') : `${tn('admins-page.permissions', a.permissions.length)} · ${a.allServers ? t('admins-page.allServers') : tn('admins-page.servers', a.serverIds.length)}`} · {a.totpEnabled ? t('admins-page.2fa') : t('admins-page.2faOff')} {t('admins-page.created', { timeAgo: timeAgo(a.createdAt) })}</p>
        </div>
        {!locked && <Button size="sm" variant="secondary" onClick={() => setOpen(!open)} aria-expanded={open}>{open ? t('admins-page.close') : t('common.edit')}</Button>}
      </div>
      {open && !locked && (
        <div className="space-y-4 border-t border-border pt-4">
          <PermissionPicker draft={draft} setDraft={setDraft} mine={mine} servers={servers} />
          <div className="flex flex-wrap items-end gap-3">
            <Button size="sm" onClick={() => void run(() => api('PATCH', `/admins/${a.id}`, body(draft)))}>{t('admins-page.savePermissions')}</Button>
            <Button size="sm" variant="secondary" onClick={() => void run(() => api('PATCH', `/admins/${a.id}`, { disabled: !a.disabled }), a.disabled ? t('admins-page.enabled') : t('admins-page.disabledSignedOut'))}>{a.disabled ? t('admins-page.enableAccount') : t('admins-page.disableAccount')}</Button>
            <Button size="sm" variant="danger" onClick={() => void ask({ title: t('admins-page.deleteAdministrator'), body: t('admins-page.signedOutImmediately', { username: a.username }), confirm: t('common.delete'), danger: true }).then((yes) => { if (yes) void run(() => api('DELETE', `/admins/${a.id}`), t('admins-page.deleted')); })}>{t('common.delete')}</Button>
          </div>
          <form className="flex flex-wrap items-end gap-3" onSubmit={(e: FormEvent) => { e.preventDefault(); void run(() => api('PATCH', `/admins/${a.id}`, { newPassword: pw }), t('admins-page.passwordChangedTheyWere')).then(() => setPw('')); }}>
            <div className="w-full sm:w-72"><Label htmlFor={`pw-${a.id}`}>{t('admins-page.resetPassword')}</Label><Input id={`pw-${a.id}`} type="password" minLength={12} autoComplete="new-password" placeholder={t('admins-page.least12Characters')} value={pw} onChange={(e) => setPw(e.target.value)} /></div>
            <Button size="sm" variant="secondary" type="submit" disabled={pw.length < 12}>{t('admins-page.setPassword')}</Button>
          </form>
        </div>
      )}
      <ErrorText>{err}</ErrorText>{ok && <p role="status" className="text-sm text-ok">{ok}</p>}
    </Card>
  );
}

export default function AdminsPage() {
  const { t } = useT();
  const { me } = useAuth();
  const [rows, setRows] = useState<AdminAccountDto[] | null>(null);
  const [servers, setServers] = useState<ServerDto[]>([]);
  const [error, setError] = useState('');
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState(''); const [pw, setPw] = useState('');
  const [draft, setDraft] = useState<Draft>({ permissions: new Set<Permission>(['servers.view']), allServers: false, serverIds: new Set() });
  const load = useCallback(() => api<AdminAccountDto[]>('GET', '/admins').then((r) => { setRows(r); setError(''); }).catch((e) => setError((e as Error).message)), []);
  useEffect(() => { void load(); api<Paginated<ServerDto>>('GET', '/servers?pageSize=100').then((r) => setServers(r.items)).catch(() => setServers([])); }, [load]);
  if (!me) return null;
  async function create(e: FormEvent) {
    e.preventDefault(); setError('');
    try { await api('POST', '/admins', { username: name.trim(), password: pw, ...body(draft) }); setName(''); setPw(''); setCreating(false); void load(); } catch (x) { setError((x as Error).message); }
  }
  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div><h1 className="text-xl font-semibold">{t('admins-page.administrators')}</h1><p className="text-sm text-muted">{t('admins-page.eachAdministratorGetsExactly')}</p></div>
        <Button onClick={() => setCreating(!creating)} aria-expanded={creating}><Plus size={15} aria-hidden />{t('admins-page.newAdministrator')}</Button>
      </header>
      <ErrorText>{error}</ErrorText>
      {creating && (
        <Card><form onSubmit={create} className="space-y-4" aria-label={t('admins-page.newAdministrator')}>
          <CardTitle>{t('admins-page.newAdministrator')}</CardTitle>
          <div className="grid gap-3 sm:grid-cols-2">
            <div><Label htmlFor="an">{t('admins-page.username')}</Label><Input id="an" required pattern="[A-Za-z0-9_.\-]{3,32}" value={name} onChange={(e) => setName(e.target.value)} /></div>
            <div><Label htmlFor="ap">{t('admins-page.initialPassword')}</Label><Input id="ap" type="password" required minLength={12} autoComplete="new-password" value={pw} onChange={(e) => setPw(e.target.value)} /></div>
          </div>
          <PermissionPicker draft={draft} setDraft={setDraft} mine={me.permissions} servers={servers} />
          <Button type="submit">{t('admins-page.createAdministrator')}</Button>
        </form></Card>
      )}
      {rows === null ? <p className="text-sm text-muted">{t('common.loading')}</p> : <div className="grid items-start gap-4 xl:grid-cols-2">{rows.map((a) => <Row key={a.id} a={a} servers={servers} mine={me.permissions} selfId={me.id} reload={() => void load()} />)}</div>}
    </div>
  );
}
