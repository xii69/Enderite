'use client';
import { useState } from 'react';
import { Check, Copy } from 'lucide-react';
import type { ServerDto } from '@enderite/shared';
import { api } from '@/lib/api';
import { useAuth } from '@/components/auth-provider';
import { Button } from '@/components/ui/button';
import { useT } from '@/components/appearance-provider';

interface Probe { address: string; from: string; open: boolean; ms: number | null; error: string | null; note: string }

/** The join address with a copy button and a connection test made from the panel's machine (not from the internet). */
export function AddressCard({ s }: { s: ServerDto }) {
  const { t } = useT();
  const { canOn } = useAuth();
  const [done, setDone] = useState(false);
  const [probe, setProbe] = useState<Probe | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  if (!s.address) return <>—{s.addressNote && <span className="ml-2 text-xs text-muted">{s.addressNote}</span>}</>;
  const address = s.address;
  return (
    <span className="inline-flex flex-wrap items-center gap-2">
      <span data-testid="server-address">{address}</span>
      <button type="button" aria-label={t('address-card.copyAddress')} onClick={() => { void navigator.clipboard.writeText(address).then(() => { setDone(true); setTimeout(() => setDone(false), 1500); }, () => setError(t('address-card.copyingWasBlockedBrowser'))); }} className="rounded p-1 text-muted hover:bg-surface-2 hover:text-fg">
        {done ? <Check size={13} aria-hidden /> : <Copy size={13} aria-hidden />}
      </button>
      {s.addressNote && <span className="text-xs text-muted">{s.addressNote}</span>}
      {canOn(s.id, 'servers.view') && !s.addressNote?.startsWith('Reachable from the node itself') && (
        <Button size="sm" variant="secondary" disabled={busy} onClick={() => { setBusy(true); setError(''); setProbe(null); api<Probe>('POST', `/servers/${s.id}/reachability`).then(setProbe, (e: Error) => setError(e.message)).finally(() => setBusy(false)); }}>{busy ? t('address-card.testing') : t('address-card.testConnection')}</Button>
      )}
      {error && <span role="alert" className="w-full font-sans text-xs text-danger">{error}</span>}
      {probe && (
        <span className="w-full font-sans text-xs" data-testid="probe-result">
          <span className={probe.open ? 'text-ok' : 'text-warn'}>{probe.open ? t('address-card.openMs', { ms: probe.ms }) : t('address-card.noConnection', { error: probe.error })}</span>
          <span className="ml-1 text-muted">{t('address-card.testedFrom', { from: probe.from, note: probe.note })}</span>
        </span>
      )}
    </span>
  );
}
