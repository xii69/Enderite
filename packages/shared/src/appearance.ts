/**
 * Languages and themes: what an account and the whole panel may choose. The API checks every value with these
 * functions and the panel uses the same ones, so the two cannot disagree.
 */

export interface LanguageInfo {
  code: string;
  /** The language's own name, shown in the picker whatever language the panel is in */
  name: string;
  /** English name, for search and for documentation */
  english: string;
  dir: 'ltr' | 'rtl';
}

export const LANGUAGES: readonly LanguageInfo[] = [
  { code: 'en', name: 'English', english: 'English', dir: 'ltr' },
  { code: 'es', name: 'Español', english: 'Spanish', dir: 'ltr' },
  { code: 'fr', name: 'Français', english: 'French', dir: 'ltr' },
  { code: 'de', name: 'Deutsch', english: 'German', dir: 'ltr' },
  { code: 'pt', name: 'Português', english: 'Portuguese', dir: 'ltr' },
  { code: 'ru', name: 'Русский', english: 'Russian', dir: 'ltr' },
  { code: 'tr', name: 'Türkçe', english: 'Turkish', dir: 'ltr' },
  { code: 'fa', name: 'فارسی', english: 'Persian', dir: 'rtl' },
  { code: 'ar', name: 'العربية', english: 'Arabic', dir: 'rtl' },
  { code: 'zh', name: '简体中文', english: 'Chinese (Simplified)', dir: 'ltr' },
];
export const DEFAULT_LANGUAGE = 'en';
export const isLanguage = (v: unknown): v is string => typeof v === 'string' && LANGUAGES.some((l) => l.code === v);
export const languageInfo = (code: string): LanguageInfo => LANGUAGES.find((l) => l.code === code) ?? LANGUAGES[0]!;

export interface ThemeInfo {
  id: string;
  name: string;
  /** "system" follows the device's light or dark setting; the others are fixed */
  scheme: 'system' | 'dark' | 'light';
  /** Background, surface and accent colours, for the preview chips in the picker (the real values live in the panel's CSS) */
  swatch?: [string, string, string];
}

export const THEMES: readonly ThemeInfo[] = [
  { id: 'system', name: 'Follow the device', scheme: 'system' },
  { id: 'dark', name: 'Dark', scheme: 'dark', swatch: ['#0b0b0d', '#111114', '#3b82f6'] },
  { id: 'light', name: 'Light', scheme: 'light', swatch: ['#f6f6f8', '#ffffff', '#2563eb'] },
  { id: 'midnight', name: 'Midnight', scheme: 'dark', swatch: ['#050816', '#0b1226', '#7c9cff'] },
  { id: 'nord', name: 'Nord', scheme: 'dark', swatch: ['#2e3440', '#3b4252', '#88c0d0'] },
  { id: 'dracula', name: 'Dracula', scheme: 'dark', swatch: ['#1e1f29', '#282a36', '#bd93f9'] },
  { id: 'forest', name: 'Forest', scheme: 'dark', swatch: ['#0c1410', '#121d17', '#4ade80'] },
  { id: 'sunset', name: 'Sunset', scheme: 'dark', swatch: ['#170f12', '#211519', '#fb923c'] },
  { id: 'solarized', name: 'Solarized light', scheme: 'light', swatch: ['#fdf6e3', '#fffaf0', '#268bd2'] },
  { id: 'paper', name: 'Paper', scheme: 'light', swatch: ['#faf7f2', '#ffffff', '#b45309'] },
  { id: 'contrast', name: 'High contrast', scheme: 'dark', swatch: ['#000000', '#0a0a0a', '#ffd400'] },
];
export const DEFAULT_THEME = 'system';
export const isTheme = (v: unknown): v is string => typeof v === 'string' && THEMES.some((t) => t.id === v);

/** The sections of a server's page, in the order they are shown. Overview is what opens when nothing else is chosen. */
export const SERVER_TABS = ['Overview', 'Console', 'Players', 'Worlds', 'Files', 'Shell', 'Config', 'Plugins', 'Backups', 'Schedules', 'Network', 'Monitoring', 'Installation', 'Settings', 'Activity'] as const;
export type ServerTab = (typeof SERVER_TABS)[number];
export const isServerTab = (v: unknown): v is ServerTab => typeof v === 'string' && (SERVER_TABS as readonly string[]).includes(v);
