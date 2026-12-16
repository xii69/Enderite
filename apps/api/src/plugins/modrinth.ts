import { getJson, postJson } from '../software/http';
import { UpstreamError } from '../software/types';
import { PluginHit, PluginRepo, PluginVersion, SearchContext } from './types';

interface MrHit { project_id: string; slug: string; title: string; description: string; author?: string; downloads?: number; icon_url?: string | null; versions?: string[] }
interface MrVersion {
  id: string; name: string; version_number: string; version_type: string; game_versions: string[]; loaders: string[]; date_published?: string;
  dependencies?: { project_id?: string | null; dependency_type?: string }[];
  files: { hashes?: { sha1?: string; sha512?: string }; url: string; filename: string; primary?: boolean; size?: number }[];
}

/** Only required and optional dependencies that name a project matter; embedded and incompatible ones do not trigger installs. */
export function modrinthDeps(raw: MrVersion['dependencies']) {
  const seen = new Set<string>();
  return (raw ?? []).flatMap((d) => {
    if (!d.project_id || (d.dependency_type !== 'required' && d.dependency_type !== 'optional') || seen.has(d.project_id)) return [];
    seen.add(d.project_id);
    return [{ externalId: d.project_id, required: d.dependency_type === 'required' }];
  });
}

/** Modrinth API v2. Plugins are projects whose loader categories are Bukkit-family or proxy loaders. */
export class ModrinthRepo implements PluginRepo {
  readonly source = 'modrinth' as const;
  constructor(private readonly base: string) {}

  async search(query: string, ctx: SearchContext) {
    const facets: string[][] = [ctx.loaders.map((l) => `categories:${l}`)];
    if (ctx.mcVersion) facets.push([`versions:${ctx.mcVersion}`]);
    if (ctx.projectType) facets.push([`project_type:${ctx.projectType}`]);
    const url = `${this.base}/search?query=${encodeURIComponent(query)}&limit=${ctx.limit}&offset=${ctx.offset}&index=${query ? 'relevance' : 'downloads'}&facets=${encodeURIComponent(JSON.stringify(facets))}`;
    const r = await getJson<{ hits?: MrHit[]; total_hits?: number }>(url);
    if (!Array.isArray(r.hits)) throw new UpstreamError('Modrinth returned an unexpected search response');
    const hits: PluginHit[] = r.hits.map((h) => ({
      source: 'modrinth', externalId: h.project_id, slug: h.slug, name: h.title, description: h.description ?? '', author: h.author ?? null,
      downloads: h.downloads ?? 0, iconUrl: h.icon_url ?? null, pageUrl: `https://modrinth.com/project/${encodeURIComponent(h.slug)}`, gameVersions: h.versions,
    }));
    return { hits, total: r.total_hits ?? hits.length };
  }

  /** Which Modrinth version published a file with this sha512 (an exact, byte-for-byte match), for many files at once. */
  async byHashes(hashes: string[]): Promise<Map<string, { projectId: string; versionId: string; versionName: string; gameVersions: string[]; loaders: string[] }>> {
    const out = new Map<string, { projectId: string; versionId: string; versionName: string; gameVersions: string[]; loaders: string[] }>();
    if (!hashes.length) return out;
    const r = await postJson<Record<string, MrVersion & { project_id?: string }>>(`${this.base}/version_files`, { hashes, algorithm: 'sha512' });
    if (!r || typeof r !== 'object' || Array.isArray(r)) throw new UpstreamError('Modrinth returned an unexpected hash lookup response');
    for (const [h, v] of Object.entries(r)) {
      if (!v?.project_id || !v.id) continue;
      out.set(h.toLowerCase(), { projectId: v.project_id, versionId: v.id, versionName: v.version_number || v.name, gameVersions: v.game_versions ?? [], loaders: v.loaders ?? [] });
    }
    return out;
  }

  /** Names for project ids (a hash lookup answers with ids only). */
  async projectNames(ids: string[]): Promise<Map<string, { name: string; slug: string }>> {
    const out = new Map<string, { name: string; slug: string }>();
    if (!ids.length) return out;
    const r = await getJson<Array<{ id: string; slug: string; title: string }>>(`${this.base}/projects?ids=${encodeURIComponent(JSON.stringify(ids))}`);
    if (!Array.isArray(r)) throw new UpstreamError('Modrinth returned an unexpected projects response');
    for (const p of r) out.set(p.id, { name: p.title, slug: p.slug });
    return out;
  }

  async versions(externalId: string, ctx: Omit<SearchContext, 'limit' | 'offset'>): Promise<PluginVersion[]> {
    let url = `${this.base}/project/${encodeURIComponent(externalId)}/version?loaders=${encodeURIComponent(JSON.stringify(ctx.loaders))}`;
    if (ctx.mcVersion) url += `&game_versions=${encodeURIComponent(JSON.stringify([ctx.mcVersion]))}`;
    const r = await getJson<MrVersion[]>(url);
    if (!Array.isArray(r)) throw new UpstreamError('Modrinth returned an unexpected versions response');
    return r.map((v) => {
      const f = v.files?.find((x) => x.primary) ?? v.files?.[0];
      const ok = f && /\.jar$/i.test(f.filename) && f.hashes?.sha512;
      return {
        versionId: v.id, versionName: v.version_number || v.name, channel: v.version_type === 'beta' ? 'beta' : v.version_type === 'alpha' ? 'alpha' : 'release',
        dependencies: modrinthDeps(v.dependencies),
        gameVersions: v.game_versions ?? [], loaders: v.loaders ?? [], publishedAt: v.date_published ?? null,
        file: ok ? { name: f.filename, url: f.url, algo: 'sha512' as const, hash: f.hashes!.sha512!.toLowerCase(), size: f.size ?? null } : null,
        ...(ok ? {} : { unavailableReason: f ? 'No jar with a published sha512 checksum' : 'Version has no files' }),
      };
    });
  }
}
