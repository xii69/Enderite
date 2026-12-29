'use client';
import { FormEvent, useCallback, useEffect, useState } from 'react';
import { deviceLabel, loginWhatLabel } from '@/lib/device';
import { api } from '@/lib/api';
import { useAuth } from '@/components/auth-provider';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { ErrorText, Input, Label } from '@/components/ui/input';
import { timeAgo } from '@/lib/utils';
import { Destinations } from '@/components/destinations';
import { UpdatesCard } from '@/components/updates-card';
import { AppearanceCard, SiteAppearanceCard } from '@/components/appearance-card';
import { CategoryIconsCard } from '@/components/category-icons-card';
import { useT } from '@/components/appearance-provider';
import { InstallAppCard } from '@/components/install-app';
import { PasskeysCard } from '@/components/passkeys-card';
import { TokensCard } from '@/components/tokens-card';
import { IpPolicyCard } from '@/components/ip-policy-card';
import { ScrollTabs } from '@/components/scroll-tabs';
import { useUrlParams } from '@/lib/url-state';
import { useDialogs } from '@/components/ui/dialogs';
import { rich } from '@/lib/i18n/rich';

interface SessionRow { id: string; ip: string | null; userAgent: string | null; lastUsedAt: string; current?: boolean }

function Section({ title, desc, children }: { title: string; desc?: string; children: React.ReactNode }) {
  return <Card><h2 className="font-medium">{title}</h2>{desc && <p className="mb-4 mt-0.5 text-sm text-muted">{desc}</p>}{children}</Card>;
}

function PasswordForm({ onPasskeysRemoved }: { onPasskeysRemoved: () => void }) {
  const { t } = useT();
  const [removePasskeys, setRemovePasskeys] = useState(false), [revokeKeys, setRevokeKeys] = useState(false);
  const [cur, setCur] = useState(''), [next, setNext] = useState(''), [msg, setMsg] = useState(''), [err, setErr] = useState('');
  async function submit(e: FormEvent) {
    e.preventDefault(); setErr(''); setMsg('');
    try {
      await api('POST', '/auth/password', { currentPassword: cur, newPassword: next, removePasskeys, revokeKeys }); setMsg(t('settings-page.passwordChangedOtherSessions')); setCur(''); setNext('');
      if (removePasskeys) onPasskeysRemoved();
      setRemovePasskeys(false); setRevokeKeys(false);
    }
    catch (x) { setErr((x as Error).message); }
  }
  return (
    <Section title={t('settings-page.password')} desc={t('settings-page.minimum12CharactersChanging')}>
      <form onSubmit={submit} className="grid max-w-md gap-3">
        <div><Label htmlFor="cp">{t('settings-page.currentPassword')}</Label><Input id="cp" type="password" autoComplete="current-password" required value={cur} onChange={(e) => setCur(e.target.value)} /></div>
        <div><Label htmlFor="np">{t('settings-page.newPassword')}</Label><Input id="np" type="password" autoComplete="new-password" minLength={12} required value={next} onChange={(e) => setNext(e.target.value)} /></div>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={removePasskeys} onChange={(e) => setRemovePasskeys(e.target.checked)} />{t('settings-page.alsoRemovePasskeys')}</label>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={revokeKeys} onChange={(e) => setRevokeKeys(e.target.checked)} />{t('settings-page.alsoRevokeKeys')}</label>
        <ErrorText>{err}</ErrorText>{msg && <p role="status" className="text-sm text-ok">{msg}</p>}
        <div><Button type="submit">{t('settings-page.changePassword')}</Button></div>
      </form>
    </Section>
  );
}

function TotpSection() {
  const { t } = useT();
  const { me, refresh } = useAuth();
  const [setup, setSetup] = useState<{ secret: string; qrDataUrl: string } | null>(null);
  const [code, setCode] = useState(''), [pw, setPw] = useState(''), [err, setErr] = useState('');
  const [recovery, setRecovery] = useState<string[] | null>(null);

  async function start(e: FormEvent) {
    e.preventDefault(); setErr('');
    try { setSetup(await api('POST', '/auth/2fa/setup', { password: pw })); setPw(''); } catch (x) { setErr((x as Error).message); }
  }
  async function enable(e: FormEvent) {
    e.preventDefault(); setErr('');
    try { const r = await api<{ recoveryCodes: string[] }>('POST', '/auth/2fa/enable', { code }); setRecovery(r.recoveryCodes); setSetup(null); setCode(''); await refresh(); }
    catch (x) { setErr((x as Error).message); }
  }
  async function disable(e: FormEvent) {
    e.preventDefault(); setErr('');
    try { await api('POST', '/auth/2fa/disable', { password: pw, code }); setPw(''); setCode(''); await refresh(); }
    catch (x) { setErr((x as Error).message); }
  }
  return (
    <Section title={t('settings-page.twoFactorAuthentication')} desc={t('settings-page.timeBasedOneTime')}>
      {recovery && (
        <div className="mb-4 rounded-md border border-accent/40 bg-accent/5 p-4" role="status">
          <p className="mb-2 text-sm">{rich(t('settings-page.saveTheseRecoveryCodes'), { strong: (c) => <strong>{c}</strong> })}</p>
          <ul className="grid grid-cols-2 gap-1 font-mono text-sm">{recovery.map((c) => <li key={c}>{c}</li>)}</ul>
          <Button size="sm" variant="ghost" className="mt-3" onClick={() => setRecovery(null)}>{t('settings-page.iVeSavedThem')}</Button>
        </div>
      )}
      {!me?.totpEnabled && !setup && (
        <form onSubmit={start} className="grid max-w-md gap-3">
          <div><Label htmlFor="sp">{t('settings-page.currentPassword')}</Label><Input id="sp" type="password" autoComplete="current-password" required value={pw} onChange={(e) => setPw(e.target.value)} /></div>
          <div><Button type="submit">{t('settings-page.setUp2fa')}</Button></div>
        </form>
      )}
      {setup && (
        <form onSubmit={enable} className="grid max-w-md gap-3">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={setup.qrDataUrl} alt={t('settings-page.totpQrCode')} width={168} height={168} className="rounded-md bg-white p-2" />
          <p className="break-all font-mono text-xs text-muted">{t('settings-page.manualKey', { secret: setup.secret })}</p>
          <div><Label htmlFor="tc">{t('settings-page.enter6DigitCode')}</Label><Input id="tc" inputMode="numeric" pattern="\d{6}" required value={code} onChange={(e) => setCode(e.target.value)} /></div>
          <div><Button type="submit">{t('settings-page.enable2fa')}</Button></div>
        </form>
      )}
      {me?.totpEnabled && (
        <form onSubmit={disable} className="grid max-w-md gap-3">
          <p className="text-sm text-ok">{t('settings-page.2faEnabled')}</p>
          <div><Label htmlFor="dp">{t('settings-page.password')}</Label><Input id="dp" type="password" required value={pw} onChange={(e) => setPw(e.target.value)} /></div>
          <div><Label htmlFor="dc">{t('settings-page.currentCode')}</Label><Input id="dc" inputMode="numeric" pattern="\d{6}" required value={code} onChange={(e) => setCode(e.target.value)} /></div>
          <div><Button type="submit" variant="danger">{t('settings-page.disable2fa')}</Button></div>
        </form>
      )}
      <ErrorText>{err}</ErrorText>
    </Section>
  );
}

function SessionsSection() {
  const { t } = useT();
  const { confirm: ask } = useDialogs();
  const [rows, setRows] = useState<SessionRow[]>([]);
  const [err, setErr] = useState('');
  const load = useCallback(() => api<SessionRow[]>('GET', '/auth/sessions').then(setRows).catch((e) => setErr((e as Error).message)), []);
  useEffect(() => { void load(); }, [load]);
  return (
    <Section title={t('settings-page.activeSessions')} desc={t('settings-page.everyBrowserSignedYour')}>
      {rows.some((r) => !r.current) && (
        <div className="mb-3"><Button size="sm" variant="secondary" onClick={() => void (async () => {
          if (!(await ask({ title: t('settings-page.signOutAllOther'), body: t('settings-page.browserStaysSignedEvery'), confirm: t('settings-page.signThemOut'), danger: true }))) return;
          await api('DELETE', '/auth/sessions').then(load).catch((e) => setErr((e as Error).message));
        })()}>{t('settings-page.signOutAllOther2')}</Button></div>
      )}
      <ul className="divide-y divide-border">
        {rows.map((s) => (
          <li key={s.id} className="flex items-center justify-between gap-3 py-2.5 text-sm">
            <span className="min-w-0"><span className="block truncate" title={s.userAgent ?? undefined}>{deviceLabel(s.userAgent)}{s.current && <span className="ml-2 rounded bg-accent/15 px-1.5 py-0.5 text-[11px] text-accent">{t('settings-page.browser')}</span>}</span><span className="text-xs text-muted">{s.ip ?? t('settings-page.unknownIp')} {t('settings-page.active', { timeAgo: timeAgo(s.lastUsedAt) })}</span></span>
            <Button size="sm" variant="secondary" aria-label={s.current ? t('settings-page.signOutBrowser') : t('settings-page.revokeSession', { deviceLabel: deviceLabel(s.userAgent) })}
              onClick={() => void (async () => { if (s.current && !(await ask({ title: t('settings-page.signOutHere'), body: t('settings-page.browserYouUsingRevoking'), confirm: t('settings-page.signOut'), danger: true }))) return; await api('DELETE', `/auth/sessions/${s.id}`).then(load).catch((e) => setErr((e as Error).message)); })()}>{s.current ? t('settings-page.signOut') : t('common.revoke')}</Button>
          </li>
        ))}
      </ul><ErrorText>{err}</ErrorText>
    </Section>
  );
}

interface LoginRow { id: string; at: string; success: boolean; what: string; ip: string | null; userAgent: string | null }
function LoginHistorySection() {
  const { t } = useT();
  const [rows, setRows] = useState<LoginRow[] | null>(null);
  const [err, setErr] = useState('');
  useEffect(() => { api<LoginRow[]>('GET', '/auth/login-history').then(setRows).catch((e) => setErr((e as Error).message)); }, []);
  return (
    <Section title={t('settings-page.signHistory')} desc={t('settings-page.last50AttemptsYour')}>
      {rows === null ? <p className="text-sm text-muted">{t('common.loading')}</p> : rows.length === 0 ? <p className="text-sm text-muted">{t('settings-page.nothingRecordedYet')}</p> : (
        <ul className="divide-y divide-border" data-testid="login-history">
          {rows.map((r) => (
            <li key={r.id} className="flex items-start justify-between gap-3 py-2 text-sm">
              <span className="min-w-0"><span className={r.success ? '' : 'text-danger'}>{loginWhatLabel(r.what)}</span><span className="block truncate text-xs text-muted" title={r.userAgent ?? undefined}>{deviceLabel(r.userAgent)}{r.ip ? ` · ${r.ip}` : ''}</span></span>
              <time className="shrink-0 text-xs text-muted" dateTime={r.at} title={new Date(r.at).toLocaleString()}>{timeAgo(r.at)}</time>
            </li>
          ))}
        </ul>
      )}
      <ErrorText>{err}</ErrorText>
    </Section>
  );
}

const TABS = ['appearance', 'security', 'tokens', 'backups', 'updates'] as const;
type Tab = (typeof TABS)[number];

export default function SettingsPage() {
  const [passkeysRound, setPasskeysRound] = useState(0);
  const { can, me } = useAuth();
  const { t } = useT();
  const url = useUrlParams();
  const shown = TABS.filter((k) => (k === 'backups' ? can('backups.destinations') : k === 'updates' ? can('updates.manage') : true));
  const asked = url.get('tab') as Tab | null;
  const tab = asked && shown.includes(asked) ? asked : 'appearance';
  const columns = 'grid items-start gap-6 xl:grid-cols-2';
  const column = 'min-w-0 space-y-6';
  return (
    <div className="space-y-6">
      <header><h1 className="text-xl font-semibold">{t('settings.title')}</h1><p className="text-sm text-muted">{t('settings.subtitle')}</p></header>
      <div className="md:flex md:items-start md:gap-6 lg:block lg:space-y-6">
        <ScrollTabs label={t('settings-page.sections')} current={tab} tabs={shown.map((k) => ({ key: k, label: t(`settings-page.tab.${k}`) }))}
          onSelect={(k) => { if (k !== tab) url.only({ tab: k === 'appearance' ? null : k }); }} />
        <div className="mt-6 min-w-0 flex-1 md:mt-0">
          {tab === 'appearance' && <div className={columns}><div className={column}><AppearanceCard />{me?.isOwner && <SiteAppearanceCard />}</div><div className={column}><CategoryIconsCard /><InstallAppCard /></div></div>}
          {tab === 'security' && <div className={columns}><div className={column}><PasswordForm onPasskeysRemoved={() => setPasskeysRound((n) => n + 1)} /><TotpSection /><PasskeysCard key={passkeysRound} />{me?.isOwner && <IpPolicyCard />}</div><div className={column}><SessionsSection /><LoginHistorySection /></div></div>}
          {tab === 'tokens' && <TokensCard />}
          {tab === 'backups' && <Destinations />}
          {tab === 'updates' && <UpdatesCard />}
        </div>
      </div>
    </div>
  );
}
