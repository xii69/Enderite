'use client';
import { FormEvent, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import type { ServerDto } from '@enderite/shared';
import { api } from '@/lib/api';
import { Modal } from '@/components/ui/modal';
import { Button } from '@/components/ui/button';
import { ErrorText, Input } from '@/components/ui/input';
import { useT } from '@/components/appearance-provider';
import type { MessageKey } from '@/lib/i18n';
import { rich } from '@/lib/i18n/rich';

const SCOPES: Array<[string, MessageKey]> = [['INTERNAL', 'clone-dialog.publishedOtherServersReach'], ['HOST_LOCAL', 'clone-dialog.machineOnly'], ['LAN', 'clone-dialog.localNetwork'], ['PUBLIC', 'clone-dialog.public']];

/** A new server with the settings of this one. Files are not copied; the new server installs its software on its own. */
export function CloneDialog({ server, onClose }: { server: ServerDto; onClose: () => void }) {
  const { t } = useT();
  const router = useRouter();
  const needsEula = server.software !== 'VELOCITY' && server.software !== 'APP';
  const [name, setName] = useState('');
  const [scope, setScope] = useState('INTERNAL');
  const [eula, setEula] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => { api<{ name: string }>('GET', `/servers/${server.id}/clone`).then((r) => setName(r.name), () => setName(`${server.name} copy`)); }, [server.id, server.name]);
  async function submit(e: FormEvent) {
    e.preventDefault(); setBusy(true); setError('');
    try {
      const r = await api<{ id: string }>('POST', `/servers/${server.id}/clone`, { name: name.trim(), port: { scope }, ...(needsEula ? { eulaAccepted: eula } : {}) });
      router.replace(`/servers/${r.id}`); // takes the place of this dialog's history entry
    } catch (err) { setError((err as Error).message); setBusy(false); }
  }
  return (
    <Modal title={t('clone-dialog.clone', { name: server.name })} onClose={onClose} footer={<><Button variant="ghost" onClick={onClose} disabled={busy}>{t('common.cancel')}</Button><Button type="submit" form="clone-form" disabled={busy || !name.trim() || (needsEula && !eula)}>{busy ? t('clone-dialog.creating') : t('clone-dialog.createCopy')}</Button></>}>
      <form id="clone-form" onSubmit={(e) => void submit(e)} className="space-y-3">
        <p className="text-sm text-muted">{rich(t('clone-dialog.copyGetsSameSoftware'), { strong: (c) => <strong className="text-fg">{c}</strong> })}</p>
        <div><label htmlFor="clone-name" className="mb-1 block text-xs text-muted">{t('clone-dialog.name')}</label><Input id="clone-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={64} autoComplete="off" /></div>
        <div><label htmlFor="clone-scope" className="mb-1 block text-xs text-muted">{t('clone-dialog.whereCopyListensGets')}</label>
          <select id="clone-scope" value={scope} onChange={(e) => setScope(e.target.value)} className="h-9 w-full rounded-md border border-border bg-bg px-3 text-sm">{SCOPES.map(([v, l]) => <option key={v} value={v}>{t(l)}</option>)}</select></div>
        {needsEula && <label className="flex items-start gap-2 text-sm"><input type="checkbox" checked={eula} onChange={(e) => setEula(e.target.checked)} className="mt-1 h-4 w-4" />{rich(t('clone-dialog.iAcceptMinecraftEula'), { a: (c) => <a href="https://aka.ms/MinecraftEULA" target="_blank" rel="noreferrer" className="text-accent underline">{c}</a> })}</label>}
        <ErrorText>{error}</ErrorText>
      </form>
    </Modal>
  );
}
