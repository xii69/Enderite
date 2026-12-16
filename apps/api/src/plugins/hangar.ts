import { getJson } from '../software/http';
import { UpstreamError } from '../software/types';
import { PluginHit, PluginRepo, PluginVersion, SearchContext } from './types';

interface HProject { name: string; namespace?: { owner?: string; slug?: string }; description?: string; stats?: { downloads?: number }; avatarUrl?: string }
interface HVersion {
  id?: number; name: string; createdAt?: string; channel?: { name?: string };
  platformDependencies?: Record<string, string[]>;
  pluginDependencies?: Record<string, { name?: string; required?: boolean; namespace?: { owner?: string; slug?: string } | null; externalUrl?: string | null }[]>;
  downloads?: Record<string, { fileInfo?: { name?: string; sizeBytes?: number; sha256Hash?: string }; externalUrl?: string | null; downloadUrl?: string | null }>;
}

/** Hangar API v1 (PaperMC). Downloads are checksummed (sha256); externally hosted files are not installable. */
export class HangarRepo implements PluginRepo {
  readonly source = 'hangar' as const;
  constructor(private readonly base: string) {}

  async search(query: string, ctx: SearchContext) {
    let url = `${this.base}/projects?limit=${ctx.limit}&offset=${ctx.offset}&platform=${ctx.platform}&sort=${query ? '-stars' : '-downloads'}`;
    if (query) url += `&q=${encodeURIComponent(query)}`;
    if (ctx.mcVersion) url += `&version=${encodeURIComponent(ctx.mcVersion)}`;
    const r = await getJson<{ result?: HProject[]; pagination?: { count?: number } }>(url);
    if (!Array.isArray(r.result)) throw new UpstreamError('Hangar returned an unexpected search response');
    const hits: PluginHit[] = r.result.flatMap((p) => {
      const slug = p.namespace?.slug;
      if (!slug) return [];
      return [{
        source: 'hangar' as const, externalId: slug, slug, name: p.name, description: p.description ?? '', author: p.namespace?.owner ?? null,
        downloads: p.stats?.downloads ?? 0, iconUrl: p.avatarUrl ?? null, pageUrl: `https://hangar.papermc.io/${encodeURIComponent(p.namespace?.owner ?? '')}/${encodeURIComponent(slug)}`,
      }];
    });
    return { hits, total: r.pagination?.count ?? hits.length };
  }

  async versions(externalId: string, ctx: Omit<SearchContext, 'limit' | 'offset'>): Promise<PluginVersion[]> {
    let url = `${this.base}/projects/${encodeURIComponent(externalId)}/versions?limit=25&offset=0&platform=${ctx.platform}`;
    if (ctx.mcVersion) url += `&platformVersion=${encodeURIComponent(ctx.mcVersion)}`;
    const r = await getJson<{ result?: HVersion[] }>(url);
    if (!Array.isArray(r.result)) throw new UpstreamError('Hangar returned an unexpected versions response');
    return r.result.map((v) => {
      const d = v.downloads?.[ctx.platform];
      const ok = d?.downloadUrl && d.fileInfo?.name && /\.jar$/i.test(d.fileInfo.name) && d.fileInfo.sha256Hash;
      const ch = (v.channel?.name ?? '').toLowerCase();
      return {
        versionId: v.name, versionName: v.name, channel: ch === 'alpha' ? 'alpha' : ch === 'beta' || ch === 'snapshot' ? 'beta' : 'release',
        // A dependency hosted on Hangar names its project (installable like any other); one that only has a name or an
        // external link is shown to the administrator as something to install by hand.
        dependencies: (v.pluginDependencies?.[ctx.platform] ?? []).filter((d) => d.name || d.namespace?.slug).map((d) => ({
          ...(d.namespace?.slug ? { externalId: d.namespace.slug } : {}), name: d.name ?? d.namespace?.slug, required: d.required === true,
        })),
        gameVersions: v.platformDependencies?.[ctx.platform] ?? [], loaders: [ctx.platform.toLowerCase()], publishedAt: v.createdAt ?? null,
        file: ok ? { name: d!.fileInfo!.name!, url: d!.downloadUrl!, algo: 'sha256' as const, hash: d!.fileInfo!.sha256Hash!.toLowerCase(), size: d!.fileInfo!.sizeBytes ?? null } : null,
        ...(ok ? {} : { unavailableReason: d?.externalUrl ? 'Hosted outside Hangar (external download)' : 'No checksummed jar for this platform' }),
      };
    });
  }
}
