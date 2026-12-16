/**
 * server.properties parsing and editing that keeps the file intact: comments, blank lines, key order and unknown
 * keys survive a round trip, and only the keys the administrator changed are rewritten.
 */
import { tr } from '@/lib/i18n';

export interface PropLine { kind: 'comment' | 'blank' | 'prop'; raw: string; key?: string; value?: string }

export function parseLines(text: string): PropLine[] {
  const out: PropLine[] = [];
  const lines = text.split(/\r?\n/);
  if (lines[lines.length - 1] === '') lines.pop();
  for (const raw of lines) {
    const t = raw.trim();
    if (!t) { out.push({ kind: 'blank', raw }); continue; }
    if (t.startsWith('#') || t.startsWith('!')) { out.push({ kind: 'comment', raw }); continue; }
    const m = /^([^=:\s][^=:]*?)\s*[=:]\s*(.*)$/.exec(raw.trimStart());
    if (!m) { out.push({ kind: 'comment', raw }); continue; } // preserve anything we cannot interpret
    out.push({ kind: 'prop', raw, key: m[1]!, value: m[2] ?? '' });
  }
  return out;
}

export function toMap(lines: PropLine[]): Record<string, string> {
  const m: Record<string, string> = {};
  for (const l of lines) if (l.kind === 'prop') m[l.key!] = l.value!;
  return m;
}

/** Sets values, rewriting existing lines in place and appending new keys at the end. Returns the new file text. */
export function applyChanges(text: string, changes: Record<string, string>): string {
  const lines = parseLines(text);
  const pending = new Map(Object.entries(changes));
  const out = lines.map((l) => {
    if (l.kind === 'prop' && pending.has(l.key!)) {
      const v = pending.get(l.key!)!;
      pending.delete(l.key!);
      return `${l.key}=${escapeValue(v)}`;
    }
    return l.raw;
  });
  for (const [k, v] of pending) out.push(`${k}=${escapeValue(v)}`);
  return out.join('\n') + '\n';
}

/** Values are single-line; newlines would let one value inject another property. */
export const escapeValue = (v: string) => v.replace(/\r?\n/g, ' ');

export type Field =
  | { key: string; label: string; help?: string; type: 'text' | 'seed'; default: string }
  | { key: string; label: string; help?: string; type: 'number'; default: string; min: number; max: number }
  | { key: string; label: string; help?: string; type: 'bool'; default: 'true' | 'false'; warn?: string }
  | { key: string; label: string; help?: string; type: 'enum'; default: string; options: string[] };

/** Properties Enderite controls: editing them in the file would break port publishing or networking. */
export const LOCKED: Record<string, string> = {
  get 'server-port'() { return tr('properties.lockedServerPort'); },
  get 'server-ip'() { return tr('properties.lockedServerIp'); },
  get 'query.port'() { return tr('properties.lockedQueryPort'); },
  get 'rcon.port'() { return tr('properties.lockedQueryPort'); },
};

export const FIELDS: { group: string; fields: Field[] }[] = [
  { get group() { return tr('properties.groupGeneral'); }, fields: [
    { key: 'motd', get label() { return tr('properties.motd'); }, type: 'text', default: 'A Minecraft Server' },
    { key: 'max-players', get label() { return tr('properties.maxPlayers'); }, type: 'number', default: '20', min: 1, max: 2_147_483_647 },
    { key: 'gamemode', get label() { return tr('properties.gamemode'); }, type: 'enum', default: 'survival', options: ['survival', 'creative', 'adventure', 'spectator'] },
    { key: 'difficulty', get label() { return tr('properties.difficulty'); }, type: 'enum', default: 'easy', options: ['peaceful', 'easy', 'normal', 'hard'] },
    { key: 'hardcore', get label() { return tr('properties.hardcore'); }, type: 'bool', default: 'false' },
    { key: 'pvp', get label() { return tr('properties.pvp'); }, type: 'bool', default: 'true' },
    { key: 'force-gamemode', get label() { return tr('properties.forceGamemode'); }, type: 'bool', default: 'false' },
  ] },
  { get group() { return tr('properties.groupAccess'); }, fields: [
    { key: 'white-list', get label() { return tr('properties.whiteList'); }, type: 'bool', default: 'false' },
    { key: 'enforce-whitelist', get label() { return tr('properties.enforceWhitelist'); }, type: 'bool', default: 'false' },
    { key: 'online-mode', get label() { return tr('properties.onlineMode'); }, type: 'bool', default: 'true', get warn() { return tr('properties.onlineModeWarn'); } },
    { key: 'enable-command-block', get label() { return tr('properties.enableCommandBlock'); }, type: 'bool', default: 'false' },
  ] },
  { get group() { return tr('properties.groupWorld'); }, fields: [
    { key: 'level-name', get label() { return tr('properties.levelName'); }, type: 'text', default: 'world' },
    { key: 'level-seed', get label() { return tr('properties.levelSeed'); }, type: 'seed', default: '' },
    { key: 'allow-nether', get label() { return tr('properties.allowNether'); }, type: 'bool', default: 'true' },
    { key: 'spawn-monsters', get label() { return tr('properties.spawnMonsters'); }, type: 'bool', default: 'true' },
    { key: 'spawn-animals', get label() { return tr('properties.spawnAnimals'); }, type: 'bool', default: 'true' },
    { key: 'spawn-protection', get label() { return tr('properties.spawnProtection'); }, type: 'number', default: '16', min: 0, max: 29_999_984 },
    { key: 'allow-flight', get label() { return tr('properties.allowFlight'); }, type: 'bool', default: 'false' },
  ] },
  { get group() { return tr('properties.groupPerformance'); }, fields: [
    { key: 'view-distance', get label() { return tr('properties.viewDistance'); }, type: 'number', default: '10', min: 2, max: 32 },
    { key: 'simulation-distance', get label() { return tr('properties.simulationDistance'); }, type: 'number', default: '10', min: 3, max: 32 },
  ] },
];

/** First problem with a value for this field, or null. */
export function validateField(f: Field, v: string): string | null {
  switch (f.type) {
    case 'number': {
      if (!/^-?\d+$/.test(v.trim())) return tr('properties.mustWholeNumber');
      const n = Number(v);
      return n < f.min || n > f.max ? tr('properties.mustBetween', { min: f.min, max: f.max }) : null;
    }
    case 'bool': return v === 'true' || v === 'false' ? null : tr('properties.mustTrueFalse');
    case 'enum': return f.options.includes(v) ? null : tr('properties.mustOneOf', { options: f.options.join(', ') });
    default: return /[\r\n]/.test(v) ? tr('properties.mustSingleLine') : null;
  }
}
