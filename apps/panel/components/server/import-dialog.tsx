'use client';
import { useCallback, useEffect, useState } from 'react';
import type { ServerDto } from '@enderite/shared';
import { api, uploadWithProgress } from '@/lib/api';
import { formatBytes } from '@/lib/utils';
import { useAuth } from '@/components/auth-provider';
import { Button } from '@/components/ui/button';
import { Input, Label } from '@/components/ui/input';
import { CancelButton, Modal } from '@/components/ui/modal';
import { type ImportResult, type InboxInfo, importNotes, inboxCommand, isImportArchive, tempArchiveName } from '@/lib/import';
import { useT } from '@/components/appearance-provider';
import { trn } from '@/lib/i18n';
import { rich } from '@/lib/i18n/rich';

interface Job { status: 'running' | 'succeeded' | 'failed'; progress: number; error: string | null; result: unknown }
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** "3 files" in the page's language. */
const plural = (n: number, w: 'file' | 'folder' | 'link') => trn(`import-dialog.count.${w}`, n);

/**
 * Brings existing server files into a server: from a folder the administrator put in the node's import inbox, or from
 * an archive uploaded here. Both only add files; they never change the server's settings.
 */
export function ImportDialog({ server, onClose, onDone }: { server: ServerDto; onClose: () => void; onDone: () => void }) {
  const { t: tx } = useT();
  const { canOn } = useAuth();
  const canArchive = canOn(server.id, 'servers.files.edit');
  const stopped = ['OFFLINE', 'CRASHED', 'ERROR'].includes(server.state);
  const [source, setSource] = useState<'folder' | 'archive'>('folder');
  const [inbox, setInbox] = useState<{ dir: string; folders: Array<{ name: string }> } | null>(null);
  const [name, setName] = useState('');
  const [info, setInfo] = useState<InboxInfo | null>(null);
  const [inspecting, setInspecting] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const [from, setFrom] = useState('/home/you/my-server');
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<{ label: string; pct: number } | null>(null);
  const [error, setError] = useState('');
  const [result, setResult] = useState<{ r: ImportResult; notes: string[]; from: 'folder' | 'archive'; folder?: string } | null>(null);
  const [deleted, setDeleted] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);

  const loadInbox = useCallback(async () => {
    setError('');
    try {
      const r = await api<{ dir: string; folders: Array<{ name: string }> }>('GET', `/servers/${server.id}/import`);
      setInbox(r);
      setName((cur) => (r.folders.some((f) => f.name === cur) ? cur : r.folders[0]?.name ?? ''));
    } catch (e) { setError((e as Error).message); setInbox({ dir: '/var/lib/enderite/import', folders: [] }); }
  }, [server.id]);
  useEffect(() => { void loadInbox(); }, [loadInbox]);

  useEffect(() => {
    setInfo(null);
    if (!name || source !== 'folder') return;
    let live = true;
    setInspecting(true);
    api<InboxInfo>('POST', `/servers/${server.id}/import/inspect`, { name })
      .then((i) => { if (live) setInfo(i); })
      .catch((e) => { if (live) setError((e as Error).message); })
      .finally(() => { if (live) setInspecting(false); });
    return () => { live = false; };
  }, [name, source, server.id]);

  async function waitJob(label: string, jobId: string, jobsPath: string): Promise<unknown> {
    for (;;) {
      await sleep(400);
      const j = await api<Job>('GET', `${jobsPath}/${jobId}`);
      setProgress({ label, pct: j.progress });
      if (j.status === 'running') continue;
      if (j.status === 'failed') throw new Error(j.error || `${label} failed`);
      return j.result;
    }
  }

  async function importFolder() {
    setBusy(true); setError(''); setProgress({ label: tx('import-dialog.copyingFiles'), pct: 0 });
    try {
      const { jobId } = await api<{ jobId: string }>('POST', `/servers/${server.id}/import`, { name });
      const r = (await waitJob(tx('import-dialog.copyingFiles'), jobId, `/servers/${server.id}/import/jobs`)) as ImportResult;
      setResult({ r, from: 'folder', folder: name, notes: importNotes(info, r, { software: server.software, hasJar: server.hasJar }) });
      onDone();
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); setProgress(null); }
  }

  async function importArchive() {
    if (!file) return;
    const tmp = tempArchiveName(file.name);
    setBusy(true); setError(''); setProgress({ label: tx('import-dialog.uploading'), pct: 0 });
    try {
      await uploadWithProgress(`/servers/${server.id}/files/upload?path=${encodeURIComponent(tmp)}`, file, (l, t) => setProgress({ label: tx('import-dialog.uploading'), pct: t ? Math.round((l / t) * 100) : 0 }));
      try {
        setProgress({ label: tx('import-dialog.unpacking'), pct: 0 });
        const { jobId } = await api<{ jobId: string }>('POST', `/servers/${server.id}/files/extract`, { path: tmp, dest: '', overwrite: true, strip: true });
        const x = (await waitJob(tx('import-dialog.unpacking'), jobId, `/servers/${server.id}/files/jobs`)) as { files: number; dirs: number; bytes: number; skipped: number };
        const r: ImportResult = { files: x.files, dirs: x.dirs, bytes: x.bytes, skipped: x.skipped, unreadable: [], unreadableCount: 0 };
        setResult({ r, from: 'archive', notes: importNotes(null, r, { software: server.software, hasJar: server.hasJar }) });
        onDone();
      } finally {
        await api('DELETE', `/servers/${server.id}/files?path=${encodeURIComponent(tmp)}`).catch(() => undefined); // never leave the upload behind
      }
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); setProgress(null); }
  }

  async function deleteInboxCopy() {
    if (!result?.folder) return;
    setBusy(true); setError('');
    try { await api('DELETE', `/servers/${server.id}/import/${encodeURIComponent(result.folder)}`); setDeleted(true); setConfirmDelete(false); void loadInbox(); }
    catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }

  if (result) {
    return (
      <Modal title={tx('import-dialog.importFinished')} onClose={onClose} wide footer={<Button onClick={onClose}>{tx('common.done')}</Button>}>
        <p role="status" data-testid="import-result">{tx('import-dialog.copiedInto', { plural: plural(result.r.files, 'file'), formatBytes: formatBytes(result.r.bytes), name: server.name })}</p>
        {result.notes.length > 0 && <ul className="list-disc space-y-1.5 pl-5 text-xs text-muted" data-testid="import-notes">{result.notes.map((n) => <li key={n}>{n}</li>)}</ul>}
        {result.from === 'folder' && !deleted && !confirmDelete && (
          <div className="rounded-md border border-border p-3 text-xs">
            <p className="text-muted">{tx('import-dialog.originalStaysImportFolder')}</p>
            <Button size="sm" variant="secondary" className="mt-2" disabled={busy} onClick={() => setConfirmDelete(true)}>{tx('import-dialog.deleteCopyImportFolder')}</Button>
          </div>
        )}
        {confirmDelete && (
          <div role="alert" className="rounded-md border border-danger/40 bg-danger/10 p-3 text-xs">
            <p>{rich(tx('import-dialog.deleteSpanSpanCannot'), { span: (c) => <span className="font-mono">{c}</span> }, { dir: inbox?.dir, folder: result.folder })}</p>
            <div className="mt-2 flex gap-2"><Button size="sm" variant="danger" disabled={busy} onClick={() => void deleteInboxCopy()}>{tx('common.delete')}</Button><CancelButton onClick={() => setConfirmDelete(false)} /></div>
          </div>
        )}
        {deleted && <p role="status" className="text-xs text-ok">{tx('import-dialog.copyImportFolderWas')}</p>}
        {error && <p role="alert" className="text-xs text-danger">{error}</p>}
      </Modal>
    );
  }

  const ready = stopped && !busy && (source === 'folder' ? !!name : !!file);
  return (
    <Modal title={tx('import-dialog.importExistingFiles')} onClose={busy ? () => undefined : onClose} wide
      footer={<><CancelButton onClick={onClose} /><Button disabled={!ready} onClick={() => void (source === 'folder' ? importFolder() : importArchive())}>{busy ? tx('import-dialog.importing') : tx('import-dialog.import')}</Button></>}>
      <p className="text-xs text-muted">{tx('import-dialog.addsFilesServerYou')}</p>
      {!stopped && <p role="alert" className="text-xs text-warn">{server.state === 'INSTALLING' ? tx('import-dialog.waitInstallationFinishThen') : tx('import-dialog.stopServerBeforeImporting')}</p>}
      {canArchive && (
        <fieldset className="flex gap-4 text-sm" disabled={busy}>
          <legend className="sr-only">{tx('import-dialog.whereFiles')}</legend>
          <label className="flex items-center gap-2"><input type="radio" name="imp-src" checked={source === 'folder'} onChange={() => setSource('folder')} />{tx('import-dialog.folderNode')}</label>
          <label className="flex items-center gap-2"><input type="radio" name="imp-src" checked={source === 'archive'} onChange={() => setSource('archive')} />{tx('import-dialog.archiveFromComputer')}</label>
        </fieldset>
      )}
      {source === 'folder' ? (
        <div className="space-y-3">
          {inbox === null ? <p className="text-xs text-muted">{tx('common.loading')}</p> : inbox.folders.length === 0 ? (
            <div className="space-y-2 text-xs" data-testid="import-empty">
              <p>{tx('import-dialog.importFolderEmptyCopy', { name: server.node.name })}</p>
              <Label htmlFor="imp-from">{tx('import-dialog.folderExistingServer')}</Label>
              <Input id="imp-from" className="font-mono" value={from} onChange={(e) => setFrom(e.target.value)} />
              <pre className="overflow-x-auto whitespace-pre-wrap break-all rounded-md bg-surface-2 p-2 font-mono" data-testid="import-command">{inboxCommand(from || '/path/to/server', inbox.dir)}</pre>
              <p className="text-muted">{tx('import-dialog.commandCopiesFolderOriginal')}</p>
              <Button size="sm" variant="secondary" onClick={() => void loadInbox()}>{tx('import-dialog.refresh')}</Button>
            </div>
          ) : (
            <>
              <div><Label htmlFor="imp-folder">{tx('import-dialog.folderImportFolder')}</Label>
                <select id="imp-folder" className="h-9 w-full rounded-md border border-border bg-bg px-3 text-sm" value={name} disabled={busy} onChange={(e) => setName(e.target.value)}>
                  {inbox.folders.map((f) => <option key={f.name} value={f.name}>{f.name}</option>)}
                </select>
                <p className="mt-1 text-xs text-muted">{rich(tx('import-dialog.foundSpanSpanAdd'), { span: (c) => <span className="font-mono">{c}</span> }, { dir: inbox.dir, name: server.node.name })} <button type="button" className="text-accent underline" onClick={() => void loadInbox()}>{tx('import-dialog.refresh2')}</button>.</p></div>
              {inspecting && <p className="text-xs text-muted">{tx('import-dialog.lookingFolder')}</p>}
              {info && (
                <ul className="list-disc space-y-1 pl-5 text-xs" data-testid="import-summary">
                  <li>{plural(info.files, 'file')}, {plural(info.dirs, 'folder')}, {formatBytes(info.bytes)}{info.truncated ? ` ${tx('import-dialog.veryLargeCountedOnly')}` : ''}</li>
                  {info.worlds.length > 0 && <li>{tx('import-dialog.worlds', { worlds: info.worlds.join(', ') })}</li>}
                  {info.jars.length > 0 && <li>{tx('import-dialog.jar', { jars: info.jars.slice(0, 3).join(', ') })}</li>}
                  {info.skipped > 0 && <li className="text-muted">{tx('import-dialog.willLeftOutLinks', { plural: plural(info.skipped, 'link') })}</li>}
                  {info.unreadable > 0 && <li className="text-warn">{rich(tx('import-dialog.cannotReadEnderiteRun'), { span: (c) => <span className="font-mono">{c}</span> }, { plural: plural(info.unreadable, 'file'), inboxFolder: info.inboxFolder })}</li>}
                </ul>
              )}
            </>
          )}
        </div>
      ) : (
        <div className="space-y-2">
          <Label htmlFor="imp-file">{tx('import-dialog.archiveZipTarGz')}</Label>
          <input id="imp-file" type="file" accept=".zip,.tar,.tar.gz,.tgz" disabled={busy} className="block w-full text-sm" onChange={(e) => { const f = e.target.files?.[0] ?? null; setFile(f && isImportArchive(f.name) ? f : null); setError(f && !isImportArchive(f.name) ? tx('import-dialog.chooseZipTarGz') : ''); }} />
          <p className="text-xs text-muted">{tx('import-dialog.ifArchiveHoldsSingle')}</p>
        </div>
      )}
      {progress && (
        <div role="status" aria-label={tx('import-dialog.importProgress')} className="space-y-1">
          <p className="text-xs text-muted">{progress.label}… {progress.pct}%</p>
          <div className="h-1.5 overflow-hidden rounded-full bg-surface-2"><div className="h-full bg-accent transition-[width]" style={{ width: `${Math.max(4, progress.pct)}%` }} /></div>
        </div>
      )}
      {error && <p role="alert" className="text-xs text-danger">{error}</p>}
    </Modal>
  );
}
