'use client';
import { FormEvent, useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { Plus, Trash2 } from 'lucide-react';
import type { NodeDto } from '@enderite/shared';
import { api } from '@/lib/api';
import { scopeLabel, validNetworkName, validSubnet } from '@/lib/networking';
import { Button } from '@/components/ui/button';
import { Card, CardTitle } from '@/components/ui/card';
import { ErrorText, Input, Label } from '@/components/ui/input';
import { useUrlParams } from '@/lib/url-state';
import { useT } from '@/components/appearance-provider';
import { rich } from '@/lib/i18n/rich';

interface Net { id: string; nodeId: string; name: string; kind: 'SHARED' | 'ISOLATED'; internal: boolean; subnet: string | null; description: string | null; members: { serverId: string; serverName: string; state: string; aliases: string[]; dnsNames: string[] }[] }
interface PortRow { id: string; label: string | null; protocol: string; containerPort: number; hostPort: number | null; scope: string; isPrimary: boolean; address: string | null; server: { id: string; name: string; state: string } | null }
interface Check { available: boolean; reason: string | null; allocatedTo: { id: string; name: string } | null }
const SELECT = 'h-9 w-full rounded-md border border-border bg-bg px-3 text-sm';

export default function NetworksPage() {
  const { t } = useT();
  const [nodes, setNodes] = useState<NodeDto[] | null>(null);
  const url = useUrlParams();
  const nodeId = url.get('node') ?? nodes?.[0]?.id ?? '';
  const [nets, setNets] = useState<Net[] | null>(null);
  const [ports, setPorts] = useState<{ rangeStart: number; rangeEnd: number; ports: PortRow[] } | null>(null);
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const [form, setForm] = useState({ name: '', kind: 'SHARED', subnet: '', description: '' });
  const [check, setCheck] = useState({ port: '', protocol: 'TCP', bindIp: '' });
  const [checked, setChecked] = useState<(Check & { asked: string }) | null>(null);
  const [confirmDel, setConfirmDel] = useState('');

  useEffect(() => { api<NodeDto[]>('GET', '/nodes').then((n) => { setNodes(n); }).catch((e) => setError((e as Error).message)); }, []);

  const load = useCallback(async () => {
    if (!nodeId) return;
    try {
      const [n, p] = await Promise.all([api<Net[]>('GET', `/networks?nodeId=${nodeId}`), api<{ rangeStart: number; rangeEnd: number; ports: PortRow[] }>('GET', `/ports?nodeId=${nodeId}`)]);
      setNets(n); setPorts(p);
    } catch (e) { setError((e as Error).message); }
  }, [nodeId]);
  useEffect(() => { setNets(null); setPorts(null); setChecked(null); void load(); }, [load]);

  async function create(e: FormEvent) {
    e.preventDefault(); setError(''); setNote('');
    if (!validNetworkName(form.name)) return setError(t('networks-page.networkNamesUseLower'));
    if (form.subnet && !validSubnet(form.subnet)) return setError(t('networks-page.subnetMustIpv4Cidr'));
    try {
      await api('POST', '/networks', { nodeId, name: form.name, kind: form.kind, ...(form.subnet ? { subnet: form.subnet } : {}), ...(form.description ? { description: form.description } : {}) });
      setNote(t('networks-page.networkCreated', { name: form.name })); setForm({ name: '', kind: 'SHARED', subnet: '', description: '' }); await load();
    } catch (err) { setError((err as Error).message); }
  }
  async function remove(n: Net) {
    setError(''); setNote(''); setConfirmDel('');
    try { await api('DELETE', `/networks/${n.id}`); setNote(t('networks-page.networkDeleted', { name: n.name })); await load(); } catch (err) { setError((err as Error).message); }
  }
  async function runCheck(e: FormEvent) {
    e.preventDefault(); setError(''); setChecked(null);
    const port = Number(check.port);
    if (!/^\d+$/.test(check.port) || port < 1 || port > 65535) return setError(t('networks-page.enterPortBetween1'));
    try {
      const r = await api<Check>('GET', `/ports/check?nodeId=${nodeId}&port=${port}&protocol=${check.protocol}${check.bindIp ? `&bindIp=${encodeURIComponent(check.bindIp)}` : ''}`);
      setChecked({ ...r, asked: `${check.protocol.toLowerCase()}/${port}` });
    } catch (err) { setError((err as Error).message); }
  }

  if (nodes && nodes.length === 0) return <Card className="text-sm text-muted">{rich(t('networks-page.addNodeFirstLink'), { link: (c) => <Link href="/nodes" className="text-accent hover:underline">{c}</Link> })}</Card>;
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div><h1 className="text-xl font-semibold">{t('networks-page.networksPorts')}</h1><p className="mt-1 text-sm text-muted">{t('networks-page.dockerNetworksLetServers')}</p></div>
        <div className="w-56"><Label htmlFor="node">{t('networks-page.node')}</Label><select id="node" className={SELECT} value={nodeId} onChange={(e) => url.set({ node: e.target.value })}>{nodes?.map((n) => <option key={n.id} value={n.id}>{n.name}</option>)}</select></div>
      </div>
      <ErrorText>{error}</ErrorText>
      {note && <p role="status" className="rounded-md border border-ok/30 bg-ok/10 px-3 py-2 text-sm text-ok">{note}</p>}

      <Card>
        <CardTitle>{t('networks-page.dockerNetworks')}</CardTitle>
        {!nets ? <p className="mt-3 text-sm text-muted">{t('common.loading')}</p> : nets.length === 0 ? <p className="mt-3 text-sm text-muted">{t('networks-page.noNetworksNodeYet')}</p> : (
          <ul className="mt-3 divide-y divide-border">
            {nets.map((n) => (
              <li key={n.id} className="py-3">
                <div className="flex flex-wrap items-center gap-3">
                  <span className="font-medium">{n.name}</span>
                  <span className="rounded bg-surface-2 px-1.5 py-0.5 text-[10px] text-muted">{n.kind.toLowerCase()}{n.internal ? ` ${t('networks-page.internal')}` : ''}</span>
                  {n.subnet && <span className="text-xs tabular-nums text-muted">{n.subnet}</span>}
                  {n.description && <span className="text-xs text-muted">{n.description}</span>}
                  <span className="ml-auto">
                    {confirmDel === n.id ? (<><Button size="sm" variant="danger" onClick={() => void remove(n)}>{t('networks-page.confirmDelete')}</Button> <Button size="sm" variant="ghost" onClick={() => setConfirmDel('')}>{t('common.cancel')}</Button></>) : (
                      <Button size="sm" variant="ghost" disabled={n.members.length > 0} title={n.members.length ? t('networks-page.detachItsServersFirst') : undefined} onClick={() => setConfirmDel(n.id)} aria-label={t('networks-page.delete', { name: n.name })}><Trash2 size={13} aria-hidden /></Button>
                    )}
                  </span>
                </div>
                <p className="mt-1 text-xs text-muted">{n.members.length === 0 ? t('networks-page.noServersAttached') : <>{t('networks-page.members')} {n.members.map((m, i) => <span key={m.serverId}>{i > 0 && ', '}<Link href={`/servers/${m.serverId}`} className="text-accent hover:underline">{m.serverName}</Link>{m.aliases.length > 0 && ` (${m.aliases.join(', ')})`}</span>)}</>}</p>
              </li>
            ))}
          </ul>
        )}
        <form onSubmit={(e) => void create(e)} aria-label={t('networks-page.createNetwork')} className="mt-5 grid gap-3 border-t border-border pt-4 sm:grid-cols-4">
          <div><Label htmlFor="nn-name">{t('networks-page.name')}</Label><Input id="nn-name" placeholder={t('networks-page.lobbyNet')} value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></div>
          <div><Label htmlFor="nn-kind">{t('networks-page.kind')}</Label><select id="nn-kind" className={SELECT} value={form.kind} onChange={(e) => setForm({ ...form, kind: e.target.value })}><option value="SHARED">{t('networks-page.shared')}</option><option value="ISOLATED">{t('networks-page.isolatedInternal')}</option></select></div>
          <div><Label htmlFor="nn-subnet">{t('networks-page.subnetOptional')}</Label><Input id="nn-subnet" placeholder="172.30.0.0/24" value={form.subnet} onChange={(e) => setForm({ ...form, subnet: e.target.value })} /></div>
          <div><Label htmlFor="nn-desc">{t('networks-page.description')}</Label><Input id="nn-desc" maxLength={200} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} /></div>
          <p className="text-xs text-muted sm:col-span-4">{t('networks-page.isolatedNetworksCreatedDocker')}</p>
          <div className="sm:col-span-4"><Button type="submit" disabled={!nodeId}><Plus size={14} aria-hidden /> {t('networks-page.createNetwork')}</Button></div>
        </form>
      </Card>

      <Card>
        <CardTitle>{t('networks-page.portManager')}</CardTitle>
        <p className="mt-1 text-xs text-muted">{ports ? `${t('networks-page.autoAllocationUses', { rangeStart: ports.rangeStart, rangeEnd: ports.rangeEnd })} ` : ''}{t('networks-page.internalPortsListedToo')}</p>
        <form onSubmit={(e) => void runCheck(e)} aria-label={t('networks-page.checkPort')} className="mt-3 flex flex-wrap items-end gap-3">
          <div className="w-28"><Label htmlFor="pc-port">{t('networks-page.port')}</Label><Input id="pc-port" inputMode="numeric" value={check.port} onChange={(e) => setCheck({ ...check, port: e.target.value })} /></div>
          <div className="w-24"><Label htmlFor="pc-proto">{t('networks-page.protocol')}</Label><select id="pc-proto" className={SELECT} value={check.protocol} onChange={(e) => setCheck({ ...check, protocol: e.target.value })}><option>{t('networks-page.tcp')}</option><option>{t('networks-page.udp')}</option></select></div>
          <div className="w-44"><Label htmlFor="pc-ip">{t('networks-page.bindIpOptional')}</Label><Input id="pc-ip" placeholder={t('networks-page.nodeDefault')} value={check.bindIp} onChange={(e) => setCheck({ ...check, bindIp: e.target.value })} /></div>
          <Button type="submit" variant="secondary">{t('networks-page.checkAvailability')}</Button>
          {checked && <p role="status" className={`text-sm ${checked.available ? 'text-ok' : 'text-warn'}`}>{checked.available ? t('networks-page.portFree', { port: checked.asked }) : checked.reason ? t('networks-page.portTakenReason', { port: checked.asked, reason: checked.reason }) : t('networks-page.portTaken', { port: checked.asked })}</p>}
        </form>
        {!ports ? <p className="mt-3 text-sm text-muted">{t('common.loading')}</p> : ports.ports.length === 0 ? <p className="mt-3 text-sm text-muted">{t('networks-page.noPortsAllocatedNode')}</p> : (
          <div className="mt-4 overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead className="text-xs text-muted"><tr><th className="pb-2 pr-3 font-medium">{t('networks-page.host')}</th><th className="pb-2 pr-3 font-medium">{t('networks-page.container')}</th><th className="pb-2 pr-3 font-medium">{t('networks-page.exposure')}</th><th className="pb-2 pr-3 font-medium">{t('networks-page.label')}</th><th className="pb-2 font-medium">{t('networks-page.server')}</th></tr></thead>
              <tbody>{ports.ports.map((p) => (
                <tr key={p.id} className="border-t border-border">
                  <td className="py-2 pr-3 tabular-nums">{p.address ?? <span className="text-muted">—</span>}</td>
                  <td className="py-2 pr-3 tabular-nums">{p.protocol.toLowerCase()}/{p.containerPort}</td>
                  <td className="py-2 pr-3">{scopeLabel(p.scope)}</td>
                  <td className="py-2 pr-3">{p.label ?? '—'}</td>
                  <td className="py-2">{p.server ? <Link href={`/servers/${p.server.id}`} className="text-accent hover:underline">{p.server.name}</Link> : '—'}</td>
                </tr>))}</tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
}
