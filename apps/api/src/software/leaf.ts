import { SoftwareAdapter, ResolvedArtifact, UpstreamError, VersionInfo, BuildInfo } from './types';
import { compareVersions, getJson, TtlCache } from './http';
import { MojangClient } from './mojang';

type Json = Record<string, unknown>;
const obj = (x: unknown): Json | null => (x && typeof x === 'object' && !Array.isArray(x) ? (x as Json) : null);
const str = (x: unknown): string | null => (typeof x === 'string' && x ? x : null);

interface LeafBuild { id: string; channel: string; time: string | null; file: string | null; url: string | null; sha256: string | null; size: number | null }

/**
 * Leaf (https://api.leafmc.one/v2): "projects/leaf/versions/<version>/builds/<build>/downloads/<file>.jar", the layout
 * of the PaperMC family of download services, with a sha256 per build and a build channel.
 *
 * NOT VERIFIED AGAINST THE LIVE SERVICE: the build environment this was written in could not reach api.leafmc.one, and
 * Leaf's documentation does not spell out the JSON. So this reads the shapes the two sibling services use (PaperMC's
 * Fill v3 "downloads[server:default]" and the older "downloads.application") and refuses, with an explicit message,
 * anything it does not recognise or that carries no sha256, instead of guessing.
 */
export class LeafAdapter implements SoftwareAdapter {
  readonly type = 'LEAF' as const;
  private cache = new TtlCache(5 * 60_000);
  constructor(private readonly api: string, private readonly mojang: MojangClient) {}

  async listVersions(): Promise<VersionInfo[]> {
    const p = await this.cache.get('p', () => getJson<unknown>(`${this.api}/projects/leaf`));
    const o = obj(p);
    const raw = Array.isArray(p) ? p : Array.isArray(o?.versions) ? o!.versions : obj(o?.versions) ? Object.values(o!.versions as Json).flat() : null;
    if (!raw) throw new UpstreamError('Leaf answered with a version list in a shape Enderite does not recognise');
    const ids = raw.map((v) => (typeof v === 'string' ? v : str(obj(v)?.version) ?? str(obj(v)?.id))).filter((v): v is string => !!v);
    return [...new Set(ids)].sort((a, b) => compareVersions(b, a)).map((id) => ({ id, kind: /snapshot|rc|pre/i.test(id) ? 'snapshot' : 'release' }));
  }

  private async builds(version: string): Promise<LeafBuild[]> {
    const r = await this.cache.get(`b:${version}`, () => getJson<unknown>(`${this.api}/projects/leaf/versions/${encodeURIComponent(version)}/builds`));
    const list = Array.isArray(r) ? r : Array.isArray(obj(r)?.builds) ? (obj(r)!.builds as unknown[]) : null;
    if (!list) throw new UpstreamError('Leaf answered with a build list in a shape Enderite does not recognise');
    const out: LeafBuild[] = [];
    for (const raw of list) {
      const b = obj(raw);
      const id = b ? (typeof b.id === 'number' || typeof b.id === 'string' ? String(b.id) : typeof b.build === 'number' || typeof b.build === 'string' ? String(b.build) : typeof b.number === 'number' ? String(b.number) : null) : null;
      if (!b || !id || !/^\d+$/.test(id)) continue;
      const d = obj(b.downloads);
      const fill = obj(d?.['server:default']);          // PaperMC Fill v3
      const app = obj(d?.application);                  // PaperMC v2
      const file = str(fill?.name) ?? str(app?.name) ?? (str(b.fileName) ?? null);
      const sums = obj(fill?.checksums);
      out.push({
        id, channel: String(b.channel ?? 'EXPERIMENTAL').toUpperCase(), time: str(b.time) ?? str(b.createdAt),
        file, url: str(fill?.url), sha256: (str(sums?.sha256) ?? str(app?.sha256) ?? str(b.sha256))?.toLowerCase() ?? null,
        size: typeof fill?.size === 'number' ? (fill.size as number) : null,
      });
    }
    if (!out.length) throw new UpstreamError(`Leaf has no builds for ${version}`);
    return out;
  }

  async listBuilds(version: string, channel?: string): Promise<BuildInfo[]> {
    return (await this.builds(version)).filter((b) => !channel || b.channel === channel).sort((a, b) => Number(b.id) - Number(a.id)).map((b) => ({ id: b.id, channel: b.channel, createdAt: b.time ?? undefined }));
  }

  async resolve(version: string, buildId?: string): Promise<ResolvedArtifact> {
    const all = await this.builds(version);
    // Leaf has long had only experimental builds: the newest STABLE one is preferred, otherwise the newest build is
    // used only when the administrator names it, never silently
    const pick = buildId ? all.find((b) => b.id === buildId)
      : all.filter((b) => b.channel === 'STABLE').sort((a, b) => Number(b.id) - Number(a.id))[0];
    if (!pick) throw new UpstreamError(buildId ? `Build ${buildId} not found for leaf ${version}` : `No STABLE Leaf build exists for ${version} (Leaf marks most builds experimental); pick a build explicitly`);
    if (!pick.sha256 || !/^[0-9a-f]{64}$/.test(pick.sha256)) throw new UpstreamError(`Upstream published no sha256 for leaf ${version} build ${pick.id}; refusing an unverifiable download`);
    const file = pick.file ?? `leaf-${version}-${pick.id}.jar`;
    if (!/^[A-Za-z0-9._+-]{1,120}\.jar$/.test(file) || file.includes('..')) throw new UpstreamError('Leaf named an unusable file for this build');
    const url = pick.url ?? `${this.api}/projects/leaf/versions/${encodeURIComponent(version)}/builds/${pick.id}/downloads/${file}`;
    return { kind: 'download', version, buildId: pick.id, fileName: 'server.jar', url, algo: 'sha256', hash: pick.sha256, size: pick.size ?? undefined, javaMajor: await this.mojang.javaMajor(version) };
  }
}
