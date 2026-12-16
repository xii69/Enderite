import { tr } from '@/lib/i18n';

export type Source = 'modrinth' | 'hangar' | 'spigot';
export const SOURCES: { id: Source; label: string; readonly note: string }[] = [
  { id: 'modrinth', label: 'Modrinth', get note() { return tr('plugins-lib.noteModrinth'); } },
  { id: 'hangar', label: 'Hangar', get note() { return tr('plugins-lib.noteHangar'); } },
  { id: 'spigot', label: 'SpigotMC', get note() { return tr('plugins-lib.noteSpigot'); } },
];

export interface RepoVersion {
  versionId: string; versionName: string; channel: 'release' | 'beta' | 'alpha'; gameVersions: string[]; publishedAt: string | null; compatible: boolean;
  file: { name: string; algo: 'sha512' | 'sha256' | ''; size: number | null } | null; unavailableReason?: string;
  dependencies?: { externalId?: string; name?: string; required: boolean }[];
}

/** What installing a version will pull in or require: Modrinth dependencies install automatically, Hangar ones are only named. */
export function dependencySummary(v: Pick<RepoVersion, 'dependencies'>): { auto: number; manual: string[] } {
  const deps = (v.dependencies ?? []).filter((d) => d.required);
  return { auto: deps.filter((d) => d.externalId).length, manual: deps.filter((d) => !d.externalId).map((d) => d.name ?? 'unknown') };
}

export function compactCount(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(n >= 10_000_000 ? 0 : 1).replace(/\.0$/, '')}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(n >= 10_000 ? 0 : 1).replace(/\.0$/, '')}k`;
  return String(n);
}

export type InstallDecision = { ok: true; needsAck: boolean; needsForce: boolean } | { ok: false; reason: string };

/** What the UI must ask for before it may call the install endpoint for this version. */
export function installDecision(v: RepoVersion): InstallDecision {
  if (!v.file) return { ok: false, reason: v.unavailableReason ?? tr('plugins-lib.versionHasNoDownloadable') };
  return { ok: true, needsAck: v.file.algo === '', needsForce: !v.compatible };
}

export function checksumLabel(algo: '' | 'sha256' | 'sha512'): string { return algo ? tr('plugins-lib.algoVerified', { algo }) : tr('plugins-lib.verifiable'); }

export interface InstalledPlugin { isDependency?: boolean; fileName: string; enabled: boolean; managed: boolean; source: string; name: string; versionName: string | null; verified: boolean }

export function pluginBadge(p: InstalledPlugin): { text: string; tone: 'ok' | 'warn' | 'muted' } {
  if (!p.enabled) return { text: tr('plugins-lib.disabled'), tone: 'muted' };
  if (!p.managed) return { text: tr('plugins-lib.manual'), tone: 'muted' };
  return p.verified ? { text: tr('plugins-lib.verified'), tone: 'ok' } : { text: tr('plugins-lib.unverified'), tone: 'warn' };
}

export interface PackVersion {
  versionId: string; versionName: string; channel: 'release' | 'beta' | 'alpha'; mcVersions: string[]; loaders: string[]; publishedAt: string | null;
  file: { name: string; sha512: string; size: number | null } | null; unavailableReason?: string; problem: string | null;
}

/** Whether a modpack version can be installed now, and why not. */
export function packDecision(v: Pick<PackVersion, 'problem' | 'file' | 'unavailableReason'>, stopped: boolean): { ok: true } | { ok: false; reason: string } {
  if (v.problem) return { ok: false, reason: v.problem };
  if (!v.file) return { ok: false, reason: v.unavailableReason ?? tr('plugins-lib.noDownloadableFile') };
  if (!stopped) return { ok: false, reason: tr('plugins-lib.stopServerFirst') };
  return { ok: true };
}

// ───────────── bulk update, jar upload, config lookup ─────────────
export interface UpdateInfo { fileName: string; latestVersion: string | null; latestVersionId: string | null; updateAvailable: boolean; /** false: the jar was linked to a project without knowing which version it is */ versionKnown?: boolean }

/**
 * What "Update all" may do without asking again: managed plugins with a newer release. Spigot downloads cannot be checked against a
 * published checksum, so they need their own confirmation and are left out (and reported).
 */
export function splitUpdates(installed: Array<{ fileName: string; source: string; externalId: string | null; name: string; managed: boolean }>, updates: Record<string, UpdateInfo>) {
  const auto: Array<{ fileName: string; name: string; source: string; externalId: string; versionId: string | null; latest: string | null }> = [];
  const needsConfirm: string[] = [];
  for (const p of installed) {
    const u = updates[p.fileName];
    if (!p.managed || !p.externalId || !u?.updateAvailable) continue;
    if (p.source === 'spigot' || u.versionKnown === false) needsConfirm.push(p.name);
    else auto.push({ fileName: p.fileName, name: p.name, source: p.source, externalId: p.externalId, versionId: u.latestVersionId, latest: u.latestVersion });
  }
  return { auto, needsConfirm };
}

export const MAX_JAR_BYTES = 512 * 1024 * 1024;
const JAR_NAME = /^[A-Za-z0-9._+() -]{1,120}\.jar$/i;
/** Which dropped files can be uploaded as plugins/mods, and why the others cannot. */
export function jarUploads(files: ReadonlyArray<{ name: string; size: number }>): { ok: string[]; rejected: Array<{ name: string; reason: string }> } {
  const ok: string[] = []; const rejected: Array<{ name: string; reason: string }> = [];
  for (const f of files) {
    if (!/\.jar$/i.test(f.name)) rejected.push({ name: f.name, reason: 'only .jar files can be added here' });
    else if (!JAR_NAME.test(f.name) || f.name.includes('..')) rejected.push({ name: f.name, reason: 'the file name has characters that are not allowed (use letters, digits and . _ + - ( ) and spaces)' });
    else if (f.size > MAX_JAR_BYTES) rejected.push({ name: f.name, reason: 'larger than 512 MiB' });
    else if (f.size === 0) rejected.push({ name: f.name, reason: 'the file is empty' });
    else if (ok.includes(f.name)) rejected.push({ name: f.name, reason: 'dropped twice' });
    else ok.push(f.name);
  }
  return { ok, rejected };
}

/** The folder a plugin keeps its data in: usually its name, sometimes the jar's name without the version. Case is ignored (Linux paths are not). */
export function dataFolderFor(pluginName: string, fileName: string, dirs: readonly string[]): string | null {
  const stem = fileName.replace(/\.jar(\.disabled)?$/i, '');
  const noVersion = stem.replace(/[-_ ]v?\d[\w.+-]*$/i, '');
  const wanted = [pluginName, noVersion, stem].map((x) => x.toLowerCase());
  for (const w of wanted) { const hit = dirs.find((d) => d.toLowerCase() === w); if (hit) return hit; }
  return null;
}

/** Versions the repository lists for this server, and (kept apart, never mixed in) the ones that are not listed for it. */
export function groupVersions<V extends { compatible: boolean }>(list: V[]): { compatible: V[]; other: V[] } {
  return { compatible: list.filter((v) => v.compatible), other: list.filter((v) => !v.compatible) };
}

export interface DetectCandidate { source: Source; externalId: string; name: string; description: string; author: string | null; downloads: number; pageUrl: string; confidence: 'likely' | 'possible'; reason: string }
export interface DetectedJar { fileName: string; enabled: boolean; size: number; meta: { kind: string; id?: string; name?: string; version?: string; website?: string; authors?: string[] } | null; error: string | null; candidates: DetectCandidate[] }
export interface DetectResult { checked: number; linked: Array<{ fileName: string; name: string; versionName: string }>; unidentified: DetectedJar[]; note: string | null }

/** One line about what the jar says it is, for the list of jars nobody could recognise. */
export function describeJar(j: Pick<DetectedJar, 'meta' | 'error'>): string {
  if (j.error) return tr('plugins-lib.couldRead', { error: j.error });
  if (!j.meta) return tr('plugins-lib.doesDescribeItselfNo');
  const bits = [j.meta.name ?? j.meta.id, j.meta.version && `version ${j.meta.version}`, j.meta.authors?.length ? `by ${j.meta.authors.slice(0, 3).join(', ')}` : null].filter(Boolean);
  return bits.join(' · ') || tr(j.meta.kind === 'fabric' || j.meta.kind === 'forge' || j.meta.kind === 'neoforge' || j.meta.kind === 'quilt' ? 'plugins-lib.modWithoutName' : 'plugins-lib.pluginWithoutName', { kind: j.meta.kind });
}
