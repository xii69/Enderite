'use client';
import { FormEvent, useState } from 'react';
import type { ServerDto } from '@enderite/shared';
import { api, uploadWithProgress } from '@/lib/api';
import { cleanFolder, commandPlan, uploadPath, uploadPlan } from '@/lib/bulk';
import { Modal } from '@/components/ui/modal';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { useT } from '@/components/appearance-provider';
import { rich } from '@/lib/i18n/rich';

type Mode = 'command' | 'upload';
interface Result { name: string; ok: boolean; note: string }

/** Sends one console command, or one file, to every selected server, one after another, and says what happened on each. */
export function BulkSendDialog({ mode, servers, onClose, onDone }: { mode: Mode; servers: ServerDto[]; onClose: () => void; onDone: () => void }) {
  const { t, tn } = useT();
  const plan = mode === 'command' ? commandPlan(servers) : uploadPlan(servers);
  const [command, setCommand] = useState('');
  const [folder, setFolder] = useState('plugins');
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState('');
  const [results, setResults] = useState<Result[] | null>(null);
  const targets = servers.filter((s) => plan.run.includes(s.id));
  const path = file ? uploadPath(folder, file.name) : null;
  const valid = mode === 'command' ? command.trim().length > 0 : !!file && path !== null;

  async function run(e: FormEvent) {
    e.preventDefault();
    if (!valid || busy) return;
    const out: Result[] = plan.skipped.map((x) => ({ name: x.name, ok: false, note: t('bulk.leftAloneNote', { reason: x.reason }) }));
    for (const s of targets) {
      setBusy(s.name);
      try {
        if (mode === 'command') await api('POST', `/servers/${s.id}/command`, { command: command.trim() });
        else {
          // a server that has not started yet has no plugins/ folder: make each level, ignoring "already there"
          const parts = (cleanFolder(folder) ?? '').split('/').filter(Boolean);
          for (let i = 1; i <= parts.length; i++) await api('POST', `/servers/${s.id}/files/mkdir`, { path: parts.slice(0, i).join('/') }).catch(() => undefined);
          await uploadWithProgress(`/servers/${s.id}/files/upload?path=${encodeURIComponent(uploadPath(folder, file!.name)!)}`, file!, () => undefined);
        }
        out.push({ name: s.name, ok: true, note: mode === 'command' ? 'sent' : `uploaded to ${uploadPath(folder, file!.name)}` });
      } catch (err) { out.push({ name: s.name, ok: false, note: (err as Error).message }); }
    }
    setBusy(''); setResults(out); onDone();
  }

  const title = mode === 'command' ? tn('bulk-send-dialog.commandTitle', targets.length) : tn('bulk-send-dialog.uploadTitle', targets.length);
  return (
    <Modal title={title} onClose={busy ? () => undefined : onClose} wide footer={results ? <Button onClick={onClose}>{t('bulk-send-dialog.close')}</Button> : <><Button variant="ghost" onClick={onClose} disabled={!!busy}>{t('common.cancel')}</Button><Button type="submit" form="bulk-send" disabled={!valid || !!busy || targets.length === 0}>{busy ? t('bulk-send-dialog.working', { busy }) : mode === 'command' ? t('bulk-send-dialog.send') : t('bulk-send-dialog.upload')}</Button></>}>
      {results ? (
        <div data-testid="bulk-send-results" role="status">
          <p className="mb-2 text-sm">{results.filter((r) => r.ok).length} {t('bulk-send-dialog.done', { results: results.length })}</p>
          <ul className="max-h-60 divide-y divide-border overflow-auto text-sm">
            {results.map((r, i) => <li key={i} className="flex justify-between gap-3 py-1.5"><span className="truncate">{r.name}</span><span className={r.ok ? 'text-ok' : 'text-danger'}>{r.note}</span></li>)}
          </ul>
        </div>
      ) : (
        <form id="bulk-send" onSubmit={(e) => void run(e)} className="space-y-3">
          <p className="text-sm text-muted">{t('bulk-send-dialog.goes')} {targets.length ? targets.map((s) => s.name).join(', ') : t('bulk-send-dialog.noSelectedServerTake')}.{plan.skipped.length > 0 && ` ${t('bulk-send-dialog.leftAlone', { skipped: plan.skipped.map((x) => `${x.name} (${x.reason})`).join(', ') })}`}</p>
          {mode === 'command' ? (
            <div><label htmlFor="bulk-command" className="mb-1 block text-xs text-muted">{t('bulk-send-dialog.commandWithoutLeading')}</label>
              <Input id="bulk-command" value={command} onChange={(e) => setCommand(e.target.value)} maxLength={1000} autoComplete="off" autoCapitalize="off" spellCheck={false} className="font-mono" placeholder={t('bulk-send-dialog.sayRestarting5Minutes')} /></div>
          ) : (
            <>
              <div><label htmlFor="bulk-file" className="mb-1 block text-xs text-muted">{t('bulk-send-dialog.file')}</label><input id="bulk-file" type="file" onChange={(e) => setFile(e.target.files?.[0] ?? null)} className="block w-full text-sm" /></div>
              <div><label htmlFor="bulk-folder" className="mb-1 block text-xs text-muted">{t('bulk-send-dialog.folderInsideEachServer')}</label>
                <Input id="bulk-folder" value={folder} onChange={(e) => setFolder(e.target.value)} autoComplete="off" className="font-mono" />
                {file && path === null && <p role="alert" className="mt-1 text-xs text-danger">{t('bulk-send-dialog.folderFileNameCannot')}</p>}
                {path && <p className="mt-1 text-xs text-muted">{rich(t('bulk-send-dialog.savedCodeCodeFile'), { code: (c) => <code>{c}</code> }, { path })}</p>}</div>
            </>
          )}
        </form>
      )}
    </Modal>
  );
}
