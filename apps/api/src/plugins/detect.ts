import type { PluginHit, PluginSource } from './types';

/** What a jar says about itself (from the daemon's inspect answer). */
export interface JarMeta { kind: string; id?: string; name?: string; version?: string; website?: string; authors?: string[]; main?: string }
export interface InspectedJar { file: string; size: number; sha1?: string; sha256?: string; sha512?: string; meta?: JarMeta; error?: string }

export type Confidence = 'likely' | 'possible';
export interface Candidate extends PluginHit { confidence: Confidence; reason: string }

/** "EssentialsX", "essentialsx-plugin" and "Essentials X" are the same name for matching purposes. */
export function normalizeName(s: string): string {
  return s.toLowerCase().replace(/\.jar$/, '').replace(/[^a-z0-9]+/g, '').replace(/(plugin|mod|mc|spigot|bukkit|paper)$/g, '');
}

const authorsOf = (m: JarMeta | undefined) => (m?.authors ?? []).map((a) => a.toLowerCase().trim()).filter(Boolean);

/**
 * Ranks what a repository search returned for one jar. The rules are deliberately strict because a wrong link would
 * offer "updates" of a different plugin: only a name that equals the jar's own name (or id) is "likely"; a name that
 * contains the other (at least 5 characters) is "possible"; everything else is dropped. An author seen on both
 * sides is mentioned but never changes which list a candidate is in. Nothing here links anything: the administrator chooses.
 */
export function rankCandidates(meta: JarMeta | undefined, fileName: string, hits: PluginHit[]): Candidate[] {
  const names = [meta?.name, meta?.id, fileName.replace(/[-_ ]?v?\d[\w.+-]*\.jar(\.disabled)?$/i, '').replace(/\.jar(\.disabled)?$/i, '')].filter((n): n is string => !!n).map(normalizeName).filter((n) => n.length >= 3);
  if (!names.length) return [];
  const authors = authorsOf(meta);
  const out: Candidate[] = [];
  const seen = new Set<string>();
  for (const h of hits) {
    const key = `${h.source}:${h.externalId}`;
    if (seen.has(key)) continue;
    const hn = [normalizeName(h.name), normalizeName(h.slug)].filter(Boolean);
    const sameAuthor = !!h.author && authors.includes(h.author.toLowerCase());
    let confidence: Confidence | null = null; let reason = '';
    if (names.some((n) => hn.includes(n))) { confidence = 'likely'; reason = `same name${sameAuthor ? ' and author' : ''}`; }
    else if (names.some((n) => n.length >= 5 && hn.some((x) => x.length >= 5 && (x.includes(n) || n.includes(x))))) { confidence = 'possible'; reason = `similar name${sameAuthor ? ', same author' : ''}`; }
    if (!confidence) continue;
    seen.add(key);
    out.push({ ...h, confidence, reason });
  }
  return out.sort((a, b) => (a.confidence === b.confidence ? b.downloads - a.downloads : a.confidence === 'likely' ? -1 : 1)).slice(0, 5);
}

/** The repository version whose file is byte-identical to the jar (same checksum), if any. */
export function exactVersion<V extends { file: { algo: string; hash: string } | null }>(jar: InspectedJar, versions: V[]): V | null {
  for (const v of versions) {
    if (!v.file?.hash) continue;
    const mine = v.file.algo === 'sha512' ? jar.sha512 : v.file.algo === 'sha256' ? jar.sha256 : v.file.algo === 'sha1' ? jar.sha1 : undefined;
    if (mine && mine.toLowerCase() === v.file.hash.toLowerCase()) return v;
  }
  return null;
}

/** A version number the jar claims, matched against a repository's version names ("v2.0", "2.0" and "2.0.0-RELEASE" are not equal on purpose). */
export function sameVersionLabel(a: string | undefined, b: string): boolean {
  if (!a) return false;
  const n = (s: string) => s.trim().toLowerCase().replace(/^v(?=\d)/, '');
  return n(a) === n(b);
}

export const DETECT_SOURCES: PluginSource[] = ['modrinth', 'hangar', 'spigot'];
