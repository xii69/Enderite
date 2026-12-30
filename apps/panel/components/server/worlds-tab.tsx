'use client';
import { useAuth } from '@/components/auth-provider';
import { useCallback, useEffect, useState } from 'react';
import { Download, Trash2 } from 'lucide-react';
import type { ServerDto } from '@enderite/shared';
import { api } from '@/lib/api';
import { FileEntry } from '@/lib/files';
import { levelNameOf, safeLevelName, worldFolders, worldKindLabel, WorldFolder } from '@/lib/worlds';
import { Button } from '@/components/ui/button';
import { Card, CardTitle } from '@/components/ui/card';
import { ErrorText, Input } from '@/components/ui/input';
import { timeAgo } from '@/lib/utils';
import { useT } from '@/components/appearance-provider';
import { rich } from '@/lib/i18n/rich';

/** The world folders of this server: download them, or delete them so Minecraft generates a new world on the next start. */
export function WorldsTab({ server }: { server: ServerDto }) {
  const { canOn } = useAuth();
  const { t, locale } = useT();
  const [level, setLevel] = useState<string | null>(null);
  const [worlds, setWorlds] = useState<Array<WorldFolder & { modified?: string; hasLevelDat?: boolean }> | null>(null);
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const [confirm, setConfirm] = useState('');
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const stopped = ['OFFLINE', 'CRASHED', 'ERROR'].includes(server.state);

  const load = useCallback(async () => {
    try {
      const props = await api<{ binary: boolean; content: string }>('GET', `/servers/${server.id}/files/content?path=server.properties`).then((f) => f.content, (e: { status?: number }) => { if (e.status === 404) return null; throw e; });
      const name = levelNameOf(props);
      const root = await api<{ entries: FileEntry[] }>('GET', `/servers/${server.id}/files?path=`);
      const dirs = root.entries.filter((e) => e.type === 'dir');
      const base = worldFolders(name, dirs.map((d) => d.name));
      const out = await Promise.all(base.map(async (w) => {
        if (!w.exists) return w;
        const mod = dirs.find((d) => d.name === w.folder)?.modified;
        // the Nether and End keep their level data inside DIM-1 / DIM1 of the overworld on Spigot-style servers, so only the overworld is checked
        const inner = w.kind === 'Overworld' ? await api<{ entries: FileEntry[] }>('GET', `/servers/${server.id}/files?path=${encodeURIComponent(w.folder)}`).catch(() => null) : null;
        return { ...w, modified: mod, hasLevelDat: inner ? inner.entries.some((e) => e.name === 'level.dat') : undefined };
      }));
      setLevel(name); setWorlds(out); setError('');
    } catch (e) { setError((e as Error).message); }
  }, [server.id]);
  useEffect(() => { void load(); }, [load, server.state]);

  async function remove(w: WorldFolder) {
    setBusy(true); setError(''); setNote('');
    try {
      const r = await api<{ failed?: Array<{ path: string; error: string }> }>('POST', `/servers/${server.id}/files/delete`, { paths: [w.folder] });
      if (r.failed?.length) throw new Error(r.failed.map((f) => `${f.path}: ${f.error}`).join('; '));
      setNote(t('worlds-tab.deletedMinecraftGeneratesNew', { folder: w.folder, kind: worldKindLabel(w.kind).toLocaleLowerCase(locale) })); setConfirm(''); setTyped('');
      await load();
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }

  if (!worlds || level === null) return <p className="text-sm text-muted">{error || t('common.loading')}</p>;
  const unsafe = !safeLevelName(level);
  return (
    <div className="space-y-4">
      <p className="text-xs text-muted">{rich(t('worlds-tab.serverSCodeLevel'), { code: (c) => <code className="font-mono">{c}</code>, code2: (c) => <code className="font-mono text-fg">{c}</code> }, { level })}</p>
      <ErrorText>{error}</ErrorText>
      {note && <p role="status" className="text-sm text-ok">{note}</p>}
      {unsafe && <ErrorText>{t('worlds-tab.levelNameServerProperties')}</ErrorText>}
      <div className="grid gap-4 lg:grid-cols-3">
        {worlds.map((w) => (
          <Card key={w.folder} className="space-y-2" data-testid={`world-${w.kind.replace(/\s/g, '').toLowerCase()}`}>
            <CardTitle>{worldKindLabel(w.kind)}</CardTitle>
            <p className="font-mono text-xs text-muted">{w.folder}</p>
            {!w.exists ? <p className="text-sm text-muted">{t('worlds-tab.doesExistYet')}{w.kind === 'Overworld' ? t('worlds-tab.createdWhenServerStarts') : ` ${t('worlds-tab.createdWhenPlayerFirst')}`}</p> : (
              <>
                <p className="text-xs text-muted">{w.modified ? t('worlds-tab.lastChanged', { timeAgo: timeAgo(w.modified) }) : ''}{w.hasLevelDat === false && ` ${t('worlds-tab.noLevelDatFound')}`}</p>
                <div className="flex flex-wrap gap-2">
                  <a className="inline-flex h-8 items-center gap-2 rounded-md border border-border bg-surface-2 px-3 text-sm hover:bg-border" href={`/api/v1/servers/${server.id}/files/download-zip?path=${encodeURIComponent(w.folder)}&name=${encodeURIComponent(w.folder)}`}><Download size={14} aria-hidden />{t('worlds-tab.download')}</a>
                  {canOn(server.id, 'servers.files.delete') && <Button size="sm" variant="danger" disabled={!stopped || unsafe || busy} onClick={() => { setConfirm(w.folder); setTyped(''); }}><Trash2 size={14} aria-hidden />{t('worlds-tab.delete')}</Button>}
                </div>
                {!stopped && <p className="text-xs text-muted">{t('worlds-tab.stopServerDeleteWorld')}</p>}
                {confirm === w.folder && (
                  <form className="space-y-2 rounded-md border border-danger/40 p-2" onSubmit={(e) => { e.preventDefault(); if (typed === w.folder) void remove(w); }}>
                    <p className="text-xs text-danger">{t('worlds-tab.permanentlyDeletesFolderEverything')}</p>
                    <Input aria-label={t('worlds-tab.typeConfirm', { folder: w.folder })} autoFocus value={typed} onChange={(e) => setTyped(e.target.value)} />
                    <div className="flex gap-2"><Button type="submit" size="sm" variant="danger" disabled={typed !== w.folder || busy}>{t('worlds-tab.delete2', { folder: w.folder })}</Button><Button type="button" size="sm" variant="ghost" onClick={() => { setConfirm(''); setTyped(''); }}>{t('common.cancel')}</Button></div>
                  </form>
                )}
              </>
            )}
          </Card>
        ))}
      </div>
    </div>
  );
}
