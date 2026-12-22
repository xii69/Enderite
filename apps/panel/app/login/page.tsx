'use client';
import { FormEvent, useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Gem, KeyRound } from 'lucide-react';
import { api, setCsrf } from '@/lib/api';
import { passkeyError, passkeySignIn, passkeysPossible } from '@/lib/passkeys';
import { Button } from '@/components/ui/button';
import { ErrorText, Input, Label } from '@/components/ui/input';
import { Card } from '@/components/ui/card';
import { useT } from '@/components/appearance-provider';

export default function LoginPage() {
  const router = useRouter();
  const { t } = useT();
  const [step, setStep] = useState<'password' | 'totp'>('password');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [useRecovery, setUseRecovery] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [passkeys, setPasskeys] = useState(false); // known only in the browser
  const [device, setDevice] = useState(false);
  const [expired, setExpired] = useState(false);
  useEffect(() => { setExpired(new URLSearchParams(window.location.search).has('expired')); setPasskeys(passkeysPossible()); }, []);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setError(''); setBusy(true);
    try {
      if (step === 'password') {
        const r = await api<{ mfaRequired: boolean; csrfToken: string }>('POST', '/auth/login', { username, password });
        setCsrf(r.csrfToken);
        if (r.mfaRequired) setStep('totp'); else router.replace('/');
      } else {
        await api('POST', '/auth/login/totp', useRecovery ? { recoveryCode: code.trim() } : { code: code.trim() });
        router.replace('/');
      }
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function withPasskey() {
    setError(''); setBusy(true); setDevice(true);
    try { setCsrf((await passkeySignIn()).csrfToken); router.replace('/'); }
    catch (err) { setError(passkeyError(err)); } finally { setBusy(false); setDevice(false); }
  }

  return (
    <main className="grid min-h-screen place-items-center px-4">
      <Card className="w-full max-w-sm p-7">
        <div className="mb-6 flex items-center gap-2.5">
          <span className="grid h-9 w-9 place-items-center rounded-lg bg-accent/15 text-accent"><Gem size={18} aria-hidden /></span>
          <div>
            <h1 className="text-lg font-semibold leading-tight">Enderite</h1>
            <p className="text-xs text-muted">{t('login.subtitle')}</p>
          </div>
        </div>
        {expired && !error && <p role="status" className="mb-4 rounded-md border border-border bg-surface-2 px-3 py-2 text-xs text-muted">{t('login.expired')}</p>}
        <form onSubmit={submit} className="space-y-4" aria-label={t('login.form')}>
          {step === 'password' ? (
            <>
              <div><Label htmlFor="u">{t('login.username')}</Label><Input id="u" autoComplete="username" autoFocus required value={username} onChange={(e) => setUsername(e.target.value)} /></div>
              <div><Label htmlFor="p">{t('login.password')}</Label><Input id="p" type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} /></div>
            </>
          ) : (
            <div>
              <Label htmlFor="c">{useRecovery ? t('login.recovery') : t('login.code')}</Label>
              <Input id="c" inputMode={useRecovery ? 'text' : 'numeric'} autoComplete="one-time-code" autoFocus required value={code} onChange={(e) => setCode(e.target.value)} placeholder={useRecovery ? 'xxxxxxxxxx' : '123456'} />
              <button type="button" className="mt-2 text-xs text-accent hover:underline" onClick={() => { setUseRecovery(!useRecovery); setCode(''); }}>
                {useRecovery ? t('login.useCode') : t('login.useRecovery')}
              </button>
            </div>
          )}
          <ErrorText>{error}</ErrorText>
          <Button type="submit" className="w-full" disabled={busy}>{busy && !device ? t('login.wait') : step === 'password' ? t('login.signIn') : t('login.verify')}</Button>
        </form>
        {passkeys && step === 'password' && (
          <>
            <p className="my-4 flex items-center gap-3 text-xs text-muted before:h-px before:flex-1 before:bg-border after:h-px after:flex-1 after:bg-border">{t('passkeys.or')}</p>
            <Button type="button" variant="secondary" className="w-full" disabled={busy} onClick={() => void withPasskey()}><KeyRound size={15} aria-hidden />{device ? t('passkeys.device') : t('passkeys.signIn')}</Button>
          </>
        )}
      </Card>
    </main>
  );
}
