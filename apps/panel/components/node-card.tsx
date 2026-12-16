'use client';
import { useCallback, useEffect, useState } from 'react';
import { Cpu, HardDrive, MemoryStick, Container } from 'lucide-react';
import type { NodeDto, NodeSystemInfo } from '@enderite/shared';
import { api } from '@/lib/api';
import { Card } from '@/components/ui/card';
import { NodeChart, MetricPoint } from '@/components/node-chart';
import { cn, formatBytes, formatUptime, timeAgo } from '@/lib/utils';
import { useT } from '@/components/appearance-provider';

type Sys = NodeSystemInfo & { cpuPercent: number };

function Meter({ icon: Icon, label, pct, detail }: { icon: typeof Cpu; label: string; pct: number; detail: string }) {
  const tone = pct > 90 ? 'bg-danger' : pct > 75 ? 'bg-warn' : 'bg-accent';
  return (
    <div>
      <div className="mb-1.5 flex items-center justify-between text-xs text-muted"><span className="flex items-center gap-1.5"><Icon size={13} aria-hidden />{label}</span><span className="text-fg">{detail}</span></div>
      <div className="h-1.5 overflow-hidden rounded-full bg-surface-2" role="progressbar" aria-label={label} aria-valuenow={Math.round(pct)} aria-valuemin={0} aria-valuemax={100}>
        <div className={cn('h-full rounded-full transition-all duration-500', tone)} style={{ width: `${Math.min(100, pct)}%` }} />
      </div>
    </div>
  );
}

export function StatusDot({ status }: { status: NodeDto['status'] }) {
  const { t } = useT();
  const c = status === 'ONLINE' ? 'bg-ok' : status === 'OFFLINE' ? 'bg-danger' : 'bg-muted';
  return <span className="inline-flex items-center gap-1.5 text-xs text-muted"><span className={cn('h-2 w-2 rounded-full', c)} aria-hidden />{status === 'ONLINE' ? t('node-card.online') : status === 'OFFLINE' ? t('node-card.offline') : t('node-card.unknown')}</span>;
}

/** Live node card: polls the daemon through the API every 5s; shows the real error when the node is unreachable. */
export function NodeCard({ node, withCharts = false, onChanged }: { node: NodeDto; withCharts?: boolean; onChanged?: () => void }) {
  const { t: tx } = useT();
  const [sys, setSys] = useState<Sys | null>(null);
  const [err, setErr] = useState('');
  const [hist, setHist] = useState<MetricPoint[]>([]);

  const load = useCallback(async () => {
    try { setSys(await api<Sys>('GET', `/nodes/${node.id}/system`)); setErr(''); }
    catch (e) { setSys(null); setErr((e as Error).message); }
    if (withCharts) setHist(await api<MetricPoint[]>('GET', `/nodes/${node.id}/metrics?minutes=60`).catch(() => []));
  }, [node.id, withCharts]);

  useEffect(() => {
    void load();
    const t = setInterval(() => void load(), 5000);
    return () => clearInterval(t);
  }, [load]);
  useEffect(() => { if (onChanged) onChanged(); }, [sys === null]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <Card>
      <div className="mb-4 flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="truncate font-medium">{node.name}{node.isLocal && <span className="ml-2 rounded bg-surface-2 px-1.5 py-0.5 text-[10px] uppercase tracking-wide text-muted">{tx('node-card.local')}</span>}</h2>
          <p className="truncate font-mono text-xs text-muted">{node.scheme}://{node.fqdn}:{node.port}</p>
        </div>
        <StatusDot status={sys ? 'ONLINE' : err ? 'OFFLINE' : node.status} />
      </div>
      {sys ? (
        <div className="space-y-3.5">
          <Meter icon={Cpu} label={tx('node-card.cpu')} pct={sys.cpuPercent} detail={tx('node-card.cores', { cpuPercent: sys.cpuPercent.toFixed(1), cpuCores: sys.cpuCores })} />
          <Meter icon={MemoryStick} label={tx('node-card.memory')} pct={(sys.memoryUsedBytes / sys.memoryTotalBytes) * 100} detail={`${formatBytes(sys.memoryUsedBytes)} / ${formatBytes(sys.memoryTotalBytes)}`} />
          <Meter icon={HardDrive} label={tx('node-card.disk')} pct={(sys.diskUsedBytes / Math.max(1, sys.diskTotalBytes)) * 100} detail={`${formatBytes(sys.diskUsedBytes)} / ${formatBytes(sys.diskTotalBytes)}`} />
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-border pt-3 text-xs text-muted">
            <span>{tx('node-card.up', { formatUptime: formatUptime(sys.uptimeSeconds) })}</span>
            <span>{tx('node-card.daemonV', { daemonVersion: sys.daemonVersion })}</span>
            <span className="flex items-center gap-1"><Container size={12} aria-hidden />{sys.dockerAvailable ? `Docker ${sys.dockerVersion}` : <span className="text-warn">{tx('node-card.dockerUnavailable')}</span>}</span>
          </div>
        </div>
      ) : (
        <p role="alert" className="rounded-md border border-danger/30 bg-danger/10 px-3 py-2 text-sm text-danger">
          {err || tx('node-card.connecting')}<span className="mt-1 block text-xs text-muted">{tx('node-card.lastSeen', { timeAgo: timeAgo(node.lastSeenAt) })}</span>
        </p>
      )}
      {withCharts && sys && (
        <div className="mt-5 grid gap-4 md:grid-cols-2">
          <div><p className="mb-1 text-xs text-muted">{tx('node-card.cpuLastHour')}</p><NodeChart data={hist} kind="cpu" /></div>
          <div><p className="mb-1 text-xs text-muted">{tx('node-card.memoryLastHour')}</p><NodeChart data={hist} kind="mem" /></div>
        </div>
      )}
    </Card>
  );
}
