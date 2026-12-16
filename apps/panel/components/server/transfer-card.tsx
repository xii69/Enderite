'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { NodeDto, ServerDto } from '@enderite/shared';
import { api } from '@/lib/api';
import { Button } from '@/components/ui/button';
import { Card, CardTitle } from '@/components/ui/card';
import { ErrorText, Label } from '@/components/ui/input';
import { formatBytes } from '@/lib/utils';
import { moveBlocker, overallPercent, type TransferStatusView } from '@/lib/transfer';
import { useDialogs } from '@/components/ui/dialogs';
import { useT } from '@/components/appearance-provider';
import type { MessageKey } from '@/lib/i18n';

const STEP_LABEL: Record<string, MessageKey> = {
  checking: 'transfer-card.checking', archiving: 'transfer-card.archivingFilesOldNode', downloading: 'transfer-card.copyingPanelHost', preparing: 'transfer-card.preparingNewNode',
  uploading: 'transfer-card.sendingNewNode', restoring: 'transfer-card.unpackingNewNode', 'starting-container': 'transfer-card.creatingContainer', switching: 'transfer-card.switchingOver',
  'cleaning-up': 'transfer-card.cleaningUpOldNode', done: 'common.done',
};

export function TransferCard({ s, stopped, reload }: { s: ServerDto; stopped: boolean; reload: () => void }) {
  const { t } = useT();
  const { confirm: ask } = useDialogs();
  const [nodes, setNodes] = useState<NodeDto[]>([]);
  const [target, setTarget] = useState('');
  const [st, setSt] = useState<TransferStatusView | null>(null);
  const [error, setError] = useState('');
  const [discard, setDiscard] = useState(false);
  const [drop, setDrop] = useState(false);
  const [busy, setBusy] = useState(false);
  const poll = useCallback(async () => {
    try { setSt((await api<TransferStatusView | null>('GET', `/servers/${s.id}/transfer`)) ?? null); } catch { /* status is optional */ }
  }, [s.id]);
  useEffect(() => { api<NodeDto[]>('GET', '/nodes').then(setNodes).catch((e) => setError((e as Error).message)); void poll(); }, [poll]);
  const running = st?.state === 'running';
  useEffect(() => {
    if (!running) return;
    const t = setInterval(() => void poll(), 1500);
    return () => clearInterval(t);
  }, [running, poll]);
  // reload the server once per finished move (the page passes a new callback on every render, so keep it in a ref)
  const reloadRef = useRef(reload); reloadRef.current = reload;
  const reloaded = useRef<string | null>(null);
  useEffect(() => {
    if (st?.state === 'succeeded' && reloaded.current !== st.toNode + (st.bytes ?? '')) { reloaded.current = st.toNode + (st.bytes ?? ''); reloadRef.current(); }
  }, [st]);

  const targets = nodes.filter((n) => n.id !== s.node.id && n.status === 'ONLINE' && !n.cordoned);
  const blocker = moveBlocker({ stopped, sourceOnline: s.node.status === 'ONLINE', targets: targets.length, running });
  async function start() {
    setError(''); setBusy(true);
    const to = nodes.find((n) => n.id === target);
    if (!(await ask({ title: t('transfer-card.moveServer'), body: t('transfer-card.moveFromServerStays', { name: s.name, name2: s.node.name, value: to?.name ?? t('transfer-card.selectedNode') }), confirm: t('transfer-card.move') }))) { setBusy(false); return; }
    try { await api('POST', `/servers/${s.id}/transfer`, { targetNodeId: target, discardLocalBackups: discard, dropNetworks: drop }); await poll(); }
    catch (e) { setError((e as Error).message); }
    setBusy(false);
  }
  return (
    <Card className="space-y-3"><CardTitle>{t('transfer-card.moveAnotherNode')}</CardTitle>
      <p className="text-xs text-muted">{t('transfer-card.archivesServerCopiesNew', { name: s.node.name })}</p>
      <div className="grid gap-3 sm:grid-cols-2">
        <div><Label htmlFor="mv-target">{t('transfer-card.targetNode')}</Label>
          <select id="mv-target" className="h-9 w-full rounded-md border border-border bg-bg px-3 text-sm" value={target} onChange={(e) => setTarget(e.target.value)} disabled={running}>
            <option value="">{t('transfer-card.chooseNode')}</option>{targets.map((n) => <option key={n.id} value={n.id}>{n.name}</option>)}</select></div>
      </div>
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={discard} onChange={(e) => setDiscard(e.target.checked)} />{t('transfer-card.discardBackupsExistOnly')}</label>
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={drop} onChange={(e) => setDrop(e.target.checked)} />{t('transfer-card.leaveDockerNetworksBehind')}</label>
      {blocker && <p className="text-xs text-muted">{blocker}</p>}
      <ErrorText>{error}</ErrorText>
      <Button size="sm" disabled={!!blocker || !target || busy} onClick={() => void start()}>{t('transfer-card.moveServer2')}</Button>
      {st && (
        <div role="status" className="space-y-1 border-t border-border pt-3 text-sm">
          <p>{st.fromNode} → {st.toNode}: <strong>{st.state === 'running' ? (STEP_LABEL[st.step] ? t(STEP_LABEL[st.step]!) : st.step) : st.state === 'succeeded' ? t('transfer-card.moved') : t('transfer-card.failed')}</strong>{st.bytes ? <span className="text-muted"> · {formatBytes(st.bytes)}</span> : null}</p>
          {running && <div className="h-2 overflow-hidden rounded bg-border" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={overallPercent(st)}><div className="h-full bg-accent" style={{ width: `${overallPercent(st)}%` }} /></div>}
          {st.error && <p className="text-xs text-danger">{st.error}</p>}
          {st.notes.map((n, i) => <p key={i} className="text-xs text-warn">{n}</p>)}
        </div>
      )}
    </Card>
  );
}
