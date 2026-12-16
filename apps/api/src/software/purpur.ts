import { SoftwareAdapter, ResolvedArtifact, UpstreamError, VersionInfo, BuildInfo } from './types';
import { compareVersions, getJson, TtlCache } from './http';
import { MojangClient } from './mojang';

interface PurpurProject { versions?: string[] }
interface PurpurVersion { builds?: { latest?: string; all?: string[] } }
interface PurpurBuild { build?: string; result?: string; timestamp?: number; md5?: string }

/**
 * Purpur (https://api.purpurmc.org/v2/purpur): versions, then builds per version, then one record per build.
 * The only checksum Purpur publishes is an MD5, which the node checks (it catches a damaged or wrong file; the
 * download itself is over TLS). A build whose CI result is not SUCCESS is never chosen by default.
 */
export class PurpurAdapter implements SoftwareAdapter {
  readonly type = 'PURPUR' as const;
  private cache = new TtlCache(5 * 60_000);
  constructor(private readonly api: string, private readonly mojang: MojangClient) {}

  async listVersions(): Promise<VersionInfo[]> {
    const p = await this.cache.get('p', () => getJson<PurpurProject>(`${this.api}/purpur`));
    if (!Array.isArray(p.versions)) throw new UpstreamError('Purpur returned an unexpected version list');
    return [...p.versions].sort((a, b) => compareVersions(b, a)).map((id) => ({ id, kind: /snapshot|rc|pre/i.test(id) ? 'snapshot' : 'release' }));
  }

  private async buildIds(version: string): Promise<{ all: string[]; latest: string | null }> {
    const v = await this.cache.get(`v:${version}`, () => getJson<PurpurVersion>(`${this.api}/purpur/${encodeURIComponent(version)}`));
    const all = (v.builds?.all ?? []).filter((b) => /^\d+$/.test(b));
    if (!all.length) throw new UpstreamError(`Purpur has no builds for ${version}`);
    return { all: all.sort((a, b) => Number(b) - Number(a)), latest: v.builds?.latest ?? null };
  }

  private build(version: string, id: string) {
    return this.cache.get(`b:${version}:${id}`, () => getJson<PurpurBuild>(`${this.api}/purpur/${encodeURIComponent(version)}/${id}`));
  }

  async listBuilds(version: string): Promise<BuildInfo[]> {
    return (await this.buildIds(version)).all.map((id) => ({ id, channel: 'STABLE' }));
  }

  async resolve(version: string, buildId?: string): Promise<ResolvedArtifact> {
    const { all, latest } = await this.buildIds(version);
    let pick: { id: string; b: PurpurBuild } | null = null;
    if (buildId) {
      if (!all.includes(buildId)) throw new UpstreamError(`Build ${buildId} not found for purpur ${version}`);
      pick = { id: buildId, b: await this.build(version, buildId) };
      if (pick.b.result !== 'SUCCESS') throw new UpstreamError(`Purpur build ${buildId} for ${version} did not build successfully (${pick.b.result ?? 'no result'})`);
    } else {
      // newest first, starting from what Purpur calls latest; never a build whose CI failed
      const order = latest && all.includes(latest) ? [latest, ...all.filter((x) => x !== latest)] : all;
      for (const id of order.slice(0, 8)) {
        const b = await this.build(version, id);
        if (b.result === 'SUCCESS') { pick = { id, b }; break; }
      }
      if (!pick) throw new UpstreamError(`No successful Purpur build was found for ${version} among the newest ${Math.min(8, order.length)}; pick a build explicitly`);
    }
    const md5 = pick.b.md5?.toLowerCase();
    if (!md5 || !/^[0-9a-f]{32}$/.test(md5)) throw new UpstreamError(`Upstream published no checksum for purpur ${version} build ${pick.id}; refusing an unverifiable download`);
    return { kind: 'download', version, buildId: pick.id, fileName: 'server.jar', url: `${this.api}/purpur/${encodeURIComponent(version)}/${pick.id}/download`, algo: 'md5', hash: md5, javaMajor: await this.mojang.javaMajor(version) };
  }
}
