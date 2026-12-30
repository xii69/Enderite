import { DEFAULT_LANGUAGE, isLanguage, languageInfo } from '@enderite/shared';
import type { MessageKey } from './en';
import en from './generated/en';

export type { MessageKey };
type PluralSuffix = 'zero' | 'one' | 'two' | 'few' | 'many' | 'other';
/** Any plural form (`key_few`, `key_zero`, …) of a message the English catalog has, since other languages can need more forms than English. */
type PluralKey = MessageKey extends infer K ? (K extends `${infer B}_${PluralSuffix}` ? `${B}_${PluralSuffix}` : never) : never;
export type Catalog = Partial<Record<MessageKey | PluralKey, string>>;
export type Vars = Record<string, string | number | null | undefined>;

/** The texts loaded so far. English is always there; another language is fetched when it is first shown. */
export const CATALOGS: Record<string, Catalog> = { en };
const LOADERS: Record<string, () => Promise<{ default: Record<string, string> }>> = {
  es: () => import('./generated/es'), fr: () => import('./generated/fr'), de: () => import('./generated/de'), pt: () => import('./generated/pt'),
  ru: () => import('./generated/ru'), tr: () => import('./generated/tr'), fa: () => import('./generated/fa'), ar: () => import('./generated/ar'), zh: () => import('./generated/zh'),
};
export const hasCatalog = (code: string) => code in CATALOGS;
/** Fetches a language's texts. Until it resolves (or if it cannot) the panel keeps showing the language it has. */
export async function loadCatalog(code: string): Promise<void> {
  const load = LOADERS[code];
  if (load && !hasCatalog(code)) CATALOGS[code] = (await load()).default;
}

/** Fills in {name} placeholders. A placeholder with no value is left visible, so a missing value shows up instead of being hidden. */
export function fill(text: string, vars?: Vars): string {
  if (!vars) return text;
  return text.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k] ?? '') : m));
}

export function translate(locale: string, key: MessageKey, vars?: Vars): string {
  const text = CATALOGS[locale]?.[key] ?? en[key];
  return fill(text, vars);
}

/** The text for a count: picks `key_one`, `key_few`, … by the language's own plural rule and falls back to `key_other`. */
export function translatePlural(locale: string, key: string, n: number, vars?: Vars): string {
  let form = 'other';
  try { form = new Intl.PluralRules(locale).select(n); } catch { /* an unknown locale: the general form */ }
  const cat = CATALOGS[locale] as Record<string, string | undefined> | undefined;
  const base = en as Record<string, string>;
  const text = cat?.[`${key}_${form}`] ?? cat?.[`${key}_other`] ?? base[`${key}_${form}`] ?? base[`${key}_other`] ?? key;
  return fill(text, { n, ...vars });
}

let active = DEFAULT_LANGUAGE;
/** Text for helpers that are not React components (they follow the language the page is in). Components use `t` from useT(). */
export const tr = (key: MessageKey, vars?: Vars) => translate(active, key, vars);
/** The plural form of `tr`. */
export const trn = (key: string, n: number, vars?: Vars) => translatePlural(active, key, n, vars);
/** The language the page is in right now, for helpers that are not React components (dates, "5 minutes ago"). */
export const getLocale = () => active;
export function setActiveLocale(code: string): string {
  active = isLanguage(code) ? code : DEFAULT_LANGUAGE;
  return active;
}
export const dirOf = (code: string) => languageInfo(code).dir;

/** "5 minutes ago" in the language of the page. */
export function relativeTime(iso: string | null, locale = active, now = Date.now()): string {
  if (!iso) return translate(locale, 'time.never');
  const s = Math.max(0, (now - new Date(iso).getTime()) / 1000);
  if (s < 60) return translate(locale, 'time.justNow');
  const [value, unit] = s < 3600 ? [Math.floor(s / 60), 'minute'] as const : s < 86400 ? [Math.floor(s / 3600), 'hour'] as const : [Math.floor(s / 86400), 'day'] as const;
  try { return new Intl.RelativeTimeFormat(locale, { numeric: 'always', style: 'short' }).format(-value, unit); }
  catch { return `${value} ${unit}s ago`; }
}
