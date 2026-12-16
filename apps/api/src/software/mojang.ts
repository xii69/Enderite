import { SoftwareAdapter, ResolvedArtifact, UpstreamError, VersionInfo, BuildInfo } from './types';
import { getJson, TtlCache } from './http';

export interface MojangManifest {
  latest: { release: string; snapshot: string };
  versions: { id: string; type: string; url: string; releaseTime: string }[];
}
interface MojangVersionJson {
  downloads?: { server?: { sha1: string; size: number; url: string } };
  javaVersion?: { majorVersion: number };
}

/** Shared by Vanilla, Paper, Folia and Spigot: all key off Mojang's Minecraft version list. */
export class MojangClient {
  private cache = new TtlCache(10 * 60_000);
  constructor(private readonly manifestUrl: string) {}

  manifest() { return this.cache.get('manifest', () => getJson<MojangManifest>(this.manifestUrl)); }

  async versions(): Promise<VersionInfo[]> {
    const m = await this.manifest();
    return m.versions.map((v) => ({
      id: v.id, kind: v.type === 'release' ? 'release' : v.type === 'snapshot' ? 'snapshot' : 'other', releasedAt: v.releaseTime,
    }));
  }

  async versionJson(id: string): Promise<MojangVersionJson> {
    const m = await this.manifest();
    const v = m.versions.find((x) => x.id === id);
    if (!v) throw new UpstreamError(`Minecraft version ${id} does not exist`);
    return this.cache.get(`v:${id}`, () => getJson<MojangVersionJson>(v.url));
  }

  /** Java major Mojang says this version needs. Pre-1.17 JSONs omit it → Java 8. */
  async javaMajor(id: string): Promise<number> {
    return (await this.versionJson(id)).javaVersion?.majorVersion ?? 8;
  }
}

export class VanillaAdapter implements SoftwareAdapter {
  readonly type = 'VANILLA' as const;
  constructor(private readonly mojang: MojangClient) {}

  listVersions() { return this.mojang.versions(); }
  async listBuilds(): Promise<BuildInfo[]> { return []; }

  async resolve(version: string): Promise<ResolvedArtifact> {
    const j = await this.mojang.versionJson(version);
    const d = j.downloads?.server;
    if (!d) throw new UpstreamError(`Minecraft ${version} has no official server download`);
    return {
      kind: 'download', version, buildId: null, fileName: 'server.jar', url: d.url, algo: 'sha1', hash: d.sha1, size: d.size,
      javaMajor: j.javaVersion?.majorVersion ?? 8,
    };
  }
}
