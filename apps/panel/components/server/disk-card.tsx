'use client';
import { useCallback, useEffect, useState } from 'react';
import { Folder, File } from 'lucide-react';
import type { ServerDto } from '@enderite/shared';
import { api } from '@/lib/api';
import { crumbs, DiskEntry, joinPath, shares } from '@/lib/disk';
import { Card, CardTitle } from '@/components/ui/card';
import { ErrorText } from '@/components/ui/input';
import { formatBytes } from '@/lib/utils';
import { useT } from '@/components/appearance-provider';

interface Usage { path: string; bytes: number; files: number; truncated: boolean; entries: DiskEntry[] }

/** Where the server's disk space goes, folder by folder. Measured by the daemon when you open it, not stored. */
export function DiskCard({ server }: { server: ServerDto }) {
  const { t, tn } = useT();
  const [path, setPath] = useState('');
  const [u, setU] = useState<Usage | null>(null);
  const [error, setError] = useState('');
  const load = useCallback((p: string) => { setU(null); setError(''); api<Usage>('GET', `/servers/${server.id}/disk?path=${encodeURIComponent(p)}`).then(setU, (e: Error) => setError(e.message)); }, [server.id]);
  useEffect(() => { load(path); }, [load, path]);
  const rows = u ? shares(u.entries, u.bytes) : [];
  return (
    <Card className="space-y-3" data-testid="disk-card"><CardTitle>{t('disk-card.diskUse')}</CardTitle>
      <nav aria-label={t('disk-card.folder')} className="flex flex-wrap items-center gap-1 text-xs">
        <button className="text-accent hover:underline" onClick={() => setPath('')}>{t('disk-card.server')}</button>
        {crumbs(path).map((c) => <span key={c.path} className="flex items-center gap-1"><span className="text-muted">/</span><button className="text-accent hover:underline" onClick={() => setPath(c.path)}>{c.name}</button></span>)}
      </nav>
      <ErrorText>{error}</ErrorText>
      {!u && !error && <p className="text-sm text-muted">{t('disk-card.measuring')}</p>}
      {u && (
        <>
          <p className="text-sm tabular-nums" data-testid="disk-total">{tn('disk-card.total', u.files, { size: formatBytes(u.bytes) })}{path === '' && <> {t('disk-card.limitMib', { diskMb: server.diskMb })}</>}{u.truncated && <span className="ml-2 text-warn">{t('disk-card.folderVeryLargeThese')}</span>}</p>
          {rows.length === 0 ? <p className="text-sm text-muted">{t('disk-card.empty')}</p> : (
            <ul className="space-y-1.5">
              {rows.map((r) => (
                <li key={r.name} className="text-sm">
                  <div className="flex items-center justify-between gap-2">
                    {r.type === 'dir'
                      ? <button className="flex min-w-0 items-center gap-1.5 text-left hover:underline" onClick={() => setPath(joinPath(path, r.name))}><Folder size={13} aria-hidden className="shrink-0 text-accent" /><span className="truncate font-mono text-[13px]">{r.name}</span></button>
                      : <span className="flex min-w-0 items-center gap-1.5"><File size={13} aria-hidden className="shrink-0 text-muted" /><span className="truncate font-mono text-[13px]">{r.name}</span></span>}
                    <span className="shrink-0 text-xs text-muted tabular-nums">{formatBytes(r.bytes)} · {r.pct}%</span>
                  </div>
                  <div className="mt-0.5 h-1 overflow-hidden rounded-full bg-surface-2" aria-hidden><div className="h-full bg-accent" style={{ width: `${Math.max(r.pct > 0 ? 1 : 0, r.pct)}%` }} /></div>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </Card>
  );
}
