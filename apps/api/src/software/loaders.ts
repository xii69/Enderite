import { SoftwareAdapter, ResolvedArtifact, UpstreamError, VersionInfo, BuildInfo } from './types';
import { compareVersions, getJson, getText, TtlCache } from './http';
import { MojangClient } from './mojang';

/** What the installer jar may be asked to do. Values are checked again by the daemon; keep them boring. */
const SAFE_ARG = /^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$/;

/**
 * Maven repositories publish a checksum next to every artifact. An installer is only ever run when one of them
 * matches the downloaded bytes, so a repository that publishes none is refused (same rule as the Paper adapter).
 */
export async function mavenChecksum(jarUrl: string): Promise<{ algo: 'sha1' | 'sha256'; hash: string }> {
  for (const [algo, re] of [['sha256', /^[0-9a-f]{64}$/], ['sha1', /^[0-9a-f]{40}$/]] as const) {
    try {
      const t = (await getText(`${jarUrl}.${algo}`)).trim().split(/\s+/)[0]?.toLowerCase() ?? '';
      if (re.test(t)) return { algo, hash: t };
    } catch { /* try the next algorithm */ }
  }
  throw new UpstreamError(`${new URL(jarUrl).host} published no checksum for ${jarUrl.split('/').pop()}; refusing an unverifiable installer`);
}

const metadataVersions = (xml: string) => [...xml.matchAll(/<version>([^<]+)<\/version>/g)].map((m) => m[1]!);

function checkArgs(...vals: string[]) {
  for (const v of vals) if (!SAFE_ARG.test(v)) throw new UpstreamError(`Unexpected characters in "${v}"`);
}

// ───────────── Fabric ─────────────

interface FabricGame { version: string; stable: boolean }
interface FabricLoader { loader: { version: string; stable: boolean } }
interface FabricInstaller { version: string; url: string; stable: boolean }

/** Fabric: the installer jar (verified through its Maven checksum) downloads Minecraft and the loader itself. */
export class FabricAdapter implements SoftwareAdapter {
  readonly type = 'FABRIC' as const;
  private cache = new TtlCache(5 * 60_000);
  constructor(private readonly meta: string, private readonly mojang: MojangClient) {}

  async listVersions(): Promise<VersionInfo[]> {
    const g = await this.cache.get('g', () => getJson<FabricGame[]>(`${this.meta}/versions/game`));
    return g.filter((v) => /^\d/.test(v.version) && compareVersions(v.version, '1.14') >= 0)
      .map((v) => ({ id: v.version, kind: v.stable ? 'release' as const : 'snapshot' as const }));
  }
  private async loaders(version: string): Promise<FabricLoader[]> {
    return this.cache.get(`l:${version}`, () => getJson<FabricLoader[]>(`${this.meta}/versions/loader/${encodeURIComponent(version)}`));
  }
  async listBuilds(version: string): Promise<BuildInfo[]> {
    return (await this.loaders(version)).map((l) => ({ id: l.loader.version, channel: l.loader.stable ? 'STABLE' : 'BETA' }));
  }
  async resolve(version: string, buildId?: string): Promise<ResolvedArtifact> {
    checkArgs(version);
    const all = await this.loaders(version);
    if (!all.length) throw new UpstreamError(`Fabric does not support Minecraft ${version}`);
    const loader = buildId ? all.find((l) => l.loader.version === buildId)?.loader : all.find((l) => l.loader.stable)?.loader;
    if (!loader) throw new UpstreamError(buildId ? `Fabric loader ${buildId} not found for ${version}` : `No stable Fabric loader exists for ${version}; pick one explicitly`);
    checkArgs(loader.version);
    const installers = await this.cache.get('i', () => getJson<FabricInstaller[]>(`${this.meta}/versions/installer`));
    const inst = installers.find((i) => i.stable) ?? installers[0];
    if (!inst?.url) throw new UpstreamError('Fabric published no installer');
    const sum = await mavenChecksum(inst.url);
    return {
      kind: 'installer', version, buildId: loader.version, fileName: 'fabric-server-launch.jar',
      url: inst.url, algo: sum.algo, hash: sum.hash,
      installerArgs: ['server', '-mcversion', version, '-loader', loader.version, '-downloadMinecraft'],
      javaMajor: await this.mojang.javaMajor(version),
    };
  }
}

// ───────────── Forge ─────────────

interface ForgePromos { promos: Record<string, string> }

/** Forge 1.17 and newer: the installer's `--installServer` writes libraries and an argument file the JVM launches from. */
export class ForgeAdapter implements SoftwareAdapter {
  readonly type = 'FORGE' as const;
  private cache = new TtlCache(5 * 60_000);
  constructor(private readonly promotions: string, private readonly maven: string, private readonly mojang: MojangClient) {}

  private promos() { return this.cache.get('p', () => getJson<ForgePromos>(this.promotions)); }
  private async all(): Promise<string[]> {
    const xml = await this.cache.get('m', () => getText(`${this.maven}/net/minecraftforge/forge/maven-metadata.xml`));
    return metadataVersions(xml);
  }
  async listVersions(): Promise<VersionInfo[]> {
    const mc = new Set<string>();
    for (const k of Object.keys((await this.promos()).promos ?? {})) { const m = /^(.+)-(latest|recommended)$/.exec(k); if (m) mc.add(m[1]!); }
    return [...mc].filter((v) => /^1\.\d+(\.\d+)?$/.test(v) && compareVersions(v, '1.17') >= 0).sort((a, b) => compareVersions(b, a)).map((id) => ({ id, kind: 'release' as const }));
  }
  async listBuilds(version: string): Promise<BuildInfo[]> {
    const p = (await this.promos()).promos ?? {};
    const rec = p[`${version}-recommended`], latest = p[`${version}-latest`];
    return (await this.all()).filter((v) => v.startsWith(`${version}-`)).map((v) => v.slice(version.length + 1))
      .sort((a, b) => compareVersions(b, a)).map((id) => ({ id, channel: id === rec ? 'RECOMMENDED' : id === latest ? 'LATEST' : 'OTHER' }));
  }
  async resolve(version: string, buildId?: string): Promise<ResolvedArtifact> {
    checkArgs(version);
    if (compareVersions(version, '1.17') < 0) throw new UpstreamError('Enderite installs Forge for Minecraft 1.17 and newer (older versions launch differently)');
    const p = (await this.promos()).promos ?? {};
    const forge = buildId ?? p[`${version}-recommended`] ?? p[`${version}-latest`];
    if (!forge) throw new UpstreamError(`Forge does not support Minecraft ${version}`);
    checkArgs(forge);
    const full = `${version}-${forge}`;
    if (!(await this.all()).includes(full)) throw new UpstreamError(`Forge build ${forge} does not exist for Minecraft ${version}`);
    const url = `${this.maven}/net/minecraftforge/forge/${full}/forge-${full}-installer.jar`;
    const sum = await mavenChecksum(url);
    return {
      kind: 'installer', version, buildId: forge, fileName: `libraries/net/minecraftforge/forge/${full}/unix_args.txt`,
      url, algo: sum.algo, hash: sum.hash, installerArgs: ['--installServer'], javaMajor: await this.mojang.javaMajor(version),
    };
  }
}

// ───────────── NeoForge ─────────────

/** NeoForge version → Minecraft version. 21.1.5 → 1.21.1, 21.0.9 → 1.21, 26.1.2.7 → 26.1.2, 26.2.0.3 → 26.2. */
export function neoForgeMinecraft(v: string): string | null {
  const m = /^(\d+)\.(\d+)\.(\d+)(?:\.(\d+))?(?:[-+].*)?$/.exec(v);
  if (!m) return null;
  const [a, b, c, d] = [Number(m[1]), Number(m[2]), Number(m[3]), m[4]];
  if (d !== undefined) return a >= 26 ? (c === 0 ? `${a}.${b}` : `${a}.${b}.${c}`) : null;
  if (a >= 26) return null; // four components are required from 26.1 on
  if (a < 20) return null;
  return b === 0 ? `1.${a}` : `1.${a}.${b}`;
}

/** `+snapshot-N` builds target a Minecraft snapshot, not a release. */
const isSnapshotBuild = (v: string) => /\+snapshot/.test(v) || /alpha/.test(v);

export class NeoForgeAdapter implements SoftwareAdapter {
  readonly type = 'NEOFORGE' as const;
  private cache = new TtlCache(5 * 60_000);
  constructor(private readonly maven: string, private readonly mojang: MojangClient) {}

  private async all(): Promise<string[]> {
    const xml = await this.cache.get('m', () => getText(`${this.maven}/net/neoforged/neoforge/maven-metadata.xml`));
    return metadataVersions(xml).filter((v) => !isSnapshotBuild(v));
  }
  async listVersions(): Promise<VersionInfo[]> {
    const mc = new Set<string>();
    for (const v of await this.all()) { const m = neoForgeMinecraft(v); if (m) mc.add(m); }
    return [...mc].sort((a, b) => compareVersions(b, a)).map((id) => ({ id, kind: 'release' as const }));
  }
  async listBuilds(version: string): Promise<BuildInfo[]> {
    return (await this.all()).filter((v) => neoForgeMinecraft(v) === version).sort((a, b) => compareVersions(b, a))
      .map((id) => ({ id, channel: /beta|rc/i.test(id) ? 'BETA' : 'STABLE' }));
  }
  async resolve(version: string, buildId?: string): Promise<ResolvedArtifact> {
    checkArgs(version);
    const builds = await this.listBuilds(version);
    if (!builds.length) throw new UpstreamError(`NeoForge does not support Minecraft ${version}`);
    const pick = buildId ? builds.find((b) => b.id === buildId) : builds.find((b) => b.channel === 'STABLE');
    if (!pick) throw new UpstreamError(buildId ? `NeoForge build ${buildId} does not exist for Minecraft ${version}` : `No stable NeoForge build exists for ${version}; pick one explicitly`);
    checkArgs(pick.id);
    const url = `${this.maven}/net/neoforged/neoforge/${pick.id}/neoforge-${pick.id}-installer.jar`;
    const sum = await mavenChecksum(url);
    return {
      kind: 'installer', version, buildId: pick.id, fileName: `libraries/net/neoforged/neoforge/${pick.id}/unix_args.txt`,
      url, algo: sum.algo, hash: sum.hash, installerArgs: ['--install-server'], javaMajor: await this.mojang.javaMajor(version),
    };
  }
}
