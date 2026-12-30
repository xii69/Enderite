'use client';
import { useCallback, useEffect, useState } from 'react';
import { Radar } from 'lucide-react';
import type { ServerDto } from '@enderite/shared';
import { api } from '@/lib/api';
import { SCOPES, scopeLabel, scopeWarning, type Scope, validatePort } from '@/lib/networking';
import { useAuth } from '@/components/auth-provider';
import { Button } from '@/components/ui/button';
import { Card, CardTitle } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { CancelButton, Modal } from '@/components/ui/modal';
import { useT } from '@/components/appearance-provider';
import { rich } from '@/lib/i18n/rich';

export interface DetectedPort { protocol: 'TCP' | 'UDP'; containerPort: number; loopbackOnly: boolean; label: string; scope: Scope }
interface Draft { label: string; scope: Scope }
const SELECT = 'h-9 rounded-md border border-border bg-bg px-2 text-sm';
const STOPPED = ['OFFLINE', 'CRASHED', 'ERROR'];
const keyOf = (p: DetectedPort) => `${p.protocol}/${p.containerPort}`;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Ports the running server has opened that are not declared yet (read from the container's own sockets). Ports are part of
 * the container, so adding one needs a restart: "Add and restart" stops the server, declares the ports and starts it again.
 */
export function DetectedPorts({ server, onChanged, onError }: { server: ServerDto; onChanged: (msg: string) => void; onError: (m: string) => void }) {
  const { t: tx, tn } = useT();
  const { canOn } = useAuth();
  const [found, setFound] = useState<DetectedPort[] | null>(null);
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [confirm, setConfirm] = useState<DetectedPort[] | null>(null);
  const [working, setWorking] = useState('');
  const running = server.state === 'RUNNING' || server.state === 'STARTING';
  const mayAdd = canOn(server.id, 'servers.network') && canOn(server.id, 'servers.power');

  const scan = useCallback(async () => {
    try {
      const r = await api<{ running: boolean; ports: DetectedPort[] }>('GET', `/servers/${server.id}/ports/detected`);
      setFound(r.ports);
      setDrafts((cur) => { const n = { ...cur }; for (const p of r.ports) n[keyOf(p)] = n[keyOf(p)] ?? { label: p.label, scope: p.scope }; return n; });
    } catch { setFound((f) => f ?? []); }
  }, [server.id]);
  useEffect(() => {
    if (!running || working) return;
    void scan();
    const t = setInterval(() => void scan(), 5000);
    return () => clearInterval(t);
  }, [running, working, scan]);

  async function apply(items: DetectedPort[]) {
    setConfirm(null); onError('');
    const todo = items.map((p) => ({ p, d: drafts[keyOf(p)] ?? { label: p.label, scope: p.scope } }));
    for (const { p, d } of todo) {
      const bad = validatePort({ label: d.label, containerPort: String(p.containerPort), hostPort: '', scope: d.scope });
      if (bad) return onError(`${p.protocol.toLowerCase()}/${p.containerPort}: ${bad}`);
    }
    let failure = '';
    try {
      setWorking(tx('detected-ports.stoppingServer'));
      await api('POST', `/servers/${server.id}/power`, { action: 'stop' });
      for (let i = 0; i < 120; i++) { // wait for the container to be gone before changing it
        const s = await api<ServerDto>('GET', `/servers/${server.id}`);
        if (STOPPED.includes(s.state)) break;
        if (i === 119) throw new Error(tx('detected-ports.serverDidStopTime'));
        await sleep(1000);
      }
      let added = 0;
      for (const { p, d } of todo) {
        setWorking(tx('detected-ports.adding', { protocol: p.protocol.toLowerCase(), containerPort: p.containerPort }));
        try { await api('POST', `/servers/${server.id}/ports`, { label: d.label.trim(), protocol: p.protocol, containerPort: p.containerPort, scope: d.scope }); added++; }
        catch (e) { failure = `${p.protocol.toLowerCase()}/${p.containerPort}: ${(e as Error).message}`; break; }
      }
      setWorking(tx('detected-ports.startingServer'));
      await api('POST', `/servers/${server.id}/power`, { action: 'start' });
      setWorking('');
      if (failure) onError(tx('detected-ports.couldAddServerWas', { value: added ? `${tx('detected-ports.added', { added })} ` : '', failure }));
      onChanged(added ? tn('detected-ports.addedRestarted', added) : '');
    } catch (e) {
      setWorking(''); onError((e as Error).message); onChanged('');
    }
  }

  if (!running && !working) {
    return (
      <Card>
        <CardTitle><span className="inline-flex items-center gap-2"><Radar size={16} aria-hidden />{tx('detected-ports.detectedPorts')}</span></CardTitle>
        <p className="mt-1 text-sm text-muted">{tx('detected-ports.startServerEnderiteWill')}</p>
      </Card>
    );
  }
  const addable = (found ?? []).filter((p) => !p.loopbackOnly);
  return (
    <Card>
      <CardTitle><span className="inline-flex items-center gap-2"><Radar size={16} aria-hidden />{tx('detected-ports.detectedPorts')}</span></CardTitle>
      <p className="mt-1 text-xs text-muted">{tx('detected-ports.portsRunningServerListening')}</p>
      {working && <p role="status" className="mt-3 text-sm text-accent">{working}</p>}
      {found === null && !working && <p className="mt-3 text-sm text-muted">{tx('detected-ports.looking')}</p>}
      {found !== null && found.length === 0 && !working && <p className="mt-3 text-sm text-muted">{tx('detected-ports.nothingNewEveryPort')}</p>}
      {found !== null && found.length > 0 && (
        <div className="mt-3 overflow-x-auto">
          <table className="w-full text-left text-sm">
            <thead className="text-xs text-muted"><tr><th className="pb-2 pr-3 font-medium">{tx('detected-ports.port')}</th><th className="pb-2 pr-3 font-medium">{tx('detected-ports.name')}</th><th className="pb-2 pr-3 font-medium">{tx('detected-ports.exposure')}</th><th className="pb-2" /></tr></thead>
            <tbody>
              {found.map((p) => {
                const k = keyOf(p); const d = drafts[k] ?? { label: p.label, scope: p.scope };
                return (
                  <tr key={k} className="border-t border-border align-top" data-detected={k}>
                    <td className="py-2 pr-3 tabular-nums">{p.protocol.toLowerCase()}/{p.containerPort}</td>
                    {p.loopbackOnly ? (
                      <td className="py-2 pr-3 text-xs text-muted" colSpan={2}>{tx('detected-ports.onlyListens1270')}</td>
                    ) : (<>
                      <td className="py-2 pr-3"><Input aria-label={tx('detected-ports.name2', { k })} className="w-44" maxLength={40} value={d.label} disabled={!!working} onChange={(e) => setDrafts({ ...drafts, [k]: { ...d, label: e.target.value } })} /></td>
                      <td className="py-2 pr-3">
                        <select aria-label={tx('detected-ports.exposure2', { k })} className={SELECT} value={d.scope} disabled={!!working} onChange={(e) => setDrafts({ ...drafts, [k]: { ...d, scope: e.target.value as Scope } })}>
                          {SCOPES.map((s) => <option key={s} value={s}>{scopeLabel(s)}</option>)}
                        </select>
                      </td>
                    </>)}
                    <td className="py-2 text-right whitespace-nowrap">
                      {!p.loopbackOnly && <Button size="sm" disabled={!mayAdd || !!working} onClick={() => setConfirm([p])} aria-label={tx('detected-ports.addRestart', { k })}>{tx('detected-ports.addRestart2')}</Button>}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          {addable.length > 1 && <div className="mt-3"><Button variant="secondary" disabled={!mayAdd || !!working} onClick={() => setConfirm(addable)}>{tx('detected-ports.addAllRestart', { addable: addable.length })}</Button></div>}
          {!mayAdd && <p className="mt-2 text-xs text-muted">{tx('detected-ports.youNeedSettingsPower')}</p>}
        </div>
      )}
      {confirm && (
        <Modal title={confirm.length === 1 ? tx('detected-ports.addRestart3', { keyOf: keyOf(confirm[0] as DetectedPort) }) : tx('detected-ports.addManyTitle', { n: confirm.length })} onClose={() => setConfirm(null)}
          footer={<><CancelButton onClick={() => setConfirm(null)} /><Button data-autofocus onClick={() => void apply(confirm)}>{tx('detected-ports.addRestart4')}</Button></>}>
          <p>{rich(tx(confirm.length === 1 ? 'detected-ports.explainOne' : 'detected-ports.explainMany'), { strong: (c) => <strong>{c}</strong> })}</p>
          <ul className="mt-2 space-y-1 text-sm">
            {confirm.map((p) => { const d = drafts[keyOf(p)] ?? { label: p.label, scope: p.scope }; return <li key={keyOf(p)}><span className="font-medium">{d.label}</span> · {keyOf(p)} · {scopeLabel(d.scope)}{scopeWarning(d.scope) && <span className="block text-xs text-warn">{scopeWarning(d.scope)}</span>}</li>; })}
          </ul>
        </Modal>
      )}
    </Card>
  );
}
