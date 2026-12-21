'use client';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import type { NodeDto, Paginated, ServerDto } from '@enderite/shared';
import { ServerIcon } from '@/components/icons';
import { ServerRow } from '@/components/server-ui';
import { actionLabel } from '@/lib/audit';
import { api } from '@/lib/api';
import { Card, CardTitle } from '@/components/ui/card';
import { NodeCard } from '@/components/node-card';
import { Button } from '@/components/ui/button';
import { timeAgo } from '@/lib/utils';
import { useAuth } from '@/components/auth-provider';
import { useT } from '@/components/appearance-provider';

interface Audit { id: string; action: string; success: boolean; createdAt: string; admin: { username: string } | null }

export default function Dashboard() {
  const [nodes, setNodes] = useState<NodeDto[] | null>(null);
  const [servers, setServers] = useState<ServerDto[] | null>(null);
  const [total, setTotal] = useState(0);
  const [audit, setAudit] = useState<Audit[]>([]);
  const [error, setError] = useState('');
  const { can } = useAuth();
  const { t } = useT();
  const seeNodes = can('nodes.view', 'nodes.manage'), seeAudit = can('audit.view'), seeServers = can('servers.view');

  const loadServers = () => api<Paginated<ServerDto>>('GET', '/servers?pageSize=100').then((r) => { setServers(r.items); setTotal(r.total); }).catch((e) => setError((e as Error).message));
  useEffect(() => {
    if (seeServers) void loadServers(); else { setServers([]); setTotal(0); }
    const t = setInterval(() => { if (seeServers) void loadServers(); }, 5000);
    if (seeNodes) api<NodeDto[]>('GET', '/nodes').then(setNodes).catch((e) => setError((e as Error).message)); else setNodes([]);
    if (seeAudit) api<Paginated<Audit>>('GET', '/audit-logs?pageSize=10').then((r) => setAudit(r.items)).catch((e) => setError((e as Error).message));
    return () => clearInterval(t);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seeNodes, seeAudit, seeServers]);

  const running = servers?.filter((s) => s.state === 'RUNNING').length ?? 0;
  const attention = (servers ?? []).filter((s) => s.state === 'CRASHED' || s.state === 'ERROR');
  const problems = attention.length;
  const shown = (servers ?? []).slice(0, 6);
  const online = nodes?.filter((n) => n.status === 'ONLINE').length ?? 0;
  return (
    <div className="space-y-6">
      <header><h1 className="text-xl font-semibold">{t('dash.title')}</h1><p className="text-sm text-muted">{t('dash.subtitle')}</p></header>
      {error && <p role="alert" className="text-sm text-danger">{error}</p>}

      {servers && nodes && (
        <dl className="grid grid-cols-2 gap-3 lg:grid-cols-4" aria-label={t('dash.summary')}>
          {[
            [t('dash.servers'), String(total), 'text-fg'], [t('dash.running'), String(running), 'text-ok'],
            [t('dash.attention'), String(problems), problems ? 'text-danger' : 'text-muted'], [t('dash.nodesOnline'), `${online}/${nodes.length}`, online === nodes.length && nodes.length ? 'text-ok' : 'text-warn'],
          ].map(([k, v, c]) => <Card key={k} className="px-4 py-3"><dt className="text-xs text-muted">{k}</dt><dd className={`mt-0.5 text-2xl font-semibold tabular-nums ${c}`}>{v}</dd></Card>)}
        </dl>
      )}

      <div className="grid gap-6 xl:grid-cols-[minmax(0,2fr)_minmax(20rem,1fr)]">
      <div className="min-w-0 space-y-6">

      {attention.length > 0 && (
        <section aria-labelledby="att-h" className="space-y-3" data-testid="attention">
          <h2 id="att-h" className="text-sm font-medium text-danger">{t('dash.needsAttention')}</h2>
          <Card className="divide-y divide-border p-0">
            {attention.map((s) => (
              <Link key={s.id} href={`/servers/${s.id}?tab=Console`} className="flex items-center justify-between gap-3 px-5 py-2.5 text-sm hover:bg-surface-2">
                <span className="flex min-w-0 items-center gap-2.5"><ServerIcon server={s} size="sm" /><span className="truncate">{s.name}</span></span><span className="shrink-0 text-xs text-danger">{t(`state.${s.state}`)}</span>
              </Link>
            ))}
          </Card>
          {total > servers!.length && <p className="text-xs text-muted">{t('dash.showingFirst', { shown: servers!.length, total })}</p>}
        </section>
      )}

      <section aria-labelledby="nodes-h" className="space-y-3">
        <h2 id="nodes-h" className="text-sm font-medium text-muted">{t('dash.nodes')}</h2>
        {nodes === null ? <p className="text-sm text-muted">{t('common.loading')}</p> : nodes.length === 0 ? (
          <Card className="text-center"><p className="mb-3 text-sm text-muted">{t('dash.noNodes')}</p><Button asChild><Link href="/nodes">{t('dash.addNode')}</Link></Button></Card>
        ) : (
          <div className="grid gap-4 md:grid-cols-2 2xl:grid-cols-3">{nodes.map((n) => <NodeCard key={n.id} node={n} />)}</div>
        )}
      </section>

      <section aria-labelledby="srv-h" className="space-y-3">
        <h2 id="srv-h" className="text-sm font-medium text-muted">{t('dash.servers')}</h2>
        {servers === null ? <p className="text-sm text-muted">{t('common.loading')}</p> : servers.length === 0 ? (
          <Card className="text-center"><p className="mb-3 text-sm text-muted">{t('dash.noServers')}</p><Button asChild><Link href="/servers/new">{t('dash.createServer')}</Link></Button></Card>
        ) : (
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2 2xl:grid-cols-3">{shown.map((s) => <ServerRow key={s.id} s={s} reload={() => void loadServers()} onError={setError} />)}</div>
        )}
      </section>

      </div>
      {seeAudit && <section aria-labelledby="act-h" className="space-y-3 xl:sticky xl:top-8 xl:self-start">
        <h2 id="act-h" className="text-sm font-medium text-muted">{t('dash.recent')}</h2>
        <Card className="divide-y divide-border p-0">
          {audit.length === 0 ? <p className="p-5 text-sm text-muted">{t('dash.noActivity')}</p> : audit.map((a) => (
            <div key={a.id} className="flex items-center justify-between gap-3 px-5 py-2.5 text-sm">
              <span className="min-w-0 truncate"><span title={a.action}>{actionLabel(a.action)}</span>{!a.success && <span className="ml-2 text-xs text-danger">{t('common.failed')}</span>}<span className="ml-2 text-xs text-muted">{a.admin?.username ?? t('common.system')}</span></span>
              <time className="shrink-0 text-xs text-muted" dateTime={a.createdAt}>{timeAgo(a.createdAt)}</time>
            </div>
          ))}
        </Card>
        <CardTitle className="sr-only">{t('dash.recent')}</CardTitle>
      </section>}
      </div>
    </div>
  );
}
