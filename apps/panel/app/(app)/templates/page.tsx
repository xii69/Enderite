'use client';
import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { Trash2 } from 'lucide-react';
import { api } from '@/lib/api';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { ErrorText } from '@/components/ui/input';
import type { TemplateDto } from '@/lib/templates';
import { useDialogs } from '@/components/ui/dialogs';
import { useT } from '@/components/appearance-provider';


export default function TemplatesPage() {
  const { t: tx, tn: tnx } = useT();
  const { confirm: ask } = useDialogs();
  const [items, setItems] = useState<TemplateDto[] | null>(null);
  const [error, setError] = useState('');
  const load = useCallback(() => api<TemplateDto[]>('GET', '/templates').then(setItems).catch((e) => setError((e as Error).message)), []);
  useEffect(() => { void load(); }, [load]);
  async function remove(t: TemplateDto) {
    if (!(await ask({ title: tx('templates-page.deleteTemplate'), body: tx('templates-page.serversCreatedFromAffected', { name: t.name }), confirm: tx('common.delete'), danger: true }))) return;
    try { await api('DELETE', `/templates/${t.id}`); await load(); } catch (e) { setError((e as Error).message); }
  }
  return (
    <div className="space-y-4">
      <header><h1 className="text-xl font-semibold">{tx('templates-page.templates')}</h1><p className="text-sm text-muted">{tx('templates-page.reusableServerSetupsSoftware')}</p></header>
      <ErrorText>{error}</ErrorText>
      {items === null ? <p className="text-sm text-muted">{tx('common.loading')}</p> : items.length === 0 ? <Card><p className="text-sm text-muted">{tx('templates-page.noTemplatesYetOpen')}</p></Card> : (
        <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">{items.map((t) => (
          <Card key={t.id} className="space-y-2">
            <div className="flex items-center justify-between"><h2 className="font-medium">{t.name}</h2><Button size="sm" variant="danger" onClick={() => void remove(t)} aria-label={tx('templates-page.delete', { name: t.name })}><Trash2 size={13} aria-hidden /></Button></div>
            {t.description && <p className="text-sm text-muted">{t.description}</p>}
            <p className="text-xs text-muted">{t.software} {t.mcVersion ?? ''} · {t.memoryMb} MiB · {t.cpuPercent}% CPU · {tx('templates-page.diskMib', { n: t.diskMb })} · {tnx('templates-page.properties', Object.keys(t.properties).length)}</p>
            <Link href={`/servers/new?template=${t.id}`} className="inline-block text-sm text-accent hover:underline">Create a server from this template →</Link>
          </Card>))}</div>
      )}
    </div>
  );
}
