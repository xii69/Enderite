import { tr } from '@/lib/i18n';

// Offering "install Enderite as an app" (a web app, see app/manifest.ts and public/sw.js). Chromium browsers (Chrome, Edge,
// Opera, Brave, Samsung Internet; desktop and Android) hand the page an install prompt that it can show on a button.
// Safari (iPhone, iPad, Mac) has no such prompt and Firefox for computers has no install at all, so there the panel can only
// say where the browser's own menu has it. Nothing here is guessed from the network: it reads the browser's own report.

export type Os = 'ios' | 'android' | 'windows' | 'macos' | 'linux' | 'chromeos' | 'other';
export type Browser = 'chrome' | 'edge' | 'opera' | 'samsung' | 'firefox' | 'safari' | 'other';
export interface Env { os: Os; browser: Browser; secure: boolean; inApp: boolean }

/** What the page can read about the browser. `touchPoints` tells an iPad (which sends a Mac user agent) from a Mac. */
export function detectEnv(ua: string, platform: string, touchPoints: number, secure: boolean): Env {
  const ios = /iPhone|iPad|iPod/.test(ua) || (platform === 'MacIntel' && touchPoints > 1);
  const os: Os = ios ? 'ios' : /Android/.test(ua) ? 'android' : /CrOS/.test(ua) ? 'chromeos' : /Windows/.test(ua) ? 'windows' : /Mac OS X|Macintosh/.test(ua) ? 'macos' : /Linux|X11/.test(ua) ? 'linux' : 'other';
  let browser: Browser = 'other';
  if (/CriOS/.test(ua)) browser = 'chrome';
  else if (/EdgiOS|EdgA|Edg\//.test(ua)) browser = 'edge';
  else if (/FxiOS/.test(ua)) browser = 'firefox';
  else if (/OPiOS|OPR\/|Opera/.test(ua)) browser = 'opera';
  else if (/SamsungBrowser/.test(ua)) browser = 'samsung';
  else if (/Firefox\//.test(ua)) browser = 'firefox';
  else if (/Chrome\/|Chromium\//.test(ua)) browser = 'chrome';
  else if (/Safari\//.test(ua) && /Version\//.test(ua)) browser = 'safari';
  // A page shown inside another app (a chat or social app) cannot be installed from there.
  const inApp = /; wv\)|FBAN|FBAV|Instagram|MicroMessenger|Line\/|Telegram|Snapchat|TikTok/i.test(ua) || (ios && /AppleWebKit/.test(ua) && !/Safari\//.test(ua) && !/CriOS|EdgiOS|FxiOS|OPiOS/.test(ua));
  return { os, browser, secure, inApp };
}

export interface Guidance { title: string; steps: string[]; note?: string }

/**
 * What to tell the person. `hasPrompt` means the browser gave the page its install prompt, so a button works; the steps
 * are then only the fallback. Returns null when there is nothing to say (already installed).
 */
export function installGuidance(env: Env, hasPrompt: boolean, installed: boolean): Guidance | null {
  if (installed) return null;
  if (!env.secure) {
    return { title: tr('install-app.addressCannotInstalled'), steps: [tr('install-app.browsersOnlyInstallWeb'), tr('install-app.openPanelThroughIts')] };
  }
  if (hasPrompt) return { title: tr('install-app.installEnderite'), steps: [tr('install-app.pressInstallButtonBrowser')] };
  if (env.os === 'ios') {
    const steps = [
      ...(env.inApp ? [tr('install-app.pageOpenInsideAnother')] : []),
      tr('install-app.tapShareButtonSquare'),
      tr('install-app.scrollDownTapAdd'),
      tr('install-app.leaveOpenWebApp'),
    ];
    return { title: tr('install-app.addEnderiteYourHome'), steps, note: tr('install-app.needsIosIpados16') };
  }
  if (env.os === 'macos' && env.browser === 'safari') {
    return { title: tr('install-app.addEnderiteYourDock'), steps: [tr('install-app.menuBarChooseFile'), tr('install-app.checkNamePressAdd')], note: tr('install-app.needsSafari17Macos') };
  }
  if (env.browser === 'firefox' && env.os !== 'android') {
    return { title: tr('install-app.installFromAnotherBrowser'), steps: [tr('install-app.firefoxComputerMayOffer'), tr('install-app.openPageChromeEdge')] };
  }
  if (env.inApp) {
    return { title: tr('install-app.openYourBrowserFirst'), steps: [tr('install-app.pageOpenInsideAnother2'), tr('install-app.openChromeEdgeSafari')] };
  }
  if (env.os === 'android') {
    const where = env.browser === 'samsung' ? tr('install-app.openMenuChooseAdd') : tr('install-app.openBrowserMenuChoose');
    return { title: tr('install-app.installEnderite'), steps: [where, tr('install-app.confirmEnderiteAppearsYour')], note: tr('install-app.ifMenuHasNeither') };
  }
  if (env.browser === 'chrome' || env.browser === 'edge' || env.browser === 'opera') {
    return { title: tr('install-app.installEnderite'), steps: [tr('install-app.lookInstallIconScreen'), tr('install-app.openBrowserMenuChoose2')], note: tr('install-app.browserHidesChoiceOnce') };
  }
  return { title: tr('install-app.installFromYourBrowser'), steps: [tr('install-app.lookBrowserSMenu'), tr('install-app.ifHasNoneOpen')] };
}

/** The banner is offered again after this long when it was dismissed. */
export const BANNER_PAUSE_MS = 30 * 24 * 60 * 60 * 1000;

/** True when the banner may show: a native prompt exists, the app is not installed, and it was not dismissed recently. */
export function shouldOfferBanner(canPrompt: boolean, installed: boolean, dismissedAt: number | null, now: number): boolean {
  if (!canPrompt || installed) return false;
  if (dismissedAt != null && Number.isFinite(dismissedAt) && now - dismissedAt < BANNER_PAUSE_MS && now >= dismissedAt) return false;
  return true;
}

// ---------------------------------------------------------------- the browser's install prompt, kept for the whole visit

interface PromptEvent extends Event { prompt(): Promise<void>; userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }> }
export interface InstallState { canPrompt: boolean; installed: boolean }

let deferred: PromptEvent | null = null;
let installed = false;
let started = false;
let snapshot: InstallState = { canPrompt: false, installed: false };
const listeners = new Set<() => void>();

function publish() {
  const next = { canPrompt: deferred != null, installed };
  if (next.canPrompt === snapshot.canPrompt && next.installed === snapshot.installed) return;
  snapshot = next;
  listeners.forEach((l) => l());
}

/** True when the page already runs as an installed app (its own window, no browser bar). */
export function runsAsApp(): boolean {
  if (typeof window === 'undefined') return false;
  const nav = navigator as Navigator & { standalone?: boolean };
  if (nav.standalone === true) return true;
  return ['standalone', 'minimal-ui', 'fullscreen', 'window-controls-overlay'].some((m) => window.matchMedia?.(`(display-mode: ${m})`).matches);
}

/**
 * Starts listening for the browser's install prompt. The browser sends it once, early, so this runs from the root layout
 * and keeps the event until a button uses it. Safe to call more than once.
 */
export function startInstallWatch(): void {
  if (started || typeof window === 'undefined') return;
  started = true;
  installed = runsAsApp();
  window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); deferred = e as PromptEvent; publish(); });
  window.addEventListener('appinstalled', () => { installed = true; deferred = null; publish(); });
  window.matchMedia?.('(display-mode: standalone)').addEventListener?.('change', () => { installed = runsAsApp(); publish(); });
  publish();
}

export function subscribeInstall(l: () => void): () => void { listeners.add(l); return () => { listeners.delete(l); }; }
export function installSnapshot(): InstallState { return snapshot; }
export const serverInstallSnapshot: InstallState = { canPrompt: false, installed: false };

/** Shows the browser's own install dialog. The event can be used once; after it, the browser decides whether to send another. */
export async function promptInstall(): Promise<'accepted' | 'dismissed' | 'unavailable'> {
  const ev = deferred;
  if (!ev) return 'unavailable';
  deferred = null;
  publish();
  try { await ev.prompt(); return (await ev.userChoice).outcome; } catch { return 'unavailable'; }
}

/** Test hooks: reset the module state. */
export function _resetInstallForTests(): void { deferred = null; installed = false; started = false; snapshot = { canPrompt: false, installed: false }; listeners.clear(); }
