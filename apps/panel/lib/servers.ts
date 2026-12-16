import type { ServerDto, ServerPowerState, SoftwareType, ExposureScope } from '@enderite/shared';
import { tr } from '@/lib/i18n';

export type PowerAction = 'start' | 'stop' | 'restart' | 'kill';

/** Mirrors the API's rules (servers.service.ts `power`); the API stays authoritative. */
export function allowedPower(s: Pick<ServerDto, 'state' | 'hasJar'>): Record<PowerAction, boolean> {
  const stopped = s.state === 'OFFLINE' || s.state === 'CRASHED' || s.state === 'ERROR';
  const runningLike = s.state === 'STARTING' || s.state === 'RUNNING' || s.state === 'STOPPING';
  return { start: stopped && s.hasJar, restart: s.state === 'RUNNING' && s.hasJar, stop: s.state === 'STARTING' || s.state === 'RUNNING', kill: runningLike };
}

export const STATE_META: Record<ServerPowerState, { label: string; tone: 'ok' | 'warn' | 'bad' | 'idle' | 'busy' }> = {
  OFFLINE: { label: 'Offline', tone: 'idle' },
  STARTING: { label: 'Starting', tone: 'busy' },
  RUNNING: { label: 'Running', tone: 'ok' },
  STOPPING: { label: 'Stopping', tone: 'busy' },
  CRASHED: { label: 'Crashed', tone: 'bad' },
  INSTALLING: { label: 'Installing', tone: 'busy' },
  ERROR: { label: 'Error', tone: 'bad' },
};

/** States in which the panel should keep polling for changes. */
export const isTransient = (st: ServerPowerState) => st === 'STARTING' || st === 'STOPPING' || st === 'INSTALLING';

export const SOFTWARE_LABEL: Record<SoftwareType, string> = { VANILLA: 'Vanilla', SPIGOT: 'Spigot', PAPER: 'Paper', PURPUR: 'Purpur', LEAF: 'Leaf', FOLIA: 'Folia', VELOCITY: 'Velocity', FABRIC: 'Fabric', FORGE: 'Forge', NEOFORGE: 'NeoForge', APP: 'Java app' };

/** "Paper 1.21.4", or just "Java app" for software without a Minecraft version. */
/** The name to show: brand names stay as they are, only "Java app" is translated. */
export const softwareName = (sw: SoftwareType) => (SOFTWARE_LABEL[sw] === 'Java app' ? tr('servers-lib.javaApp') : SOFTWARE_LABEL[sw]);
export const softwareTitle = (s: { software: SoftwareType; mcVersion: string }) => `${softwareName(s.software)}${s.mcVersion ? ` ${s.mcVersion}` : ''}`;

export const SCOPES: { value: Exclude<ExposureScope, 'SHARED_NETWORK'>; readonly label: string; readonly help: string }[] = [
  { value: 'HOST_LOCAL', get label() { return tr('servers-lib.scopeHostLocal'); }, get help() { return tr('servers-lib.scopeHostLocalHelp'); } },
  { value: 'LAN', get label() { return tr('servers-lib.scopeLan'); }, get help() { return tr('servers-lib.scopeLanHelp'); } },
  { value: 'PUBLIC', get label() { return tr('servers-lib.scopePublic'); }, get help() { return tr('servers-lib.scopePublicHelp'); } },
  { value: 'INTERNAL', get label() { return tr('servers-lib.scopeInternal'); }, get help() { return tr('servers-lib.scopeInternalHelp'); } },
];

/** Docker\'s published ports bypass most host firewalls (ufw/firewalld); say so whenever exposure is wider than the host. */
export const exposesBeyondHost = (scope: string) => scope === 'LAN' || scope === 'PUBLIC';

/** What the live samples say about the memory limit; `null` fields when the daemon sent no breakdown. */
export interface MemoryReading { usedPct: number; peakPct: number; outsideHeapMb: number | null; warning: string | null; suggestedMb: number | null }
const up256 = (mb: number) => Math.ceil(mb / 256) * 256;
export function memoryReading(live: Pick<NonNullable<ServerDto['live']>, 'memoryBytes' | 'peakMemoryBytes'>, memoryMb: number, heapMb: number): MemoryReading {
  const used = live.memoryBytes / 1048576;
  const peak = Math.max(live.peakMemoryBytes ?? 0, live.memoryBytes) / 1048576;
  const usedPct = Math.round((used / memoryMb) * 100);
  const peakPct = Math.round((peak / memoryMb) * 100);
  const hot = peakPct >= 90;
  const suggestedMb = hot ? up256(Math.max(memoryMb + 256, peak * 1.15)) : null;
  return {
    usedPct, peakPct, outsideHeapMb: Math.max(0, Math.round(used - heapMb)), suggestedMb,
    warning: hot ? tr('servers-lib.peakedLimitSinceStarted', { peakPct, suggestedMb }) : null,
  };
}

export function parseFlags(text: string): string[] {
  return text.split(/\s+/).map((f) => f.trim()).filter(Boolean);
}

/** `server.properties` lines from a free-text `key=value` area; returns the first problem, if any. */
export function parseProperties(text: string): { props: Record<string, string>; error?: string } {
  const props: Record<string, string> = {};
  for (const [i, raw] of text.split('\n').entries()) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq < 1) return { props, error: tr('servers-lib.lineExpectedKeyValue', { value: i + 1 }) };
    const k = line.slice(0, eq).trim();
    if (!/^[A-Za-z0-9._-]{1,64}$/.test(k)) return { props, error: tr('servers-lib.lineInvalidPropertyName', { value: i + 1, k }) };
    props[k] = line.slice(eq + 1).trim();
  }
  return { props };
}

export type ServerSortKey = 'manual' | 'name' | 'state' | 'software' | 'memory' | 'cpu';
export const SORT_LABEL: Record<ServerSortKey, string> = { manual: 'My order', name: 'Name', state: 'Status', software: 'Software', memory: 'Memory use', cpu: 'CPU use' };

const STATE_RANK: Record<ServerPowerState, number> = { CRASHED: 0, ERROR: 1, RUNNING: 2, STARTING: 3, STOPPING: 4, INSTALLING: 5, OFFLINE: 6 };

/** A view-only sort of the list (the saved order is untouched). 'manual' keeps the order the API sent. */
export function sortServers<T extends Pick<ServerDto, 'name' | 'state' | 'software' | 'mcVersion' | 'live'>>(items: readonly T[], key: ServerSortKey): T[] {
  const out = [...items];
  if (key === 'manual') return out;
  const byName = (a: T, b: T) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' });
  const live = (s: T, f: 'memoryBytes' | 'cpuPercent') => (s.live ? Number(s.live[f] ?? 0) : -1);
  const cmp: Record<Exclude<ServerSortKey, 'manual'>, (a: T, b: T) => number> = {
    name: byName,
    state: (a, b) => STATE_RANK[a.state] - STATE_RANK[b.state] || byName(a, b),
    software: (a, b) => SOFTWARE_LABEL[a.software].localeCompare(SOFTWARE_LABEL[b.software]) || b.mcVersion.localeCompare(a.mcVersion, undefined, { numeric: true }) || byName(a, b),
    memory: (a, b) => live(b, 'memoryBytes') - live(a, 'memoryBytes') || byName(a, b),
    cpu: (a, b) => live(b, 'cpuPercent') - live(a, 'cpuPercent') || byName(a, b),
  };
  return out.sort(cmp[key]);
}

/** Moves the item at `from` so it ends up at index `to` (the same result as dragging it there). */
export function moveItem<T>(list: readonly T[], from: number, to: number): T[] {
  if (from === to || from < 0 || to < 0 || from >= list.length || to >= list.length) return [...list];
  const out = [...list];
  const [it] = out.splice(from, 1);
  out.splice(to, 0, it as T);
  return out;
}

/** used/limit as a whole percentage clamped to 0–100, or null when there is nothing to compare. */
export function usagePercent(used: number | undefined, limit: number | undefined): number | null {
  if (used === undefined || !limit || limit <= 0 || !Number.isFinite(used)) return null;
  return Math.min(100, Math.max(0, Math.round((used / limit) * 100)));
}

const SYSPROP = /^-D([A-Za-z0-9_.-]{1,100})=(.*)$/;
/** Splits JVM flags into -Dname=value system properties and everything else (kept in order). */
export function splitSysProps(flags: readonly string[]): { props: Array<[string, string]>; other: string[] } {
  const props: Array<[string, string]> = [];
  const other: string[] = [];
  for (const f of flags) {
    const m = SYSPROP.exec(f);
    if (m) props.push([m[1] as string, m[2] as string]); else other.push(f);
  }
  return { props, other };
}
/** The inverse of splitSysProps; empty names are dropped and a later property with the same name replaces an earlier one. */
export function joinSysProps(props: ReadonlyArray<readonly [string, string]>, other: readonly string[]): string[] {
  const m = new Map<string, string>();
  for (const [k, v] of props) if (k.trim()) m.set(k.trim(), v.trim());
  return [...other, ...[...m].map(([k, v]) => `-D${k}=${v}`)];
}
/** Checks an environment variable list the way the API does; returns the first problem or null. */
const FORBIDDEN_ENV = new Set(['LD_PRELOAD', 'LD_LIBRARY_PATH', 'JAVA_TOOL_OPTIONS', 'JDK_JAVA_OPTIONS', '_JAVA_OPTIONS', 'JAVA_OPTS', 'CLASSPATH', 'PATH', 'LD_AUDIT']);
export function envProblem(rows: ReadonlyArray<readonly [string, string]>): string | null {
  const seen = new Set<string>();
  for (const [k, v] of rows) {
    if (!k && !v) continue;
    if (!/^[A-Z_][A-Z0-9_]{0,63}$/.test(k)) return tr('servers-lib.useCapitalLettersDigits', { k });
    if (FORBIDDEN_ENV.has(k)) return tr('servers-lib.cannotSetCouldInject', { k });
    if (!/^[A-Za-z0-9_./:@+,=-]{0,256}$/.test(v)) return tr('servers-lib.valueMayOnlyContain', { k });
    if (seen.has(k)) return tr('servers-lib.appearsTwice', { k });
    seen.add(k);
  }
  return rows.filter(([k]) => k).length > 20 ? tr('servers-lib.most20Variables') : null;
}

// ───────────── tags ─────────────
export const MAX_TAGS = 8;
export const MAX_TAG_LENGTH = 24;
const TAG = /^[\p{L}\p{N}][\p{L}\p{N} _.-]*$/u;
/** The same rules as the API (it has the last word): trims, drops blanks and case-insensitive duplicates. */
export function cleanTags(input: readonly string[]): { tags: string[] } | { error: string } {
  const out: string[] = []; const seen = new Set<string>();
  for (const raw of input) {
    const t = raw.trim().replace(/\s+/g, ' ');
    if (!t) continue;
    if (t.length > MAX_TAG_LENGTH) return { error: tr('servers-lib.tagHasMostCharacters', { maxTagLength: MAX_TAG_LENGTH }) };
    if (!TAG.test(t)) return { error: tr('servers-lib.useLettersDigitsSpaces', { t }) };
    if (seen.has(t.toLowerCase())) continue;
    seen.add(t.toLowerCase()); out.push(t);
  }
  return out.length > MAX_TAGS ? { error: tr('servers-lib.mostTags', { maxTags: MAX_TAGS }) } : { tags: out };
}
/** Every tag in use, most used first, for the filter. */
export function tagCounts(servers: ReadonlyArray<{ tags: string[] }>): Array<{ tag: string; count: number }> {
  const m = new Map<string, { tag: string; count: number }>();
  for (const s of servers) for (const t of s.tags) { const k = t.toLowerCase(); const e = m.get(k); if (e) e.count++; else m.set(k, { tag: t, count: 1 }); }
  return [...m.values()].sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
}
