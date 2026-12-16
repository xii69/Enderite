import { tr, trn } from '@/lib/i18n';
import type { DbRunState, DbTaskDto } from '@enderite/shared';

export type DbKindName = 'MARIADB' | 'REDIS';
export const apiBase = (kind: DbKindName): string => (kind === 'MARIADB' ? '/databases' : '/redis');
export const pageBase = apiBase;
export const KIND_LABEL: Record<DbKindName, string> = { MARIADB: 'MariaDB', REDIS: 'Redis' };

export const STATE_TEXT: Record<DbRunState, { readonly label: string; tone: 'ok' | 'warn' | 'bad' | 'idle' | 'busy' }> = {
  CREATING: { get label() { return tr('databases-lib.stateCreating'); }, tone: 'busy' }, STOPPED: { get label() { return tr('databases-lib.stateStopped'); }, tone: 'idle' }, STARTING: { get label() { return tr('databases-lib.stateStarting'); }, tone: 'busy' },
  RUNNING: { get label() { return tr('databases-lib.stateRunning'); }, tone: 'ok' }, ERROR: { get label() { return tr('databases-lib.stateError'); }, tone: 'bad' }, UNREACHABLE: { get label() { return tr('databases-lib.stateUnreachable'); }, tone: 'bad' },
};
/** States that change by themselves soon: the page polls faster while one is shown. */
export const isSettling = (s: DbRunState): boolean => s === 'CREATING' || s === 'STARTING';

export const taskRunning = (t: Pick<DbTaskDto, 'status'>): boolean => t.status === 'RUNNING';
export const anyTaskRunning = (ts: Pick<DbTaskDto, 'status'>[]): boolean => ts.some(taskRunning);

// ───────── connection snippets ─────────
export interface Conn { host: string; port: number; user: string; password: string; database?: string }
const yamlStr = (s: string): string => `'${s.replace(/'/g, "''")}'`;

/** What to paste into plugin configs. Only the address differs between a managed instance (its name on the shared network) and an external one. */
export function snippets(kind: DbKindName, c: Conn): { title: string; language: string; text: string }[] {
  const addr = `${c.host}:${c.port}`;
  if (kind === 'MARIADB') {
    const db = c.database || 'DATABASE';
    return [
      { title: tr('databases-lib.luckpermsConfigYml'), language: 'yaml', text: `storage-method: MariaDB\ndata:\n  address: ${yamlStr(addr)}\n  database: ${yamlStr(db)}\n  username: ${yamlStr(c.user)}\n  password: ${yamlStr(c.password)}\n` },
      { title: 'JDBC URL', language: 'text', text: `jdbc:mariadb://${addr}/${db}` },
      { title: tr('databases-lib.hostPortUserAny'), language: 'text', text: `host: ${c.host}\nport: ${c.port}\ndatabase: ${db}\nuser: ${c.user}\npassword: ${c.password}` },
    ];
  }
  const auth = c.password ? `${c.user && c.user !== 'default' ? encodeURIComponent(c.user) : ''}:${encodeURIComponent(c.password)}@` : '';
  return [
    { title: tr('databases-lib.luckpermsMessagingConfigYml'), language: 'yaml', text: `messaging-service: redis\nredis:\n  enabled: true\n  address: ${yamlStr(addr)}\n  username: ${yamlStr(c.user === 'default' ? '' : c.user)}\n  password: ${yamlStr(c.password)}\n` },
    { title: 'Redis URL', language: 'text', text: `redis://${auth}${addr}/0` },
    { title: tr('databases-lib.hostPortPasswordAny'), language: 'text', text: `host: ${c.host}\nport: ${c.port}\npassword: ${c.password}` },
  ];
}

// ───────── SQL editor ─────────
export const FILTER_OPS: { value: string; readonly label: string; needsValue: boolean }[] = [
  { value: 'eq', label: '=', needsValue: true }, { value: 'ne', label: '≠', needsValue: true }, { value: 'lt', label: '<', needsValue: true }, { value: 'lte', label: '≤', needsValue: true },
  { value: 'gt', label: '>', needsValue: true }, { value: 'gte', label: '≥', needsValue: true }, { value: 'contains', get label() { return tr('databases-lib.opContains'); }, needsValue: true }, { value: 'startswith', get label() { return tr('databases-lib.opStartsWith'); }, needsValue: true },
  { value: 'null', get label() { return tr('databases-lib.opIsNull'); }, needsValue: false }, { value: 'notnull', get label() { return tr('databases-lib.opIsNotNull'); }, needsValue: false },
];

interface Binary { $binary: true; size: number; hex?: string; base64?: string }
export const isBinary = (v: unknown): v is Binary => typeof v === 'object' && v !== null && (v as Binary).$binary === true;

/** How a cell is written in a table. */
export function cellText(v: unknown): string {
  if (v === null || v === undefined) return 'NULL';
  if (isBinary(v)) return trn('databases-lib.binaryBytes', v.size);
  if (typeof v === 'boolean') return v ? '1' : '0';
  return String(v);
}

export const cellIsLong = (v: unknown): boolean => typeof v === 'string' && (v.length > 120 || v.includes('\n'));

/** Which column values the editor can change: not binary data (it is shown as a summary only) and not generated columns. */
export function columnEditable(col: { extra: string; type: string }): boolean {
  if (/\b(VIRTUAL|STORED|PERSISTENT)\s+GENERATED\b/i.test(col.extra) || /GENERATED/i.test(col.extra)) return false;
  return !/blob|binary/i.test(col.type);
}

/** The primary key values of a row, in the form the API expects. */
export function rowKey(columns: string[], row: unknown[], primaryKey: string[]): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const k of primaryKey) out[k] = row[columns.indexOf(k)];
  return out;
}

export const pageSummary = (page: number, pageSize: number, total: number, shown: number, exact: boolean): string => {
  if (shown === 0) return total === 0 ? tr('databases-lib.noRows') : tr('databases-lib.noRowsPage');
  const from = (page - 1) * pageSize + 1;
  return tr('databases-lib.of', { from: from.toLocaleString('en-US'), value: (from + shown - 1).toLocaleString('en-US'), value2: exact ? '' : '≈', total: total.toLocaleString('en-US') });
};
export const lastPage = (total: number, pageSize: number): number => Math.max(1, Math.ceil(total / pageSize));

/** True for statements that change data or structure, so the console can ask before running them without a WHERE. */
export function looksDestructive(sql: string): string | null {
  const s = sql.replace(/\/\*[\s\S]*?\*\/|--[^\n]*|#[^\n]*/g, ' ').trim().replace(/;+\s*$/, '');
  if (/^\s*(drop|truncate)\b/i.test(s)) return tr('databases-lib.deletesTableDatabaseGood');
  if (/^\s*(delete|update)\b/i.test(s) && !/\bwhere\b/i.test(s)) return tr('databases-lib.thereNoWhereChanges');
  return null;
}

// ───────── Redis ─────────
export const TYPE_LABEL: Record<string, string> = { get string() { return tr('databases-lib.typeString'); }, get hash() { return tr('databases-lib.typeHash'); }, get list() { return tr('databases-lib.typeList'); }, get set() { return tr('databases-lib.typeSet'); }, get zset() { return tr('databases-lib.typeZset'); }, get stream() { return tr('databases-lib.typeStream'); } };
export const ttlText = (seconds: number | null): string => {
  if (seconds === null) return tr('databases-lib.noExpiry');
  if (seconds < 90) return `${seconds}s`;
  if (seconds < 5400) return `${Math.round(seconds / 60)}m`;
  if (seconds < 172800) return `${Math.round(seconds / 3600)}h`;
  return `${Math.round(seconds / 86400)}d`;
};
export const isBinaryKey = (k: string): boolean => k.startsWith('b64:');
export function replyText(v: unknown, depth = 0): string {
  if (v === null || v === undefined) return '(nil)';
  if (isBinary(v)) return trn('databases-lib.binaryBytes', v.size);
  if (Array.isArray(v)) return v.length === 0 ? '(empty)' : v.map((x, i) => `${String(i + 1).padStart(2, ' ')}) ${replyText(x, depth + 1)}`).join('\n');
  if (typeof v === 'number') return `(integer) ${v}`;
  return String(v);
}

// ───────── schedules ─────────
export const CRON_PRESETS: { readonly label: string; cron: string }[] = [
  { get label() { return tr('databases-lib.cronEveryNightAt0400'); }, cron: '0 4 * * *' }, { get label() { return tr('databases-lib.cronEvery6Hours'); }, cron: '0 */6 * * *' }, { get label() { return tr('databases-lib.cronEveryHour'); }, cron: '0 * * * *' }, { get label() { return tr('databases-lib.cronSundaysAt0300'); }, cron: '0 3 * * 0' },
];
/** Mirrors the API's rule: backups can run at most once an hour. */
export function cronProblem(expr: string): string | null {
  const f = expr.trim().split(/\s+/);
  if (f.length !== 5) return tr('databases-lib.scheduleHas5Fields');
  if (/^(\*|\*\/([1-9]|[1-5]\d))$/.test(f[0]!) && f[0] !== '*/60') return tr('databases-lib.backupsRunMostOnce');
  return null;
}
export const dbLabel = (n: number): string => `db${n}`;
export const dbNumber = (label: string): number => Number(label.replace(/^db/, ''));
