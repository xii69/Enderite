/** Contracts shared by the API and the panel. Keep this package dependency-free. */

export * from './memory';
export * from './appearance';
export * from './icons';
export * from './tasks';
import type { CrashMemory, FlagPreset, HeapMode, MemoryPlan } from './memory';

export const API_PREFIX = '/api/v1';

export type SoftwareType = 'VANILLA' | 'SPIGOT' | 'PAPER' | 'PURPUR' | 'LEAF' | 'FOLIA' | 'VELOCITY' | 'FABRIC' | 'FORGE' | 'NEOFORGE' | 'APP';

/** The categories the server software is offered in, in display order. */
export const SOFTWARE_GROUPS = ['Plugin servers', 'Official', 'Proxies', 'Mod loaders', 'Other'] as const;
export type SoftwareGroup = (typeof SOFTWARE_GROUPS)[number];
export type ServerPowerState = 'OFFLINE' | 'STARTING' | 'RUNNING' | 'STOPPING' | 'CRASHED' | 'INSTALLING' | 'ERROR';
export type PortProtocol = 'TCP' | 'UDP';
export type ExposureScope = 'INTERNAL' | 'SHARED_NETWORK' | 'HOST_LOCAL' | 'LAN' | 'PUBLIC';

export interface ApiError {
  statusCode: number;
  error: string;
  message: string | string[];
  requestId?: string;
}

export interface Paginated<T> {
  items: T[];
  page: number;
  pageSize: number;
  total: number;
}

export interface AdminDto {
  id: string;
  username: string;
  totpEnabled: boolean;
  createdAt: string;
}

/**
 * Permissions are granted one by one or through a role (a named set of them). The owner (the first administrator) implicitly has all of them.
 * Server-scoped permissions apply to every server, or only to the servers an administrator was given access to.
 */
export const PERMISSIONS = [
  ['servers.view', 'See servers (all, or only those granted)'],
  ['servers.create', 'Create servers and use templates and the software catalogue'],
  ['servers.delete', 'Delete servers'],
  ['servers.transfer', 'Move a server to another node'],
  ['servers.console', 'Read the console and logs, and see the player lists'],
  ['servers.console.command', 'Send console commands, profile the server and share its logs'],
  ['servers.players', 'Change the whitelist, operators and bans'],
  ['servers.power', 'Start, stop and restart servers'],
  ['servers.kill', 'Force stop (kill) a server'],
  ['servers.files', 'Browse, read, search and download files'],
  ['servers.files.edit', 'Create, change, upload, move and unpack files'],
  ['servers.files.delete', 'Delete files and saved file copies'],
  ['servers.sftp', 'See and change the SFTP login, which can read, change and delete every file'],
  ['servers.import', 'Import existing server files from the node\'s import folder'],
  ['servers.shell', 'Run shell commands in the folder of a Java app (can use the network; full control of the app\'s files)'],
  ['servers.backups', 'See backups and make new ones'],
  ['servers.backups.restore', 'Restore backups'],
  ['servers.backups.download', 'Download backups (they contain the server\'s files)'],
  ['servers.backups.delete', 'Delete and lock backups and change how long they are kept'],
  ['servers.plugins', 'See installed plugins and search for new ones'],
  ['servers.plugins.manage', 'Install, update and remove plugins and modpacks (plugins run code on the server)'],
  ['servers.schedules', 'See scheduled tasks'],
  ['servers.schedules.edit', 'Create, change, run and delete scheduled tasks'],
  ['servers.settings', 'Change server settings, including startup options and the start command'],
  ['servers.software', 'Change the server software and version, and upload a server jar'],
  ['servers.network', 'Change ports and networks of a server'],
  ['nodes.view', 'See nodes and their resource usage'],
  ['nodes.manage', 'Add, edit, cordon and remove nodes; rotate secrets; enrol nodes'],
  ['networks.manage', 'Manage Docker networks and the port overview'],
  ['java.manage', 'Download, update and remove Java runtimes on nodes'],
  ['databases.query', 'Browse tables and data in MariaDB databases'],
  ['databases.edit', 'Change data and run SQL in MariaDB databases'],
  ['databases.manage', 'Create, import, back up and delete MariaDB instances, databases and users'],
  ['redis.query', 'Browse Redis keys'],
  ['redis.edit', 'Change Redis keys and run commands'],
  ['redis.manage', 'Create, import and delete Redis instances'],
  ['templates.manage', 'Create, edit and delete templates'],
  ['backups.destinations', 'Manage S3 backup destinations'],
  ['alerts.manage', 'Manage alert channels and rules'],
  ['updates.manage', 'Check for and apply panel and node updates'],
  ['audit.view', 'Read the audit log'],
  ['admins.manage', 'Create and manage administrators and their permissions'],
] as const;
export type Permission = (typeof PERMISSIONS)[number][0];
export const ALL_PERMISSIONS: readonly Permission[] = PERMISSIONS.map(([k]) => k);

/** The permissions that can differ from one server to another. Creating servers is not about a particular one. */
export const SERVER_PERMISSIONS: readonly Permission[] = ALL_PERMISSIONS.filter((p) => p.startsWith('servers.') && p !== 'servers.create');

/** A permission that is of little use without another one; choosing it in the panel chooses both. */
export const PERMISSION_BASE: Partial<Record<Permission, Permission>> = {
  'servers.console.command': 'servers.console',
  'servers.players': 'servers.console',
  'servers.kill': 'servers.power',
  'servers.files.edit': 'servers.files',
  'servers.files.delete': 'servers.files',
  'servers.backups.restore': 'servers.backups',
  'servers.backups.download': 'servers.backups',
  'servers.backups.delete': 'servers.backups',
  'servers.plugins.manage': 'servers.plugins',
  'servers.schedules.edit': 'servers.schedules',
  'databases.edit': 'databases.query',
  'redis.edit': 'redis.query',
};

/** Permissions that let somebody read a server's files, directly or by running code on it, even without `servers.files`. */
export const FILE_ACCESS_PERMISSIONS: readonly Permission[] = ['servers.sftp', 'servers.shell', 'servers.backups.download', 'servers.plugins.manage', 'servers.software', 'servers.settings', 'servers.import'];

export interface AdminAccountDto {
  id: string;
  username: string;
  isOwner: boolean;
  disabled: boolean;
  totpEnabled: boolean;
  permissions: Permission[];
  /** The role the permissions come from; null when they were chosen for this administrator alone. */
  roleId: string | null;
  allServers: boolean;
  serverIds: string[];
  /** Chosen servers on which this administrator has these permissions instead of the ones above. */
  serverPermissions: Record<string, Permission[]>;
  /** false: database permissions reach only the MariaDB and Redis instances in databaseIds. */
  allDatabases: boolean;
  databaseIds: string[];
  createdAt: string;
}

/** A database instance an administrator can be given access to. */
export interface GrantableDatabaseDto { id: string; name: string; kind: 'MARIADB' | 'REDIS' }

/** A named set of permissions. Changing it changes every administrator who has it. */
export interface RoleDto {
  id: string;
  name: string;
  description: string;
  permissions: Permission[];
  members: number;
  createdAt: string;
}

export interface NodeSystemInfo {
  hostname: string;
  os: string;
  arch: string;
  cpuCores: number;
  memoryTotalBytes: number;
  memoryUsedBytes: number;
  diskTotalBytes: number;
  diskUsedBytes: number;
  loadAvg1: number;
  uptimeSeconds: number;
  daemonVersion: string;
  dockerAvailable: boolean;
  dockerVersion?: string;
}

export interface NodeDto {
  id: string;
  name: string;
  fqdn: string;
  port: number;
  scheme: 'http' | 'https';
  isLocal: boolean;
  status: 'ONLINE' | 'OFFLINE' | 'UNKNOWN';
  lastSeenAt: string | null;
  daemonVersion: string | null;
  cordoned: boolean;
  maxServers: number | null;
  memoryLimitMb: number | null;
  diskLimitMb: number | null;
  secretRotationPending: boolean;
  /** MiB allocated to servers on this node, the node's real RAM (last sample) and a plain-words warning when they do not fit */
  allocatedMemoryMb: number; memTotalMb: number | null; memoryNote: string | null;
}

/** Daemon wire protocol version. Bumped on breaking changes; API refuses mismatching majors. */
export const DAEMON_PROTOCOL_VERSION = 6;
export const DAEMON_HEADERS = {
  node: 'x-enderite-node',
  timestamp: 'x-enderite-timestamp',
  nonce: 'x-enderite-nonce',
  signature: 'x-enderite-signature',
} as const;

// ───────────── Phase 2: servers ─────────────
export type PortScope = Exclude<ExposureScope, 'SHARED_NETWORK'>;

export interface SoftwareInfo { type: SoftwareType; label: string; needsEula: boolean; isProxy: boolean; [k: string]: unknown }
export interface VersionInfoDto { id: string; kind: 'release' | 'snapshot' | 'other'; releasedAt?: string }
export interface BuildInfoDto { id: string; channel: string; createdAt?: string }
export interface JavaRequirementDto { required: number; recommended: number; allowed: number[] }

export interface ServerLiveDto {
  cpuPercent?: number; memoryBytes: number; memoryLimitBytes: number; at: number; diskUsedBytes?: number;
  /** cgroup breakdown of the working set: anonymous (heap, native), shared memory (/tmp), page cache and kernel memory */
  anonBytes?: number; shmemBytes?: number; fileBytes?: number; kernelBytes?: number;
  /** highest working set seen since the server started (daemon-tracked on protocol 13 nodes) */ peakMemoryBytes?: number;
  /** share (0-100) of the last minute in which the CPU limit held the container back; null until measurable */ throttlePercent?: number | null;
  /** true when the disk limit is enforced by the filesystem */ diskHard?: boolean; [k: string]: unknown;
}
export interface ServerInstallationSummary {
  id: string; kind: string; status: 'PENDING' | 'RUNNING' | 'SUCCEEDED' | 'FAILED'; progress: number; error: string | null; mcVersion: string | null; verified: boolean;
}
export type JavaVendor = 'CORRETTO' | 'TEMURIN' | 'CUSTOM';
export type JavaRuntimeStatus = 'INSTALLING' | 'READY' | 'FAILED';
export interface JavaRuntimeDto {
  id: string; nodeId: string; nodeName: string; vendor: JavaVendor; name: string; major: number; version: string | null; versionText: string | null;
  sourceUrl: string | null; sha256: string | null; sizeBytes: number | null; status: JavaRuntimeStatus; progress: number; error: string | null;
  usedBy: { id: string; name: string }[]; createdAt: string;
}
export interface JavaCatalogDto { vendors: { id: JavaVendor; label: string; majors: number[]; custom: boolean }[]; baseImage: string }
export interface JavaRuntimeRef { id: string; name: string; major: number; version: string | null }
export interface ServerDto {
  id: string; name: string; description: string | null;
  software: SoftwareType; mcVersion: string; buildId: string | null;
  javaRuntimeId: string | null; javaRuntime: JavaRuntimeRef | null; jarFileName: string; programArgs: string[];
  /** the console line (regular expression) that means the server is up; null = the usual `Done (…)!` line */ readyPattern: string | null;
  /** whether the server's node can use a ready pattern (daemon protocol 18) */ readyPatternSupported: boolean;
  javaVersion: number; javaImage: string; memoryMb: number; cpuPercent: number; diskMb: number; swapMb: number; jvmFlags: string[];
  heapMode: HeapMode; heapValue: number | null; flagPreset: FlagPreset;
  envVars: Record<string, string>;
  /** labels for finding and grouping servers */ tags: string[];
  /** the icon and colour chosen for the server (null: automatic); iconSlot is the number automatic icons are picked by (see serverIcon) */
  icon: string | null; iconColor: string | null; iconSlot: number;
  /** the Docker networks the server is attached to (names, for grouping) */ networks: { id: string; name: string }[];
  /** the command and environment the container really starts with (read-only view) */ launchCommand: string[]; launchEnv: Record<string, string>;
  /** true when the caller may not see how the server starts (needs servers.settings): envVars, jvmFlags, programArgs, launchCommand and launchEnv are then empty */ startSettingsHidden: boolean;
  /** a Java image with fontconfig and fonts: `supported` = the node's daemon can build it, `ok` = this container runs on it */
  fonts: { supported: boolean; ok: boolean | null; note: string | null };
  daemonProtocol: number | null;
  /** how the limit is divided on the next start (heap, caps, /tmp); the heap is an estimate of what the JVM gets */
  memoryPlan: MemoryPlan;
  /** false while the node's daemon predates protocol 12: /tmp stays non-executable and 256 MiB */ nativeLibsOk: boolean;
  state: ServerPowerState; desiredRunning: boolean; lastError: string | null; eulaAcceptedAt: string | null; hasJar: boolean;
  crashPolicy: 'NEVER' | 'ONCE' | 'RETRY_N' | 'CONTINUOUS'; crashMaxRetries: number; crashBackoffBaseSec: number; crashBackoffMaxSec: number;
  backupRetainCount: number; backupRetainDays: number;
  createdAt: string;
  node: { id: string; name: string; status: 'ONLINE' | 'OFFLINE' | 'UNKNOWN' };
  primaryPort: { containerPort: number; hostPort: number | null; bindIp: string | null; scope: ExposureScope; protocol: PortProtocol } | null;
  address: string | null; addressNote: string | null;
  installation: ServerInstallationSummary | null;
  live: ServerLiveDto | null;
}
/** How the server list can be grouped. */
export const SERVER_GROUPS = ['none', 'tag', 'node', 'network', 'state', 'software'] as const;
export type ServerGroupBy = (typeof SERVER_GROUPS)[number];
/** A saved arrangement of the server list: filters, sort and grouping. Kept per administrator. */
export interface ServerViewConfig { q: string; state: string; tag: string; sort: string; groupBy: ServerGroupBy; favoritesOnly: boolean }
export interface ServerView { id: string; name: string; config: ServerViewConfig }
export interface ServerPreferences { favorites: string[]; views: ServerView[]; /** console commands kept under the account, for every server */ quickCommands: string[] }
/** The last minutes of CPU and memory use of a server (percent of its limit), oldest first. */
export interface ServerTrend { cpu: number[]; memory: number[] }
export interface InstallationDto {
  id: string; kind: string; status: string; progress: number; error: string | null; mcVersion: string | null; buildId: string | null;
  verified: boolean; sha256: string | null; log: string | null; createdAt: string;
}
export interface CrashDto { id: string; exitCode: number | null; oomKilled: boolean; logTail: string | null; memory: CrashMemory | null; createdAt: string }
export interface ServerActivityDto { id: string; action: string; success: boolean; createdAt: string; admin: { username: string } | null }
export interface CreateServerRequest {
  name: string; description?: string; nodeId: string; software: SoftwareType; mcVersion: string; buildId?: string; javaVersion?: number; javaRuntimeId?: string; programArgs?: string[];
  memoryMb: number; cpuPercent: number; diskMb: number; jvmFlags?: string[];
  heapMode?: HeapMode; heapValue?: number | null; flagPreset?: FlagPreset; envVars?: Record<string, string>; tags?: string[];
  port: { scope: PortScope; hostPort?: number; bindIp?: string };
  properties?: Record<string, string>; eulaAccepted: boolean; manualJar?: boolean;
}

/** Alert events an administrator can subscribe a channel to. */
export const ALERT_EVENTS = [
  ['server.crashed', 'A server crashed'],
  ['server.crash_loop', 'A server keeps crashing and automatic restarts gave up'],
  ['server.memory_high', 'A server has used over 90% of its memory limit for 5 minutes'],
  ['server.disk_exceeded', 'A server was stopped because it exceeded its disk limit'],
  ['server.disk_detached', "A server's disk is not mounted (its files, SFTP and backups are paused)"],
  ['backup.failed', 'A backup failed'],
  ['node.offline', 'A node became unreachable'],
  ['node.online', 'A node came back'],
  ['node.disk_low', 'A node is running out of disk space'],
  ['update.available', 'A new Enderite version is available'],
  ['update.failed', 'An update failed or was rolled back'],
] as const;
export type AlertEventType = (typeof ALERT_EVENTS)[number][0];
export type AlertKindName = 'WEBHOOK' | 'DISCORD' | 'TELEGRAM' | 'EMAIL';
export interface AlertChannelDto {
  id: string;
  name: string;
  kind: AlertKindName;
  enabled: boolean;
  events: AlertEventType[];
  /** Non-secret parts of the configuration (host names, recipients); secrets are never returned. */
  summary: string;
  lastSentAt: string | null;
  lastError: string | null;
}

// ---- Databases (MariaDB) and Redis ----
export type DbKind = 'MARIADB' | 'REDIS';
export type DbHosting = 'MANAGED' | 'EXTERNAL';
export type DbRunState = 'CREATING' | 'STOPPED' | 'STARTING' | 'RUNNING' | 'ERROR' | 'UNREACHABLE';
export interface DbInstanceDto {
  id: string; kind: DbKind; hosting: DbHosting; name: string; state: DbRunState; lastError: string | null;
  node: { id: string; name: string } | null; network: { id: string; name: string } | null;
  image: string | null; version: string | null; memoryMb: number | null; cpuPercent: number | null;
  /** MariaDB managed: the connection limit the container is built with; null = MariaDB's own default (151), for instances made before the setting existed. */
  maxConnections: number | null;
  /** Address other containers on the shared Docker network use (managed) or the external server's address */
  host: string | null; port: number | null; alias: string | null;
  adminUser: string; maxMemoryPolicy: string | null; appendOnly: boolean; createdAt: string;
}
export interface DbTaskDto { id: string; instanceId: string; kind: 'IMPORT_LIVE' | 'IMPORT_FILE' | 'BACKUP' | 'RESTORE'; title: string; status: 'RUNNING' | 'SUCCEEDED' | 'FAILED'; progress: number; log: string[]; error: string | null; startedAt: string; finishedAt: string | null }
export interface DbBackupDto { id: string; instanceId: string; databaseName: string; fileName: string; sizeBytes: number; sha256: string; locked: boolean; source: string; createdAt: string }
export interface DbScheduleDto { id: string; instanceId: string; databases: string[]; cron: string; timezone: string; retainCount: number; enabled: boolean; lastRunAt: string | null; nextRunAt: string | null }
export interface SqlDatabaseDto { name: string; charset: string; collation: string; tables: number; sizeBytes: number; system: boolean }
export interface SqlUserDto { user: string; host: string; databases: string[]; tracked: boolean; locked: boolean }
export interface SqlColumnDto { name: string; type: string; nullable: boolean; key: string; default: string | null; extra: string; comment: string }
export interface SqlTableDto { name: string; kind: 'TABLE' | 'VIEW'; engine: string | null; rows: number | null; sizeBytes: number | null }
export interface SqlIndexDto { name: string; unique: boolean; columns: string[]; type: string }
export interface SqlResultDto { columns: string[]; rows: unknown[][]; affectedRows: number | null; insertId: string | null; truncated: boolean; ms: number }

export interface DiagnosticHint { id: string; severity: 'error' | 'warn' | 'info'; title: string; text: string; evidence: string }

/** Where clicking a notification should lead (the panel's in-app link and the target of a push notification). */
export function noteHref(n: { event: string; serverId: string | null; nodeId: string | null }): string {
  if (n.serverId) return n.event === 'backup.failed' ? `/servers/${n.serverId}?tab=Backups` : n.event === 'server.memory_high' ? `/servers/${n.serverId}?tab=Monitoring` : `/servers/${n.serverId}`;
  if (n.nodeId) return '/nodes';
  return n.event.startsWith('update.') ? '/settings' : '/';
}

/** What the update assistant knows about a server's software (GET /servers/:id/software-update). */
export interface PluginUpdateFitDto { id: string; name: string; fileName: string; fit: 'ok' | 'incompatible' | 'unknown'; testedFor: string[] }
export interface SoftwareUpdateDto {
  supported: boolean; reason: string | null; problem: string | null; software: string; mcVersion: string; buildId: string | null;
  newerBuild: { buildId: string; version: string } | null;
  newerVersions: string[];
  target: { version: string; javaRequired: number | null; javaNow: number; javaChange: boolean; plugins: PluginUpdateFitDto[] } | null;
  lastBackupAt: string | null;
  rollback: { available: boolean; toVersion: string | null; toBuildId: string | null };
}

/** GET /servers/:id/timeline */
export interface TimelineActorDto { kind: 'admin' | 'schedule' | 'recovery' | 'system'; name: string | null }
export interface TimelineEventDto { id: string; at: string; kind: string; title: string; success: boolean; detail: string | null; by: TimelineActorDto }
export interface TimelineRunDto { startedAt: string; endedAt: string | null; seconds: number | null; end: 'stopped' | 'killed' | 'crashed' | 'restarted' | 'running' | 'unknown'; startedBy: TimelineActorDto }
export interface TimelineDto { days: number; events: TimelineEventDto[]; runs: TimelineRunDto[]; summary: { events: number; starts: number; crashes: number; longestRunSeconds: number | null; since: string | null } }

/** GET/PUT /settings/ip-policy */
export interface IpPolicyDto {
  mode: 'all' | 'restricted'; allow: string[];
  countries: Array<{ code: string; v4Count: number; v6Count: number; fetchedAt: string; v6Missing: boolean }>;
  yourIp: string | null; yourAccess: 'open' | 'loopback' | 'listed' | 'denied' | 'unreadable' | `country:${string}`; yourIpIsLocal: boolean;
}

/** GET /health/panel */
export type HealthLevel = 'ok' | 'warn' | 'bad';
export interface HealthFindingDto { level: HealthLevel; title: string; detail: string; href?: string }
export interface HealthSectionDto { id: 'daemons' | 'disk' | 'backups' | 'certificates'; title: string; level: HealthLevel; findings: HealthFindingDto[] }
export interface PanelHealthDto { generatedAt: string; level: HealthLevel; sections: HealthSectionDto[] }

/** GET /servers/:id/sftp: the built-in SFTP account of a server. */
export interface SftpDto {
  /** The node can serve SFTP now (daemon protocol 21+ and "sftpListen" set in its daemon.json). */
  available: boolean;
  /** Why it is not available, when it is not. */
  unavailableReason: string | null;
  enabled: boolean;
  readOnly: boolean;
  username: string | null;
  /** What to connect to: the node's public address (or the address this panel was opened under, for the local node). */
  host: string | null;
  port: number | null;
  /** SHA256:… as OpenSSH shows it, so a first connection can be checked. */
  hostKeyFingerprint: string | null;
  passwordSetAt: string | null;
  lastLoginAt: string | null;
  lastLoginIp: string | null;
}
/** PUT /servers/:id/sftp and POST /servers/:id/sftp/password answer. `password` is set only when one was made for you (shown once). */
export interface SftpResultDto extends SftpDto { password: string | null }
export * from './storage';
