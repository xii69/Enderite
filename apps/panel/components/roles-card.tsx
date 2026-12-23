'use client';
import { FormEvent, useEffect, useState } from 'react';
import { Pencil, Plus, Trash2 } from 'lucide-react';
import type { Permission, RoleDto } from '@enderite/shared';
import { api } from '@/lib/api';
import { useUrlOpen } from '@/lib/url-state';
import { useT } from '@/components/appearance-provider';
import { PermissionList } from '@/components/permission-picker';
import { Button } from '@/components/ui/button';
import { Card, CardTitle } from '@/components/ui/card';
import { useDialogs } from '@/components/ui/dialogs';
import { ErrorText, Input, Label } from '@/components/ui/input';

interface Draft { id: string | null; name: string; description: string; permissions: Set<Permission> }

export function RolesCard({ roles, mine, reload }: { roles: RoleDto[]; mine: readonly Permission[]; reload: () => void }) {
  const { t, tn } = useT();
  const { confirm: ask } = useDialogs();
  const [draft, setDraft] = useState<Draft | null>(null);
  const [err, setErr] = useState('');
  // which role is open lives in the address, so going back closes the form
  const [openId, setOpenId] = useUrlOpen('role');
  const known = openId === 'new' || roles.some((r) => r.id === openId);
  useEffect(() => {
    const r = roles.find((x) => x.id === openId);
    setErr('');
    setDraft(r ? { id: r.id, name: r.name, description: r.description, permissions: new Set(r.permissions) } : openId === 'new' ? { id: null, name: '', description: '', permissions: new Set<Permission>(['servers.view']) } : null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openId, known]);
  async function run(fn: () => Promise<unknown>) { setErr(''); try { await fn(); reload(); return true; } catch (e) { setErr((e as Error).message); return false; } }
  async function save(e: FormEvent) {
    e.preventDefault(); if (!draft) return;
    const body = { name: draft.name.trim(), description: draft.description.trim(), permissions: [...draft.permissions] };
    if (await run(() => (draft.id ? api('PATCH', `/roles/${draft.id}`, body) : api('POST', '/roles', body)))) setOpenId('');
  }
  async function remove(r: RoleDto) {
    if (!(await ask({ title: t('roles.deleteTitle'), body: t('roles.deleteBody', { name: r.name }), confirm: t('common.delete'), danger: true }))) return;
    if (await run(() => api('DELETE', `/roles/${r.id}`)) && draft?.id === r.id) setOpenId('');
  }
  const may = (r: RoleDto) => r.permissions.every((p) => mine.includes(p));
  return (
    <Card className="space-y-3" data-testid="roles">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0 flex-1"><CardTitle>{t('roles.title')}</CardTitle><p className="text-sm text-muted">{t('roles.desc')}</p></div>
        {!draft && <Button size="sm" variant="secondary" onClick={() => setOpenId('new')}><Plus size={13} aria-hidden />{t('roles.new')}</Button>}
      </div>
      {roles.length === 0 ? !draft && <p className="text-sm text-muted">{t('roles.empty')}</p> : (
        <ul className="divide-y divide-border">{roles.map((r) => (
          <li key={r.id} className="flex flex-wrap items-center justify-between gap-3 py-2 text-sm">
            <span className="min-w-0"><span className="font-medium">{r.name}</span>{r.description && <span className="block text-xs text-muted">{r.description}</span>}<span className="block text-xs text-muted">{tn('admins-page.permissions', r.permissions.length)} · {tn('roles.members', r.members)}</span></span>
            {may(r) && <span className="flex gap-1.5">
              <Button size="sm" variant="secondary" onClick={() => { if (openId !== r.id) setOpenId(r.id); }} aria-label={t('roles.editLabel', { name: r.name })}><Pencil size={13} aria-hidden /> {t('common.edit')}</Button>
              <Button size="sm" variant="danger" onClick={() => void remove(r)} aria-label={t('roles.deleteLabel', { name: r.name })}><Trash2 size={13} aria-hidden /></Button>
            </span>}
          </li>))}</ul>
      )}
      {draft && (
        <form onSubmit={save} className="space-y-4 border-t border-border pt-4" aria-label={draft.id ? t('roles.save') : t('roles.new')}>
          <div className="grid gap-3 sm:grid-cols-2">
            <div><Label htmlFor="r-name">{t('roles.name')}</Label><Input id="r-name" required maxLength={40} value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} /></div>
            <div><Label htmlFor="r-about">{t('roles.about')}</Label><Input id="r-about" maxLength={200} value={draft.description} onChange={(e) => setDraft({ ...draft, description: e.target.value })} /></div>
          </div>
          <PermissionList value={draft.permissions} onChange={(permissions) => setDraft({ ...draft, permissions })} mine={mine} />
          <div className="flex flex-wrap items-center gap-2"><Button type="submit" size="sm">{draft.id ? t('roles.save') : t('roles.create')}</Button><Button type="button" size="sm" variant="secondary" onClick={() => setOpenId('')}>{t('common.cancel')}</Button>{draft.id && <span className="text-xs text-muted">{t('roles.applies')}</span>}</div>
        </form>
      )}
      <ErrorText>{err}</ErrorText>
    </Card>
  );
}
