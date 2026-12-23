'use client';
import { FormEvent, useCallback, useEffect, useState } from 'react';
import { Ban, KeyRound, Plus, Settings2, Terminal, Trash2 } from 'lucide-react';
import type { NodeDto } from '@enderite/shared';
import { api } from '@/lib/api';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { ErrorText, Input, Label } from '@/components/ui/input';
import { NodeCard } from '@/components/node-card';
import { nodeEnrolCommand, nodeInstallCommand } from '@/lib/node-install';
import { useDialogs } from '@/components/ui/dialogs';
import { useUrlOpen } from '@/lib/url-state';
import { useT } from '@/components/appearance-provider';
import { rich } from '@/lib/i18n/rich';

interface SecretReveal { nodeId: string; secret: string; title: string }

export default function NodesPage() {
  const { t } = useT();
  const { confirm: ask } = useDialogs();
  const [nodes, setNodes] = useState<NodeDto[] | null>(null);
  const [adding, setAdding] = useUrlOpen('add');
  const [error, setError] = useState('');
  const [reveal, setReveal] = useState<SecretReveal | null>(null);
  const [note, setNote] = useState('');
  const [enrol, setEnrol] = useState({ name: '', token: '', expiresAt: '' });
  const [enrolling, setEnrolling] = useUrlOpen('enrol');
  const [enrolName, setEnrolName] = useState('');
  const [enrolAddress, setEnrolAddress] = useState('');
  const [limitsFor, setLimitsFor] = useUrlOpen('limits');
  const [limits, setLimits] = useState<{ id: string; maxServers: string; memoryLimitMb: string; diskLimitMb: string } | null>(null);
  const [form, setForm] = useState({ name: '', fqdn: '', port: '8443', scheme: 'https', isLocal: false, tlsFingerprint: '' });

  const load = useCallback(() => api<NodeDto[]>('GET', '/nodes').then(setNodes).catch((e) => setError((e as Error).message)), []);
  useEffect(() => { void load(); }, [load]);

  // the form starts with the limits the node has when it is opened
  const limited = nodes?.find((n) => n.id === limitsFor);
  const limitedId = limited?.id;
  useEffect(() => {
    setLimits(limited ? { id: limited.id, maxServers: limited.maxServers?.toString() ?? '', memoryLimitMb: limited.memoryLimitMb?.toString() ?? '', diskLimitMb: limited.diskLimitMb?.toString() ?? '' } : null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [limitedId]);

  async function create(e: FormEvent) {
    e.preventDefault(); setError('');
    try {
      const r = await api<{ node: NodeDto; daemonConfig: { nodeId: string; secret: string } }>('POST', '/nodes', {
        name: form.name, fqdn: form.fqdn, port: Number(form.port), scheme: form.scheme, isLocal: form.isLocal,
        ...(form.tlsFingerprint ? { tlsFingerprint: form.tlsFingerprint } : {}),
      });
      setReveal({ ...r.daemonConfig, title: t('nodes-page.nodeCreated', { name: r.node.name }) });
      setAdding(false); setForm({ name: '', fqdn: '', port: '8443', scheme: 'https', isLocal: false, tlsFingerprint: '' });
      await load();
    } catch (err) { setError((err as Error).message); }
  }

  async function rotate(n: NodeDto) {
    if (!(await ask({ title: t('nodes-page.rotateSecret'), body: t('nodes-page.rotateSecretPanelTells', { name: n.name }), confirm: t('nodes-page.rotate') }))) return;
    setNote(''); setError('');
    try {
      const r = await api<{ outcome: 'rotated' | 'pending' }>('POST', `/nodes/${n.id}/rotate-secret`, {});
      setNote(r.outcome === 'rotated' ? t('nodes-page.secretWasRotated', { name: n.name }) : t('nodes-page.daemonDidAnswerRotation', { name: n.name }));
      await load();
    } catch (err) {
      setError((err as Error).message);
      if (await ask({ title: t('nodes-page.useManualRotationInstead'), body: `${(err as Error).message}\n\n${t('nodes-page.secretChangesPanelOnce')}`, confirm: t('nodes-page.rotateManually'), danger: true })) {
        try { const r = await api<{ nodeId: string; secret: string }>('POST', `/nodes/${n.id}/rotate-secret/manual`, {}); setReveal({ ...r, title: t('nodes-page.newSecret', { name: n.name }) }); setError(''); await load(); } catch (e2) { setError((e2 as Error).message); }
      }
    }
  }

  async function createEnrol(e: FormEvent) {
    e.preventDefault(); setError('');
    try { setEnrol(await api('POST', '/nodes/enrollments', { name: enrolName.trim() })); setEnrolName(''); } catch (err) { setError((err as Error).message); }
  }

  async function toggleCordon(n: NodeDto) {
    try { await api('PATCH', `/nodes/${n.id}`, { cordoned: !n.cordoned }); await load(); } catch (err) { setError((err as Error).message); }
  }

  async function saveLimits(e: FormEvent) {
    e.preventDefault(); if (!limits) return; setError('');
    const num = (v: string) => (v.trim() === '' ? null : Number(v));
    try { await api('PATCH', `/nodes/${limits.id}`, { maxServers: num(limits.maxServers), memoryLimitMb: num(limits.memoryLimitMb), diskLimitMb: num(limits.diskLimitMb) }); setLimitsFor(''); await load(); } catch (err) { setError((err as Error).message); }
  }

  async function remove(n: NodeDto) {
    if (!(await ask({ title: t('nodes-page.removeNode'), body: t('nodes-page.removeNodeDoesTouch', { name: n.name }), confirm: t('nodes-page.remove'), danger: true }))) return;
    try { await api('DELETE', `/nodes/${n.id}`); await load(); } catch (err) { setError((err as Error).message); }
  }

  return (
    <div className="space-y-6">
      <header className="flex items-center justify-between">
        <div><h1 className="text-xl font-semibold">{t('nodes-page.nodes')}</h1><p className="text-sm text-muted">{t('nodes-page.machinesRunningEnderiteDaemon')}</p></div>
        <div className="flex gap-2"><Button variant="secondary" onClick={() => { if (!enrolling) setEnrol({ name: '', token: '', expiresAt: '' }); setEnrolling(!enrolling); }}><Terminal size={15} aria-hidden />{t('nodes-page.enrolNode')}</Button><Button onClick={() => setAdding(!adding)}><Plus size={15} aria-hidden />{t('nodes-page.addNode')}</Button></div>
      </header>
      <ErrorText>{error}</ErrorText>
      {note && <p role="status" className="text-sm text-ok">{note}</p>}

      {enrolling && (
        <Card className="space-y-3">
          <h2 className="font-medium">{t('nodes-page.enrolRemoteNode')}</h2>
          {!enrol.token ? (
            <form onSubmit={createEnrol} className="flex flex-wrap items-end gap-3" aria-label={t('nodes-page.enrolNode')}>
              <div><Label htmlFor="en">{t('nodes-page.nodeName')}</Label><Input id="en" required maxLength={64} value={enrolName} onChange={(e) => setEnrolName(e.target.value)} /></div>
              <Button type="submit">{t('nodes-page.createOneTimeToken')}</Button>
              <p className="basis-full text-xs text-muted">{t('nodes-page.nextStepShowsOne')}</p>
            </form>
          ) : (
            <>
              <p className="text-sm text-muted">{t('nodes-page.runOtherMachineFresh', { toLocaleTimeString: new Date(enrol.expiresAt).toLocaleTimeString() })}</p>
              <div><Label htmlFor="en-addr">{t('nodes-page.addressMachineOptional')}</Label><Input id="en-addr" className="max-w-xs font-mono" placeholder={t('nodes-page.20301137')} value={enrolAddress} onChange={(e) => setEnrolAddress(e.target.value)} />
                <p className="mt-1 text-xs text-muted">{t('nodes-page.ipNamePanelReaches')}</p></div>
              <pre data-testid="install-command" className="overflow-x-auto whitespace-pre-wrap break-all rounded-md border border-border bg-bg p-3 font-mono text-xs">{typeof window === 'undefined' ? '' : nodeInstallCommand(window.location.origin, enrol.token, enrolAddress)}</pre>
              <ul className="list-disc space-y-1 pl-5 text-xs text-muted">
                <li>{rich(t('nodes-page.installsDockerIfMissing'), { code: (c) => <code className="font-mono">{c}</code>, code2: (c) => <code className="font-mono">{c}</code> })}</li>
                <li>{rich(t('nodes-page.daemonComesFromPanel'), { code: (c) => <code className="font-mono">{c}</code> })}</li>
                <li>{rich(t('nodes-page.panelUsesSelfSigned'), { code: (c) => <code className="font-mono">{c}</code>, code2: (c) => <code className="font-mono">{c}</code> })}</li>
                <li>{t('nodes-page.afterwardsOpenMinecraftPorts')}</li>
              </ul>
              <details className="text-xs text-muted"><summary className="cursor-pointer">{t('nodes-page.daemonAlreadyInstalledMachine')}</summary>
                <pre className="mt-2 overflow-x-auto whitespace-pre-wrap break-all rounded-md border border-border bg-bg p-3 font-mono">{typeof window === 'undefined' ? '' : nodeEnrolCommand(window.location.origin, enrol.token, enrolAddress)}</pre>
                <p className="mt-1">{rich(t('nodes-page.thenStartCodeEnderite'), { code: (c) => <code className="font-mono">{c}</code> })}</p></details>
              <div className="flex gap-2"><Button size="sm" variant="secondary" onClick={() => void navigator.clipboard.writeText(nodeInstallCommand(window.location.origin, enrol.token, enrolAddress))}>{t('nodes-page.copyCommand')}</Button><Button size="sm" variant="ghost" onClick={() => { setEnrolling(false); setEnrol({ name: '', token: '', expiresAt: '' }); setEnrolAddress(''); void load(); }}>{t('common.done')}</Button></div>
            </>
          )}
        </Card>
      )}

      {reveal && (
        <Card className="border-accent/40" role="status">
          <h2 className="mb-1 font-medium">{reveal.title}</h2>
          <p className="mb-3 text-sm text-muted">{rich(t('nodes-page.putDaemonSCode'), { code: (c) => <code className="font-mono">{c}</code>, strong: (c) => <strong>{c}</strong> })}</p>
          <pre className="overflow-x-auto rounded-md border border-border bg-bg p-3 font-mono text-xs">{JSON.stringify({ nodeId: reveal.nodeId, secret: reveal.secret }, null, 2)}</pre>
          <div className="mt-3 flex gap-2">
            <Button size="sm" variant="secondary" onClick={() => void navigator.clipboard.writeText(JSON.stringify({ nodeId: reveal.nodeId, secret: reveal.secret }, null, 2))}>{t('nodes-page.copy')}</Button>
            <Button size="sm" variant="ghost" onClick={() => setReveal(null)}>{t('nodes-page.iVeSaved')}</Button>
          </div>
        </Card>
      )}

      {adding && (
        <Card><form onSubmit={create} className="grid gap-4 md:grid-cols-2" aria-label={t('nodes-page.addNode')}>
          <div><Label htmlFor="n">{t('nodes-page.name')}</Label><Input id="n" required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></div>
          <div><Label htmlFor="f">{t('nodes-page.hostFqdnIpApi')}</Label><Input id="f" required value={form.fqdn} onChange={(e) => setForm({ ...form, fqdn: e.target.value })} placeholder="127.0.0.1" /></div>
          <div><Label htmlFor="p">{t('nodes-page.daemonPort')}</Label><Input id="p" type="number" min={1} max={65535} required value={form.port} onChange={(e) => setForm({ ...form, port: e.target.value })} /></div>
          <div><Label htmlFor="s">{t('nodes-page.scheme')}</Label>
            <select id="s" className="h-9 w-full rounded-md border border-border bg-bg px-3 text-sm" value={form.scheme} onChange={(e) => setForm({ ...form, scheme: e.target.value })}><option value="https">{t('nodes-page.httpsRecommended')}</option><option value="http">{t('nodes-page.httpLoopbackTrustedNetwork')}</option></select></div>
          {form.scheme === 'https' && <div className="md:col-span-2"><Label htmlFor="fp">{t('nodes-page.daemonCertificateSha256')}</Label><Input id="fp" className="font-mono" value={form.tlsFingerprint} onChange={(e) => setForm({ ...form, tlsFingerprint: e.target.value })} /></div>}
          <label className="flex items-center gap-2 text-sm md:col-span-2"><input type="checkbox" checked={form.isLocal} onChange={(e) => setForm({ ...form, isLocal: e.target.checked })} />{t('nodes-page.sameMachinePanel')}</label>
          <div className="flex gap-2 md:col-span-2"><Button type="submit">{t('nodes-page.createNode')}</Button><Button type="button" variant="ghost" onClick={() => setAdding(false)}>{t('common.cancel')}</Button></div>
        </form></Card>
      )}

      {nodes === null ? <p className="text-sm text-muted">{t('common.loading')}</p> : nodes.length === 0 ? <Card className="text-center text-sm text-muted">{t('nodes-page.noNodesYet')}</Card> : (
        <div className="grid items-start gap-6 2xl:grid-cols-2">
          {nodes.map((n) => (
            <div key={n.id}>
              <NodeCard node={n} withCharts />
              {n.memoryNote && <p role="note" className="mt-2 rounded-md border border-warn/40 bg-warn/10 px-3 py-2 text-xs text-warn" data-testid="node-memory-note">{n.memoryNote}</p>}
              {limitsFor === n.id && limits?.id === n.id && (
                <Card className="mt-2"><form onSubmit={saveLimits} className="flex flex-wrap items-end gap-3" aria-label={t('nodes-page.limits', { name: n.name })}>
                  <div><Label htmlFor="l-max">{t('nodes-page.maxServers')}</Label><Input id="l-max" type="number" min={1} placeholder={t('nodes-page.noCap')} value={limits.maxServers} onChange={(e) => setLimits({ ...limits, maxServers: e.target.value })} /></div>
                  <div><Label htmlFor="l-mem">{t('nodes-page.memoryLimitMib')}</Label><Input id="l-mem" type="number" min={256} placeholder={t('nodes-page.none')} value={limits.memoryLimitMb} onChange={(e) => setLimits({ ...limits, memoryLimitMb: e.target.value })} /></div>
                  <div><Label htmlFor="l-disk">{t('nodes-page.diskLimitMib')}</Label><Input id="l-disk" type="number" min={512} placeholder={t('nodes-page.none')} value={limits.diskLimitMb} onChange={(e) => setLimits({ ...limits, diskLimitMb: e.target.value })} /></div>
                  <Button type="submit" size="sm">{t('common.save')}</Button><Button type="button" size="sm" variant="ghost" onClick={() => setLimitsFor('')}>{t('common.cancel')}</Button>
                  <p className="basis-full text-xs text-muted">{t('nodes-page.whatPanelMayAllocate')}</p>
                </form></Card>
              )}
              <div className="mt-2 flex flex-wrap justify-end gap-2">
                {n.cordoned && <span className="mr-auto self-center rounded bg-surface-2 px-2 py-0.5 text-xs text-warn">{t('nodes-page.cordonedNoNewServers')}</span>}
                {n.secretRotationPending && <span className="self-center text-xs text-warn">{t('nodes-page.secretRotationPending')}</span>}
                <span className="mr-auto self-center text-xs text-muted">{n.maxServers != null ? `${t('nodes-page.maxServers2', { maxServers: n.maxServers })} ` : ''}{n.memoryLimitMb != null ? `${t('nodes-page.mibMemoryLimit', { memoryLimitMb: n.memoryLimitMb })} ` : ''}{n.diskLimitMb != null ? t('nodes-page.mibDiskLimit', { diskLimitMb: n.diskLimitMb }) : ''}</span>
                <Button size="sm" variant="secondary" onClick={() => void toggleCordon(n)}><Ban size={14} aria-hidden />{n.cordoned ? t('nodes-page.uncordon') : t('nodes-page.cordon')}</Button>
                <Button size="sm" variant="secondary" onClick={() => { if (limitsFor !== n.id) setLimitsFor(n.id); }}><Settings2 size={14} aria-hidden />{t('nodes-page.limits2')}</Button>
                <Button size="sm" variant="secondary" onClick={() => void rotate(n)}><KeyRound size={14} aria-hidden />{t('nodes-page.rotateSecret2')}</Button>
                <Button size="sm" variant="danger" onClick={() => void remove(n)}><Trash2 size={14} aria-hidden />{t('nodes-page.remove')}</Button>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
