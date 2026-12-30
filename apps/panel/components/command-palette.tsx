'use client';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Plus, Search } from 'lucide-react';
import { categoryIcon, serverIcon, type Paginated, type ServerDto } from '@enderite/shared';
import { api } from '@/lib/api';
import { useAuth } from '@/components/auth-provider';
import { Glyph } from '@/components/icons';
import { categoryOf, NAV, navKey } from '@/components/shell';
import { useAppearance, useT } from '@/components/appearance-provider';
import { rankItems, type PaletteItem } from '@/lib/palette';
import { softwareTitle } from '@/lib/servers';
import { cn } from '@/lib/utils';
import { useBackLayer, windowsSettled } from '@/lib/back-layer';

const GROUP_KEY = { 'Go to': 'palette.goTo', Servers: 'palette.servers', Actions: 'palette.actions' } as const;

/** Ctrl/Cmd+K: jump to a page, a server or one of its tabs. Servers are fetched when it opens, so the list is current. */
export function CommandPalette({ open, onClose }: { open: boolean; onClose: () => void }) {
  const router = useRouter();
  const { can, canOn } = useAuth();
  const { t } = useT();
  const icons = useAppearance().account?.categoryIcons;
  const [q, setQ] = useState('');
  const [servers, setServers] = useState<ServerDto[]>([]);
  const [at, setAt] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const seeServers = can('servers.view');
  useBackLayer(onClose, open);

  useEffect(() => {
    if (!open) return;
    setQ(''); setAt(0);
    if (seeServers) api<Paginated<ServerDto>>('GET', '/servers?pageSize=100').then((r) => setServers(r.items), () => setServers([]));
    queueMicrotask(() => input.current?.focus());
  }, [open, seeServers]);

  const items = useMemo<PaletteItem[]>(() => {
    const pages: PaletteItem[] = NAV.filter((n) => !n.any || can(...n.any)).map((n) => ({ id: `nav:${n.href}`, label: t(navKey(n.href)), keywords: n.label, group: 'Go to', href: n.href, glyph: categoryIcon(categoryOf(n.href), icons) }));
    const actions: PaletteItem[] = can('servers.create') ? [{ id: 'act:new', label: t('palette.newServer'), group: 'Actions', keywords: 'create add', href: '/servers/new' }] : [];
    const list: PaletteItem[] = servers.map((s) => ({ id: `srv:${s.id}`, label: s.name, hint: `${softwareTitle(s)} · ${s.state.toLowerCase()}${s.tags.length ? ` · ${s.tags.join(' ')}` : ''}`, group: 'Servers', href: `/servers/${s.id}`, glyph: serverIcon(s) }));
    const tabs: PaletteItem[] = servers.flatMap((s) => [
      ...(canOn(s.id, 'servers.console') ? [{ id: `srv:${s.id}:Console`, label: t('palette.consoleOf', { name: s.name }), group: 'Servers' as const, keywords: 'logs terminal command', href: `/servers/${s.id}?tab=Console`, glyph: serverIcon(s) }] : []),
      ...(canOn(s.id, 'servers.files') ? [{ id: `srv:${s.id}:Files`, label: t('palette.filesOf', { name: s.name }), group: 'Servers' as const, keywords: 'folder upload', href: `/servers/${s.id}?tab=Files`, glyph: serverIcon(s) }] : []),
      { id: `srv:${s.id}:Monitoring`, label: t('palette.monitoringOf', { name: s.name }), group: 'Servers' as const, keywords: 'cpu memory tps disk', href: `/servers/${s.id}?tab=Monitoring`, glyph: serverIcon(s) },
    ]);
    return [...pages, ...actions, ...list, ...tabs];
  }, [servers, can, canOn, t, icons]);

  const shown = useMemo(() => rankItems(items, q), [items, q]);
  useEffect(() => { setAt(0); }, [q]);
  const go = useCallback((it: PaletteItem | undefined) => { if (!it) return; onClose(); void windowsSettled().then(() => router.push(it.href)); }, [onClose, router]);

  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center bg-black/60 px-4 pt-[12vh]" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div role="dialog" aria-modal="true" aria-label={t('palette.quickJump')} className="w-full max-w-xl overflow-hidden rounded-xl border border-border bg-surface shadow-2xl">
        <div className="flex items-center gap-2 border-b border-border px-3">
          <Search size={15} aria-hidden className="text-muted" />
          <input ref={input} role="combobox" aria-expanded aria-controls="palette-list" aria-activedescendant={shown[at] ? `pal-${at}` : undefined} aria-label={t('palette.searchPagesServers')} autoComplete="off" spellCheck={false}
            placeholder={t('palette.goToPageOrServer')} value={q} onChange={(e) => setQ(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'ArrowDown') { e.preventDefault(); setAt((a) => Math.min(shown.length - 1, a + 1)); }
              else if (e.key === 'ArrowUp') { e.preventDefault(); setAt((a) => Math.max(0, a - 1)); }
              else if (e.key === 'Enter') { e.preventDefault(); go(shown[at]); }
              else if (e.key === 'Escape') { e.preventDefault(); onClose(); }
            }}
            className="h-12 flex-1 bg-transparent text-sm outline-none placeholder:text-muted/60" />
          <kbd className="rounded border border-border px-1.5 py-0.5 text-[10px] text-muted">Esc</kbd>
        </div>
        <ul id="palette-list" role="listbox" aria-label={t('palette.results')} className="max-h-80 overflow-auto p-1">
          {shown.length === 0 && <li className="px-3 py-6 text-center text-sm text-muted">{t('palette.nothingMatches', { q })}</li>}
          {shown.map((it, i) => (
            <li key={it.id} id={`pal-${i}`} role="option" aria-selected={i === at} onMouseMove={() => setAt(i)} onClick={() => go(it)}
              className={cn('flex cursor-pointer items-center justify-between gap-3 rounded-md px-3 py-2 text-sm', i === at ? 'bg-surface-2 text-fg' : 'text-muted')}>
              <span className="flex min-w-0 items-center gap-2.5">{it.glyph ? <Glyph value={it.glyph} /> : <Plus size={16} aria-hidden className="shrink-0" />}<span className="min-w-0 truncate"><span className="text-fg">{it.label}</span>{it.hint && <span className="ml-2 text-xs text-muted">{it.hint}</span>}</span></span>
              <span className="shrink-0 text-[10px] uppercase tracking-wide text-muted">{t(GROUP_KEY[it.group])}</span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
