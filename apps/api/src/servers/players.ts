/** Pure helpers for the whitelist, operator and ban lists that Minecraft keeps as JSON files in the server folder. */

export const PLAYER_LISTS = ['whitelist', 'ops', 'bans', 'banned-ips'] as const;
export type PlayerList = (typeof PLAYER_LISTS)[number];

export const LIST_FILE: Record<PlayerList, string> = { whitelist: 'whitelist.json', ops: 'ops.json', bans: 'banned-players.json', 'banned-ips': 'banned-ips.json' };
/** The console command that adds / removes an entry while the server runs (the server then writes the file itself). */
export const LIST_COMMANDS: Record<PlayerList, { add: string; remove: string }> = {
  whitelist: { add: 'whitelist add', remove: 'whitelist remove' },
  ops: { add: 'op', remove: 'deop' },
  bans: { add: 'ban', remove: 'pardon' },
  'banned-ips': { add: 'ban-ip', remove: 'pardon-ip' },
};

export interface PlayerEntry { name: string; uuid: string | null; detail: string | null }

const NAME = /^\.?[A-Za-z0-9_]{1,16}$/; // Bedrock players joining through Geyser/Floodgate carry a leading "." (or another prefix set by the plugin)
const IPV4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;
const IPV6 = /^[0-9a-fA-F:]{2,39}$/;

/** Returns the cleaned value, or an error message. Nothing that could carry a second command or option gets through. */
export function checkValue(list: PlayerList, raw: string): { value: string } | { error: string } {
  const v = raw.trim();
  if (list === 'banned-ips') {
    const m = IPV4.exec(v);
    if (m ? [1, 2, 3, 4].every((i) => Number(m[i]) <= 255) : IPV6.test(v) && v.includes(':')) return { value: v };
    return { error: 'Enter an IPv4 or IPv6 address' };
  }
  if (!NAME.test(v)) return { error: 'A player name has 1 to 16 letters, digits or underscores (a leading dot is allowed for Bedrock players)' };
  return { value: v };
}

const obj = (x: unknown): Record<string, unknown> | null => (x && typeof x === 'object' && !Array.isArray(x) ? (x as Record<string, unknown>) : null);
const str = (x: unknown) => (typeof x === 'string' && x !== '' ? x : null);

/** Reads a list file. Unreadable or malformed content is reported, never silently shown as "empty". */
export function parseList(list: PlayerList, content: string): { entries: PlayerEntry[] } | { error: string } {
  if (content.trim() === '') return { entries: [] };
  let data: unknown;
  try { data = JSON.parse(content); } catch { return { error: `${LIST_FILE[list]} is not valid JSON; fix it in the Files tab` }; }
  if (!Array.isArray(data)) return { error: `${LIST_FILE[list]} is not a list; fix it in the Files tab` };
  const entries: PlayerEntry[] = [];
  for (const raw of data) {
    const o = obj(raw);
    if (!o) continue;
    if (list === 'banned-ips') { const ip = str(o.ip); if (ip) entries.push({ name: ip, uuid: null, detail: str(o.reason) }); continue; }
    const name = str(o.name);
    if (!name) continue;
    const detail = list === 'ops' ? (typeof o.level === 'number' ? `level ${o.level}` : null) : list === 'bans' ? str(o.reason) : null;
    entries.push({ name, uuid: str(o.uuid), detail });
  }
  return { entries };
}

/** Removes the entry for `value` (names compare case-insensitively, as Minecraft does) and keeps every other entry and field as it was. */
export function removeFromFile(list: PlayerList, content: string, value: string): { content: string; removed: boolean } {
  const data: unknown = content.trim() === '' ? [] : JSON.parse(content);
  if (!Array.isArray(data)) throw new Error('not a list');
  const key = list === 'banned-ips' ? 'ip' : 'name';
  const keep = data.filter((e) => String(obj(e)?.[key] ?? '').toLowerCase() !== value.toLowerCase());
  return { content: JSON.stringify(keep, null, 2) + '\n', removed: keep.length !== data.length };
}
