import { tr, type MessageKey } from '@/lib/i18n';

/** "Chrome on Windows" from a User-Agent header. Deliberately coarse: it names what an administrator recognises, nothing more. */
export function deviceLabel(ua: string | null | undefined): string {
  if (!ua) return tr('device-lib.unknownDevice');
  const tool = /^(curl|wget|python-requests|python-httpx|Go-http-client|node|axios|okhttp|PostmanRuntime|HTTPie)\b/i.exec(ua);
  if (tool) return tr('device-lib.scriptTool', { tool: tool[1] });
  const browser = /\bEdg(?:e|A|iOS)?\//.test(ua) ? 'Edge'
    : /\bOPR\/|\bOpera\b/.test(ua) ? 'Opera'
    : /\bFirefox\/|\bFxiOS\//.test(ua) ? 'Firefox'
    : /\bSamsungBrowser\//.test(ua) ? 'Samsung Internet'
    : /Chrome\/|\bCriOS\//.test(ua) ? 'Chrome'
    : /\bSafari\//.test(ua) && /\bVersion\//.test(ua) ? 'Safari'
    : null;
  const os = /\bAndroid\b/.test(ua) ? 'Android'
    : /\b(iPhone|iPod)\b/.test(ua) ? 'iPhone'
    : /\biPad\b/.test(ua) ? 'iPad'
    : /\bWindows\b/.test(ua) ? 'Windows'
    : /\bMac OS X\b|\bMacintosh\b/.test(ua) ? 'macOS'
    : /\bCrOS\b/.test(ua) ? 'ChromeOS'
    : /\bLinux\b|\bX11\b/.test(ua) ? 'Linux'
    : null;
  if (browser && os) return tr('device-lib.browserOnOs', { browser, os });
  if (browser || os) return (browser ?? os) as string;
  return ua.length > 60 ? `${ua.slice(0, 57)}…` : ua;
}

/** The API words a sign-in attempt in English (auth.service loginHistory); these are the panel-language versions. */
const LOGIN_WHAT: Record<string, MessageKey> = {
  'signed in': 'device-lib.signedIn', 'signed in (recovery code)': 'device-lib.signedInRecovery', 'signed in (two-factor)': 'device-lib.signedInTotp',
  'signed in (passkey)': 'device-lib.signedInPasskey', 'passkey refused': 'device-lib.passkeyRefused',
  'two-factor code accepted': 'device-lib.totpAccepted', 'wrong two-factor code': 'device-lib.totpWrong', 'refused: account locked': 'device-lib.locked',
  'wrong password': 'device-lib.wrongPassword',
};
export const loginWhatLabel = (what: string): string => (LOGIN_WHAT[what] ? tr(LOGIN_WHAT[what]) : what);
