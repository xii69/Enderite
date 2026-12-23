'use client';
import { FormEvent, useCallback, useEffect, useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { api } from '@/lib/api';
import { deviceLabel } from '@/lib/device';
import { passkeyAdd, passkeyError, passkeysPossible } from '@/lib/passkeys';
import { timeAgo } from '@/lib/utils';
import { useUrlOpen } from '@/lib/url-state';
import { useT } from '@/components/appearance-provider';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { useDialogs } from '@/components/ui/dialogs';
import { ErrorText, Input, Label } from '@/components/ui/input';

interface Row { id: string; name: string; host: string; usable: boolean; createdAt: string; lastUsedAt: string | null }
interface List { obstacle: 'ip' | 'http' | null; host: string; passkeys: Row[] }

export function PasskeysCard() {
  const { t } = useT();
  const { confirm: ask } = useDialogs();
  const [list, setList] = useState<List | null>(null);
  const [open, setOpen] = useUrlOpen('passkey'), [busy, setBusy] = useState(false), [err, setErr] = useState('');
  const [name, setName] = useState(''), [pw, setPw] = useState('');
  const load = useCallback(() => api<List>('GET', '/auth/passkeys').then(setList).catch((e) => setErr((e as Error).message)), []);
  useEffect(() => { void load(); }, [load]);

  async function add(e: FormEvent) {
    e.preventDefault(); setErr(''); setBusy(true);
    try { await passkeyAdd(name.trim(), pw); setOpen(false); await load(); }
    catch (x) { setErr(passkeyError(x)); } finally { setBusy(false); setPw(''); }
  }
  async function remove(r: Row) {
    if (!(await ask({ title: t('passkeys.removeTitle'), body: t('passkeys.removeBody', { name: r.name }), confirm: t('common.delete'), danger: true }))) return;
    setErr('');
    await api('DELETE', `/auth/passkeys/${r.id}`).then(load).catch((e) => setErr((e as Error).message));
  }
  const obstacle = !list ? null : list.obstacle === 'ip' ? t('passkeys.needDomain') : list.obstacle === 'http' ? t('passkeys.needHttps') : passkeysPossible() ? null : t('passkeys.unsupported');
  return (
    <Card data-testid="passkeys"><h2 className="font-medium">{t('passkeys.title')}</h2><p className="mb-4 mt-0.5 text-sm text-muted">{t('passkeys.desc')}</p>
      {list && list.passkeys.length > 0 && <ul className="mb-3 divide-y divide-border">{list.passkeys.map((r) => (
        <li key={r.id} className="flex items-center justify-between gap-3 py-2.5 text-sm">
          <span className="min-w-0"><span className="block truncate">{r.name}</span><span className="text-xs text-muted">{r.lastUsedAt ? t('passkeys.used', { time: timeAgo(r.lastUsedAt) }) : t('passkeys.unused')}{r.usable ? '' : ` · ${t('passkeys.elsewhere', { host: r.host })}`}</span></span>
          <Button size="sm" variant="secondary" onClick={() => void remove(r)} aria-label={t('passkeys.remove', { name: r.name })}><Trash2 size={13} aria-hidden /></Button>
        </li>))}</ul>}
      {list && list.passkeys.length === 0 && !obstacle && !open && <p className="mb-3 text-sm text-muted">{t('passkeys.none')}</p>}
      {obstacle && <p className="rounded-md border border-border bg-surface-2 px-3 py-2 text-xs text-muted">{obstacle}</p>}
      {list && !obstacle && !open && <Button variant="secondary" onClick={() => { setErr(''); setName(deviceLabel(navigator.userAgent).slice(0, 60)); setOpen(true); }}><Plus size={15} aria-hidden />{t('passkeys.add')}</Button>}
      {open && !obstacle && (
        <form onSubmit={add} className="grid max-w-md gap-3" aria-label={t('passkeys.add')}>
          <div><Label htmlFor="pk-name">{t('passkeys.name')}</Label><Input id="pk-name" required maxLength={60} value={name} onChange={(e) => setName(e.target.value)} /></div>
          <div><Label htmlFor="pk-pw">{t('settings-page.currentPassword')}</Label><Input id="pk-pw" type="password" autoComplete="current-password" required value={pw} onChange={(e) => setPw(e.target.value)} /></div>
          <div className="flex flex-wrap gap-2"><Button type="submit" disabled={busy}>{busy ? t('passkeys.device') : t('passkeys.add')}</Button><Button type="button" variant="secondary" disabled={busy} onClick={() => { setOpen(false); setPw(''); setErr(''); }}>{t('common.cancel')}</Button></div>
        </form>
      )}
      <ErrorText>{err}</ErrorText>
    </Card>
  );
}
