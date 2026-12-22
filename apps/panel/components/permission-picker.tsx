'use client';
import { PERMISSIONS, type Permission, type ServerDto } from '@enderite/shared';
import { useT } from '@/components/appearance-provider';
import { rich } from '@/lib/i18n/rich';

export type AccessDraft = { permissions: Set<Permission>; allServers: boolean; serverIds: Set<string> };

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

export function PermissionPicker({ draft, setDraft, mine, servers }: { draft: AccessDraft; setDraft: (d: AccessDraft) => void; mine: readonly Permission[]; servers: ServerDto[] }) {
  const { t } = useT();
  return (
    <div className="space-y-4">
      <PermissionList value={draft.permissions} onChange={(permissions) => setDraft({ ...draft, permissions })} mine={mine} />
      <ServerChoice all={draft.allServers} ids={draft.serverIds} allLabel={t('admins-page.allServersIncludingOnes')} servers={servers} onAll={(allServers) => setDraft({ ...draft, allServers })} onIds={(serverIds) => setDraft({ ...draft, serverIds })} />
    </div>
  );
}
