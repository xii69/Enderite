import type { SoftwareType } from '@enderite/shared';

export interface VersionInfo { id: string; kind: 'release' | 'snapshot' | 'other'; releasedAt?: string }
export interface BuildInfo { id: string; channel: string; createdAt?: string }

export interface ResolvedArtifact {
  kind: 'download' | 'buildtools' | 'installer';
  /** Minecraft version (or proxy version for Velocity) this artifact is for. */
  version: string;
  buildId: string | null;
  fileName: string;
  /** download */
  url?: string;
  algo?: 'md5' | 'sha1' | 'sha256';
  hash?: string;
  size?: number;
  /** buildtools (Spigot is compiled, not downloaded) */
  buildToolsUrl?: string;
  rev?: string;
  /** installer: arguments for the installer jar, and (in fileName) the file the server is started from afterwards */
  installerArgs?: string[];
  /** Minimum Java major version the upstream says this version needs. */
  javaMajor: number;
}

export interface SoftwareAdapter {
  readonly type: SoftwareType;
  listVersions(): Promise<VersionInfo[]>;
  listBuilds(version: string, channel?: string): Promise<BuildInfo[]>;
  resolve(version: string, buildId?: string): Promise<ResolvedArtifact>;
}

export class UpstreamError extends Error {}
