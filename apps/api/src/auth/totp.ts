import { createGuardrails, generateSecret, generateSync, generateURI, verifySync } from 'otplib';

// otplib 13 requires >= 128-bit secrets by default; secrets issued before the upgrade are 80-bit, so verification
// keeps accepting them (10 bytes). New secrets use otplib's default (160-bit).
const legacyOk = createGuardrails({ MIN_SECRET_BYTES: 10 });

export const newTotpSecret = (): string => generateSecret();
export const totpKeyUri = (label: string, issuer: string, secret: string): string => generateURI({ strategy: 'totp', issuer, label, secret });
/** Current code for a secret (used by tests). */
export const totpNow = (secret: string): string => generateSync({ strategy: 'totp', secret, guardrails: legacyOk });
/** Constant-time check of a 6-digit code, current 30 s step only. Malformed input is simply "invalid". */
export function totpCheck(token: string, secret: string): boolean {
  try { return verifySync({ strategy: 'totp', secret, token, guardrails: legacyOk }).valid; } catch { return false; }
}
