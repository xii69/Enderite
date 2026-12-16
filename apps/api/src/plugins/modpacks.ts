import { getJson } from '../software/http';
import { UpstreamError } from '../software/types';

/** The loader a Modrinth modpack targets, in the names Modrinth uses, and the server software that runs it. */
export const PACK_LOADER = { FABRIC: 'fabric', FORGE: 'forge', NEOFORGE: 'neoforge' } as const;
export type PackSoftware = keyof typeof PACK_LOADER;
export const packLoaderFor = (software: string): (typeof PACK_LOADER)[PackSoftware] | null => (PACK_LOADER as Record<string, (typeof PACK_LOADER)[PackSoftware]>)[software] ?? null;

interface MrHit { project_id: string; slug: string; title: string; description: string; author?: string; downloads?: number; icon_url?: string | null; versions?: string[]; categories?: string[] }
interface MrVersion {
  id: string; name: string; version_number: string; version_type: string; game_versions: string[]; loaders: string[]; date_published?: string;
  files: { hashes?: { sha512?: string }; url: string; filename: string; primary?: boolean; size?: number }[];
}

export interface ModpackHit { projectId: string; slug: string; name: string; description: string; author: string | null; downloads: number; iconUrl: string | null; pageUrl: string; gameVersions: string[] }
export interface ModpackVersion {
  versionId: string; versionName: string; channel: 'release' | 'beta' | 'alpha'; mcVersions: string[]; loaders: string[]; publishedAt: string | null;
  file: { name: string; url: string; sha512: string; size: number | null } | null; unavailableReason?: string;
}

/** Modrinth modpacks (.mrpack). Only packs that run on a server are listed; the file must carry a published sha512. */
export class ModrinthModpacks {
  constructor(private readonly base: string) {}

  async search(query: string, o: { loader: string; mcVersion?: string; limit: number; offset: number }): Promise<{ hits: ModpackHit[]; total: number }> {
    const facets: string[][] = [['project_type:modpack'], [`categories:${o.loader}`], ['server_side:required', 'server_side:optional']];
    if (o.mcVersion) facets.push([`versions:${o.mcVersion}`]);
    const url = `${this.base}/search?query=${encodeURIComponent(query)}&limit=${o.limit}&offset=${o.offset}&index=${query ? 'relevance' : 'downloads'}&facets=${encodeURIComponent(JSON.stringify(facets))}`;
    const r = await getJson<{ hits?: MrHit[]; total_hits?: number }>(url);
    if (!Array.isArray(r.hits)) throw new UpstreamError('Modrinth returned an unexpected search response');
    const hits = r.hits.map((h) => ({
      projectId: h.project_id, slug: h.slug, name: h.title, description: h.description ?? '', author: h.author ?? null, downloads: h.downloads ?? 0,
      iconUrl: h.icon_url ?? null, pageUrl: `https://modrinth.com/modpack/${encodeURIComponent(h.slug)}`, gameVersions: h.versions ?? [],
    }));
    return { hits, total: r.total_hits ?? hits.length };
  }

  async versions(projectId: string, o: { loader?: string; mcVersion?: string }): Promise<ModpackVersion[]> {
    const q: string[] = [];
    if (o.loader) q.push(`loaders=${encodeURIComponent(JSON.stringify([o.loader]))}`);
    if (o.mcVersion) q.push(`game_versions=${encodeURIComponent(JSON.stringify([o.mcVersion]))}`);
    const r = await getJson<MrVersion[]>(`${this.base}/project/${encodeURIComponent(projectId)}/version${q.length ? `?${q.join('&')}` : ''}`);
    if (!Array.isArray(r)) throw new UpstreamError('Modrinth returned an unexpected versions response');
    return r.map((v) => {
      const f = v.files?.find((x) => x.primary) ?? v.files?.[0];
      const ok = f && /\.mrpack$/i.test(f.filename) && f.hashes?.sha512;
      return {
        versionId: v.id, versionName: v.version_number || v.name, channel: v.version_type === 'beta' ? 'beta' : v.version_type === 'alpha' ? 'alpha' : 'release',
        mcVersions: v.game_versions ?? [], loaders: v.loaders ?? [], publishedAt: v.date_published ?? null,
        file: ok ? { name: f.filename, url: f.url, sha512: f.hashes!.sha512!.toLowerCase(), size: f.size ?? null } : null,
        ...(ok ? {} : { unavailableReason: f ? 'No .mrpack with a published sha512 checksum' : 'Version has no files' }),
      };
    });
  }
}

/** Why a pack version cannot be installed on a server running `software`/`mcVersion`, or null. */
export function packMismatch(v: Pick<ModpackVersion, 'loaders' | 'mcVersions' | 'versionName'>, software: string, mcVersion: string): string | null {
  const loader = packLoaderFor(software);
  if (!loader) return 'Modpacks need a Fabric, Forge or NeoForge server.';
  if (!v.loaders.includes(loader)) return `${v.versionName} is for ${v.loaders.join('/') || 'another loader'}, this server runs ${loader}. Create a ${v.loaders.map((l) => l[0]!.toUpperCase() + l.slice(1)).join('/')} server instead.`;
  if (!v.mcVersions.includes(mcVersion)) return `${v.versionName} is for Minecraft ${v.mcVersions.join(', ')}, this server runs ${mcVersion}. Create a ${loader} server on that version instead.`;
  return null;
}
