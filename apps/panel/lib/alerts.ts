import { tr } from '@/lib/i18n';
import type { AlertKindName } from '@enderite/shared';

export const KIND_LABEL: Record<AlertKindName, string> = { WEBHOOK: 'Webhook', DISCORD: 'Discord', TELEGRAM: 'Telegram', get EMAIL() { return tr('alerts-lib.email'); } };

export interface Field { key: string; label: string; type: 'text' | 'password' | 'number' | 'checkbox' | 'url'; required?: boolean; placeholder?: string; wide?: boolean }
export const FIELDS: Record<AlertKindName, Field[]> = {
  WEBHOOK: [
    { key: 'url', get label() { return tr('alerts-lib.webhookUrl'); }, type: 'url', required: true, placeholder: 'https://example.com/hooks/enderite', wide: true },
    { key: 'secret', get label() { return tr('alerts-lib.signingSecretOptionalHmac'); }, type: 'password', wide: true },
  ],
  DISCORD: [{ key: 'url', get label() { return tr('alerts-lib.discordWebhookUrl'); }, type: 'url', required: true, placeholder: 'https://discord.com/api/webhooks/…', wide: true }],
  TELEGRAM: [
    { key: 'botToken', get label() { return tr('alerts-lib.botTokenBotfather'); }, type: 'password', required: true, placeholder: '123456789:AA…', wide: true },
    { key: 'chatId', get label() { return tr('alerts-lib.chatIdChannel'); }, type: 'text', required: true, placeholder: '-1001234567890' },
  ],
  EMAIL: [
    { key: 'host', get label() { return tr('alerts-lib.smtpHost'); }, type: 'text', required: true }, { key: 'port', get label() { return tr('alerts-lib.port'); }, type: 'number', required: true },
    { key: 'secure', get label() { return tr('alerts-lib.implicitTlsPort465'); }, type: 'checkbox' }, { key: 'user', get label() { return tr('alerts-lib.smtpUser'); }, type: 'text' }, { key: 'pass', get label() { return tr('alerts-lib.smtpPassword'); }, type: 'password' },
    { key: 'from', get label() { return tr('alerts-lib.from'); }, type: 'text', required: true, placeholder: 'Enderite <alerts@example.com>' }, { key: 'to', get label() { return tr('alerts-lib.toCommaSeparated'); }, type: 'text', required: true },
  ],
};

export const emptyConfig = (kind: AlertKindName): Record<string, string> => Object.fromEntries(FIELDS[kind].map((f) => [f.key, f.key === 'port' ? '587' : f.type === 'checkbox' ? 'false' : '']));

/** Splits the allow-list textarea into clean, unique entries (one per line or comma). */
export function parseAllowText(text: string): string[] {
  return [...new Set(text.split(/[\n,]/).map((x) => x.trim().toLowerCase()).filter(Boolean))];
}
