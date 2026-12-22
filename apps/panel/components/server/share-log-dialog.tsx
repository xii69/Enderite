'use client';
import { useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { useT } from '@/components/appearance-provider';
import { Button } from '@/components/ui/button';
import { ErrorText, Input, Label } from '@/components/ui/input';
import { CancelButton, Modal } from '@/components/ui/modal';

export function ShareLogDialog({ serverId, onClose }: { serverId: string; onClose: () => void }) {
  const { t } = useT();
  const [files, setFiles] = useState<{ name: string }[]>([]);
  const [file, setFile] = useState('');
  const [busy, setBusy] = useState(false), [err, setErr] = useState(''), [copied, setCopied] = useState(false);
  const [done, setDone] = useState<{ url: string; leftOut: number } | null>(null);
  // a node that has not been updated yet cannot list log files; the console can still be shared
  useEffect(() => { api<{ files: { name: string }[] }>('GET', `/servers/${serverId}/logs/files`).then((r) => setFiles(r.files)).catch(() => setFiles([])); }, [serverId]);
  async function share() {
    setErr(''); setBusy(true);
    try { setDone(await api('POST', `/servers/${serverId}/logs/share`, file ? { file } : {})); } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  }
  const copy = () => navigator.clipboard?.writeText(done!.url).then(() => setCopied(true), () => undefined);
  return (
    <Modal title={t('share.title')} onClose={onClose} wide footer={done
      ? <><Button variant="secondary" onClick={onClose}>{t('share.close')}</Button><Button onClick={() => void copy()}>{copied ? t('share.copied') : t('share.copy')}</Button></>
      : <><CancelButton onClick={onClose} /><Button onClick={() => void share()} disabled={busy}>{busy ? t('share.uploading') : t('share.upload')}</Button></>}>
      {done ? (
        <div role="status" className="space-y-2">
          <p>{t('share.done')}</p>
          <Input autoFocus readOnly dir="ltr" aria-label={t('share.link')} value={done.url} onFocus={(e) => e.currentTarget.select()} className="font-mono" />
          <a href={done.url} target="_blank" rel="noreferrer" dir="ltr" className="inline-block text-accent hover:underline">{done.url}</a>
          {done.leftOut > 0 && <p className="text-xs text-muted">{t('share.leftOut')}</p>}
        </div>
      ) : (
        <>
          <p>{t('share.body')}</p>
          <p className="text-muted">{t('share.redact')}</p>
          <div><Label htmlFor="share-what">{t('share.what')}</Label><select id="share-what" className="h-9 w-full rounded-md border border-border bg-bg px-3 text-sm" value={file} onChange={(e) => setFile(e.target.value)}><option value="">{t('share.console')}</option>{files.map((f) => <option key={f.name} value={f.name}>{f.name}</option>)}</select></div>
        </>
      )}
      <ErrorText>{err}</ErrorText>
    </Modal>
  );
}
