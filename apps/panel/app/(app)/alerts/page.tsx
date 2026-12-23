'use client';
import { FormEvent, useCallback, useEffect, useState } from 'react';
import { Plus } from 'lucide-react';
import { ALERT_EVENTS, type AlertChannelDto, type AlertEventType, type AlertKindName } from '@enderite/shared';
import { api } from '@/lib/api';
import { Button } from '@/components/ui/button';
import { Card, CardTitle } from '@/components/ui/card';
import { ErrorText, Input, Label } from '@/components/ui/input';
import { timeAgo } from '@/lib/utils';
import { eventDescription } from '@/lib/notifications';
import { FIELDS, KIND_LABEL, emptyConfig, parseAllowText } from '@/lib/alerts';
import { useDialogs } from '@/components/ui/dialogs';
import { useUrlOpen } from '@/lib/url-state';
import { useT } from '@/components/appearance-provider';

function ChannelForm({ initial, onDone, onCancel }: { initial?: AlertChannelDto; onDone: () => void; onCancel: () => void }) {
  const { t } = useT();
  const [kind, setKind] = useState<AlertKindName>(initial?.kind ?? 'DISCORD');
  const [name, setName] = useState(initial?.name ?? '');
  const [cfg, setCfg] = useState<Record<string, string>>(emptyConfig(kind));
  const [events, setEvents] = useState<Set<AlertEventType>>(new Set(initial?.events ?? ALERT_EVENTS.map(([k]) => k)));
  const [err, setErr] = useState('');
  const fields = FIELDS[kind];
  async function submit(e: FormEvent) {
    e.preventDefault(); setErr('');
    const config: Record<string, unknown> = {};
    for (const f of fields) { const v = cfg[f.key] ?? ''; if (f.type === 'checkbox') config[f.key] = v === 'true'; else if (f.type === 'number') config[f.key] = Number(v); else if (v !== '') config[f.key] = v; }
    try {
      if (initial) await api('PATCH', `/alerts/channels/${initial.id}`, { name: name.trim(), events: [...events], config });
      else await api('POST', '/alerts/channels', { name: name.trim(), kind, events: [...events], config });
      onDone();
    } catch (x) { setErr((x as Error).message); }
  }
  return (
    <Card><form onSubmit={submit} className="space-y-4" aria-label={initial ? t('alerts-page.editChannel') : t('alerts-page.newChannel')}>
      <CardTitle>{initial ? t('alerts-page.edit', { name: initial.name }) : t('alerts-page.newAlertChannel')}</CardTitle>
      {initial && <p className="text-xs text-muted">{t('alerts-page.secretsNeverShownRe')}</p>}
      <div className="grid gap-3 sm:grid-cols-2">
        <div><Label htmlFor="cn">{t('alerts-page.name')}</Label><Input id="cn" required maxLength={64} value={name} onChange={(e) => setName(e.target.value)} /></div>
        {!initial && <div><Label htmlFor="ck">{t('alerts-page.type')}</Label>
          <select id="ck" className="h-9 w-full rounded-md border border-border bg-bg px-3 text-sm" value={kind} onChange={(e) => { const k = e.target.value as AlertKindName; setKind(k); setCfg(emptyConfig(k)); }}>
            {(Object.keys(KIND_LABEL) as AlertKindName[]).map((k) => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}</select></div>}
      </div>
      <div className="grid gap-3 sm:grid-cols-2">
        {fields.map((f) => f.type === 'checkbox' ? (
          <label key={f.key} className="flex items-center gap-2 text-sm"><input type="checkbox" checked={cfg[f.key] === 'true'} onChange={(e) => setCfg({ ...cfg, [f.key]: String(e.target.checked) })} />{f.label}</label>
        ) : (
          <div key={f.key} className={f.wide ? 'sm:col-span-2' : ''}><Label htmlFor={`f-${f.key}`}>{f.label}</Label>
            <Input id={`f-${f.key}`} type={f.type} required={f.required} placeholder={f.placeholder} autoComplete="off" value={cfg[f.key] ?? ''} onChange={(e) => setCfg({ ...cfg, [f.key]: e.target.value })} /></div>
        ))}
      </div>
      <fieldset><legend className="mb-1.5 text-xs font-medium text-muted">{t('alerts-page.sendAlerts')}</legend>
        <div className="grid gap-1 sm:grid-cols-2">
          {ALERT_EVENTS.map(([k]) => <label key={k} className="flex items-center gap-2 text-sm"><input type="checkbox" checked={events.has(k)} onChange={() => { const n = new Set(events); if (n.has(k)) n.delete(k); else n.add(k); setEvents(n); }} />{eventDescription(k)}</label>)}
        </div>
      </fieldset>
      <ErrorText>{err}</ErrorText>
      <div className="flex gap-2"><Button type="submit">{initial ? t('common.save') : t('alerts-page.createChannel')}</Button><Button type="button" variant="ghost" onClick={onCancel}>{t('common.cancel')}</Button></div>
    </form></Card>
  );
}

function NetworkPolicy() {
  const { t } = useT();
  const [text, setText] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  useEffect(() => { api<{ allowPrivateHosts: string[] }>('GET', '/alerts/network-policy').then((r) => setText(r.allowPrivateHosts.join('\n'))).catch((e) => setMsg({ ok: false, text: (e as Error).message })); }, []);
  async function save(e: FormEvent) {
    e.preventDefault(); setMsg(null);
    try { const r = await api<{ allowPrivateHosts: string[] }>('PUT', '/alerts/network-policy', { allowPrivateHosts: parseAllowText(text ?? '') }); setText(r.allowPrivateHosts.join('\n')); setMsg({ ok: true, text: t('alerts-page.saved') }); }
    catch (x) { setMsg({ ok: false, text: (x as Error).message }); }
  }
  if (text === null) return msg ? <ErrorText>{msg.text}</ErrorText> : null;
  return (
    <Card><form onSubmit={save} className="space-y-2" aria-label={t('alerts-page.networkPolicy')}>
      <CardTitle>{t('alerts-page.internalDestinations')}</CardTitle>
      <p className="text-xs text-muted">{t('alerts-page.webhooksSmtpServersPrivate')}</p>
      <textarea aria-label={t('alerts-page.allowedInternalHosts')} rows={3} className="w-full rounded-md border border-border bg-bg px-3 py-2 font-mono text-xs" placeholder={'mail.lan\n10.0.0.0/24'} value={text} onChange={(e) => setText(e.target.value)} />
      {msg && <p role="status" className={`text-xs ${msg.ok ? 'text-ok' : 'text-danger'}`}>{msg.text}</p>}
      <Button type="submit" size="sm" variant="secondary">{t('alerts-page.savePolicy')}</Button>
    </form></Card>
  );
}

export default function AlertsPage() {
  const { t, tn } = useT();
  const { confirm: ask } = useDialogs();
  const [rows, setRows] = useState<AlertChannelDto[] | null>(null);
  const [editId, setEdit] = useUrlOpen('edit');
  const edit = editId === 'new' ? 'new' as const : rows?.find((r) => r.id === editId) ?? null;
  const [msg, setMsg] = useState<Record<string, { ok: boolean; text: string }>>({});
  const [error, setError] = useState('');
  const load = useCallback(() => api<AlertChannelDto[]>('GET', '/alerts/channels').then((r) => { setRows(r); setError(''); }).catch((e) => setError((e as Error).message)), []);
  useEffect(() => { void load(); }, [load]);
  const note = (id: string, ok: boolean, text: string) => setMsg((m) => ({ ...m, [id]: { ok, text } }));
  async function test(c: AlertChannelDto) {
    note(c.id, true, t('alerts-page.sending'));
    try { const r = await api<{ ok: boolean; error?: string }>('POST', `/alerts/channels/${c.id}/test`); note(c.id, r.ok, r.ok ? t('alerts-page.testMessageDelivered') : t('alerts-page.delivered', { value: r.error ?? t('alerts-page.unknownError') })); } catch (e) { note(c.id, false, (e as Error).message); }
    void load();
  }
  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div><h1 className="text-xl font-semibold">{t('alerts-page.alerts')}</h1><p className="text-sm text-muted">{t('alerts-page.getToldAboutCrashes')}</p></div>
        <Button onClick={() => { if (editId !== 'new') setEdit('new'); }}><Plus size={15} aria-hidden />{t('alerts-page.newChannel')}</Button>
      </header>
      <ErrorText>{error}</ErrorText>
      <NetworkPolicy />
      {edit && <ChannelForm key={edit === 'new' ? 'new' : edit.id} initial={edit === 'new' ? undefined : edit} onCancel={() => setEdit('')} onDone={() => { setEdit(''); void load(); }} />}
      {rows === null ? <p className="text-sm text-muted">{t('common.loading')}</p> : rows.length === 0 ? <Card className="text-center text-sm text-muted">{t('alerts-page.noChannelsYetAdd')}</Card> : (
        <div className="grid items-start gap-4 md:grid-cols-2 2xl:grid-cols-3">
          {rows.map((c) => (
            <Card key={c.id} className="space-y-2">
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0"><p className="truncate font-medium">{c.name}{!c.enabled && <span className="ml-2 text-xs text-muted">{t('alerts-page.paused')}</span>}</p><p className="truncate text-xs text-muted">{KIND_LABEL[c.kind]} · {c.summary}</p></div>
              </div>
              <p className="text-xs text-muted">{tn('alerts-page.eventTypes', c.events.length)}{c.lastSentAt && ` · ${t('alerts-page.lastSent', { timeAgo: timeAgo(c.lastSentAt) })}`}</p>
              {c.lastError && <p className="text-xs text-danger">{t('alerts-page.lastError', { lastError: c.lastError })}</p>}
              {msg[c.id] && <p role="status" className={`text-xs ${msg[c.id]!.ok ? 'text-ok' : 'text-danger'}`}>{msg[c.id]!.text}</p>}
              <div className="flex flex-wrap gap-2 pt-1">
                <Button size="sm" variant="secondary" onClick={() => void test(c)}>{t('alerts-page.sendTest')}</Button>
                <Button size="sm" variant="secondary" onClick={() => setEdit(c.id)}>{t('common.edit')}</Button>
                <Button size="sm" variant="secondary" onClick={() => void api('PATCH', `/alerts/channels/${c.id}`, { enabled: !c.enabled }).then(load).catch((e) => setError((e as Error).message))}>{c.enabled ? t('alerts-page.pause') : t('alerts-page.resume')}</Button>
                <Button size="sm" variant="danger" onClick={() => void ask({ title: t('alerts-page.deleteChannel'), body: `"${c.name}"`, confirm: t('common.delete'), danger: true }).then((yes) => { if (yes) void api('DELETE', `/alerts/channels/${c.id}`).then(load).catch((e) => setError((e as Error).message)); })}>{t('common.delete')}</Button>
              </div>
            </Card>
          ))}
        </div>
      )}
    </div>
  );
}
