'use client';
import { useAuth } from '@/components/auth-provider';
import { FormEvent, useCallback, useEffect, useState } from 'react';
import { Lock } from 'lucide-react';
import type { ServerDto } from '@enderite/shared';
import { api } from '@/lib/api';
import { applyChanges, FIELDS, LOCKED, parseLines, toMap, validateField, type Field } from '@/lib/properties';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { ErrorText, Input, Label } from '@/components/ui/input';
import { IdentityCard } from './identity-card';
import { useT } from '@/components/appearance-provider';

const SELECT = 'h-9 w-full rounded-md border border-border bg-bg px-3 text-sm';
const PATH = 'server.properties';

/** Visual editor for server.properties. Only changed keys are written; comments, order and unknown keys are kept. */
export function ConfigTab({ server }: { server: ServerDto }) {
  const { canOn } = useAuth();
  const { t } = useT();
  const [orig, setOrig] = useState<Record<string, string> | null>(null);
  const [vals, setVals] = useState<Record<string, string>>({});
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const [missing, setMissing] = useState(false);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      const f = await api<{ binary: boolean; content: string }>('GET', `/servers/${server.id}/files/content?path=${PATH}`);
      const m = toMap(parseLines(f.content));
      setOrig(m); setVals(m); setMissing(false); setError('');
    } catch (e) {
      if ((e as { status?: number }).status === 404) { setMissing(true); setOrig({}); setVals({}); } else setError((e as Error).message);
    }
  }, [server.id]);
  useEffect(() => { void load(); }, [load]);

  if (orig === null) return <p className="text-sm text-muted">{error || t('common.loading')}</p>;
  const eff = (f: Field) => vals[f.key] ?? f.default;
  const problems: Record<string, string> = {};
  const changes: Record<string, string> = {};
  for (const g of FIELDS) for (const f of g.fields) {
    const v = eff(f);
    const p = validateField(f, v);
    if (p) problems[f.key] = p;
    // A key missing from the file only counts as changed once it differs from Minecraft's default.
    if (f.key in orig ? v !== orig[f.key] : v !== f.default) changes[f.key] = v;
  }
  const dirty = Object.keys(changes).length > 0;
  const known = new Set(FIELDS.flatMap((g) => g.fields.map((f) => f.key)));
  const others = Object.entries(orig).filter(([k]) => !known.has(k));

  async function save(e: FormEvent) {
    e.preventDefault();
    if (Object.keys(problems).length) return setError(t('config-tab.fixHighlightedFieldsFirst'));
    setBusy(true); setError(''); setNote('');
    try {
      // Re-read right before writing so edits made elsewhere (the file editor, the server itself) are not clobbered.
      const latest = await api<{ binary: boolean; content: string }>('GET', `/servers/${server.id}/files/content?path=${PATH}`).catch(() => ({ binary: false, content: '' }));
      await api('PUT', `/servers/${server.id}/files/content?path=${PATH}`, { content: applyChanges(latest.content, changes) });
      setNote(server.state === 'RUNNING' || server.state === 'STARTING' ? t('config-tab.savedRestartServerApply') : t('config-tab.savedSettingsApplyNext'));
      await load();
    } catch (err) { setError((err as Error).message); } finally { setBusy(false); }
  }

  return (
    <form onSubmit={save} className="space-y-4" aria-label={t('config-tab.serverProperties')}>
      {missing && <p className="rounded-md border border-border bg-surface px-3 py-2 text-sm text-muted">{t('config-tab.serverPropertiesDoesExist')}</p>}
      <IdentityCard server={server} motd={vals.motd ?? 'A Minecraft Server'} />
      {FIELDS.map((g) => (
        <Card key={g.group} className="space-y-4 p-4">
          <h3 className="text-sm font-medium">{g.group}</h3>
          <div className="grid gap-4 md:grid-cols-2">
            {g.fields.map((f) => {
              const id = `p-${f.key}`;
              const bad = problems[f.key];
              return (
                <div key={f.key} className={f.type === 'bool' ? 'flex flex-col justify-end' : ''}>
                  {f.type === 'bool' ? (
                    <label className="flex items-center gap-2 text-sm"><input id={id} type="checkbox" checked={eff(f) === 'true'} onChange={(e) => setVals({ ...vals, [f.key]: e.target.checked ? 'true' : 'false' })} />{f.label}</label>
                  ) : f.type === 'enum' ? (
                    <><Label htmlFor={id}>{f.label}</Label><select id={id} className={SELECT} value={eff(f)} onChange={(e) => setVals({ ...vals, [f.key]: e.target.value })}>{f.options.map((o) => <option key={o} value={o}>{o}</option>)}</select></>
                  ) : (
                    <><Label htmlFor={id}>{f.label}</Label><Input id={id} type={f.type === 'number' ? 'number' : 'text'} aria-invalid={!!bad} value={eff(f)} onChange={(e) => setVals({ ...vals, [f.key]: e.target.value })} /></>
                  )}
                  {f.type === 'bool' && f.warn && eff(f) === 'false' && <p role="note" className="mt-1 text-xs text-warn">{f.warn}</p>}
                  {bad && <p role="alert" className="mt-1 text-xs text-danger">{bad}</p>}
                </div>
              );
            })}
          </div>
        </Card>
      ))}
      <Card className="space-y-2 p-4">
        <h3 className="flex items-center gap-1.5 text-sm font-medium"><Lock size={13} aria-hidden />{t('config-tab.managedEnderite')}</h3>
        {Object.entries(LOCKED).map(([k, why]) => <p key={k} className="text-xs text-muted"><code className="font-mono text-fg">{k}={orig[k] ?? '(default)'}</code> · {why}</p>)}
      </Card>
      {others.length > 0 && (
        <Card className="space-y-2 p-4">
          <h3 className="text-sm font-medium">{t('config-tab.otherPropertiesFile')}</h3>
          <p className="text-xs text-muted">{t('config-tab.keptTheyEditThem')}</p>
          <dl className="grid gap-x-6 gap-y-1 text-xs sm:grid-cols-2">{others.filter(([k]) => !(k in LOCKED)).map(([k, v]) => <div key={k} className="flex gap-2"><dt className="font-mono text-muted">{k}</dt><dd className="truncate font-mono">{k.includes('password') ? '••••••••' : v}</dd></div>)}</dl>
        </Card>
      )}
      <ErrorText>{error}</ErrorText>
      {note && <p role="status" className="text-sm text-ok">{note}</p>}
      <div className="flex gap-2"><Button type="submit" disabled={!canOn(server.id, 'servers.files.edit') || !dirty || busy || Object.keys(problems).length > 0}>{busy ? t('config-tab.saving') : t('config-tab.saveChanges')}</Button><Button type="button" variant="ghost" disabled={!dirty || busy} onClick={() => setVals(orig)}>{t('config-tab.reset')}</Button></div>
    </form>
  );
}
