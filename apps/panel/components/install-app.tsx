'use client';
import { useEffect, useState, useSyncExternalStore } from 'react';
import { Download, Smartphone, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { detectEnv, installGuidance, installSnapshot, promptInstall, serverInstallSnapshot, shouldOfferBanner, startInstallWatch, subscribeInstall, type Env } from '@/lib/install-app';
import { useT } from '@/components/appearance-provider';

const DISMISSED_KEY = 'enderite.install-banner.dismissed';

/** What the browser says about installing, read after the page is shown (never during the server render). */
function useInstall() {
  const state = useSyncExternalStore(subscribeInstall, installSnapshot, () => serverInstallSnapshot);
  const [env, setEnv] = useState<Env | null>(null);
  useEffect(() => {
    startInstallWatch();
    setEnv(detectEnv(navigator.userAgent, navigator.platform, navigator.maxTouchPoints, window.isSecureContext));
  }, []);
  return { ...state, env };
}

/** Settings card: always says how to install on this device, and has the Install button when the browser allows one. */
export function InstallAppCard() {
  const { t } = useT();
  const { canPrompt, installed, env } = useInstall();
  const [outcome, setOutcome] = useState('');
  if (!env) return null;
  const guide = installGuidance(env, canPrompt, installed);
  return (
    <Card data-testid="install-card">
      <h2 className="flex items-center gap-2 font-medium"><Smartphone size={16} aria-hidden />{t('install-card.installEnderiteApp')}</h2>
      <p className="mb-3 mt-0.5 text-sm text-muted">{t('install-card.openEnderiteItsOwn')}</p>
      {installed ? (
        <p className="text-sm text-emerald-400" data-testid="install-state">{t('install-card.enderiteRunningAppDevice')}</p>
      ) : (
        <div className="space-y-3" data-testid="install-state">
          {canPrompt && <Button data-testid="install-button" onClick={() => void promptInstall().then((o) => setOutcome(o === 'accepted' ? t('install-card.installing') : o === 'dismissed' ? t('install-card.installedYouPressButton') : t('install-card.browserDidOfferInstall')))}><Download size={14} className="mr-1.5 inline" aria-hidden />{t('install-card.installApp')}</Button>}
          {outcome && <p className="text-sm text-muted" role="status">{outcome}</p>}
          {guide && (
            <div>
              <p className="text-sm font-medium">{guide.title}</p>
              <ol className="mt-1 list-decimal space-y-1 pl-5 text-sm text-muted">{guide.steps.map((s) => <li key={s}>{s}</li>)}</ol>
              {guide.note && <p className="mt-2 text-xs text-muted">{guide.note}</p>}
            </div>
          )}
        </div>
      )}
    </Card>
  );
}

/** A slim offer at the top of the panel. Only where the browser can show its own install dialog; dismissed for 30 days. */
export function InstallBanner() {
  const { t } = useT();
  const { canPrompt, installed } = useInstall();
  const [dismissedAt, setDismissedAt] = useState<number | null>(null);
  const [ready, setReady] = useState(false);
  useEffect(() => {
    try { const v = localStorage.getItem(DISMISSED_KEY); setDismissedAt(v ? Number(v) : null); } catch { /* storage can be blocked: the banner then shows each visit */ }
    setReady(true);
  }, []);
  if (!ready || !shouldOfferBanner(canPrompt, installed, dismissedAt, Date.now())) return null;
  const dismiss = () => { const now = Date.now(); setDismissedAt(now); try { localStorage.setItem(DISMISSED_KEY, String(now)); } catch { /* see above */ } };
  return (
    <div className="mb-4 flex items-center gap-3 rounded-lg border border-border bg-surface px-3 py-2 text-sm" role="region" aria-label={t('install-card.installApp2')} data-testid="install-banner">
      <Smartphone size={16} className="shrink-0 text-accent" aria-hidden />
      <span className="min-w-0 flex-1">{t('install-card.installEnderiteAppDevice')}</span>
      <Button size="sm" data-testid="install-banner-button" onClick={() => void promptInstall()}>{t('install-card.install')}</Button>
      <button onClick={dismiss} className="rounded-md p-1.5 text-muted hover:bg-surface-2 hover:text-fg" aria-label={t('install-card.now')} data-testid="install-banner-dismiss"><X size={14} /></button>
    </div>
  );
}
