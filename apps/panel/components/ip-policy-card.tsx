'use client';
import { FormEvent, useCallback, useEffect, useState } from 'react';
import { ShieldAlert } from 'lucide-react';
import type { IpPolicyDto } from '@enderite/shared';
import { api } from '@/lib/api';
import { Button } from '@/components/ui/button';
import { Card, CardTitle } from '@/components/ui/card';
import { ErrorText, Input, Label } from '@/components/ui/input';
import { timeAgo } from '@/lib/utils';
import { tr } from '@/lib/i18n';
import { useT } from '@/components/appearance-provider';
import { rich } from '@/lib/i18n/rich';

const lines = (s: string) => s.split(/[\n,]+/).map((x) => x.trim()).filter(Boolean);
const accessText = (a: IpPolicyDto['yourAccess']) => a === 'open' ? tr('ip-policy.accessOpen') : a === 'loopback' ? tr('ip-policy.accessLoopback') : a === 'listed' ? tr('ip-policy.accessListed') : a.startsWith('country:') ? tr('ip-policy.accessCountry', { code: a.slice(8) }) : tr('ip-policy.accessRefused');
const whyText = (why: string) => why === 'open' ? tr('ip-policy.whyOpen') : why === 'loopback' ? tr('ip-policy.whyLoopback') : why === 'listed' ? tr('ip-policy.whyListed') : why.startsWith('country:') ? tr('ip-policy.whyCountry', { code: why.slice(8) }) : why;

/** Owner only: limit which addresses can reach the panel. The server refuses a policy that would lock you out. */
export function IpPolicyCard() {
  const { t, tn, locale } = useT();
  const [p, setP] = useState<IpPolicyDto | null>(null);
  const [mode, setMode] = useState<'all' | 'restricted'>('all');
  const [allow, setAllow] = useState('');
  const [countries, setCountries] = useState('');
  const [refresh, setRefresh] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [saved, setSaved] = useState('');
  const [probe, setProbe] = useState('');
  const [probed, setProbed] = useState('');

  const apply = useCallback((r: IpPolicyDto) => { setP(r); setMode(r.mode); setAllow(r.allow.join('\n')); setCountries(r.countries.map((c) => c.code).join(', ')); }, []);
  useEffect(() => { api<IpPolicyDto>('GET', '/settings/ip-policy').then(apply).catch((e) => setErr((e as Error).message)); }, [apply]);

  async function save(e: FormEvent) {
    e.preventDefault(); setBusy(true); setErr(''); setSaved('');
    try {
      const r = await api<IpPolicyDto>('PUT', '/settings/ip-policy', { mode, allow: lines(allow), countries: lines(countries).map((c) => c.toUpperCase()), ...(refresh ? { refreshCountries: true } : {}) });
      apply(r); setRefresh(false); setSaved(r.mode === 'all' ? t('ip-policy.savedPanelOpenEvery') : t('ip-policy.savedPolicyAppliesNow'));
    } catch (x) { setErr((x as Error).message); } finally { setBusy(false); }
  }
  async function test(e: FormEvent) {
    e.preventDefault(); setProbed('');
    try { const r = await api<{ allowed: boolean; why: string }>('GET', `/settings/ip-policy/check?ip=${encodeURIComponent(probe.trim())}`); setProbed(r.allowed ? t('ip-policy.probeAllowed', { ip: probe.trim(), why: whyText(r.why) }) : t('ip-policy.probeRefused', { ip: probe.trim() })); }
    catch (x) { setProbed((x as Error).message); }
  }

  if (!p) return <Card><CardTitle>{t('ip-policy.whoReachPanel')}</CardTitle><ErrorText>{err}</ErrorText>{!err && <p className="mt-2 text-sm text-muted">{t('common.loading')}</p>}</Card>;
  return (
    <Card data-testid="ip-policy">
      <CardTitle>{t('ip-policy.whoReachPanel')}</CardTitle>
      <p className="mt-1 text-sm text-muted">{t('ip-policy.limitPanelItsApi')}</p>
      <p className="mt-3 text-sm">{rich(t('ip-policy.enderiteSeesYouCode'), { code: (c) => <code className="font-mono">{c}</code> }, { value: p.yourIp ?? 'unknown', accessText: accessText(p.yourAccess) })}</p>
      {p.yourIpIsLocal && p.yourIp && !/^(127\.|::1)/.test(p.yourIp) && <p className="mt-2 text-xs text-muted">{t('ip-policy.privateAddressIfYou')}</p>}
      {p.yourIpIsLocal && p.yourIp && /^(127\.|::1)/.test(p.yourIp) && <p className="mt-2 text-xs text-warn"><ShieldAlert size={12} className="mr-1 inline" aria-hidden />{t('ip-policy.enderiteSeesYouMachine')}</p>}
      <form onSubmit={save} className="mt-4 space-y-4">
        <fieldset className="space-y-2">
          <legend className="text-sm font-medium">{t('ip-policy.allow')}</legend>
          <label className="flex items-center gap-2 text-sm"><input type="radio" name="ipmode" checked={mode === 'all'} onChange={() => setMode('all')} />{t('ip-policy.everyAddress')}</label>
          <label className="flex items-center gap-2 text-sm"><input type="radio" name="ipmode" checked={mode === 'restricted'} onChange={() => setMode('restricted')} />{t('ip-policy.onlyTheseAddressesCountries')}</label>
        </fieldset>
        <div><Label htmlFor="ip-allow">{t('ip-policy.addressesRanges')}</Label>
          <textarea id="ip-allow" rows={4} className="w-full rounded-md border border-border bg-bg px-3 py-2 font-mono text-xs" placeholder={'203.0.113.7\n203.0.113.0/24\n2001:db8::/32'} value={allow} onChange={(e) => setAllow(e.target.value)} />
          <p className="mt-1 text-xs text-muted">{t('ip-policy.onePerLineIpv4')}</p></div>
        <div><Label htmlFor="ip-countries">{t('ip-policy.countries')}</Label>
          <Input id="ip-countries" placeholder="NL, DE" value={countries} onChange={(e) => setCountries(e.target.value)} />
          <p className="mt-1 text-xs text-muted">{t('ip-policy.twoLetterCodesEnderite')}</p></div>
        {p.countries.length > 0 && (
          <ul className="space-y-1 text-xs text-muted" data-testid="ip-countries">
            {p.countries.map((c) => <li key={c.code}>{c.code}: {new Intl.ListFormat(locale, { style: 'short', type: 'unit' }).format([tn('ip-policy.v4Ranges', c.v4Count), c.v6Missing ? t('ip-policy.v6Missing') : tn('ip-policy.v6Ranges', c.v6Count), t('ip-policy.fetched', { when: timeAgo(c.fetchedAt) })])}</li>)}
          </ul>
        )}
        {p.countries.length > 0 && <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={refresh} onChange={(e) => setRefresh(e.target.checked)} />{t('ip-policy.downloadCountryRangesAgain')}</label>}
        <div className="flex items-center gap-3"><Button type="submit" disabled={busy}>{busy ? t('ip-policy.saving') : t('common.save')}</Button>{saved && <span role="status" className="text-sm text-muted">{saved}</span>}</div>
        <ErrorText>{err}</ErrorText>
      </form>
      <form onSubmit={test} className="mt-5 flex flex-wrap items-end gap-2 border-t border-border pt-4">
        <div className="min-w-48 flex-1"><Label htmlFor="ip-probe">{t('ip-policy.tryAddressAgainstSaved')}</Label><Input id="ip-probe" placeholder="198.51.100.5" value={probe} onChange={(e) => setProbe(e.target.value)} /></div>
        <Button type="submit" variant="secondary" disabled={!probe.trim()}>{t('ip-policy.check')}</Button>
        {probed && <p role="status" className="w-full text-sm text-muted">{probed}</p>}
      </form>
      <p className="mt-4 text-xs text-muted">{rich(t('ip-policy.lockedOutAnywayMachine'), { code: (c) => <code className="font-mono">{c}</code> })}</p>
    </Card>
  );
}
