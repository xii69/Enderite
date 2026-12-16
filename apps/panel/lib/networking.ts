import { tr, type MessageKey } from '@/lib/i18n';

export const SCOPES = ['INTERNAL', 'HOST_LOCAL', 'LAN', 'PUBLIC'] as const;
export type Scope = (typeof SCOPES)[number];

const SCOPE_LABEL: Record<string, MessageKey> = {
  INTERNAL: 'network-tab.internalOnly', SHARED_NETWORK: 'network-tab.sharedNetwork', HOST_LOCAL: 'network-tab.hostOnly', LAN: 'network-tab.lan', PUBLIC: 'network-tab.public',
};
/** A port's exposure in words (an unknown value is shown as it is). */
export const scopeLabel = (scope: string) => (SCOPE_LABEL[scope] ? tr(SCOPE_LABEL[scope]!) : scope);
const SCOPE_HELP: Record<Scope, MessageKey> = {
  INTERNAL: 'network-tab.nothingPublishedHostOther',
  HOST_LOCAL: 'network-tab.published12700',
  LAN: 'network-tab.publishedNodeAddressDocker',
  PUBLIC: 'network-tab.publishedNodeAddressIntended',
};
/** What an exposure means, in one or two sentences. */
export const scopeHelp = (scope: Scope) => tr(SCOPE_HELP[scope]);

export function scopeWarning(scope: string): string | null {
  return scope === 'LAN' || scope === 'PUBLIC' ? scopeHelp(scope as Scope) : null;
}

export interface NewPortInput { label: string; containerPort: string; hostPort: string; scope: Scope }

/** Client-side mirror of the API rules, so mistakes are caught before a request (the API still enforces them). */
export function validatePort(p: NewPortInput): string | null {
  if (!p.label.trim()) return tr('network-tab.givePortLabelExample');
  if (p.label.trim().length > 40) return tr('network-tab.labelHaveMost40');
  const cp = Number(p.containerPort);
  if (!/^\d+$/.test(p.containerPort) || cp < 1 || cp > 65535) return tr('network-tab.containerPortMustNumber');
  if (p.hostPort.trim() !== '') {
    if (p.scope === 'INTERNAL') return tr('network-tab.internalPortsPublishedSo');
    const hp = Number(p.hostPort);
    if (!/^\d+$/.test(p.hostPort) || hp < 1024 || hp > 65535) return tr('network-tab.hostPortMustNumber');
  }
  return null;
}

export const validNetworkName = (n: string) => /^[a-z0-9][a-z0-9_-]{0,38}$/.test(n);
export const validAlias = (a: string) => /^[a-z0-9][a-z0-9-]{0,62}$/.test(a);

export function validSubnet(s: string): boolean {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})\/(\d{1,2})$/.exec(s);
  if (!m) return false;
  if ([m[1], m[2], m[3], m[4]].some((o) => Number(o) > 255)) return false;
  const bits = Number(m[5]);
  return bits >= 16 && bits <= 29;
}

/** "a, b ,c" → ["a","b","c"]; empty input → []. Returns an error for any name that is not a DNS label. */
export function parseAliases(input: string): { aliases: string[]; error: string | null } {
  const aliases = input.split(',').map((x) => x.trim()).filter(Boolean);
  const bad = aliases.find((a) => !validAlias(a));
  if (bad) return { aliases, error: tr('network-tab.validNameLowerCase', { bad }) };
  if (new Set(aliases).size !== aliases.length) return { aliases, error: tr('network-tab.eachNameOnlyListed') };
  return { aliases, error: null };
}
