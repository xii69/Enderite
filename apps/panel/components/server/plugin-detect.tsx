'use client';
import { FormEvent, useState } from 'react';
import { ExternalLink, ScanSearch } from 'lucide-react';
import type { ServerDto } from '@enderite/shared';
import { api } from '@/lib/api';
import { type DetectCandidate, type DetectedJar, type DetectResult, describeJar, SOURCES, type Source } from '@/lib/plugins';
import { sourcesFor } from '@/lib/software';
import { Button } from '@/components/ui/button';
import { Card, CardTitle } from '@/components/ui/card';
import { ErrorText, Input } from '@/components/ui/input';
import { cn, formatBytes } from '@/lib/utils';
import { useT } from '@/components/appearance-provider';

const label = (s: Source) => SOURCES.find((x) => x.id === s)?.label ?? s;

/** Lets the administrator pick which repository project a jar is, by searching the repository they choose. */
function Picker({ server, jar, onLink, busy }: { server: ServerDto; jar: DetectedJar; onLink: (c: { source: Source; externalId: string }) => void; busy: boolean }) {
  const { t } = useT();
  const sources = sourcesFor(server.software, SOURCES.map((x) => x.id)) as Source[];
  const [source, setSource] = useState<Source>(sources[0] ?? 'modrinth');
  const [q, setQ] = useState(jar.meta?.name ?? jar.fileName.replace(/[-_ ]?v?\d[\w.+-]*\.jar$/i, '').replace(/\.jar$/i, ''));
  const [hits, setHits] = useState<Array<{ externalId: string; name: string; description: string; author: string | null; pageUrl: string }> | null>(null);
  const [error, setError] = useState('');
  async function search(e?: FormEvent) {
    e?.preventDefault(); setError(''); setHits(null);
    try { const r = await api<{ hits: NonNullable<typeof hits> }>('GET', `/servers/${server.id}/plugins/search?source=${source}&q=${encodeURIComponent(q)}&includeIncompatible=true`); setHits(r.hits); }
    catch (err) { setError((err as Error).message); setHits([]); }
  }
  return (
    <div className="mt-2 rounded-md border border-border bg-bg p-3" data-testid="link-picker">
      <div role="tablist" aria-label={t('plugin-detect.repositoryLook')} className="flex gap-1">
        {sources.map((s) => <button key={s} role="tab" aria-selected={source === s} onClick={() => { setSource(s); setHits(null); }} className={cn('rounded-md px-2.5 py-1 text-xs', source === s ? 'bg-accent/15 text-accent' : 'text-muted hover:text-fg')}>{label(s)}</button>)}
      </div>
      <form onSubmit={search} className="mt-2 flex gap-2" role="search">
        <Input aria-label={t('plugin-detect.search', { label: label(source), fileName: jar.fileName })} value={q} onChange={(e) => setQ(e.target.value)} />
        <Button type="submit" size="sm" variant="secondary">{t('plugin-detect.search2')}</Button>
      </form>
      <ErrorText>{error}</ErrorText>
      {hits && (hits.length === 0 ? <p className="mt-2 text-xs text-muted">{t('plugin-detect.nothingFound', { label: label(source) })}</p> : (
        <ul className="mt-2 divide-y divide-border">
          {hits.map((h) => (
            <li key={h.externalId} className="flex items-start gap-2 py-1.5 text-sm">
              <div className="min-w-0 flex-1">
                <p className="flex items-center gap-1.5 font-medium">{h.name}<a href={h.pageUrl} target="_blank" rel="noreferrer noopener" className="text-muted hover:text-fg" aria-label={t('plugin-detect.open', { name: h.name, label: label(source) })}><ExternalLink size={12} aria-hidden /></a></p>
                <p className="line-clamp-1 text-xs text-muted">{h.author ? `${h.author} · ` : ''}{h.description}</p>
              </div>
              <Button size="sm" disabled={busy} onClick={() => onLink({ source, externalId: h.externalId })} aria-label={t('plugin-detect.thisIsOn', { name: h.name, label: label(source) })}>{t('plugin-detect.thisIsIt')}</Button>
            </li>
          ))}
        </ul>
      ))}
    </div>
  );
}

export function PluginDetect({ server, unknownCount, onChanged }: { server: ServerDto; unknownCount: number; onChanged: () => void }) {
  const { t, tn } = useT();
  const [result, setResult] = useState<DetectResult | null>(null);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const [picking, setPicking] = useState('');
  const noun = server.software === 'FABRIC' || server.software === 'FORGE' || server.software === 'NEOFORGE' ? 'mod' : 'plugin';

  async function run() {
    setBusy('detect'); setError(''); setNote('');
    try { const r = await api<DetectResult>('POST', `/servers/${server.id}/plugins/detect`, {}); setResult(r); onChanged(); }
    catch (e) { setError((e as Error).message); } finally { setBusy(''); }
  }
  async function link(jar: DetectedJar, c: { source: Source; externalId: string }) {
    setBusy(jar.fileName); setError(''); setNote('');
    try {
      const r = await api<{ exact: boolean; versionKnown: boolean; versionName: string | null; name: string }>('POST', `/servers/${server.id}/plugins/link`, { fileName: jar.fileName, source: c.source, externalId: c.externalId });
      setNote(t('plugin-detect.nowTracked', { fileName: jar.fileName, name: r.name, value: r.exact ? ` ${t('plugin-detect.checksumMatchesRepository', { versionName: r.versionName })}` : r.versionKnown ? ` ${t('plugin-detect.matchedVersionNumberChecksum', { versionName: r.versionName })}` : ` ${t('plugin-detect.versionCouldDeterminedSo')}` }));
      setResult((cur) => (cur ? { ...cur, unidentified: cur.unidentified.filter((u) => u.fileName !== jar.fileName) } : cur));
      setPicking(''); onChanged();
    } catch (e) { setError((e as Error).message); } finally { setBusy(''); }
  }

  if (!result && unknownCount === 0) return null;
  return (
    <Card data-testid="plugin-detect">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <CardTitle>{noun === 'mod' ? t('plugin-detect.recogniseMods') : t('plugin-detect.recognisePlugins')}</CardTitle>
        <Button size="sm" variant="secondary" disabled={!!busy} onClick={() => void run()}><ScanSearch size={13} aria-hidden /> {busy === 'detect' ? t('plugin-detect.looking') : result ? t('plugin-detect.lookAgain') : tn('plugin-detect.lookAt', unknownCount)}</Button>
      </div>
      {!result && <p className="mt-2 text-xs text-muted">{t('plugin-detect.nodeReadsEachJar')}</p>}
      <ErrorText>{error}</ErrorText>
      {note && <p role="status" className="mt-2 rounded-md border border-ok/30 bg-ok/10 px-3 py-2 text-sm text-ok">{note}</p>}
      {result && (
        <div className="mt-3 space-y-3" data-testid="detect-result">
          {result.linked.length > 0 && <p className="text-sm text-ok" data-testid="detect-linked">{t('plugin-detect.recognisedExactly')} {result.linked.map((l) => `${l.name} ${l.versionName}`).join(', ')}.</p>}
          {result.linked.length === 0 && result.unidentified.length === 0 && <p className="text-sm text-muted">{result.note ?? t('plugin-detect.nothingNewRecognise')}</p>}
          {result.unidentified.length > 0 && <p className="text-xs text-muted">{t('plugin-detect.recognisedChecksumNothingBelow', { unidentified: result.unidentified.length })}</p>}
          <ul className="divide-y divide-border">
            {result.unidentified.map((j) => (
              <li key={j.fileName} className="py-2" data-jar={j.fileName}>
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
                  <span className={cn('font-medium', !j.enabled && 'text-muted line-through')}>{j.fileName}</span>
                  <span className="text-xs text-muted">{formatBytes(j.size)} · {describeJar(j)}</span>
                  {!j.error && <Button size="sm" variant="ghost" className="ml-auto" onClick={() => setPicking(picking === j.fileName ? '' : j.fileName)} aria-expanded={picking === j.fileName}>{picking === j.fileName ? t('plugin-detect.close') : t('plugin-detect.chooseProject')}</Button>}
                </div>
                {j.candidates.length > 0 && picking !== j.fileName && (
                  <ul className="mt-1.5 space-y-1">
                    {j.candidates.map((c: DetectCandidate) => (
                      <li key={`${c.source}:${c.externalId}`} className="flex flex-wrap items-center gap-2 text-sm">
                        <span className={cn('rounded px-1.5 py-0.5 text-[10px]', c.confidence === 'likely' ? 'bg-accent/15 text-accent' : 'bg-surface-2 text-muted')}>{c.confidence === 'likely' ? t('plugin-detect.likely') : t('plugin-detect.possible')}</span>
                        <span>{c.name}</span><span className="text-xs text-muted">{t('plugin-detect.on', { label: label(c.source), reason: c.reason })}</span>
                        <a href={c.pageUrl} target="_blank" rel="noreferrer noopener" className="text-muted hover:text-fg" aria-label={t('plugin-detect.open', { name: c.name, label: label(c.source) })}><ExternalLink size={12} aria-hidden /></a>
                        <Button size="sm" className="ml-auto" disabled={!!busy} onClick={() => void link(j, c)} aria-label={t('plugin-detect.link', { fileName: j.fileName, name: c.name, label: label(c.source) })}>{busy === j.fileName ? t('plugin-detect.linking') : t('plugin-detect.yesOne')}</Button>
                      </li>
                    ))}
                  </ul>
                )}
                {picking === j.fileName && <Picker server={server} jar={j} busy={!!busy} onLink={(c) => void link(j, c)} />}
              </li>
            ))}
          </ul>
        </div>
      )}
    </Card>
  );
}
