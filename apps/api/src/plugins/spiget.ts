import { getJson } from '../software/http';
import { UpstreamError } from '../software/types';
import { PluginHit, PluginRepo, PluginVersion, SearchContext } from './types';

interface SpResource {
  id: number; name: string; tag?: string; testedVersions?: string[]; downloads?: number; external?: boolean; premium?: boolean;
  file?: { type?: string; size?: number; url?: string }; icon?: { url?: string }; author?: { id?: number }; releaseDate?: number; updateDate?: number; version?: { id?: number };
}

/**
 * Spiget (a third-party mirror of SpigotMC resources). It publishes NO checksums, only the latest version can be
 * downloaded, and external/premium resources cannot be fetched at all, so installs are always unverified.
 */
export class SpigetRepo implements PluginRepo {
  readonly source = 'spigot' as const;
  constructor(private readonly base: string) {}

  async search(query: string, ctx: SearchContext) {
    if (ctx.platform !== 'PAPER') return { hits: [], total: 0 }; // SpigotMC resources are Bukkit-family plugins
    const page = Math.floor(ctx.offset / ctx.limit) + 1;
    const fields = 'id,name,tag,testedVersions,downloads,icon,external,premium,file';
    const url = query
      ? `${this.base}/search/resources/${encodeURIComponent(query)}?field=name&size=${ctx.limit}&page=${page}&sort=-downloads&fields=${fields}`
      : `${this.base}/resources?size=${ctx.limit}&page=${page}&sort=-downloads&fields=${fields}`;
    const r = await getJson<SpResource[]>(url);
    if (!Array.isArray(r)) throw new UpstreamError('Spiget returned an unexpected search response');
    const hits: PluginHit[] = r
      .filter((x) => !ctx.mcVersion || !x.testedVersions?.length || x.testedVersions.some((v) => sameMinor(v, ctx.mcVersion!)))
      .map((x) => ({
        source: 'spigot' as const, externalId: String(x.id), slug: String(x.id), name: x.name, description: x.tag ?? '', author: null, downloads: x.downloads ?? 0,
        iconUrl: x.icon?.url ? `https://www.spigotmc.org/${x.icon.url}` : null, pageUrl: `https://www.spigotmc.org/resources/${x.id}/`, gameVersions: x.testedVersions,
      }));
    // Spiget has no total; report "at least a full page" so the UI can offer another page.
    return { hits, total: r.length === ctx.limit ? ctx.offset + ctx.limit + 1 : ctx.offset + hits.length };
  }

  async versions(externalId: string): Promise<PluginVersion[]> {
    if (!/^\d{1,9}$/.test(externalId)) throw new UpstreamError('Invalid Spigot resource id');
    const res = await getJson<SpResource>(`${this.base}/resources/${externalId}?fields=id,name,testedVersions,external,premium,file,updateDate,version`);
    const latest = await getJson<{ id?: number; name?: string; releaseDate?: number }>(`${this.base}/resources/${externalId}/versions/latest`);
    const direct = !res.external && !res.premium && (res.file?.type ?? '.jar') === '.jar';
    const published = latest.releaseDate ?? res.updateDate;
    return [{
      versionId: String(latest.id ?? res.version?.id ?? 'latest'), versionName: latest.name ?? 'latest', channel: 'release',
      gameVersions: res.testedVersions ?? [], loaders: ['spigot'], publishedAt: published ? new Date(published * 1000).toISOString() : null,
      file: direct ? { name: `${safe(res.name)}-${safe(latest.name ?? 'latest')}.jar`, url: `${this.base}/resources/${externalId}/download`, algo: '', hash: '', size: res.file?.size ?? null } : null,
      ...(direct ? {} : { unavailableReason: res.premium ? 'Premium resource (cannot be downloaded)' : res.external ? 'Hosted outside SpigotMC (external download)' : 'Not a jar file' }),
    }];
  }
}

const safe = (s: string) => s.replace(/[^A-Za-z0-9._+-]+/g, '_').replace(/^[._+-]+/, '').slice(0, 60) || 'plugin';
/** Spiget "tested versions" are minors like "1.21"; a server on 1.21.4 matches 1.21 (and exact matches). */
export function sameMinor(tested: string, mc: string): boolean { return tested === mc || mc.startsWith(`${tested}.`) || tested.startsWith(`${mc}.`); }
