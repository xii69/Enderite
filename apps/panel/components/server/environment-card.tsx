'use client';
import { FormEvent, useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import type { ServerDto } from '@enderite/shared';
import { Button } from '@/components/ui/button';
import { Card, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { api } from '@/lib/api';
import { envProblem, joinSysProps, splitSysProps } from '@/lib/servers';
import { useT } from '@/components/appearance-provider';

type Row = [string, string];

/** Environment variables and Java system properties (-Dname=value) of the server process. */
export function EnvironmentCard({ s, disabled, reload, onError }: { s: ServerDto; disabled: boolean; reload: () => void; onError: (m: string) => void }) {
  const { t } = useT();
  const split = splitSysProps(s.jvmFlags);
  const [env, setEnv] = useState<Row[]>(Object.entries(s.envVars));
  const [props, setProps] = useState<Row[]>(split.props);
  const [saved, setSaved] = useState(false);
  const problem = envProblem(env);
  const propProblem = props.find(([k, v]) => k && !/^[A-Za-z0-9_.-]{1,100}$/.test(k)) ? t('environment-card.propertyNamesLettersDigits') : props.find(([, v]) => !/^[A-Za-z0-9_./:@+,-]{0,200}$/.test(v)) ? t('environment-card.propertyValuesLettersDigits') : null;

  async function save(e: FormEvent) {
    e.preventDefault(); onError(''); setSaved(false);
    try {
      const envVars = Object.fromEntries(env.filter(([k]) => k.trim()).map(([k, v]) => [k.trim(), v.trim()]));
      await api('PATCH', `/servers/${s.id}`, { envVars, jvmFlags: joinSysProps(props, splitSysProps(s.jvmFlags).other) });
      setSaved(true); reload();
    } catch (err) { onError((err as Error).message); }
  }
  const edit = (rows: Row[], set: (r: Row[]) => void, i: number, j: 0 | 1, val: string) => set(rows.map((r, x) => (x === i ? (j === 0 ? [val, r[1]] : [r[0], val]) as Row : r)));
  const table = (label: string, rows: Row[], set: (r: Row[]) => void, keyPh: string, upper: boolean) => (
    <div className="space-y-2">
      <p className="text-sm font-medium">{label}</p>
      {rows.length === 0 && <p className="text-xs text-muted">{t('environment-card.none')}</p>}
      {rows.map(([k, v], i) => (
        <div key={i} className="flex items-center gap-2">
          <Input aria-label={`${label} name ${i + 1}`} className="font-mono" placeholder={keyPh} disabled={disabled} value={k} onChange={(e) => edit(rows, set, i, 0, upper ? e.target.value.toUpperCase() : e.target.value)} />
          <span aria-hidden>=</span>
          <Input aria-label={`${label} value ${i + 1}`} className="font-mono" placeholder={t('environment-card.value')} disabled={disabled} value={v} onChange={(e) => edit(rows, set, i, 1, e.target.value)} />
          <Button type="button" size="sm" variant="ghost" disabled={disabled} aria-label={t('environment-card.remove', { label, value: i + 1 })} onClick={() => set(rows.filter((_, x) => x !== i))}><Trash2 size={14} aria-hidden /></Button>
        </div>
      ))}
      <Button type="button" size="sm" variant="secondary" disabled={disabled} onClick={() => set([...rows, ['', '']])}><Plus size={14} aria-hidden />{t('environment-card.add')}</Button>
    </div>
  );
  return (
    <Card className="xl:col-span-2"><form onSubmit={save} className="space-y-4" aria-label={t('environment-card.environment')}>
      <div><CardTitle>{t('environment-card.environmentSystemProperties')}</CardTitle><p className="mt-1 text-xs text-muted">{t('environment-card.passedJavaProcessNext')}</p></div>
      <div className="grid gap-6 md:grid-cols-2">
        {table(t('environment-card.environmentVariable'), env, setEnv, 'NAME', true)}
        {table(t('environment-card.systemProperty'), props, setProps, 'name', false)}
      </div>
      {(problem || propProblem) && <p role="alert" className="text-xs text-danger">{problem ?? propProblem}</p>}
      {disabled && <p className="text-xs text-muted">{t('environment-card.stopServerChangeThese')}</p>}
      <div className="flex items-center gap-3"><Button type="submit" disabled={disabled || !!problem || !!propProblem}>{t('common.save')}</Button>{saved && <span role="status" className="text-sm text-ok">{t('environment-card.saved')}</span>}</div>
    </form></Card>
  );
}
