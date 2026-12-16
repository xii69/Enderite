'use client';
import { FormEvent, useCallback, useEffect, useState } from 'react';
import { Trash2 } from 'lucide-react';
import type { ServerDto } from '@enderite/shared';
import { api } from '@/lib/api';
import { Button } from '@/components/ui/button';
import { Card, CardTitle } from '@/components/ui/card';
import { ErrorText, Input } from '@/components/ui/input';
import { useT } from '@/components/appearance-provider';

interface Profile { id: string; name: string; software: string; items: Array<{ source: string; externalId: string; name: string }> }
interface Result { name: string; status: 'installed' | 'present' | 'skipped' | 'failed'; message: string | null }

/** Saved sets of plugins: what to install, not the jars. Applying one installs the newest compatible release of each. */
export function PluginProfiles({ server, hasManaged, onApplied }: { server: ServerDto; hasManaged: boolean; onApplied: () => void }) {
  const { t, tn } = useT();
  const [profiles, setProfiles] = useState<Profile[] | null>(null);
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const [results, setResults] = useState<Result[] | null>(null);
  const [busy, setBusy] = useState('');
  const load = useCallback(() => api<Profile[]>('GET', '/plugin-profiles').then(setProfiles, (e: Error) => setError(e.message)), []);
  useEffect(() => { void load(); }, [load]);

  async function save(e: FormEvent) {
    e.preventDefault(); setBusy('save'); setError(''); setNote('');
    try { await api('POST', `/servers/${server.id}/plugin-profiles`, { name: name.trim() }); setName(''); setNote(t('plugin-profiles.profileSaved')); await load(); } catch (err) { setError((err as Error).message); } finally { setBusy(''); }
  }
  async function apply(p: Profile, ack: boolean) {
    setBusy(p.id); setError(''); setNote(''); setResults(null);
    try { const r = await api<{ results: Result[] }>('POST', `/servers/${server.id}/plugin-profiles/${p.id}/apply`, { acknowledgeUnverified: ack }); setResults(r.results); onApplied(); } catch (err) { setError((err as Error).message); } finally { setBusy(''); }
  }
  async function remove(p: Profile) {
    setBusy(p.id); setError('');
    try { await api('DELETE', `/plugin-profiles/${p.id}`); await load(); } catch (err) { setError((err as Error).message); } finally { setBusy(''); }
  }

  return (
    <Card className="space-y-3" data-testid="plugin-profiles"><CardTitle>{t('plugin-profiles.profiles')}</CardTitle>
      <p className="text-xs text-muted">{t('plugin-profiles.profileRemembersWhichPlugins')}</p>
      <form onSubmit={save} className="flex gap-2">
        <Input aria-label={t('plugin-profiles.profileName')} placeholder={t('plugin-profiles.nameSet')} value={name} maxLength={60} onChange={(e) => setName(e.target.value)} />
        <Button type="submit" variant="secondary" disabled={!name.trim() || !hasManaged || busy !== ''}>{t('plugin-profiles.saveCurrentSet')}</Button>
      </form>
      {!hasManaged && <p className="text-xs text-muted">{t('plugin-profiles.installPluginFromRepository')}</p>}
      <ErrorText>{error}</ErrorText>
      {note && <p role="status" className="text-xs text-ok">{note}</p>}
      {profiles && profiles.length > 0 && (
        <ul className="divide-y divide-border">
          {profiles.map((p) => (
            <li key={p.id} className="flex flex-wrap items-center gap-2 py-2 text-sm">
              <span className="font-medium">{p.name}</span>
              <span className="text-xs text-muted">{tn('plugin-profiles.items', p.items.length)} · {p.software.toLowerCase()} · {p.items.map((i) => i.name).join(', ')}</span>
              <span className="ml-auto flex gap-1.5">
                <Button size="sm" variant="secondary" disabled={busy !== ''} onClick={() => void apply(p, false)} aria-label={t('plugin-profiles.apply', { name: p.name })}>{t('plugin-profiles.applyHere')}</Button>
                <Button size="sm" variant="ghost" disabled={busy !== ''} onClick={() => void remove(p)} aria-label={t('plugin-profiles.deleteProfile', { name: p.name })}><Trash2 size={13} aria-hidden /></Button>
              </span>
            </li>
          ))}
        </ul>
      )}
      {results && (
        <div role="status" className="space-y-1 rounded-md border border-border p-2 text-xs" data-testid="profile-results">
          {results.map((r) => <p key={r.name}><span className={r.status === 'failed' ? 'text-danger' : r.status === 'installed' ? 'text-ok' : 'text-muted'}>{r.status}</span> · {r.name}{r.message && <span className="text-muted"> — {r.message}</span>}</p>)}
          {results.some((r) => r.status === 'skipped') && <Button size="sm" variant="secondary" disabled={busy !== ''} onClick={() => { const p = profiles?.find((x) => x.items.some((i) => results.some((r) => r.status === 'skipped' && r.name === i.name))); if (p) void apply(p, true); }}>{t('plugin-profiles.includeUnverifiedOnes')}</Button>}
        </div>
      )}
    </Card>
  );
}
