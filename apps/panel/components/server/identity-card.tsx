'use client';
import { useEffect, useRef, useState } from 'react';
import type { ServerDto } from '@enderite/shared';
import { api, upload } from '@/lib/api';
import { useAuth } from '@/components/auth-provider';
import { Button } from '@/components/ui/button';
import { Card, CardTitle } from '@/components/ui/card';
import { ErrorText } from '@/components/ui/input';
import { coverRect, ICON_PIXELS, MAX_ICON_SOURCE_BYTES, motdSegments, motdWarning } from '@/lib/identity';
import { useT } from '@/components/appearance-provider';

/** How the server looks in the multiplayer list: the MOTD (as it will be saved) and the 64×64 icon. */
export function IdentityCard({ server, motd, reloadKey = 0 }: { server: ServerDto; motd: string; reloadKey?: number }) {
  const { t } = useT();
  const { canOn } = useAuth();
  const [bust, setBust] = useState(reloadKey);
  const [hasIcon, setHasIcon] = useState(false);
  // look first: asking for a file that is not there would put an error in the browser console
  useEffect(() => { api<{ entries: Array<{ name: string; type: string }> }>('GET', `/servers/${server.id}/files?path=`).then((r) => setHasIcon(r.entries.some((e) => e.name === 'server-icon.png' && e.type === 'file')), () => setHasIcon(false)); }, [server.id]);
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const lines = motdSegments(motd);
  const warn = motdWarning(motd);

  async function pick(file: File) {
    setError(''); setNote(''); setBusy(true);
    try {
      if (!file.type.startsWith('image/')) throw new Error(t('identity-card.chooseImagePngJpeg'));
      if (file.size > MAX_ICON_SOURCE_BYTES) throw new Error(t('identity-card.imageLargerThan8'));
      const bmp = await createImageBitmap(file).catch(() => { throw new Error(t('identity-card.fileCouldReadImage')); });
      const { sx, sy, size } = coverRect(bmp.width, bmp.height);
      const c = document.createElement('canvas'); c.width = ICON_PIXELS; c.height = ICON_PIXELS;
      const g = c.getContext('2d'); if (!g) throw new Error(t('identity-card.browserCannotResizeImages'));
      g.imageSmoothingQuality = 'high'; g.drawImage(bmp, sx, sy, size, size, 0, 0, ICON_PIXELS, ICON_PIXELS);
      const blob = await new Promise<Blob | null>((res) => c.toBlob(res, 'image/png'));
      if (!blob) throw new Error(t('identity-card.imageCouldConvertedPng'));
      await upload(`/servers/${server.id}/files/upload?path=server-icon.png`, new File([blob], 'server-icon.png', { type: 'image/png' }));
      setHasIcon(true); setBust((b) => b + 1);
      setNote(server.state === 'RUNNING' ? t('identity-card.savedMinecraftReadsIcon') : t('identity-card.savedShowsUpNext'));
    } catch (e) { setError((e as Error).message); } finally { setBusy(false); if (input.current) input.current.value = ''; }
  }
  async function remove() {
    setError(''); setNote(''); setBusy(true);
    try { await api('POST', `/servers/${server.id}/files/delete`, { paths: ['server-icon.png'] }); setHasIcon(false); setNote(t('identity-card.iconRemoved')); } catch (e) { setError((e as Error).message); } finally { setBusy(false); }
  }

  return (
    <Card className="space-y-3" data-testid="identity-card"><CardTitle>{t('identity-card.serverListPreview')}</CardTitle>
      <div className="flex items-center gap-3 rounded-md border border-border bg-black/40 p-3">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        {hasIcon ? <img src={`/api/v1/servers/${server.id}/files/download?path=server-icon.png&v=${bust}`} alt={t('identity-card.serverIcon')} width={64} height={64} onError={() => setHasIcon(false)} className="h-16 w-16 shrink-0 [image-rendering:pixelated]" data-testid="server-icon" />
          : <div className="grid h-16 w-16 shrink-0 place-items-center bg-surface-2 text-[10px] text-muted">{t('identity-card.noIcon')}</div>}
        <div className="min-w-0 font-mono text-[13px] leading-5" data-testid="motd-preview">
          <div className="text-fg">{server.name}</div>
          {lines.map((segs, i) => <div key={i} className="truncate">{segs.map((s, j) => <span key={j} style={{ color: s.color ?? '#9ca3af', fontWeight: s.bold ? 700 : undefined, fontStyle: s.italic ? 'italic' : undefined, textDecoration: s.underline ? 'underline' : undefined }}>{s.text}</span>)}</div>)}
        </div>
      </div>
      {warn && <p role="note" className="text-xs text-warn">{warn}</p>}
      <p className="text-xs text-muted">{t('identity-card.listShowsServerS')}</p>
      {canOn(server.id, 'servers.files.edit') && (
        <div className="flex flex-wrap items-center gap-2">
          <input ref={input} type="file" accept="image/*" className="sr-only" aria-label={t('identity-card.chooseIconImage')} onChange={(e) => { const f = e.target.files?.[0]; if (f) void pick(f); }} />
          <Button size="sm" variant="secondary" disabled={busy} onClick={() => input.current?.click()}>{t('identity-card.uploadIcon')}</Button>
          {hasIcon && <Button size="sm" variant="ghost" disabled={busy} onClick={() => void remove()}>{t('identity-card.removeIcon')}</Button>}
          <span className="text-xs text-muted">{t('identity-card.anyPictureCroppedSquare', { iconPixels: ICON_PIXELS })}</span>
        </div>
      )}
      <ErrorText>{error}</ErrorText>
      {note && <p role="status" className="text-xs text-ok">{note}</p>}
    </Card>
  );
}
