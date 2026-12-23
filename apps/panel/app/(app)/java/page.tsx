'use client';
import { FormEvent, useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { Download, RefreshCw, Trash2 } from 'lucide-react';
import type { JavaCatalogDto, JavaRuntimeDto, JavaVendor, NodeDto } from '@enderite/shared';
import { api } from '@/lib/api';
import { useAuth } from '@/components/auth-provider';
import { anyInstalling, customProblem, STATUS_TEXT } from '@/lib/java';
import { Button } from '@/components/ui/button';
import { Card, CardTitle } from '@/components/ui/card';
import { ErrorText, Input, Label } from '@/components/ui/input';
import { useUrlParams } from '@/lib/url-state';
import { useT } from '@/components/appearance-provider';
import { rich } from '@/lib/i18n/rich';

const SELECT = 'h-9 w-full rounded-md border border-border bg-bg px-3 text-sm';

export default function JavaPage() {
  const { t: tx } = useT();
  const { can } = useAuth();
  const manage = can('java.manage');
  const [nodes, setNodes] = useState<NodeDto[] | null>(null);
  const url = useUrlParams();
  const nodeId = url.get('node') ?? nodes?.[0]?.id ?? '';
  const [data, setData] = useState<{ runtimes: JavaRuntimeDto[]; catalog: JavaCatalogDto } | null>(null);
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const [vendor, setVendor] = useState<JavaVendor>('CORRETTO');
  const [major, setMajor] = useState(21);
  const [custom, setCustom] = useState({ url: '', sha256: '', name: '' });
  const [busy, setBusy] = useState(false);
  const [confirmDel, setConfirmDel] = useState('');

  useEffect(() => { api<NodeDto[]>('GET', '/nodes').then((n) => { setNodes(n); }).catch((e) => setError((e as Error).message)); }, []);

  const load = useCallback(async () => {
    try { setData(await api<{ runtimes: JavaRuntimeDto[]; catalog: JavaCatalogDto }>('GET', '/java')); } catch (e) { setError((e as Error).message); }
  }, []);
  useEffect(() => { void load(); }, [load]);
  const installing = data ? anyInstalling(data.runtimes) : false;
  useEffect(() => {
    if (!installing) return;
    const t = setInterval(() => void load(), 2000);
    return () => clearInterval(t);
  }, [installing, load]);

  const vendorInfo = data?.catalog.vendors.find((v) => v.id === vendor);
  const majors = vendorInfo?.majors ?? [];

  async function install(e: FormEvent) {
    e.preventDefault(); setError(''); setNote('');
    if (vendor === 'CUSTOM') { const p = customProblem(custom.url, custom.sha256); if (p) return setError(p); }
    setBusy(true);
    try {
      const body = vendor === 'CUSTOM'
        ? { nodeId, vendor, url: custom.url.trim(), sha256: custom.sha256.trim().toLowerCase(), ...(custom.name.trim() ? { name: custom.name.trim() } : {}) }
        : { nodeId, vendor, major };
      await api('POST', '/java', body);
      setNote(tx('java-page.downloadStartedContinuesBackground'));
      await load();
    } catch (err) { setError((err as Error).message); } finally { setBusy(false); }
  }
  async function update(r: JavaRuntimeDto) {
    setError(''); setNote('');
    try { await api('POST', `/java/${r.id}/update`); setNote(tx('java-page.reDownloading', { name: r.name })); await load(); } catch (err) { setError((err as Error).message); }
  }
  async function remove(r: JavaRuntimeDto) {
    setError(''); setNote(''); setConfirmDel('');
    try { await api('DELETE', `/java/${r.id}`); setNote(tx('java-page.removed', { name: r.name })); await load(); } catch (err) { setError((err as Error).message); }
  }

  if (nodes && nodes.length === 0) return <Card className="text-sm text-muted">{rich(tx('java-page.addNodeFirstLink'), { link: (c) => <Link href="/nodes" className="text-accent hover:underline">{c}</Link> })}</Card>;
  const shown = (data?.runtimes ?? []).filter((r) => !nodeId || r.nodeId === nodeId);
  const multiNode = (nodes?.length ?? 0) > 1;

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-xl font-semibold">{tx('java-page.java')}</h1>
        <p className="text-sm text-muted">{tx('java-page.downloadJavaVersionsYour')}</p>
      </div>
      {error && <ErrorText>{error}</ErrorText>}
      {note && <p className="text-sm text-ok" role="status">{note}</p>}
      {multiNode && (
        <div className="max-w-xs"><Label htmlFor="jnode">{tx('java-page.node')}</Label>
          <select id="jnode" className={SELECT} value={nodeId} onChange={(e) => url.set({ node: e.target.value })}>{nodes?.map((n) => <option key={n.id} value={n.id}>{n.name}</option>)}</select></div>
      )}
      <Card>
        <CardTitle>{tx('java-page.installedRuntimes')}</CardTitle>
        {!data ? <p className="text-sm text-muted">{tx('common.loading')}</p> : shown.length === 0 ? <p className="text-sm text-muted">{tx('java-page.nothingInstalledNodeYet')}</p> : (
          <div className="overflow-x-auto"><table className="w-full text-sm">
            <thead><tr className="text-left text-xs text-muted"><th className="py-1 pr-3">{tx('java-page.name')}</th><th className="pr-3">{tx('java-page.version')}</th><th className="pr-3">{tx('java-page.status')}</th><th className="pr-3">{tx('java-page.used')}</th><th /></tr></thead>
            <tbody>{shown.map((r) => (
              <tr key={r.id} className="border-t border-border align-top">
                <td className="py-2 pr-3 font-medium">{r.name}{multiNode && <span className="block text-xs font-normal text-muted">{r.nodeName}</span>}</td>
                <td className="pr-3">{r.version ?? `Java ${r.major}`}</td>
                <td className="pr-3">
                  {r.status === 'INSTALLING' ? <span>{tx('java-page.installing', { progress: r.progress })}<span className="mt-1 block h-1.5 w-28 overflow-hidden rounded bg-border"><span className="block h-full bg-accent" style={{ width: `${r.progress}%` }} /></span></span>
                    : r.status === 'FAILED' ? <span className="text-danger" title={r.error ?? undefined}>{STATUS_TEXT[r.status]}{r.error ? `: ${r.error}` : ''}</span> : STATUS_TEXT[r.status]}
                </td>
                <td className="pr-3">{r.usedBy.length === 0 ? <span className="text-muted">{tx('java-page.noServers')}</span> : r.usedBy.map((s, i) => <span key={s.id}>{i > 0 && ', '}<Link href={`/servers/${s.id}`} className="text-accent hover:underline">{s.name}</Link></span>)}</td>
                <td className="whitespace-nowrap text-right">
                  {manage && r.status !== 'INSTALLING' && r.vendor !== 'CUSTOM' && <Button size="sm" variant="ghost" onClick={() => void update(r)} aria-label={tx('java-page.update', { name: r.name })} title={tx('java-page.downloadLatestBuildAgain')}><RefreshCw size={13} aria-hidden /></Button>}
                  {manage && r.status !== 'INSTALLING' && (confirmDel === r.id ? (<><Button size="sm" variant="danger" onClick={() => void remove(r)}>{tx('java-page.confirmDelete')}</Button> <Button size="sm" variant="ghost" onClick={() => setConfirmDel('')}>{tx('common.cancel')}</Button></>) : (
                    <Button size="sm" variant="ghost" disabled={r.usedBy.length > 0} title={r.usedBy.length ? tx('java-page.switchItsServersAnother') : undefined} onClick={() => setConfirmDel(r.id)} aria-label={tx('java-page.delete', { name: r.name })}><Trash2 size={13} aria-hidden /></Button>))}
                </td>
              </tr>))}</tbody>
          </table></div>
        )}
      </Card>
      {!manage && <Card className="text-sm text-muted">{tx('java-page.yourAccountUseInstalled')}</Card>}
      {manage && (
        <Card>
          <CardTitle>{tx('java-page.installRuntime')}</CardTitle>
          <form onSubmit={(e) => void install(e)} className="grid gap-3 sm:grid-cols-4">
            <div><Label htmlFor="jvendor">{tx('java-page.distribution')}</Label>
              <select id="jvendor" className={SELECT} value={vendor} onChange={(e) => setVendor(e.target.value as JavaVendor)}>{data?.catalog.vendors.map((v) => <option key={v.id} value={v.id}>{v.label}</option>)}</select></div>
            {vendor !== 'CUSTOM' ? (
              <div><Label htmlFor="jmajor">{tx('java-page.javaVersion')}</Label>
                <select id="jmajor" className={SELECT} value={major} onChange={(e) => setMajor(Number(e.target.value))}>{majors.map((m) => <option key={m} value={m}>Java {m}</option>)}</select></div>
            ) : (<>
              <div className="sm:col-span-2"><Label htmlFor="jurl">{tx('java-page.downloadAddressTarGz')}</Label><Input id="jurl" value={custom.url} onChange={(e) => setCustom({ ...custom, url: e.target.value })} placeholder="https://example.com/jdk-linux-x64.tar.gz" /></div>
              <div><Label htmlFor="jname">{tx('java-page.nameOptional')}</Label><Input id="jname" value={custom.name} onChange={(e) => setCustom({ ...custom, name: e.target.value })} /></div>
              <div className="sm:col-span-4"><Label htmlFor="jsha">{tx('java-page.sha256Archive')}</Label><Input id="jsha" value={custom.sha256} onChange={(e) => setCustom({ ...custom, sha256: e.target.value })} className="font-mono" /></div>
            </>)}
            <div className="flex items-end"><Button type="submit" disabled={busy || !nodeId || !data}><Download size={14} aria-hidden /> {tx('java-page.download')}</Button></div>
          </form>
          <p className="mt-2 text-xs text-muted">{tx('java-page.downloadedNodeItselfVerified')}</p>
        </Card>
      )}
    </div>
  );
}
