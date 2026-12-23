'use client';
import { FormEvent, useCallback, useEffect, useState } from 'react';
import { CheckCircle2, Cloud, Trash2 } from 'lucide-react';
import { api } from '@/lib/api';
import type { DestinationDto } from '@/lib/backups';
import { Button } from '@/components/ui/button';
import { Card, CardTitle } from '@/components/ui/card';
import { ErrorText, Input, Label } from '@/components/ui/input';
import { useDialogs } from '@/components/ui/dialogs';
import { useUrlOpen } from '@/lib/url-state';
import { useT } from '@/components/appearance-provider';

/** Global S3-compatible backup destinations. Secrets are write-only: the API never returns them. */
export function Destinations() {
  const { t } = useT();
  const { confirm: ask } = useDialogs();
  const [items, setItems] = useState<DestinationDto[] | null>(null);
  const [adding, setAdding] = useUrlOpen('destination');
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [f, setF] = useState({ name: '', endpoint: '', region: 'us-east-1', bucket: '', prefix: 'enderite/', accessKey: '', secretKey: '' });
  const load = useCallback(() => api<DestinationDto[]>('GET', '/backup-destinations').then(setItems).catch((e) => setError((e as Error).message)), []);
  useEffect(() => { void load(); }, [load]);

  async function add(e: FormEvent) {
    e.preventDefault(); setError(''); setNote(''); setBusy(true);
    try {
      await api('POST', '/backup-destinations', { name: f.name.trim(), ...(f.endpoint.trim() ? { endpoint: f.endpoint.trim() } : {}), region: f.region.trim(), bucket: f.bucket.trim(), prefix: f.prefix.trim(), accessKey: f.accessKey, secretKey: f.secretKey });
      setAdding(false); setF({ ...f, name: '', bucket: '', accessKey: '', secretKey: '' }); await load();
    } catch (err) { setError((err as Error).message); } finally { setBusy(false); }
  }
  async function test(d: DestinationDto) {
    setError(''); setNote('');
    try { const r = await api<{ ok: boolean; error?: string }>('POST', `/backup-destinations/${d.id}/test`, {}); if (r.ok) setNote(t('destinations.credentialsBucketAccessWork', { name: d.name })); else setError(`"${d.name}": ${r.error}`); }
    catch (err) { setError((err as Error).message); }
  }
  async function remove(d: DestinationDto) {
    if (!(await ask({ title: t('destinations.removeDestination'), body: t('destinations.backupsAlreadyStoredMust', { name: d.name }), confirm: t('destinations.remove'), danger: true }))) return;
    try { await api('DELETE', `/backup-destinations/${d.id}`); await load(); } catch (err) { setError((err as Error).message); }
  }
  return (
    <Card className="space-y-3">
      <div className="flex items-center justify-between"><CardTitle>{t('destinations.backupDestinationsS3')}</CardTitle><Button size="sm" variant="secondary" onClick={() => setAdding(!adding)}><Cloud size={14} aria-hidden /> {adding ? t('common.cancel') : t('destinations.addS3Bucket')}</Button></div>
      <p className="text-xs text-muted">{t('destinations.worksAwsS3Minio')}</p>
      <ErrorText>{error}</ErrorText>
      {note && <p role="status" className="flex items-center gap-2 text-sm text-ok"><CheckCircle2 size={14} aria-hidden /> {note}</p>}
      {adding && (
        <form onSubmit={add} className="grid gap-3 md:grid-cols-2" aria-label={t('destinations.addS3Destination')}>
          <div><Label htmlFor="d-name">{t('destinations.name')}</Label><Input id="d-name" required maxLength={64} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></div>
          <div><Label htmlFor="d-bucket">{t('destinations.bucket')}</Label><Input id="d-bucket" required value={f.bucket} onChange={(e) => setF({ ...f, bucket: e.target.value })} /></div>
          <div><Label htmlFor="d-ep">{t('destinations.endpointBlankAws')}</Label><Input id="d-ep" placeholder="https://minio.example.com:9000" value={f.endpoint} onChange={(e) => setF({ ...f, endpoint: e.target.value })} /></div>
          <div><Label htmlFor="d-region">{t('destinations.region')}</Label><Input id="d-region" required value={f.region} onChange={(e) => setF({ ...f, region: e.target.value })} /></div>
          <div><Label htmlFor="d-prefix">{t('destinations.keyPrefix')}</Label><Input id="d-prefix" value={f.prefix} onChange={(e) => setF({ ...f, prefix: e.target.value })} /></div>
          <div />
          <div><Label htmlFor="d-ak">{t('destinations.accessKey')}</Label><Input id="d-ak" required autoComplete="off" value={f.accessKey} onChange={(e) => setF({ ...f, accessKey: e.target.value })} /></div>
          <div><Label htmlFor="d-sk">{t('destinations.secretKey')}</Label><Input id="d-sk" type="password" required autoComplete="new-password" value={f.secretKey} onChange={(e) => setF({ ...f, secretKey: e.target.value })} /></div>
          <div className="md:col-span-2"><Button type="submit" disabled={busy}>{busy ? t('destinations.testingBucket') : t('destinations.testSave')}</Button> <span className="text-xs text-muted">{t('destinations.bucketCheckedThroughOnline')}</span></div>
        </form>
      )}
      {items === null ? <p className="text-sm text-muted">{t('common.loading')}</p> : items.length === 0 ? <p className="text-sm text-muted">{t('destinations.noS3DestinationsYet')}</p> : (
        <ul className="divide-y divide-border">{items.map((d) => (
          <li key={d.id} className="flex flex-wrap items-center gap-3 py-2 text-sm">
            <span className="font-medium">{d.name}</span><span className="text-xs text-muted">{d.bucket}/{d.prefix} · {d.endpoint || 'AWS'} · {d.region}</span>
            <span className="ml-auto flex gap-2"><Button size="sm" variant="secondary" onClick={() => void test(d)}>{t('destinations.test')}</Button><Button size="sm" variant="danger" onClick={() => void remove(d)} aria-label={t('destinations.remove2', { name: d.name })}><Trash2 size={13} aria-hidden /></Button></span>
          </li>))}</ul>
      )}
    </Card>
  );
}
