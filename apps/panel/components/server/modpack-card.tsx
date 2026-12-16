'use client';
import { FormEvent, useCallback, useEffect, useState } from 'react';
import { ExternalLink, Package, Search } from 'lucide-react';
import type { ServerDto } from '@enderite/shared';
import { api } from '@/lib/api';
import { compactCount, packDecision, type PackVersion } from '@/lib/plugins';
import { Button } from '@/components/ui/button';
import { Card, CardTitle } from '@/components/ui/card';
import { ErrorText, Input } from '@/components/ui/input';
import { timeAgo } from '@/lib/utils';
import { useDialogs } from '@/components/ui/dialogs';
import { useT } from '@/components/appearance-provider';
import { rich } from '@/lib/i18n/rich';

interface PackHit { projectId: string; name: string; description: string; author: string | null; downloads: number; pageUrl: string }
interface Current { modpack: { projectId: string; versionId: string; name: string; versionName: string; mcVersion: string; loader: string; files: string[]; installedAt: string } | null; install: { state: 'running' | 'succeeded' | 'failed'; progress: number; error?: string; name?: string } | null }

export function ModpackCard({ server, onChanged }: { server: ServerDto; onChanged: () => void }) {
  const { t: tx } = useT();
  const { confirm: ask } = useDialogs();
  const stopped = ['OFFLINE', 'CRASHED', 'ERROR'].includes(server.state);
  const [cur, setCur] = useState<Current | null>(null);
  const [q, setQ] = useState('');
  const [hits, setHits] = useState<PackHit[] | null>(null);
  const [open, setOpen] = useState('');
  const [versions, setVersions] = useState<PackVersion[] | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const running = cur?.install?.state === 'running';

  const load = useCallback(() => api<Current>('GET', `/servers/${server.id}/modpack`).then(setCur).catch((e) => setError((e as Error).message)), [server.id]);
  useEffect(() => { void load(); }, [load]);
  useEffect(() => {
    if (!running) return;
    const t = setInterval(() => void load(), 1500);
    return () => clearInterval(t);
  }, [running, load]);
  const finished = cur?.install?.state === 'succeeded';
  useEffect(() => { if (finished) onChanged(); /* once per success */ // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [finished]);

  const search = useCallback(async (e?: FormEvent) => {
    e?.preventDefault(); setError(''); setHits(null); setOpen('');
    try { setHits((await api<{ hits: PackHit[] }>('GET', `/servers/${server.id}/modpack/search?q=${encodeURIComponent(q)}`)).hits); } catch (x) { setError((x as Error).message); setHits([]); }
  }, [server.id, q]);
  useEffect(() => { void search(); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [server.id]);

  async function pick(h: PackHit) {
    if (open === h.projectId) { setOpen(''); return; }
    setOpen(h.projectId); setVersions(null); setError('');
    try { setVersions(await api<PackVersion[]>('GET', `/servers/${server.id}/modpack/projects/${h.projectId}/versions?all=true`)); } catch (x) { setError((x as Error).message); setVersions([]); }
  }
  async function install(h: PackHit, v: PackVersion) {
    const replacing = cur?.modpack ? ` ${tx('modpack-card.replacesFilesModsYou', { name: cur.modpack.name, versionName: cur.modpack.versionName })}` : '';
    if (!(await ask({ title: tx('modpack-card.installModpack'), body: tx('modpack-card.installEveryFileDownloaded', { name: h.name, versionName: v.versionName, name2: server.name, replacing }), confirm: tx('modpack-card.install') }))) return;
    setBusy(true); setError('');
    try { await api('POST', `/servers/${server.id}/modpack`, { projectId: h.projectId, versionId: v.versionId }); await load(); } catch (x) { setError((x as Error).message); }
    setBusy(false);
  }

  return (
    <Card className="space-y-3"><CardTitle><Package size={14} aria-hidden className="mr-1.5 inline" />{tx('modpack-card.modpacksModrinth')}</CardTitle>
      <p className="text-xs text-muted">{tx('modpack-card.installsServerReadyMrpack', { software: server.software.toLowerCase(), mcVersion: server.mcVersion })}</p>
      {cur?.modpack && <p className="text-sm">{rich(tx('modpack-card.installedStrongStrongSpan'), { strong: (c) => <strong>{c}</strong>, span: (c) => <span className="text-xs text-muted">{c}</span> }, { name: cur.modpack.name, versionName: cur.modpack.versionName, files: cur.modpack.files.length, timeAgo: timeAgo(cur.modpack.installedAt) })}</p>}
      {cur?.install && (
        <div role="status" className="space-y-1 text-sm">
          {running && <><p>{tx('modpack-card.installing', { name: cur.install.name })}</p><div className="h-2 overflow-hidden rounded bg-border" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={cur.install.progress}><div className="h-full bg-accent" style={{ width: `${cur.install.progress}%` }} /></div></>}
          {cur.install.state === 'succeeded' && <p className="text-ok">{tx('modpack-card.installedStartServerLoad', { name: cur.install.name })}</p>}
          {cur.install.state === 'failed' && <p className="text-danger">{tx('modpack-card.installFailedNothingServer', { error: cur.install.error })}</p>}
        </div>
      )}
      <ErrorText>{error}</ErrorText>
      <form onSubmit={(e) => void search(e)} className="flex flex-wrap items-center gap-3" role="search">
        <div className="relative min-w-60 flex-1"><Search size={14} aria-hidden className="pointer-events-none absolute left-3 top-2.5 text-muted" /><Input aria-label={tx('modpack-card.searchModpacks')} className="pl-9" placeholder={tx('modpack-card.searchModpacksEmptyShows')} value={q} onChange={(e) => setQ(e.target.value)} maxLength={80} /></div>
        <Button type="submit">{tx('modpack-card.search')}</Button>
      </form>
      {!hits ? <p className="text-sm text-muted">{tx('modpack-card.searching')}</p> : hits.length === 0 ? <p className="text-sm text-muted">{tx('modpack-card.noModpacksFound', { software: server.software.toLowerCase(), mcVersion: server.mcVersion })}</p> : (
        <ul className="divide-y divide-border">
          {hits.map((h) => (
            <li key={h.projectId} className="py-3">
              <div className="flex flex-wrap items-start gap-3">
                <div className="min-w-0 flex-1">
                  <p className="flex items-center gap-2 text-sm font-medium">{h.name}<a href={h.pageUrl} target="_blank" rel="noreferrer noopener" className="text-muted hover:text-fg" aria-label={tx('modpack-card.openModrinth', { name: h.name })}><ExternalLink size={12} aria-hidden /></a></p>
                  <p className="mt-0.5 line-clamp-2 text-xs text-muted">{h.description}</p>
                  <p className="mt-0.5 text-[11px] text-muted">{h.author ? `${h.author} · ` : ''}{tx('modpack-card.downloads', { count: compactCount(h.downloads) })}</p>
                </div>
                <Button size="sm" variant="secondary" aria-expanded={open === h.projectId} onClick={() => void pick(h)}>{open === h.projectId ? tx('modpack-card.hideVersions') : tx('modpack-card.versions')}</Button>
              </div>
              {open === h.projectId && (
                <div className="mt-2 rounded-md border border-border bg-bg p-3">
                  {!versions ? <p className="text-xs text-muted">{tx('modpack-card.loadingVersions')}</p> : versions.length === 0 ? <p className="text-xs text-muted">{tx('modpack-card.noVersions')}</p> : (
                    <ul className="divide-y divide-border">
                      {versions.map((v) => { const d = packDecision(v, stopped); return (
                        <li key={v.versionId} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-1.5 text-sm">
                          <span className="min-w-24 font-medium">{v.versionName}</span>
                          <span className="text-xs text-muted">{v.channel} · {v.loaders.join('/')} · {v.mcVersions.slice(0, 3).join(', ')}{v.mcVersions.length > 3 ? '…' : ''}</span>
                          <span className="ml-auto flex items-center gap-2">
                            {!d.ok ? <span className="max-w-72 text-right text-xs text-muted">{d.reason}</span> : <Button size="sm" disabled={busy || running} onClick={() => void install(h, v)} aria-label={tx('modpack-card.install2', { name: h.name, versionName: v.versionName })}>{tx('modpack-card.install')}</Button>}
                          </span>
                        </li>
                      ); })}
                    </ul>
                  )}
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
