import { browserSupportsWebAuthn, startAuthentication, startRegistration, WebAuthnError, type PublicKeyCredentialCreationOptionsJSON, type PublicKeyCredentialRequestOptionsJSON } from '@simplewebauthn/browser';
import { api } from '@/lib/api';
import { tr } from '@/lib/i18n';

const isIpAddress = (host: string) => /^\d+\.\d+\.\d+\.\d+$/.test(host) || host.startsWith('[');

/** Browsers offer passkeys only on a secure page that is opened by a name. */
export const passkeysPossible = (): boolean => typeof window !== 'undefined' && window.isSecureContext && !isIpAddress(window.location.hostname) && browserSupportsWebAuthn();

export async function passkeySignIn(): Promise<{ csrfToken: string }> {
  const optionsJSON = await api<PublicKeyCredentialRequestOptionsJSON>('POST', '/auth/passkey/options', {});
  return api('POST', '/auth/passkey/login', { response: await startAuthentication({ optionsJSON }) });
}

export async function passkeyAdd(name: string, password: string): Promise<void> {
  const optionsJSON = await api<PublicKeyCredentialCreationOptionsJSON>('POST', '/auth/passkeys/options', { password });
  await api('POST', '/auth/passkeys', { name, response: await startRegistration({ optionsJSON }) });
}

/** The browser's own errors are written for programmers; these are the ones people meet. */
export function passkeyError(e: unknown): string {
  const err = e as Error;
  if (e instanceof WebAuthnError && e.code === 'ERROR_AUTHENTICATOR_PREVIOUSLY_REGISTERED') return tr('passkeys.already');
  if (e instanceof WebAuthnError && (e.code === 'ERROR_INVALID_RP_ID' || e.code === 'ERROR_INVALID_DOMAIN') || err.name === 'SecurityError') return tr('passkeys.wrongAddress');
  if (err.name === 'NotAllowedError' || err.name === 'AbortError') return tr('passkeys.closed');
  return err.message;
}
