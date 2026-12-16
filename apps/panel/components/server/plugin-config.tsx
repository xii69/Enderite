'use client';
import { useEffect, useMemo, useState } from 'react';
import { api } from '@/lib/api';
import { changedLines, lineDiff, withContext } from '@/lib/diff';
import { yamlProblems } from '@/lib/yaml-check';
import { Button } from '@/components/ui/button';
import { ErrorText } from '@/components/ui/input';
import { useT } from '@/components/appearance-provider';

interface FileEntry { name: string; type: string }

/** Edits a plugin's config.yml: syntax is checked as you type, and saving shows exactly what changes first. */
export function PluginConfig({ serverId, folder, running, onClose }: { serverId: string; folder: string; running: boolean; onClose: () => void }) {
  const { t } = useT();
  const base = `plugins/${folder}`;
  const [files, setFiles] = useState<string[] | null>(null);
  const [file, setFile] = useState('config.yml');
  const [orig, setOrig] = useState<string | null>(null);
  const [text, setText] = useState('');
  const [review, setReview] = useState(false);
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api<{ entries: FileEntry[] }>('GET', `/servers/${serverId}/files?path=${encodeURIComponent(base)}`).then((r) => setFiles(r.entries.filter((e) => e.type === 'file' && /\.(ya?ml)$/i.test(e.name)).map((e) => e.name).sort()), (e: Error) => setError(e.message));
  }, [serverId, base]);
  useEffect(() => {
    if (!files) return;
    if (!files.includes(file)) { setOrig(null); return; }
    setOrig(null); setReview(false); setNote('');
    api<{ binary: boolean; content: string }>('GET', `/servers/${serverId}/files/content?path=${encodeURIComponent(`${base}/${file}`)}`).then((f) => { if (f.binary) setError(t('plugin-config.textFile', { file })); else { setOrig(f.content); setText(f.content); setError(''); } }, (e: Error) => setError(e.message));
  }, [serverId, base, file, files]);

  const problems = useMemo(() => (orig === null ? [] : yamlProblems(text)), [orig, text]);
  const diff = useMemo(() => (orig === null ? null : lineDiff(orig, text)), [orig, text]);
  const counts = diff ? changedLines(diff) : null;
  const dirty = orig !== null && text !== orig;

  async function save() {
    setBusy(true); setError('');
    try {
      // the file may have changed since it was opened (the plugin writes it too): refuse rather than overwrite
      const now = await api<{ content: string }>('GET', `/servers/${serverId}/files/content?path=${encodeURIComponent(`${base}/${file}`)}`);
      if (now.content !== orig) throw new Error(t('plugin-config.fileChangedServerAfter'));
      await api('PUT', `/servers/${serverId}/files/content?path=${encodeURIComponent(`${base}/${file}`)}`, { content: text });
      setOrig(text); setReview(false);
      setNote(running ? t('plugin-config.savedMostPluginsRead') : t('plugin-config.savedUsedNextTime'));
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }

  return (
    <div className="mt-2 space-y-2 rounded-md border border-border p-3" data-testid="plugin-config">
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm font-medium">{folder}</span>
        {files && files.length > 1 && <select aria-label={t('plugin-config.configFile')} value={file} onChange={(e) => setFile(e.target.value)} className="h-8 rounded-md border border-border bg-bg px-2 text-sm">{files.map((f) => <option key={f}>{f}</option>)}</select>}
        <Button size="sm" variant="ghost" className="ml-auto" onClick={onClose}>{t('plugin-config.close')}</Button>
      </div>
      {files && files.length === 0 && <p className="text-sm text-muted">{t('plugin-config.pluginHasNoYaml')}</p>}
      {files && files.length > 0 && !files.includes(file) && <p className="text-sm text-muted">{t('plugin-config.thereNoPickAnother', { file })}</p>}
      {orig !== null && (
        <>
          <textarea aria-label={`${file} content`} spellCheck={false} value={text} onChange={(e) => { setText(e.target.value); setReview(false); setNote(''); }} className="h-72 w-full resize-y rounded-md border border-border bg-bg p-2 font-mono text-[12px] leading-5" />
          {problems.length > 0 ? (
            <ul role="alert" className="space-y-0.5 text-xs text-danger" data-testid="yaml-problems">{problems.slice(0, 5).map((p, i) => <li key={i}>{t('plugin-config.lineColumn', { line: p.line, column: p.column, message: p.message })}</li>)}</ul>
          ) : <p className="text-xs text-ok" data-testid="yaml-ok">{t('plugin-config.validYamlSyntaxPlugin')}</p>}
          {review && diff && (
            <div className="max-h-64 overflow-auto rounded-md border border-border bg-bg p-2 font-mono text-[12px] leading-5" data-testid="plugin-diff">
              {withContext(diff, 2).map((l, i) => l.t === '…' ? <div key={i} className="text-muted">…</div> : <div key={i} className={l.t === '+' ? 'bg-ok/10 text-ok' : l.t === '-' ? 'bg-danger/10 text-danger' : 'text-muted'}>{l.t === ' ' ? '  ' : `${l.t} `}{l.s}</div>)}
            </div>
          )}
          {review && !diff && <p className="text-xs text-muted">{t('plugin-config.fileTooLongShow')}</p>}
          <div className="flex flex-wrap items-center gap-2">
            {!review ? <Button size="sm" disabled={!dirty || busy} onClick={() => setReview(true)}>{t('plugin-config.reviewChanges', { value: counts ? ` (+${counts.added} −${counts.removed})` : '' })}</Button>
              : <Button size="sm" disabled={busy} onClick={() => void save()}>{busy ? t('plugin-config.saving') : problems.length > 0 ? t('plugin-config.saveAnywayInvalidYaml') : t('common.save')}</Button>}
            <Button size="sm" variant="ghost" disabled={!dirty || busy} onClick={() => { setText(orig); setReview(false); }}>{t('plugin-config.discard')}</Button>
          </div>
        </>
      )}
      <ErrorText>{error}</ErrorText>
      {note && <p role="status" className="text-xs text-ok">{note}</p>}
    </div>
  );
}
