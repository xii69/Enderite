'use client';
import { useCallback, useEffect, useState } from 'react';
import { CheckCircle2, Download } from 'lucide-react';
import { api } from '@/lib/api';
import { statusLabel, updateBlocker, type UpdateCheckDto, type UpdateStatusDto } from '@/lib/updates';
import type { NodeDto } from '@enderite/shared';
import { Button } from '@/components/ui/button';
import { Card, CardTitle } from '@/components/ui/card';
import { ErrorText } from '@/components/ui/input';
import { useT } from '@/components/appearance-provider';
import { rich } from '@/lib/i18n/rich';

/** Signed updates: check, apply (root updater with automatic rollback) and push the daemon to nodes that allow self-update. */
export function UpdatesCard() {
  const { t: tx } = useT();
  const [st, setSt] = useState<UpdateStatusDto | null>(null);
  const [nodes, setNodes] = useState<NodeDto[]>([]);
  const [check, setCheck] = useState<UpdateCheckDto | null>(null);
  const [ack, setAck] = useState(false); const [busy, setBusy] = useState(''); const [error, setError] = useState(''); const [note, setNote] = useState('');
  const load = useCallback(async () => {
    try { setSt(await api<UpdateStatusDto>('GET', '/updates')); setNodes(await api<NodeDto[]>('GET', '/nodes')); } catch (e) { setError((e as Error).message); }
  }, []);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => { if (!st?.running) return; const t = setInterval(() => void load(), 5000); return () => clearInterval(t); }, [st?.running, load]);
  const blocker = st ? updateBlocker(st) : null;

  async function doCheck() {
    setBusy('check'); setError(''); setNote(''); setCheck(null);
    try { const r = await api<UpdateCheckDto>('POST', '/updates/check', {}); setCheck(r); if (!r.available) setNote(tx('updates-card.youLatestSignedRelease', { current: r.current })); }
    catch (e) { setError((e as Error).message); } finally { setBusy(''); }
  }
  async function apply() {
    if (!check) return;
    setBusy('apply'); setError('');
    try { await api('POST', '/updates/apply', { version: check.latest, acknowledgeRestart: true }); setNote(tx('updates-card.updateWasHandedUpdater')); setCheck(null); setAck(false); await load(); }
    catch (e) { setError((e as Error).message); } finally { setBusy(''); }
  }
  async function pushDaemon(n: NodeDto) {
    setBusy(n.id); setError(''); setNote('');
    try { const r = await api<{ status: string; log: string }>('POST', `/updates/nodes/${n.id}/daemon`, {}); if (r.status === 'SUCCEEDED') setNote(tx('updates-card.nowRunsNewDaemon', { name: n.name })); else setError(`"${n.name}": ${r.log}`); await load(); }
    catch (e) { setError(`"${n.name}": ${(e as Error).message}`); } finally { setBusy(''); }
  }
  return (
    <Card className="space-y-3">
      <CardTitle>{tx('updates-card.updates')}</CardTitle>
      {!st ? <p className="text-sm text-muted">{tx('common.loading')}</p> : (
        <>
          <p className="text-sm">{rich(tx('updates-card.installedVersionSpanSpan'), { span: (c) => <span className="font-mono">{c}</span> }, { current: st.current })}</p>
          {blocker && <p className="text-sm text-warn" role="status">{blocker}</p>}
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" variant="secondary" disabled={!!blocker || st.running || busy === 'check'} onClick={() => void doCheck()}>{busy === 'check' ? tx('updates-card.checking') : tx('updates-card.checkUpdates')}</Button>
            {st.running && <span className="text-sm text-muted" role="status">{tx('updates-card.updateProgress')}</span>}
          </div>
          {check?.available && (
            <div className="space-y-2 rounded-md border border-border p-3 text-sm">
              <p>{rich(tx('updates-card.versionSpanSpanAvailable'), { span: (c) => <span className="font-mono">{c}</span> }, { latest: check.latest })}</p>
              <label className="flex items-start gap-2 text-xs text-muted"><input type="checkbox" className="mt-0.5" checked={ack} onChange={(e) => setAck(e.target.checked)} />{tx('updates-card.panelApiLocalDaemon')}</label>
              <Button size="sm" disabled={!ack || busy === 'apply'} onClick={() => void apply()}><Download size={14} aria-hidden /> {busy === 'apply' ? tx('updates-card.starting') : tx('updates-card.update', { latest: check.latest })}</Button>
            </div>
          )}
          <ErrorText>{error}</ErrorText>
          {note && <p role="status" className="flex items-center gap-2 text-sm text-ok"><CheckCircle2 size={14} aria-hidden /> {note}</p>}
          {nodes.length > 0 && (
            <div><h3 className="mb-1 text-xs font-medium text-muted">{tx('updates-card.nodeDaemons')}</h3>
              <ul className="divide-y divide-border text-sm">{nodes.map((n) => (
                <li key={n.id} className="flex items-center gap-3 py-1.5"><span className="font-medium">{n.name}</span><span className="font-mono text-xs text-muted">{n.daemonVersion ?? tx('node-card.unknown')}</span>
                  <span className="ml-auto">{check?.available && !n.isLocal && <Button size="sm" variant="secondary" disabled={busy === n.id} onClick={() => void pushDaemon(n)}>{busy === n.id ? tx('updates-card.updating') : tx('updates-card.updateDaemon')}</Button>}{n.isLocal && <span className="text-xs text-muted">{tx('updates-card.updatedPanel')}</span>}</span></li>))}</ul></div>
          )}
          {st.history.length > 0 && (
            <div><h3 className="mb-1 text-xs font-medium text-muted">{tx('updates-card.history')}</h3>
              <ul className="space-y-1">{st.history.slice(0, 8).map((h) => (
                <li key={h.id}><details className="rounded-md border border-border px-3 py-1.5 text-sm"><summary className="cursor-pointer">{h.component}: {h.fromVersion} → {h.toVersion} · {statusLabel(h.status)}</summary><pre className="mt-1 max-h-48 overflow-auto whitespace-pre-wrap font-mono text-xs text-muted">{h.log || tx('updates-card.noLog')}</pre></details></li>))}</ul></div>
          )}
        </>
      )}
    </Card>
  );
}
