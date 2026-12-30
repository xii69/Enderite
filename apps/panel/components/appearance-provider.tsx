'use client';
import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { languageInfo, type CategoryIcons } from '@enderite/shared';
import { api } from '@/lib/api';
import { applyTheme, chooseLanguage, chooseTheme, LANG_KEY, THEME_KEY } from '@/lib/display';
import { hasCatalog, loadCatalog, setActiveLocale, translate, translatePlural, type MessageKey, type Vars } from '@/lib/i18n';

export interface SiteAppearance { defaultLanguage: string; defaultTheme: string }
export interface AccountAppearance { language: string | null; theme: string | null; defaultTab: string | null; categoryIcons: CategoryIcons }
type Patch = Partial<AccountAppearance>;

interface Ctx {
  locale: string; dir: 'ltr' | 'rtl'; theme: string;
  t: (key: MessageKey, vars?: Vars) => string;
  tn: (key: string, n: number, vars?: Vars) => string;
  site: SiteAppearance; account: AccountAppearance | null;
  /** Called when the signed-in account is known (or null after signing out). */
  adopt: (a: AccountAppearance | null) => void;
  saveMine: (p: Patch) => Promise<void>;
  saveSite: (p: Partial<SiteAppearance>) => Promise<void>;
}

const NO_SITE: SiteAppearance = { defaultLanguage: 'en', defaultTheme: 'system' };
const Appearance = createContext<Ctx>({
  locale: 'en', dir: 'ltr', theme: 'system', t: (k, v) => translate('en', k, v), tn: (k, n, v) => translatePlural('en', k, n, v),
  site: NO_SITE, account: null, adopt: () => undefined, saveMine: async () => undefined, saveSite: async () => undefined,
});
export const useAppearance = () => useContext(Appearance);
/** The translation helpers for components. */
export const useT = () => { const { t, tn, locale, dir } = useContext(Appearance); return { t, tn, locale, dir }; };

const stored = (k: string): string | null => { try { return localStorage.getItem(k); } catch { return null; } };
const remember = (k: string, v: string) => { try { if (v) localStorage.setItem(k, v); else localStorage.removeItem(k); } catch { /* storage blocked: the choice still applies to this page */ } };
// ask for the texts of this browser's language as soon as the page's code runs, not after the first render
if (typeof window !== 'undefined') void loadCatalog(stored(LANG_KEY) ?? 'en').catch(() => undefined);

/**
 * Holds the language and theme in force. It starts from what this browser used last (the page head script has
 * already painted that), then follows the panel's defaults and, once signed in, the account's own choices.
 */
export function AppearanceProvider({ children }: { children: React.ReactNode }) {
  const [site, setSite] = useState<SiteAppearance>(NO_SITE);
  const [account, setAccount] = useState<AccountAppearance | null>(null);
  const [last, setLast] = useState<{ lang: string | null; theme: string | null }>({ lang: null, theme: null });

  useEffect(() => {
    setLast({ lang: stored(LANG_KEY), theme: stored(THEME_KEY) });
    api<SiteAppearance>('GET', '/appearance').then((s) => { setSite({ defaultLanguage: s.defaultLanguage, defaultTheme: s.defaultTheme }); }, () => undefined);
  }, []);

  // until the account is known (and on the sign-in page) the browser's last values stand in for the account's, so a reload does not flash the default
  const wanted = chooseLanguage(account?.language, account ? site.defaultLanguage : last.lang ?? site.defaultLanguage);
  // a language's texts are fetched when first needed; until they arrive the page stays in the one it was showing
  const [fetched, setFetched] = useState('en');
  const locale = hasCatalog(wanted) ? wanted : fetched;
  useEffect(() => {
    let stale = false;
    loadCatalog(wanted).then(() => { if (!stale) setFetched(wanted); }, () => undefined);
    return () => { stale = true; };
  }, [wanted]);
  const theme = chooseTheme(account?.theme, account ? site.defaultTheme : last.theme ?? site.defaultTheme);
  const dir = languageInfo(locale).dir;
  const resolved = account !== null;
  // set during render, not only in an effect, so helpers that use `tr` (lib/*) already speak the new language in this render
  setActiveLocale(locale);

  useEffect(() => {
    setActiveLocale(locale);
    const e = document.documentElement; e.lang = locale; e.dir = dir;
    // only once the account is known: before that `locale` is a stand-in and would overwrite what the browser remembers
    if (resolved) remember(LANG_KEY, wanted);
  }, [locale, dir, resolved, wanted]);

  useEffect(() => {
    const mq = window.matchMedia('(prefers-color-scheme: light)');
    const on = () => applyTheme(theme, mq.matches);
    on(); if (resolved) remember(THEME_KEY, theme);
    if (theme !== 'system') return;
    mq.addEventListener('change', on); return () => mq.removeEventListener('change', on);
  }, [theme, resolved]);

  const t = useCallback((key: MessageKey, vars?: Vars) => translate(locale, key, vars), [locale]);
  const tn = useCallback((key: string, n: number, vars?: Vars) => translatePlural(locale, key, n, vars), [locale]);
  const saveMine = useCallback(async (p: Patch) => { setAccount(await api<AccountAppearance>('PUT', '/auth/preferences', p)); }, []);
  const saveSite = useCallback(async (p: Partial<SiteAppearance>) => {
    const s = await api<SiteAppearance>('PUT', '/settings/appearance', p);
    setSite({ defaultLanguage: s.defaultLanguage, defaultTheme: s.defaultTheme });
  }, []);
  const value = useMemo<Ctx>(() => ({ locale, dir, theme, t, tn, site, account, adopt: setAccount, saveMine, saveSite }), [locale, dir, theme, t, tn, site, account, saveMine, saveSite]);
  return <Appearance.Provider value={value}>{children}</Appearance.Provider>;
}
