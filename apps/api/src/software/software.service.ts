import { BadRequestException, BadGatewayException, Inject, Injectable } from '@nestjs/common';
import type { SoftwareGroup, SoftwareType } from '@enderite/shared';
import { ENV, Env } from '../config/env';
import { MojangClient, VanillaAdapter } from './mojang';
import { PaperFamilyAdapter } from './papermc';
import { SpigotAdapter } from './spigot';
import { PurpurAdapter } from './purpur';
import { LeafAdapter } from './leaf';
import { FabricAdapter, ForgeAdapter, NeoForgeAdapter } from './loaders';
import { ResolvedArtifact, SoftwareAdapter, UpstreamError } from './types';
import { allowedJavaMajors, imageMajorFor } from './java';

export const SOFTWARE_META: Record<SoftwareType, { label: string; description: string; needsEula: boolean; supportsPlugins: boolean; containerPort: number; isProxy: boolean; hasBuilds: boolean; group: SoftwareGroup; isApp?: true }> = {
  VANILLA: { label: 'Vanilla', description: 'Official Mojang server', needsEula: true, supportsPlugins: false, containerPort: 25565, isProxy: false, hasBuilds: false, group: 'Official' },
  SPIGOT: { label: 'Spigot', description: 'Compiled from source with BuildTools (slow, unverifiable)', needsEula: true, supportsPlugins: true, containerPort: 25565, isProxy: false, hasBuilds: false, group: 'Plugin servers' },
  PAPER: { label: 'Paper', description: 'High-performance Spigot fork', needsEula: true, supportsPlugins: true, containerPort: 25565, isProxy: false, hasBuilds: true, group: 'Plugin servers' },
  PURPUR: { label: 'Purpur', description: 'Paper fork with many extra gameplay options (MD5 checksum only)', needsEula: true, supportsPlugins: true, containerPort: 25565, isProxy: false, hasBuilds: true, group: 'Plugin servers' },
  LEAF: { label: 'Leaf', description: 'Paper fork for large servers that keeps vanilla behaviour; most builds are experimental', needsEula: true, supportsPlugins: true, containerPort: 25565, isProxy: false, hasBuilds: true, group: 'Plugin servers' },
  FOLIA: { label: 'Folia', description: 'Regionised multithreaded Paper fork (plugins must support Folia)', needsEula: true, supportsPlugins: true, containerPort: 25565, isProxy: false, hasBuilds: true, group: 'Plugin servers' },
  VELOCITY: { label: 'Velocity', description: 'Modern Minecraft proxy', needsEula: false, supportsPlugins: true, containerPort: 25577, isProxy: true, hasBuilds: true, group: 'Proxies' },
  FABRIC: { label: 'Fabric', description: 'Lightweight mod loader (installer from Fabric, mods from Modrinth)', needsEula: true, supportsPlugins: true, containerPort: 25565, isProxy: false, hasBuilds: true, group: 'Mod loaders' },
  FORGE: { label: 'Forge', description: 'Mod loader for Minecraft 1.17 and newer (runs the official installer)', needsEula: true, supportsPlugins: true, containerPort: 25565, isProxy: false, hasBuilds: true, group: 'Mod loaders' },
  NEOFORGE: { label: 'NeoForge', description: 'Modern Forge successor (runs the official installer)', needsEula: true, supportsPlugins: true, containerPort: 25565, isProxy: false, hasBuilds: true, group: 'Mod loaders' },
  APP: { label: 'Java app', description: 'Any Java program that is not a Minecraft server: you upload the JAR and set its arguments and port', needsEula: false, supportsPlugins: false, containerPort: 8080, isProxy: false, hasBuilds: false, isApp: true, group: 'Other' },
};

@Injectable()
export class SoftwareService {
  private readonly adapters: Record<Exclude<SoftwareType, 'APP'>, SoftwareAdapter>;
  readonly mojang: MojangClient;

  constructor(@Inject(ENV) private readonly env: Env) {
    this.mojang = new MojangClient(env.upstream.mojangManifest);
    const api = env.upstream.paperApi;
    this.adapters = {
      VANILLA: new VanillaAdapter(this.mojang),
      PAPER: new PaperFamilyAdapter('PAPER', 'paper', api, this.mojang),
      PURPUR: new PurpurAdapter(env.upstream.purpurApi, this.mojang),
      LEAF: new LeafAdapter(env.upstream.leafApi, this.mojang),
      FOLIA: new PaperFamilyAdapter('FOLIA', 'folia', api, this.mojang),
      VELOCITY: new PaperFamilyAdapter('VELOCITY', 'velocity', api, this.mojang),
      FABRIC: new FabricAdapter(env.upstream.fabricMeta, this.mojang),
      FORGE: new ForgeAdapter(env.upstream.forgePromotions, env.upstream.forgeMaven, this.mojang),
      NEOFORGE: new NeoForgeAdapter(env.upstream.neoforgeMaven, this.mojang),
      SPIGOT: new SpigotAdapter(this.mojang, env.upstream.spigotBuildTools, env.upstream.spigotVersions),
    };
  }

  /** A Java app has nothing to download: callers must not ask. */
  private pick(type: SoftwareType): SoftwareAdapter {
    if (type === 'APP') throw new BadRequestException('A Java app has no downloadable software: upload its JAR instead');
    return this.adapters[type];
  }

  adapter(type: SoftwareType) { return this.pick(type); }

  /** Upstream failures are the upstream's fault: surface them as 502 with the real reason. */
  async wrap<T>(f: () => Promise<T>): Promise<T> {
    try { return await f(); } catch (e) {
      if (e instanceof UpstreamError) throw new BadGatewayException(e.message);
      throw e;
    }
  }

  list() { return (Object.keys(SOFTWARE_META) as SoftwareType[]).map((type) => ({ type, ...SOFTWARE_META[type] })); }
  versions(type: SoftwareType) { return this.wrap(() => this.pick(type).listVersions()); }
  builds(type: SoftwareType, version: string, channel?: string) { return this.wrap(() => this.pick(type).listBuilds(version, channel)); }
  resolve(type: SoftwareType, version: string, buildId?: string): Promise<ResolvedArtifact> {
    if (!/^[A-Za-z0-9][A-Za-z0-9._+-]{0,63}$/.test(version)) throw new BadRequestException('Invalid version');
    return this.wrap(() => this.pick(type).resolve(version, buildId));
  }

  async java(type: SoftwareType, version: string) {
    this.pick(type);
    const required = await this.wrap(async () => (type === 'VELOCITY' ? 17 : await this.mojang.javaMajor(version)));
    return { required, recommended: imageMajorFor(required), allowed: allowedJavaMajors(required) };
  }
}
