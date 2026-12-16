export const PLUGIN_SOURCES = ['modrinth', 'hangar', 'spigot'] as const;
export type PluginSource = (typeof PLUGIN_SOURCES)[number];

export interface PluginHit {
  source: PluginSource;
  /** Modrinth project id, Hangar slug, Spiget resource id. */
  externalId: string;
  slug: string;
  name: string;
  description: string;
  author: string | null;
  downloads: number;
  iconUrl: string | null;
  pageUrl: string;
  /** Minecraft versions the repository lists for the project, when it does so on search results. */
  gameVersions?: string[];
}

export interface PluginFile {
  name: string;
  url: string;
  /** Checksum algorithm the repository publishes; '' when it publishes none (Spiget). */
  algo: 'sha512' | 'sha256' | '';
  hash: string;
  size: number | null;
}

/** A plugin another plugin needs. Modrinth and Hangar-hosted dependencies name their project (installable); anything else is only a name (shown, not installable). */
export interface PluginDependency { externalId?: string; name?: string; required: boolean }

export interface PluginVersion {
  dependencies?: PluginDependency[];
  versionId: string;
  versionName: string;
  channel: 'release' | 'beta' | 'alpha';
  gameVersions: string[];
  loaders: string[];
  publishedAt: string | null;
  /** null when the repository offers no direct download (external link, premium resource). */
  file: PluginFile | null;
  unavailableReason?: string;
}

export interface SearchContext {
  /** Minecraft version of the target server. Omit to search without compatibility filtering. */
  mcVersion?: string;
  /** Modrinth loader categories that this server software can load. */
  loaders: string[];
  /** Hangar platform. */
  platform: 'PAPER' | 'VELOCITY';
  /** Search only this Modrinth project type (mods for mod loaders, so modpacks and resource packs stay out). */
  projectType?: 'mod';
  limit: number;
  offset: number;
}

export interface PluginRepo {
  readonly source: PluginSource;
  search(query: string, ctx: SearchContext): Promise<{ hits: PluginHit[]; total: number }>;
  /** Newest first. When ctx.mcVersion is set the repository is asked to filter by it. */
  versions(externalId: string, ctx: Omit<SearchContext, 'limit' | 'offset'>): Promise<PluginVersion[]>;
}
