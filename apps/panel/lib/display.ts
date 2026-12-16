import { DEFAULT_THEME, isLanguage, isTheme, LANGUAGES, THEMES } from '@enderite/shared';

/**
 * How the panel looks: theme, density and language. The account (and the panel's defaults) decide the theme and the
 * language; this browser only remembers the last values it used, so the page can paint correctly before anything is
 * fetched, and keeps the density, which is a matter of the screen.
 */
export type Density = 'comfortable' | 'compact';
export const THEME_KEY = 'enderite.theme';
export const DENSITY_KEY = 'enderite.density';
export const LANG_KEY = 'enderite.lang';

export const parseTheme = (v: string | null | undefined): string => (isTheme(v) ? v : DEFAULT_THEME);
export const parseDensity = (v: string | null): Density => (v === 'compact' ? 'compact' : 'comfortable');
/** "system" follows the device; a device that does not say gets the dark theme the panel always had. */
export const resolveTheme = (id: string, systemPrefersLight: boolean): string => { const t = parseTheme(id); return t === 'system' ? (systemPrefersLight ? 'light' : 'dark') : t; };
export const schemeOf = (resolvedId: string): 'dark' | 'light' => (THEMES.find((t) => t.id === resolvedId)?.scheme === 'light' ? 'light' : 'dark');
/** The account's own choice, else the panel's default. */
export const chooseTheme = (account: string | null | undefined, site: string | null | undefined): string => (isTheme(account) ? account : isTheme(site) ? site : DEFAULT_THEME);
export const chooseLanguage = (account: string | null | undefined, site: string | null | undefined): string => (isLanguage(account) ? account : isLanguage(site) ? site : 'en');

/**
 * Runs in the page head before the first paint, so the screen shows the right theme and language direction from the first
 * frame. It has to stay plain JavaScript, and everything it needs is spelled out here (it cannot import anything).
 */
export const INIT_SCRIPT = `(function(){try{var L=localStorage,e=document.documentElement;var themes=${JSON.stringify(THEMES.map((t) => t.id))},rtl=${JSON.stringify(LANGUAGES.filter((l) => l.dir === 'rtl').map((l) => l.code))},langs=${JSON.stringify(LANGUAGES.map((l) => l.code))};`
  + `var t=L.getItem('${THEME_KEY}'),d=L.getItem('${DENSITY_KEY}'),g=L.getItem('${LANG_KEY}');`
  + `if(themes.indexOf(t)<0)t='system';if(t==='system')t=(window.matchMedia&&window.matchMedia('(prefers-color-scheme: light)').matches)?'light':'dark';`
  + `e.dataset.theme=t;e.dataset.density=d==='compact'?'compact':'comfortable';`
  + `if(g&&langs.indexOf(g)>=0){e.lang=g;e.dir=rtl.indexOf(g)>=0?'rtl':'ltr';}`
  // custom CSS was removed (2026-12-08): forget what older versions kept in this browser
  + `L.removeItem('enderite.css.site');L.removeItem('enderite.css.user');`
  + `}catch(_){}})();`;

export function applyTheme(id: string, systemPrefersLight: boolean): string {
  const e = document.documentElement;
  const resolved = resolveTheme(id, systemPrefersLight);
  e.dataset.theme = resolved;
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', getComputedStyle(e).getPropertyValue('--color-bg').trim() || (schemeOf(resolved) === 'light' ? '#f6f6f8' : '#0b0b0d'));
  return resolved;
}

export function applyDensity(d: Density): void { document.documentElement.dataset.density = d; }
