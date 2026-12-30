'use client';
import { useAuth } from '@/components/auth-provider';
import { FormEvent, useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import type { ServerDto } from '@enderite/shared';
import { api } from '@/lib/api';
import { parseAliases, SCOPES, scopeHelp, scopeLabel, scopeWarning, type Scope, validatePort } from '@/lib/networking';
import { Button } from '@/components/ui/button';
import { Card, CardTitle } from '@/components/ui/card';
import { ErrorText, Input, Label } from '@/components/ui/input';
import { DetectedPorts } from './detected-ports';
import { useT } from '@/components/appearance-provider';
import { rich } from '@/lib/i18n/rich';

interface Port { id: string; label: string | null; protocol: 'TCP' | 'UDP'; containerPort: number; hostPort: number | null; bindIp: string | null; scope: string; isPrimary: boolean; address: string | null }
interface Membership { networkId: string; name: string; aliases: string[]; dnsNames: string[] }
interface NetInfo { containerName: string; primaryContainerPort: number | null; networks: Membership[]; available: { id: string; name: string; kind: string; internal: boolean }[] }
const SELECT = 'h-9 w-full rounded-md border border-border bg-bg px-3 text-sm';
const STOPPED = ['OFFLINE', 'CRASHED', 'ERROR'];

function PortRow({ p, serverId, locked, onChanged, onError }: { p: Port; serverId: string; locked: boolean; onChanged: (msg: string) => void; onError: (m: string) => void }) {
  const { t } = useT();
  const [edit, setEdit] = useState(false);
  const [scope, setScope] = useState<Scope>(p.scope as Scope);
  const [host, setHost] = useState(p.hostPort ? String(p.hostPort) : '');
  const [busy, setBusy] = useState(false);

  async function save() {
    setBusy(true); onError('');
    try {
      const body: Record<string, unknown> = { scope };
      if (scope !== 'INTERNAL' && host.trim()) body.hostPort = Number(host);
      await api('PATCH', `/servers/${serverId}/ports/${p.id}`, body);
      setEdit(false); onChanged(t('network-tab.updatedContainerWasRecreated', { value: p.label ?? 'port' }));
    } catch (e) { onError((e as Error).message); } finally { setBusy(false); }
  }
  async function remove() {
    setBusy(true); onError('');
    try { await api('DELETE', `/servers/${serverId}/ports/${p.id}`); onChanged(t('network-tab.removed', { value: p.label ?? 'port' })); } catch (e) { onError((e as Error).message); } finally { setBusy(false); }
  }

  return (
    <tr className="border-t border-border align-top">
      <td className="py-2 pr-3">{p.label ?? '—'}{p.isPrimary && <span className="ml-2 rounded bg-accent/15 px-1.5 py-0.5 text-[10px] text-accent">{t('network-tab.primary')}</span>}</td>
      <td className="py-2 pr-3 tabular-nums">{p.protocol.toLowerCase()}/{p.containerPort}</td>
      <td className="py-2 pr-3">
        {edit ? (
          <div className="flex flex-wrap items-center gap-2">
            <select aria-label={t('network-tab.exposure', { label: p.label })} className={`${SELECT} w-52`} value={scope} onChange={(e) => setScope(e.target.value as Scope)}>
              {SCOPES.map((s) => <option key={s} value={s}>{scopeLabel(s)}</option>)}
            </select>
            {scope !== 'INTERNAL' && <Input aria-label={t('network-tab.hostPort', { label: p.label })} className="w-28" inputMode="numeric" placeholder={t('network-tab.auto')} value={host} onChange={(e) => setHost(e.target.value)} />}
            {scopeWarning(scope) && <p className="basis-full text-xs text-warn">{scopeWarning(scope)}</p>}
          </div>
        ) : scopeLabel(p.scope)}
      </td>
      <td className="py-2 pr-3 tabular-nums">{p.address ?? <span className="text-muted">{t('network-tab.published')}</span>}</td>
      <td className="py-2 text-right whitespace-nowrap">
        {edit ? (<><Button size="sm" disabled={busy} onClick={() => void save()}>{t('common.save')}</Button> <Button size="sm" variant="ghost" onClick={() => setEdit(false)}>{t('common.cancel')}</Button></>) : (
          <>
            <Button size="sm" variant="secondary" disabled={locked} onClick={() => setEdit(true)} aria-label={t('network-tab.edit', { label: p.label })}>{t('common.edit')}</Button>
            {!p.isPrimary && <> <Button size="sm" variant="danger" disabled={locked || busy} onClick={() => void remove()} aria-label={t('network-tab.remove', { label: p.label })}>{t('network-tab.remove2')}</Button></>}
          </>
        )}
      </td>
    </tr>
  );
}

export function NetworkTab({ server }: { server: ServerDto }) {
  const { t } = useT();
  const [ports, setPorts] = useState<Port[] | null>(null);
  const [range, setRange] = useState<[number, number] | null>(null);
  const [info, setInfo] = useState<NetInfo | null>(null);
  const [picked, setPicked] = useState<Record<string, string>>({}); // networkId -> aliases text
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [form, setForm] = useState({ label: '', protocol: 'TCP' as 'TCP' | 'UDP', containerPort: '', hostPort: '', scope: 'HOST_LOCAL' as Scope });
  const { canOn } = useAuth();
  const locked = !STOPPED.includes(server.state) || !canOn(server.id, 'servers.network');

  const load = useCallback(async () => {
    try {
      const [p, n] = await Promise.all([
        api<{ ports: Port[]; rangeStart: number; rangeEnd: number }>('GET', `/servers/${server.id}/ports`),
        api<NetInfo>('GET', `/servers/${server.id}/networks`),
      ]);
      setPorts(p.ports); setRange([p.rangeStart, p.rangeEnd]); setInfo(n);
      setPicked(Object.fromEntries(n.networks.map((m) => [m.networkId, m.aliases.join(', ')])));
    } catch (e) { setError((e as Error).message); }
  }, [server.id]);
  useEffect(() => { void load(); }, [load]);

  const changed = (msg: string) => { setNote(msg); setError(''); void load(); };

  async function addPort(e: FormEvent) {
    e.preventDefault();
    const bad = validatePort(form);
    if (bad) return setError(bad);
    setBusy(true); setError(''); setNote('');
    try {
      await api('POST', `/servers/${server.id}/ports`, { label: form.label.trim(), protocol: form.protocol, containerPort: Number(form.containerPort), scope: form.scope, ...(form.hostPort.trim() ? { hostPort: Number(form.hostPort) } : {}) });
      setForm({ ...form, label: '', containerPort: '', hostPort: '' });
      changed(t('network-tab.portAddedContainerWas'));
    } catch (err) { setError((err as Error).message); } finally { setBusy(false); }
  }

  async function saveNetworks() {
    const networks: { networkId: string; aliases: string[] }[] = [];
    for (const [networkId, text] of Object.entries(picked)) {
      const r = parseAliases(text);
      if (r.error) return setError(r.error);
      networks.push({ networkId, aliases: r.aliases });
    }
    setBusy(true); setError(''); setNote('');
    try { await api('PUT', `/servers/${server.id}/networks`, { networks }); changed(t('network-tab.networksSavedContainerWas')); } catch (err) { setError((err as Error).message); } finally { setBusy(false); }
  }

  const toggle = (id: string, on: boolean) => setPicked((cur) => { const n = { ...cur }; if (on) n[id] = n[id] ?? ''; else delete n[id]; return n; });

  return (
    <div className="space-y-4">
      {locked && <p className="rounded-md border border-warn/30 bg-warn/10 px-3 py-2 text-sm text-warn">{t('network-tab.portsNetworksPartContainer')}</p>}
      <ErrorText>{error}</ErrorText>
      {note && <p role="status" className="rounded-md border border-ok/30 bg-ok/10 px-3 py-2 text-sm text-ok">{note}</p>}

      <DetectedPorts server={server} onChanged={(m) => { if (m) setNote(m); void load(); }} onError={setError} />

      <Card>
        <CardTitle>{t('network-tab.ports')}</CardTitle>
        <p className="mt-1 text-xs text-muted">{t('network-tab.everyPortServerListens')}{range && ` ${t('network-tab.autoAllocationUses', { range: range[0], range2: range[1] })}`}</p>
        {!ports ? <p className="mt-3 text-sm text-muted">{t('common.loading')}</p> : (
          <div className="mt-3 overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="text-xs text-muted"><tr><th className="pb-2 pr-3 font-medium">{t('network-tab.label')}</th><th className="pb-2 pr-3 font-medium">{t('network-tab.container')}</th><th className="pb-2 pr-3 font-medium">{t('network-tab.exposure2')}</th><th className="pb-2 pr-3 font-medium">{t('network-tab.address')}</th><th className="pb-2" /></tr></thead>
              <tbody>{ports.map((p) => <PortRow key={`${p.id}:${p.scope}:${p.hostPort}`} p={p} serverId={server.id} locked={locked || busy} onChanged={changed} onError={setError} />)}</tbody>
            </table>
          </div>
        )}
        <form onSubmit={(e) => void addPort(e)} className="mt-5 grid gap-3 border-t border-border pt-4 sm:grid-cols-6" aria-label={t('network-tab.addPort')}>
          <div className="sm:col-span-2"><Label htmlFor="np-label">{t('network-tab.label')}</Label><Input id="np-label" value={form.label} placeholder={t('network-tab.dynmap')} maxLength={40} onChange={(e) => setForm({ ...form, label: e.target.value })} /></div>
          <div><Label htmlFor="np-proto">{t('network-tab.protocol')}</Label><select id="np-proto" className={SELECT} value={form.protocol} onChange={(e) => setForm({ ...form, protocol: e.target.value as 'TCP' | 'UDP' })}><option>{t('network-tab.tcp')}</option><option>{t('network-tab.udp')}</option></select></div>
          <div><Label htmlFor="np-cport">{t('network-tab.containerPort')}</Label><Input id="np-cport" inputMode="numeric" placeholder="8123" value={form.containerPort} onChange={(e) => setForm({ ...form, containerPort: e.target.value })} /></div>
          <div><Label htmlFor="np-scope">{t('network-tab.exposure2')}</Label><select id="np-scope" className={SELECT} value={form.scope} onChange={(e) => setForm({ ...form, scope: e.target.value as Scope })}>{SCOPES.map((s) => <option key={s} value={s}>{scopeLabel(s)}</option>)}</select></div>
          <div><Label htmlFor="np-hport">{t('network-tab.hostPort2')}</Label><Input id="np-hport" inputMode="numeric" placeholder={t('network-tab.auto')} disabled={form.scope === 'INTERNAL'} value={form.hostPort} onChange={(e) => setForm({ ...form, hostPort: e.target.value })} /></div>
          <p className="text-xs text-muted sm:col-span-6">{scopeHelp(form.scope)}</p>
          <div className="sm:col-span-6"><Button type="submit" disabled={locked || busy}>{t('network-tab.addPort2')}</Button></div>
        </form>
      </Card>

      <Card>
        <CardTitle>{t('network-tab.dockerNetworks')}</CardTitle>
        <p className="mt-1 text-xs text-muted">{rich(t('network-tab.dockerNetworksHint'), { code: (c) => <code>{c}</code>, code2: (c) => <code>{c}</code> }, { name: info?.containerName ?? 'enderite-…' })}</p>
        {!info ? <p className="mt-3 text-sm text-muted">{t('common.loading')}</p> : info.available.length === 0 ? (
          <p className="mt-3 text-sm text-muted">{rich(t('network-tab.noNetworksExistNode'), { link: (c) => <Link href="/networks" className="text-accent hover:underline">{c}</Link> })}</p>
        ) : (
          <ul className="mt-3 divide-y divide-border">
            {info.available.map((n) => (
              <li key={n.id} className="flex flex-wrap items-center gap-3 py-2">
                <label className="flex min-w-48 items-center gap-2 text-sm">
                  <input type="checkbox" disabled={locked || busy} checked={n.id in picked} onChange={(e) => toggle(n.id, e.target.checked)} aria-label={t('network-tab.join', { name: n.name })} />
                  {n.name} <span className="text-xs text-muted">{n.kind.toLowerCase()}{n.internal ? t('network-tab.internal') : ''}</span>
                </label>
                {n.id in picked && <Input aria-label={t('network-tab.names', { name: n.name })} className="max-w-xs" placeholder={t('network-tab.extraNamesCommaSeparated')} disabled={locked || busy} value={picked[n.id] ?? ''} onChange={(e) => setPicked({ ...picked, [n.id]: e.target.value })} />}
              </li>
            ))}
          </ul>
        )}
        {info && info.available.length > 0 && <div className="mt-3"><Button disabled={locked || busy} onClick={() => void saveNetworks()}>{t('network-tab.saveNetworks')}</Button></div>}
      </Card>
    </div>
  );
}
