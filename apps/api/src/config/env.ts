import { randomBytes } from 'node:crypto';
import { tmpdir } from 'node:os';

/** Where signed releases are published: GitHub serves the newest release's files under this path. */
export const DEFAULT_UPDATE_URL = 'https://github.com/xii69/Enderite/releases/latest/download';

export interface Env {
  databaseUrl: string;
  redisUrl: string;
  masterKey: Buffer;
  panelOrigin: string;
  port: number;
  cookieSecure: boolean;
  sessionTtlHours: number;
  /** Requests one API key may make in a minute (0: no limit) */
  apiKeyRatePerMinute: number;
  nodeEnv: string;
  javaImageTemplate: string;
  /** Image servers run in when they use a managed Java runtime (the runtime itself is mounted into it). Needs glibc. */
  javaRuntimeBaseImage: string;
  /** Where a server's archive rests on the panel host while it moves between nodes. */
  transferDir: string;
  /** Images for managed database containers, and where database backups rest on the panel host. */
  databases: { mariadbImage: string; redisImage: string; backupDir: string; portStart: number; portEnd: number };
  updates: { baseUrl: string | null; token: string | null; keysDir: string; dir: string };
  upstream: { mojangManifest: string; paperApi: string; purpurApi: string; leafApi: string; ipdeny: string; spigotBuildTools: string; spigotVersions: string; modrinthApi: string; hangarApi: string; spigetApi: string; fabricMeta: string; forgePromotions: string; forgeMaven: string; neoforgeMaven: string; mclogsApi: string };
}

function required(name: string, v: string | undefined): string {
  if (!v) throw new Error(`Missing required environment variable ${name}`);
  return v;
}

export function loadEnv(src: NodeJS.ProcessEnv = process.env): Env {
  const keyB64 = required('ENDERITE_MASTER_KEY', src.ENDERITE_MASTER_KEY);
  const masterKey = Buffer.from(keyB64, 'base64');
  if (masterKey.length !== 32) {
    throw new Error('ENDERITE_MASTER_KEY must be 32 bytes, base64-encoded (e.g. `openssl rand -base64 32`)');
  }
  const port = Number(src.API_PORT ?? 4000);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('API_PORT is invalid');
  const keyRate = Number(src.API_KEY_RATE_PER_MINUTE || 600);
  if (!Number.isInteger(keyRate) || keyRate < 0) throw new Error('API_KEY_RATE_PER_MINUTE must be a whole number (0 turns the limit off)');
  return {
    databaseUrl: required('DATABASE_URL', src.DATABASE_URL),
    redisUrl: required('REDIS_URL', src.REDIS_URL),
    masterKey,
    panelOrigin: (src.PANEL_ORIGIN ?? 'http://localhost:3000').replace(/\/$/, ''),
    port,
    cookieSecure: src.COOKIE_SECURE === 'true',
    sessionTtlHours: Number(src.SESSION_TTL_HOURS ?? 24 * 7),
    apiKeyRatePerMinute: keyRate,
    nodeEnv: src.NODE_ENV ?? 'production',
    javaImageTemplate: src.ENDERITE_JAVA_IMAGE_TEMPLATE ?? 'eclipse-temurin:{major}-jre',
    javaRuntimeBaseImage: src.ENDERITE_JAVA_RUNTIME_BASE_IMAGE ?? 'debian:bookworm-slim',
    transferDir: src.ENDERITE_TRANSFER_DIR ?? tmpdir(),
    databases: {
      mariadbImage: src.ENDERITE_MARIADB_IMAGE ?? 'mariadb:11.4',
      redisImage: src.ENDERITE_REDIS_IMAGE ?? 'redis:7',
      backupDir: src.ENDERITE_DB_BACKUP_DIR ?? `${tmpdir()}/enderite-db-backups`,
      portStart: Number(src.ENDERITE_DB_PORT_START ?? 33000),
      portEnd: Number(src.ENDERITE_DB_PORT_END ?? 33999),
    },
    updates: {
      // Default: the newest GitHub release of the official repository. Set ENDERITE_UPDATE_URL= (empty) to turn update checks off.
      baseUrl: (src.ENDERITE_UPDATE_URL ?? DEFAULT_UPDATE_URL).replace(/\/+$/, '') || null,
      token: src.ENDERITE_UPDATE_TOKEN || null,
      keysDir: src.ENDERITE_RELEASE_KEYS_DIR ?? '/etc/enderite/release-keys',
      dir: src.ENDERITE_UPDATES_DIR ?? '/var/lib/enderite/updates',
    },
    upstream: {
      mojangManifest: src.ENDERITE_MOJANG_MANIFEST_URL ?? 'https://piston-meta.mojang.com/mc/game/version_manifest_v2.json',
      paperApi: (src.ENDERITE_PAPER_API_URL ?? 'https://fill.papermc.io/v3').replace(/\/$/, ''),
      purpurApi: (src.ENDERITE_PURPUR_API_URL ?? 'https://api.purpurmc.org/v2').replace(/\/$/, ''),
      leafApi: (src.ENDERITE_LEAF_API_URL ?? 'https://api.leafmc.one/v2').replace(/\/$/, ''),
      ipdeny: (src.ENDERITE_IPDENY_URL ?? 'https://www.ipdeny.com').replace(/\/$/, ''),
      spigotBuildTools: src.ENDERITE_SPIGOT_BUILDTOOLS_URL ?? 'https://hub.spigotmc.org/jenkins/job/BuildTools/lastSuccessfulBuild/artifact/target/BuildTools.jar',
      spigotVersions: (src.ENDERITE_SPIGOT_VERSIONS_URL ?? 'https://hub.spigotmc.org/versions').replace(/\/$/, ''),
      fabricMeta: (src.ENDERITE_FABRIC_META_URL ?? 'https://meta.fabricmc.net/v2').replace(/\/$/, ''),
      forgePromotions: src.ENDERITE_FORGE_PROMOTIONS_URL ?? 'https://files.minecraftforge.net/net/minecraftforge/forge/promotions_slim.json',
      forgeMaven: (src.ENDERITE_FORGE_MAVEN_URL ?? 'https://maven.minecraftforge.net').replace(/\/$/, ''),
      mclogsApi: (src.ENDERITE_MCLOGS_API_URL ?? 'https://api.mclo.gs').replace(/\/$/, ''),
      neoforgeMaven: (src.ENDERITE_NEOFORGE_MAVEN_URL ?? 'https://maven.neoforged.net/releases').replace(/\/$/, ''),
      modrinthApi: (src.ENDERITE_MODRINTH_API_URL ?? 'https://api.modrinth.com/v2').replace(/\/$/, ''),
      hangarApi: (src.ENDERITE_HANGAR_API_URL ?? 'https://hangar.papermc.io/api/v1').replace(/\/$/, ''),
      spigetApi: (src.ENDERITE_SPIGET_API_URL ?? 'https://api.spiget.org/v2').replace(/\/$/, ''),
    },
  };
}

export const ENV = Symbol('ENV');
export const generateMasterKey = () => randomBytes(32).toString('base64');
