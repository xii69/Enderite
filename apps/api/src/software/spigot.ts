import { SoftwareAdapter, ResolvedArtifact, UpstreamError, VersionInfo, BuildInfo } from './types';
import { compareVersions, headOk } from './http';
import { MojangClient } from './mojang';

/**
 * Spigot is not distributed as a binary: it is compiled from source with BuildTools. The daemon runs BuildTools in a
 * throw-away container. Upstream publishes no checksum for the result, so installs are always flagged unverified.
 */
export class SpigotAdapter implements SoftwareAdapter {
  readonly type = 'SPIGOT' as const;
  constructor(private readonly mojang: MojangClient, private readonly buildToolsUrl: string, private readonly versionsUrl: string) {}

  async listVersions(): Promise<VersionInfo[]> {
    // BuildTools supports released versions from 1.8 on.
    return (await this.mojang.versions()).filter((v) => v.kind === 'release' && compareVersions(v.id, '1.8') >= 0);
  }
  async listBuilds(): Promise<BuildInfo[]> { return []; }

  async resolve(version: string): Promise<ResolvedArtifact> {
    if (!(await this.listVersions()).some((v) => v.id === version)) throw new UpstreamError(`Spigot does not support Minecraft ${version}`);
    // The authoritative check that BuildTools can build this revision: its descriptor exists on hub.spigotmc.org.
    if (!(await headOk(`${this.versionsUrl}/${encodeURIComponent(version)}.json`))) {
      throw new UpstreamError(`Spigot BuildTools has no revision descriptor for ${version}`);
    }
    return {
      kind: 'buildtools', version, buildId: null, fileName: 'server.jar', buildToolsUrl: this.buildToolsUrl, rev: version,
      javaMajor: await this.mojang.javaMajor(version),
    };
  }
}
