'use client';
import { FormEvent, useState } from 'react';
import { X } from 'lucide-react';
import type { ServerDto } from '@enderite/shared';
import { api } from '@/lib/api';
import { cleanTags, MAX_TAGS } from '@/lib/servers';
import { Button } from '@/components/ui/button';
import { Card, CardTitle } from '@/components/ui/card';
import { ErrorText, Input } from '@/components/ui/input';
import { useT } from '@/components/appearance-provider';

/** Free-form labels (for example "lobby" or "event") to find and filter servers. */
export function TagsCard({ s, reload }: { s: ServerDto; reload: () => void }) {
  const { t: tx } = useT();
  const [draft, setDraft] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  async function set(next: string[]) {
    const c = cleanTags(next);
    if ('error' in c) { setError(c.error); return; }
    setBusy(true); setError('');
    try { await api('PATCH', `/servers/${s.id}`, { tags: c.tags }); setDraft(''); reload(); } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }
  return (
    <Card className="space-y-3" data-testid="tags-card"><CardTitle>{tx('tags-card.tags')}</CardTitle>
      <p className="text-xs text-muted">{tx('tags-card.labelsShownServerList', { maxTags: MAX_TAGS })}</p>
      <ul className="flex flex-wrap gap-1.5" aria-label={tx('tags-card.tags')}>
        {s.tags.length === 0 && <li className="text-sm text-muted">{tx('tags-card.noTags')}</li>}
        {s.tags.map((t) => (
          <li key={t} className="inline-flex items-center gap-1 rounded-full bg-surface-2 py-0.5 pl-2.5 pr-1 text-xs">{t}
            <button type="button" aria-label={tx('tags-card.removeTag', { t })} disabled={busy} onClick={() => void set(s.tags.filter((x) => x !== t))} className="rounded-full p-0.5 text-muted hover:text-fg"><X size={11} aria-hidden /></button></li>
        ))}
      </ul>
      <form className="flex gap-2" onSubmit={(e: FormEvent) => { e.preventDefault(); if (draft.trim()) void set([...s.tags, draft]); }}>
        <Input aria-label={tx('tags-card.newTag')} maxLength={24} placeholder={tx('tags-card.addTag')} value={draft} disabled={s.tags.length >= MAX_TAGS} onChange={(e) => setDraft(e.target.value)} />
        <Button type="submit" variant="secondary" disabled={busy || !draft.trim() || s.tags.length >= MAX_TAGS}>{tx('tags-card.add')}</Button>
      </form>
      <ErrorText>{error}</ErrorText>
    </Card>
  );
}
