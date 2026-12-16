import { tr } from '@/lib/i18n';

/** The most clients a managed MariaDB lets in at once (its max_connections). Mirrors the API and the daemon. */
export const MAX_CONNECTIONS_MIN = 10;
export const MAX_CONNECTIONS_MAX = 10_000;
/** What a new instance gets; instances made before the setting existed run with MariaDB's own 151. */
export const MAX_CONNECTIONS_NEW = 500;
export const MAX_CONNECTIONS_MARIADB_OWN = 151;

export type ParsedConnections = { ok: true; value: number } | { ok: false; error: string };

/** Reads what was typed in the field. Only whole numbers in range are accepted; nothing is rounded for the user. */
export function parseMaxConnections(text: string): ParsedConnections {
  const t = text.trim();
  if (!/^\d+$/.test(t)) return { ok: false, error: tr('db-conn.enterWholeNumberFrom', { maxConnectionsMin: MAX_CONNECTIONS_MIN, maxConnectionsMax: MAX_CONNECTIONS_MAX.toLocaleString('en-US') }) };
  const n = Number(t);
  if (n < MAX_CONNECTIONS_MIN || n > MAX_CONNECTIONS_MAX) return { ok: false, error: tr('db-conn.limitMustBetween', { maxConnectionsMin: MAX_CONNECTIONS_MIN, maxConnectionsMax: MAX_CONNECTIONS_MAX.toLocaleString('en-US') }) };
  return { ok: true, value: n };
}

/** How the stored value reads on the page. */
export function describeMaxConnections(n: number | null): string {
  return n == null ? tr('db-conn.mariadbSOwnDefault', { maxConnectionsMariadbOwn: MAX_CONNECTIONS_MARIADB_OWN }) : `${n.toLocaleString('en-US')}`;
}
