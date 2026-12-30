'use client';
import type { ReactNode } from 'react';
import { FILE_ACCESS_PERMISSIONS, PERMISSIONS, PERMISSION_BASE, SERVER_PERMISSIONS, type GrantableDatabaseDto, type Permission, type RoleDto, type ServerDto } from '@enderite/shared';
import { useT } from '@/components/appearance-provider';
import { rich } from '@/lib/i18n/rich';

/** With a role, `permissions` is what it was before the role was chosen: it comes back when the role is taken away again. */
export type AccessDraft = { roleId: string | null; permissions: Set<Permission>; allServers: boolean; serverIds: Set<string>; serverPermissions: Record<string, Set<Permission>>; allDatabases: boolean; databaseIds: Set<string> };

export const usesDatabasePermissions = (permissions: readonly string[]) => permissions.some((p) => p.startsWith('databases.') || p.startsWith('redis.'));

const toggle = <T,>(set: Set<T>, v: T) => { const n = new Set(set); if (n.has(v)) n.delete(v); else n.add(v); return n; };

type Group = 'general' | 'console' | 'files' | 'backups' | 'plugins' | 'setup' | 'machines' | 'data' | 'panel';
/** Every permission belongs to the first group whose prefix it starts with. */
const GROUPS: [Group, string[]][] = [
  ['console', ['servers.console', 'servers.players', 'servers.power', 'servers.kill']],
  ['files', ['servers.files', 'servers.sftp', 'servers.import', 'servers.shell']],
  ['backups', ['servers.backups']],
  ['plugins', ['servers.plugins', 'servers.schedules']],
  ['setup', ['servers.settings', 'servers.software', 'servers.network']],
  ['general', ['servers.']],
  ['machines', ['nodes.', 'networks.', 'java.']],
  ['data', ['databases.', 'redis.']],
  ['panel', ['']],
];
const GROUP_ORDER: Group[] = ['general', 'console', 'files', 'backups', 'plugins', 'setup', 'machines', 'data', 'panel'];
const groupOf = (p: string): Group => GROUPS.find(([, prefixes]) => prefixes.some((x) => p.startsWith(x)))![0];

/** Ticking a permission also ticks the one it builds on; unticking that one takes the others with it. */
function flip(value: Set<Permission>, key: Permission): Set<Permission> {
  const n = new Set(value);
  if (n.has(key)) {
    n.delete(key);
    for (const [p, base] of Object.entries(PERMISSION_BASE)) if (base === key) n.delete(p as Permission);
  } else {
    n.add(key);
    const base = PERMISSION_BASE[key];
    if (base) n.add(base);
  }
  return n;
}

/**
 * The list of permissions; the ones the signed-in administrator does not have cannot be given away.
 * `perServer` shows only what can differ between servers.
 */
export function PermissionList({ value, onChange, mine, perServer, legend }: { value: Set<Permission>; onChange: (v: Set<Permission>) => void; mine: readonly Permission[]; perServer?: boolean; legend?: string }) {
  const { t } = useT();
  const shown = PERMISSIONS.filter(([key]) => !perServer || SERVER_PERMISSIONS.includes(key));
  return (
    <fieldset>
      <legend className="mb-1.5 text-xs font-medium text-muted">{legend ?? rich(t('admins-page.permissionsSpanYouOnly'), { span: (c) => <span className="font-normal">{c}</span> })}</legend>
      <div className="space-y-3">
        {GROUP_ORDER.map((group) => {
          const items = shown.filter(([key]) => groupOf(key) === group);
          if (!items.length) return null;
          const free = items.map(([k]) => k).filter((k) => mine.includes(k));
          const all = free.length > 0 && free.every((k) => value.has(k));
          return (
            <div key={group} data-testid={`perm-group-${group}`}>
              <div className="flex items-center gap-3">
                <h4 className="text-xs font-semibold">{t(`permissions.group.${group}`)}</h4>
                {free.length > 1 && <button type="button" className="text-xs text-accent hover:underline" onClick={() => onChange(free.reduce((set, k) => (set.has(k) === all ? flip(set, k) : set), value))}>{all ? t('permissions.clearGroup') : t('permissions.allGroup')}</button>}
              </div>
              <div className="grid gap-x-4 gap-y-1 sm:grid-cols-2 2xl:grid-cols-3">
                {items.map(([key, desc]) => (
                  <label key={key} className="flex items-start gap-2 rounded px-1 py-1 text-sm hover:bg-surface-2">
                    <input type="checkbox" className="mt-1" checked={value.has(key)} disabled={!mine.includes(key)} onChange={() => onChange(flip(value, key))} />
                    <span><span className="font-mono text-xs">{key}</span><span className="block text-xs text-muted">{desc}</span></span>
                  </label>
                ))}
              </div>
            </div>
          );
        })}
      </div>
    </fieldset>
  );
}

/** Says so when somebody without the file permission could still get at the files. */
export function FileReachNote({ permissions }: { permissions: Iterable<Permission> }) {
  const { t } = useT();
  const set = new Set(permissions);
  const through = FILE_ACCESS_PERMISSIONS.filter((p) => set.has(p));
  if (set.has('servers.files') || !through.length) return null;
  return <p role="note" className="rounded-md border border-warn/40 bg-warn/10 px-3 py-2 text-xs">{t('permissions.reachesFiles', { list: through.join(', ') })}</p>;
}

/** Every server, or a chosen few. `extra` adds something under each chosen server. */
export function ServerChoice({ all, ids, allLabel, onAll, onIds, servers, extra }: { all: boolean; ids: Set<string>; allLabel: string; onAll: (v: boolean) => void; onIds: (v: Set<string>) => void; servers: ServerDto[]; extra?: (s: ServerDto) => ReactNode }) {
  const { t } = useT();
  return (
    <fieldset>
      <legend className="mb-1.5 text-xs font-medium text-muted">{t('admins-page.serverAccess')}</legend>
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={all} onChange={(e) => onAll(e.target.checked)} />{allLabel}</label>
      {!all && (
        <div className={extra ? 'mt-2 space-y-1 rounded-md border border-border p-2' : 'mt-2 grid max-h-48 gap-1 overflow-auto rounded-md border border-border p-2 sm:grid-cols-2'}>
          {servers.length === 0 ? <p className="text-xs text-muted">{t('admins-page.noServersExistYet')}</p> : servers.map((s) => (
            <div key={s.id}>
              <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={ids.has(s.id)} onChange={() => onIds(toggle(ids, s.id))} />{s.name}</label>
              {ids.has(s.id) && extra?.(s)}
            </div>
          ))}
        </div>
      )}
    </fieldset>
  );
}

/** Every MariaDB and Redis instance, or a chosen few. Only someone who may use them all can give them all. */
function DatabaseChoice({ all, ids, onAll, onIds, databases, mayGiveAll }: { all: boolean; ids: Set<string>; onAll: (v: boolean) => void; onIds: (v: Set<string>) => void; databases: GrantableDatabaseDto[]; mayGiveAll: boolean }) {
  const { t } = useT();
  return (
    <fieldset>
      <legend className="mb-1.5 text-xs font-medium text-muted">{t('admins-page.databaseAccess')}</legend>
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={all} disabled={!mayGiveAll} onChange={(e) => onAll(e.target.checked)} />{t('admins-page.allDatabasesIncludingOnes')}</label>
      {!all && (
        <div className="mt-2 grid max-h-48 gap-1 overflow-auto rounded-md border border-border p-2 sm:grid-cols-2">
          {databases.length === 0 ? <p className="text-xs text-muted">{t('admins-page.noDatabasesExistYet')}</p> : databases.map((d) => (
            <label key={d.id} className="flex items-center gap-2 text-sm"><input type="checkbox" checked={ids.has(d.id)} onChange={() => onIds(toggle(ids, d.id))} />{d.name}<span className="text-xs text-muted">{d.kind === 'MARIADB' ? 'MariaDB' : 'Redis'}</span></label>
          ))}
        </div>
      )}
    </fieldset>
  );
}

export function PermissionPicker({ draft, setDraft, mine, mineOn, servers, databases, mayGiveAllDatabases, roles }: { roles: RoleDto[]; draft: AccessDraft; setDraft: (d: AccessDraft) => void; mine: readonly Permission[]; /** what the signed-in administrator holds on one server */ mineOn: (serverId: string) => readonly Permission[]; servers: ServerDto[]; databases: GrantableDatabaseDto[]; mayGiveAllDatabases: boolean }) {
  const { t } = useT();
  const role = roles.find((x) => x.id === draft.roleId);
  const general: Set<Permission> = role ? new Set(role.permissions) : draft.permissions;
  const usesDatabases = usesDatabasePermissions([...general]);
  const setOverride = (id: string, value: Set<Permission> | null) => {
    const next = { ...draft.serverPermissions };
    if (value) next[id] = value; else delete next[id];
    setDraft({ ...draft, serverPermissions: next });
  };
  /** Starts from what applies to the server now, as far as it can be given. */
  const start = (id: string) => new Set<Permission>(SERVER_PERMISSIONS.filter((p) => (general.has(p) || p === 'servers.view') && mineOn(id).includes(p)));
  return (
    <div className="space-y-4">
      {roles.length > 0 && (
        <label className="block max-w-md text-xs font-medium text-muted">{t('roles.choose')}
          <select value={draft.roleId ?? ''} onChange={(e) => setDraft({ ...draft, roleId: e.target.value || null })} className="mt-1.5 block h-9 w-full rounded-md border border-border bg-bg px-3 text-sm font-normal text-fg">
            <option value="">{t('roles.none')}</option>
            {roles.map((x) => { const beyond = x.permissions.some((p) => !mine.includes(p)); return <option key={x.id} value={x.id} disabled={beyond && x.id !== draft.roleId}>{beyond ? t('roles.cannot', { name: x.name }) : x.name}</option>; })}
          </select>
        </label>
      )}
      {role ? <p className="text-xs text-muted">{role.description && <span className="block">{role.description}</span>}{role.permissions.length ? <span className="font-mono">{role.permissions.join(', ')}</span> : '—'}</p>
        : <PermissionList value={draft.permissions} onChange={(permissions) => setDraft({ ...draft, permissions })} mine={mine} />}
      <FileReachNote permissions={general} />
      <ServerChoice all={draft.allServers} ids={draft.serverIds} allLabel={t('admins-page.allServersIncludingOnes')} servers={servers} onAll={(allServers) => setDraft({ ...draft, allServers })} onIds={(serverIds) => setDraft({ ...draft, serverIds })}
        extra={(s) => {
          const own = draft.serverPermissions[s.id];
          return (
            <div className="mb-2 ml-6">
              <label className="flex items-center gap-2 text-xs text-muted"><input type="checkbox" checked={!!own} onChange={(e) => setOverride(s.id, e.target.checked ? start(s.id) : null)} aria-label={t('permissions.differentFor', { name: s.name })} />{t('permissions.different')}</label>
              {own && <div className="mt-2 space-y-2 rounded-md border border-border p-2" data-testid={`server-permissions-${s.name}`}>
                <PermissionList perServer legend={t('permissions.onThisServer', { name: s.name })} value={own} mine={mineOn(s.id)} onChange={(v) => setOverride(s.id, new Set([...v, 'servers.view']))} />
                <FileReachNote permissions={own} />
              </div>}
            </div>
          );
        }} />
      {usesDatabases && <DatabaseChoice all={draft.allDatabases} ids={draft.databaseIds} databases={databases} mayGiveAll={mayGiveAllDatabases} onAll={(allDatabases) => setDraft({ ...draft, allDatabases })} onIds={(databaseIds) => setDraft({ ...draft, databaseIds })} />}
    </div>
  );
}
