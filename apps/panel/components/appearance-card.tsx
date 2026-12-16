'use client';
import { FormEvent, useEffect, useState } from 'react';
import { tabLabel } from '@/lib/server-tabs';
import { LANGUAGES, SERVER_TABS, THEMES } from '@enderite/shared';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { ErrorText, Label } from '@/components/ui/input';
import { useAppearance, useT } from '@/components/appearance-provider';
import { applyDensity, DENSITY_KEY, parseDensity, type Density } from '@/lib/display';
import { languageInfo } from '@enderite/shared';
import type { MessageKey } from '@/lib/i18n';

const SELECT = 'h-9 w-full rounded-md border border-border bg-bg px-3 text-sm';
const themeName = (t: (k: MessageKey) => string, id: string) => t(`theme.${id}` as MessageKey);

function Swatches({ id }: { id: string }) {
  const sw = THEMES.find((x) => x.id === id)?.swatch;
  if (!sw) return null;
  return <span className="inline-flex overflow-hidden rounded border border-border" aria-hidden>{sw.map((c, i) => <span key={i} className="h-3.5 w-3.5" style={{ background: c }} />)}</span>;
}

/** Language, theme, first server section and density: the first three follow the account, density stays in this browser. */
export function AppearanceCard() {
  const { t } = useT();
  const { account, site, saveMine } = useAppearance();
  const [density, setDensity] = useState<Density>('comfortable');
  const [msg, setMsg] = useState(''); const [err, setErr] = useState('');
  useEffect(() => { try { setDensity(parseDensity(localStorage.getItem(DENSITY_KEY))); } catch { /* storage blocked */ } }, []);

  const change = async (p: Parameters<typeof saveMine>[0]) => { setErr(''); setMsg(''); try { await saveMine(p); setMsg(t('look.saved')); } catch (e) { setErr((e as Error).message); } };
  const pickDensity = (d: Density) => { setDensity(d); applyDensity(d); try { localStorage.setItem(DENSITY_KEY, d); } catch { /* lasts until the page closes */ } };
  const theme = account?.theme ?? '';
  const btn = (on: boolean) => `cursor-pointer rounded-md border px-3 py-2 text-sm ${on ? 'border-accent bg-accent/10' : 'border-border hover:bg-surface-2'}`;

  return (
    <Card data-testid="appearance-card">
      <h2 className="font-medium">{t('look.title')}</h2>
      <p className="mb-4 mt-0.5 text-sm text-muted">{t('look.hint')}</p>
      <div className="mb-4 max-w-xs"><Label htmlFor="look-lang">{t('look.language')}</Label>
        <select id="look-lang" className={SELECT} value={account?.language ?? ''} onChange={(e) => void change({ language: e.target.value || null })}>
          <option value="">{t('look.languageDefault', { name: languageInfo(site.defaultLanguage).name })}</option>
          {LANGUAGES.map((l) => <option key={l.code} value={l.code} lang={l.code}>{l.name}</option>)}
        </select>
        <p className="mt-1 text-xs text-muted">{t('look.languageNote')}</p>
      </div>
      <fieldset className="mb-4"><legend className="mb-1.5 text-sm">{t('look.theme')}</legend>
        <div className="flex flex-wrap gap-2" role="radiogroup" aria-label={t('look.theme')}>
          <label className={btn(theme === '')}><input type="radio" name="theme" value="" checked={theme === ''} onChange={() => void change({ theme: null })} className="sr-only" />{t('look.themeDefault', { name: themeName(t, site.defaultTheme) })}</label>
          {THEMES.map((th) => <label key={th.id} className={`${btn(theme === th.id)} inline-flex items-center gap-2`}><input type="radio" name="theme" value={th.id} checked={theme === th.id} onChange={() => void change({ theme: th.id })} className="sr-only" /><Swatches id={th.id} />{themeName(t, th.id)}</label>)}
        </div>
      </fieldset>
      <div className="mb-4 max-w-xs"><Label htmlFor="look-tab">{t('look.defaultTab')}</Label>
        <select id="look-tab" className={SELECT} value={account?.defaultTab ?? ''} onChange={(e) => void change({ defaultTab: e.target.value || null })}>
          <option value="">{t('look.defaultTabNone')}</option>
          {SERVER_TABS.filter((x) => x !== 'Overview').map((x) => <option key={x} value={x}>{tabLabel(x)}</option>)}
        </select>
        <p className="mt-1 text-xs text-muted">{t('look.defaultTabNote')}</p>
      </div>
      <fieldset className="mb-4"><legend className="mb-1.5 text-sm">{t('look.density')}</legend>
        <div className="flex flex-wrap gap-2" role="radiogroup" aria-label={t('look.density')}>
          {(['comfortable', 'compact'] as const).map((d) => <label key={d} title={t(`look.density.${d}Hint`)} className={btn(density === d)}><input type="radio" name="density" value={d} checked={density === d} onChange={() => pickDensity(d)} className="sr-only" />{t(`look.density.${d}`)}</label>)}
        </div>
      </fieldset>
      <div role="status" className="mt-2 text-xs text-ok">{msg}</div><ErrorText>{err}</ErrorText>
    </Card>
  );
}

/** The owner's defaults for everybody who has not chosen for themselves. */
export function SiteAppearanceCard() {
  const { t } = useT();
  const { site, saveSite } = useAppearance();
  const [lang, setLang] = useState(site.defaultLanguage); const [theme, setTheme] = useState(site.defaultTheme);
  const [msg, setMsg] = useState(''); const [err, setErr] = useState('');
  useEffect(() => { setLang(site.defaultLanguage); setTheme(site.defaultTheme); }, [site]);
  async function submit(e: FormEvent) {
    e.preventDefault(); setErr(''); setMsg('');
    try { await saveSite({ defaultLanguage: lang, defaultTheme: theme }); setMsg(t('look.site.saved')); } catch (x) { setErr((x as Error).message); }
  }
  return (
    <Card data-testid="site-appearance-card">
      <h2 className="font-medium">{t('look.site.title')}</h2>
      <p className="mb-4 mt-0.5 text-sm text-muted">{t('look.site.hint')}</p>
      <form onSubmit={submit} className="space-y-3" aria-label={t('look.site.title')}>
        <div className="grid gap-3 sm:grid-cols-2">
          <div><Label htmlFor="site-lang">{t('look.site.language')}</Label><select id="site-lang" className={SELECT} value={lang} onChange={(e) => setLang(e.target.value)}>{LANGUAGES.map((l) => <option key={l.code} value={l.code} lang={l.code}>{l.name}</option>)}</select></div>
          <div><Label htmlFor="site-theme">{t('look.site.theme')}</Label><select id="site-theme" className={SELECT} value={theme} onChange={(e) => setTheme(e.target.value)}>{THEMES.map((th) => <option key={th.id} value={th.id}>{themeName(t, th.id)}</option>)}</select></div>
        </div>
        <Button type="submit">{t('look.site.save')}</Button>
      </form>
      <div role="status" className="mt-2 text-xs text-ok">{msg}</div><ErrorText>{err}</ErrorText>
    </Card>
  );
}
