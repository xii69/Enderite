import type { SoftwareType } from '@enderite/shared';
import { SoftwareAdapter, ResolvedArtifact, UpstreamError, VersionInfo, BuildInfo } from './types';
import { compareVersions, getJson, TtlCache } from './http';
import { MojangClient } from './mojang';

interface FillProject { versions: Record<string, string[]> }
interface FillBuild {
  id: number;
  channel: string;
  time?: string;
  downloads?: Record<string, { name: string; url: string; checksums?: { sha256?: string }; size?: number }>;
}

/**
 * Paper, Folia and Velocity all come from PaperMC's Fill v3 API (https://fill.papermc.io/v3).
 * Shapes follow https://docs.papermc.io/misc/downloads-api/ : project → versions grouped by minor,
 * builds per version with `downloads["server:default"] = { name, url, checksums.sha256, size }`.
 */
export class PaperFamilyAdapter implements SoftwareAdapter {
  private cache = new TtlCache(5 * 60_000);
  constructor(
    readonly type: Extract<SoftwareType, 'PAPER' | 'FOLIA' | 'VELOCITY'>,
    private readonly project: 'paper' | 'folia' | 'velocity',
    private readonly api: string,
    private readonly mojang: MojangClient,
  ) {}

  async listVersions(): Promise<VersionInfo[]> {
    const p = await this.cache.get('p', () => getJson<FillProject>(`${this.api}/projects/${this.project}`));
    const flat = Object.values(p.versions ?? {}).flat();
    return flat.sort((a, b) => compareVersions(b, a)).map((id) => ({ id, kind: /snapshot|rc|pre/i.test(id) ? 'snapshot' : 'release' }));
  }

  private async builds(version: string): Promise<FillBuild[]> {
    const r = await this.cache.get(`b:${version}`, () =>
      getJson<FillBuild[] | { builds: FillBuild[] }>(`${this.api}/projects/${this.project}/versions/${encodeURIComponent(version)}/builds`));
    return Array.isArray(r) ? r : r.builds ?? [];
  }

  async listBuilds(version: string, channel?: string): Promise<BuildInfo[]> {
    const all = await this.builds(version);
    return all
      .filter((b) => !channel || b.channel === channel)
      .sort((a, b) => b.id - a.id)
      .map((b) => ({ id: String(b.id), channel: b.channel, createdAt: b.time }));
  }

  async resolve(version: string, buildId?: string): Promise<ResolvedArtifact> {
    const all = await this.builds(version);
    if (!all.length) throw new UpstreamError(`${this.project} has no builds for ${version}`);
    // Default to the newest STABLE build; never silently pick an experimental one.
    const pick = buildId
      ? all.find((b) => String(b.id) === buildId)
      : all.filter((b) => b.channel === 'STABLE').sort((a, b) => b.id - a.id)[0];
    if (!pick) throw new UpstreamError(buildId ? `Build ${buildId} not found for ${this.project} ${version}` : `No STABLE ${this.project} build exists for ${version}; pick a build explicitly`);
    const d = pick.downloads?.['server:default'];
    if (!d?.url) throw new UpstreamError(`Build ${pick.id} has no downloadable server file`);
    const sha = d.checksums?.sha256;
    if (!sha) throw new UpstreamError(`Upstream published no sha256 for ${this.project} ${version} build ${pick.id}; refusing an unverifiable download`);
    // Velocity is a proxy; it needs Java 17+. Paper/Folia follow the Minecraft version's requirement.
    const javaMajor = this.project === 'velocity' ? 17 : await this.mojang.javaMajor(version);
    return { kind: 'download', version, buildId: String(pick.id), fileName: 'server.jar', url: d.url, algo: 'sha256', hash: sha, size: d.size, javaMajor };
  }
}
