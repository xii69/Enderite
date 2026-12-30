'use client';
import { PERMISSIONS, type GrantableDatabaseDto, type Permission, type RoleDto, type ServerDto } from '@enderite/shared';
import { useT } from '@/components/appearance-provider';
import { rich } from '@/lib/i18n/rich';

/** With a role, `permissions` is what it was before the role was chosen: it comes back when the role is taken away again. */
export type AccessDraft = { roleId: string | null; permissions: Set<Permission>; allServers: boolean; serverIds: Set<string>; allDatabases: boolean; databaseIds: Set<string> };

export const usesDatabasePermissions = (permissions: readonly string[]) => permissions.some((p) => p.startsWith('databases.') || p.startsWith('redis.'));

const toggle = <T,>(set: Set<T>, v: T) => { const n = new Set(set); if (n.has(v)) n.delete(v); else n.add(v); return n; };

/** The list of permissions; the ones the signed-in administrator does not have cannot be given away. */
export function PermissionList({ value, onChange, mine }: { value: Set<Permission>; onChange: (v: Set<Permission>) => void; mine: readonly Permission[] }) {
  const { t } = useT();
  return (
    <fieldset>
      <legend className="mb-1.5 text-xs font-medium text-muted">{rich(t('admins-page.permissionsSpanYouOnly'), { span: (c) => <span className="font-normal">{c}</span> })}</legend>
      <div className="grid gap-x-4 gap-y-1 sm:grid-cols-2 2xl:grid-cols-3">
        {PERMISSIONS.map(([key, desc]) => (
          <label key={key} className="flex items-start gap-2 rounded px-1 py-1 text-sm hover:bg-surface-2">
            <input type="checkbox" className="mt-1" checked={value.has(key)} disabled={!mine.includes(key)} onChange={() => onChange(toggle(value, key))} />
            <span><span className="font-mono text-xs">{key}</span><span className="block text-xs text-muted">{desc}</span></span>
          </label>
        ))}
      </div>
    </fieldset>
  );
}

/** Every server, or a chosen few. */
export function ServerChoice({ all, ids, allLabel, onAll, onIds, servers }: { all: boolean; ids: Set<string>; allLabel: string; onAll: (v: boolean) => void; onIds: (v: Set<string>) => void; servers: ServerDto[] }) {
  const { t } = useT();
  return (
    <fieldset>
      <legend className="mb-1.5 text-xs font-medium text-muted">{t('admins-page.serverAccess')}</legend>
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={all} onChange={(e) => onAll(e.target.checked)} />{allLabel}</label>
      {!all && (
        <div className="mt-2 grid max-h-48 gap-1 overflow-auto rounded-md border border-border p-2 sm:grid-cols-2">
          {servers.length === 0 ? <p className="text-xs text-muted">{t('admins-page.noServersExistYet')}</p> : servers.map((s) => (
            <label key={s.id} className="flex items-center gap-2 text-sm"><input type="checkbox" checked={ids.has(s.id)} onChange={() => onIds(toggle(ids, s.id))} />{s.name}</label>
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

export function PermissionPicker({ draft, setDraft, mine, servers, databases, mayGiveAllDatabases, roles }: { roles: RoleDto[]; draft: AccessDraft; setDraft: (d: AccessDraft) => void; mine: readonly Permission[]; servers: ServerDto[]; databases: GrantableDatabaseDto[]; mayGiveAllDatabases: boolean }) {
  const { t } = useT();
  const role = roles.find((x) => x.id === draft.roleId);
  const usesDatabases = usesDatabasePermissions(role ? role.permissions : [...draft.permissions]);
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
      {role ? <p className="text-xs text-muted">{role.permissions.length ? <span className="font-mono">{role.permissions.join(', ')}</span> : '—'}</p>
        : <PermissionList value={draft.permissions} onChange={(permissions) => setDraft({ ...draft, permissions })} mine={mine} />}
      <ServerChoice all={draft.allServers} ids={draft.serverIds} allLabel={t('admins-page.allServersIncludingOnes')} servers={servers} onAll={(allServers) => setDraft({ ...draft, allServers })} onIds={(serverIds) => setDraft({ ...draft, serverIds })} />
      {usesDatabases && <DatabaseChoice all={draft.allDatabases} ids={draft.databaseIds} databases={databases} mayGiveAll={mayGiveAllDatabases} onAll={(allDatabases) => setDraft({ ...draft, allDatabases })} onIds={(databaseIds) => setDraft({ ...draft, databaseIds })} />}
    </div>
  );
}
