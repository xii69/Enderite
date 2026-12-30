'use client';
import { FormEvent, useCallback, useEffect, useState } from 'react';
import { Plus, ShieldCheck } from 'lucide-react';
import type { AdminAccountDto, GrantableDatabaseDto, Paginated, Permission, RoleDto, ServerDto } from '@enderite/shared';
import { api } from '@/lib/api';
import { useAuth } from '@/components/auth-provider';
import { Button } from '@/components/ui/button';
import { Card, CardTitle } from '@/components/ui/card';
import { ErrorText, Input, Label } from '@/components/ui/input';
import { timeAgo } from '@/lib/utils';
import { useDialogs } from '@/components/ui/dialogs';
import { permissionsOn } from '@/lib/permissions';
import { useUrlOpen } from '@/lib/url-state';
import { useT } from '@/components/appearance-provider';
import { RolesCard } from '@/components/roles-card';
import { PermissionPicker, usesDatabasePermissions, type AccessDraft } from '@/components/permission-picker';

const body = (d: AccessDraft) => ({ ...(d.roleId ? { roleId: d.roleId } : { permissions: [...d.permissions] }), allServers: d.allServers, serverIds: d.allServers ? [] : [...d.serverIds], serverPermissions: Object.fromEntries(Object.entries(d.allServers ? {} : d.serverPermissions).filter(([id]) => d.serverIds.has(id)).map(([id, p]) => [id, [...p]])), allDatabases: d.allDatabases, databaseIds: d.allDatabases ? [] : [...d.databaseIds] });

const overridesOf = (a: AdminAccountDto) => Object.fromEntries(Object.entries(a.serverPermissions).map(([id, p]) => [id, new Set(p)]));

function Row({ a, servers, databases, allDbs, roles, mine, selfId, reload }: { a: AdminAccountDto; roles: RoleDto[]; servers: ServerDto[]; databases: GrantableDatabaseDto[]; allDbs: boolean; mine: readonly Permission[]; selfId: string; reload: () => void }) {
  const { t, tn } = useT();
  const { confirm: ask } = useDialogs();
  const [openId, setOpenId] = useUrlOpen('admin');
  const open = openId === a.id;
  const [draft, setDraft] = useState<AccessDraft>({ roleId: a.roleId, permissions: new Set(a.permissions), allServers: a.allServers, serverIds: new Set(a.serverIds), serverPermissions: overridesOf(a), allDatabases: a.allDatabases, databaseIds: new Set(a.databaseIds) });
  const role = roles.find((x) => x.id === a.roleId);
  const [pw, setPw] = useState('');
  const [err, setErr] = useState(''); const [ok, setOk] = useState('');
  // the permissions of a role can change while this page is open
  const given = a.permissions.join();
  useEffect(() => { setDraft((d) => ({ ...d, roleId: a.roleId, permissions: new Set(given ? given.split(',') as Permission[] : []) })); }, [a.roleId, given]);
  const locked = a.isOwner || a.id === selfId;
  const { me } = useAuth();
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
          <p className="text-xs text-muted">{a.isOwner ? t('admins-page.fullAccessEverything') : `${role ? `${role.name} · ` : ''}${tn('admins-page.permissions', a.permissions.length)} · ${a.allServers ? t('admins-page.allServers') : tn('admins-page.servers', a.serverIds.length)}${Object.keys(a.serverPermissions).length ? ` · ${tn('permissions.ownOnServers', Object.keys(a.serverPermissions).length)}` : ''}${usesDatabasePermissions(a.permissions) ? ` · ${a.allDatabases ? t('admins-page.allDatabases') : tn('admins-page.databases', a.databaseIds.length)}` : ''}`} · {a.totpEnabled ? t('admins-page.2fa') : t('admins-page.2faOff')} {t('admins-page.created', { timeAgo: timeAgo(a.createdAt) })}</p>
        </div>
        {!locked && <Button size="sm" variant="secondary" onClick={() => setOpenId(open ? '' : a.id)} aria-expanded={open}>{open ? t('admins-page.close') : t('common.edit')}</Button>}
      </div>
      {open && !locked && (
        <div className="space-y-4 border-t border-border pt-4">
          <PermissionPicker draft={draft} setDraft={setDraft} mine={mine} mineOn={(id) => (me?.isOwner ? me.permissions : permissionsOn(me, id))} servers={servers} databases={databases} mayGiveAllDatabases={allDbs} roles={roles} />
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
  const [roles, setRoles] = useState<RoleDto[]>([]);
  const [databases, setDatabases] = useState<GrantableDatabaseDto[]>([]);
  const [error, setError] = useState('');
  const [creating, setCreating] = useUrlOpen('add');
  const [name, setName] = useState(''); const [pw, setPw] = useState('');
  const [draft, setDraft] = useState<AccessDraft>({ roleId: null, permissions: new Set<Permission>(['servers.view']), allServers: false, serverIds: new Set(), serverPermissions: {}, allDatabases: false, databaseIds: new Set() });
  const load = useCallback(() => Promise.all([api<AdminAccountDto[]>('GET', '/admins'), api<RoleDto[]>('GET', '/roles')]).then(([a, r]) => { setRows(a); setRoles(r); setError(''); }).catch((e) => setError((e as Error).message)), []);
  useEffect(() => { void load(); api<Paginated<ServerDto>>('GET', '/servers?pageSize=100').then((r) => setServers(r.items)).catch(() => setServers([])); api<GrantableDatabaseDto[]>('GET', '/admins/databases').then(setDatabases).catch(() => setDatabases([])); }, [load]);
  if (!me) return null;
  async function create(e: FormEvent) {
    e.preventDefault(); setError('');
    try { await api('POST', '/admins', { username: name.trim(), password: pw, ...body(draft) }); setName(''); setPw(''); setCreating(false); void load(); } catch (x) { setError((x as Error).message); }
  }
  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div><h1 className="text-xl font-semibold">{t('admins-page.administrators')}</h1><p className="text-sm text-muted">{t('admins-page.eachAdministratorGetsExactly')}</p></div>
        <Button onClick={() => setCreating(!creating)} aria-expanded={!!creating}><Plus size={15} aria-hidden />{t('admins-page.newAdministrator')}</Button>
      </header>
      <ErrorText>{error}</ErrorText>
      {creating && (
        <Card><form onSubmit={create} className="space-y-4" aria-label={t('admins-page.newAdministrator')}>
          <CardTitle>{t('admins-page.newAdministrator')}</CardTitle>
          <div className="grid gap-3 sm:grid-cols-2">
            <div><Label htmlFor="an">{t('admins-page.username')}</Label><Input id="an" required pattern="[A-Za-z0-9_.\-]{3,32}" value={name} onChange={(e) => setName(e.target.value)} /></div>
            <div><Label htmlFor="ap">{t('admins-page.initialPassword')}</Label><Input id="ap" type="password" required minLength={12} autoComplete="new-password" value={pw} onChange={(e) => setPw(e.target.value)} /></div>
          </div>
          <PermissionPicker draft={draft} setDraft={setDraft} mine={me.permissions} mineOn={(id) => permissionsOn(me, id)} servers={servers} databases={databases} mayGiveAllDatabases={me.allDatabases} roles={roles} />
          <Button type="submit">{t('admins-page.createAdministrator')}</Button>
        </form></Card>
      )}
      {rows !== null && <RolesCard roles={roles} mine={me.permissions} reload={() => void load()} />}
      {rows === null ? <p className="text-sm text-muted">{t('common.loading')}</p> : <div className="grid items-start gap-4 xl:grid-cols-2">{rows.map((a) => <Row key={a.id} a={a} roles={roles} servers={servers} databases={databases} allDbs={me.allDatabases} mine={me.permissions} selfId={me.id} reload={() => void load()} />)}</div>}
    </div>
  );
}
