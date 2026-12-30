'use client';
import { useEffect, useState } from 'react';
import Link from 'next/link';
import { Check, ChevronDown, ChevronRight, Copy, GripVertical, Star } from 'lucide-react';
import { DndContext, KeyboardSensor, PointerSensor, closestCenter, useSensor, useSensors, type DragEndEvent } from '@dnd-kit/core';
import { SortableContext, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import type { ServerDto, ServerTrend } from '@enderite/shared';
import { Sparkline } from '@/components/sparkline';
import { softwareName, softwareTitle, usagePercent } from '@/lib/servers';
import { cn, formatBytes } from '@/lib/utils';
import { useAuth } from '@/components/auth-provider';
import { ServerIcon } from '@/components/icons';
import { PowerButtons, StateBadge } from '@/components/server-ui';
import { useT } from '@/components/appearance-provider';

const mb = (n: number) => formatBytes(n * 1024 * 1024);

function CopyAddress({ text }: { text: string }) {
  const { t } = useT();
  const [done, setDone] = useState(false);
  return (
    <button type="button" className="rounded p-1 text-muted hover:bg-surface-2 hover:text-fg" aria-label={t('server-grid.copyAddress', { text })} title={t('server-grid.copyAddress2')}
      onClick={() => { void navigator.clipboard.writeText(text).then(() => { setDone(true); setTimeout(() => setDone(false), 1500); }, () => undefined); }}>
      {done ? <Check size={13} aria-hidden /> : <Copy size={13} aria-hidden />}
    </button>
  );
}

/** A thin bar with the numbers next to it; without live data it shows the configured limit instead of inventing a value. */
function Usage({ used, limit, limitText, label }: { used?: number; limit?: number; limitText: string; label: string }) {
  const { t } = useT();
  const pct = usagePercent(used, limit);
  if (pct === null || used === undefined || !limit) return <span className="text-xs text-muted" title={`${label} limit`}>{t('server-grid.limit', { limitText })}</span>;
  return (
    <div className="min-w-[7rem]" title={t('server-grid.limit2', { label, pct })}>
      <div className="h-1.5 overflow-hidden rounded-full bg-surface-2" aria-hidden><div className={cn('h-full rounded-full', pct >= 90 ? 'bg-danger' : pct >= 75 ? 'bg-warn' : 'bg-accent')} style={{ width: `${pct}%` }} /></div>
      <p className="mt-1 text-xs tabular-nums text-muted">{formatBytes(used)} / {limitText}</p>
    </div>
  );
}

interface Extras { favorites?: ReadonlySet<string>; onFavorite?: (id: string, on: boolean) => void; trends?: Record<string, ServerTrend>; players?: Record<string, { online: number; max: number }> }

function Row({ s, canReorder, reload, onError, selectable, selected, onToggle, favorites, onFavorite, trends, players }: { s: ServerDto; canReorder: boolean; reload: () => void; onError: (m: string) => void; selectable: boolean; selected: boolean; onToggle: (id: string) => void } & Extras) {
  const { t: tx, tn } = useT();
  const { canOn } = useAuth();
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({ id: s.id, disabled: !canReorder });
  const l = s.live;
  return (
    <tr ref={setNodeRef} style={{ transform: CSS.Transform.toString(transform), transition }} data-testid="server-row" data-server={s.name}
      className={cn('border-t border-border align-top hover:bg-surface-2/40', isDragging && 'relative z-10 bg-surface-2 shadow-lg')}>
      <td className="w-8 py-3 pl-2 pr-0">
        {canReorder && (
          <button ref={setActivatorNodeRef} type="button" className="touch-none cursor-grab rounded p-1 text-muted hover:bg-surface-2 hover:text-fg active:cursor-grabbing" aria-label={tx('server-grid.reorder', { name: s.name })} title={tx('server-grid.dragReorderFocusPress')} {...attributes} {...listeners}>
            <GripVertical size={16} aria-hidden />
          </button>
        )}
      </td>
      {selectable && <td className="w-8 py-3 pl-1 pr-0"><input type="checkbox" aria-label={tx('server-grid.select', { name: s.name })} checked={selected} onChange={() => onToggle(s.id)} className="h-4 w-4 accent-[var(--color-accent,#7c5cff)]" /></td>}
      <td className="min-w-0 max-w-[8.5rem] px-3 py-3 min-[480px]:max-w-[16rem]">
        <div className="flex items-center gap-1">
          {onFavorite && (
            <button type="button" onClick={() => onFavorite(s.id, !favorites?.has(s.id))} aria-pressed={!!favorites?.has(s.id)} aria-label={favorites?.has(s.id) ? tx('server-grid.unpin', { name: s.name }) : tx('server-grid.pinTop', { name: s.name })} title={favorites?.has(s.id) ? tx('server-grid.unpin2') : tx('server-grid.pinTopYourList')}
              className={cn('shrink-0 rounded p-1 hover:bg-surface-2', favorites?.has(s.id) ? 'text-warn' : 'text-muted hover:text-fg')}><Star size={14} fill={favorites?.has(s.id) ? 'currentColor' : 'none'} aria-hidden /></button>
          )}
          <ServerIcon server={s} size="sm" />
          <Link href={`/servers/${s.id}`} className="ml-1 block min-w-0 truncate font-medium hover:text-accent">{s.name}</Link>
        </div>
        {s.tags.length > 0 && <p className="mt-1 flex flex-wrap gap-1" aria-label={tx('server-grid.tags')}>{s.tags.map((t) => <span key={t} className="rounded-full bg-surface-2 px-2 py-0.5 text-[10px] text-muted">{t}</span>)}</p>}
        {s.description && <p className="mt-0.5 truncate text-xs text-muted" title={s.description}>{s.description}</p>}
        <div className="mt-1 md:hidden"><StateBadge state={s.state} /></div>
        <p className="mt-1 truncate text-xs text-muted md:hidden">{softwareTitle(s)}{s.address ? ` · ${s.address}` : ''}</p>
        {s.state === 'INSTALLING' && s.installation && <p className="mt-1 text-xs text-accent">{tx('server-grid.installing', { progress: s.installation.progress })}</p>}
        {s.lastError && (s.state === 'ERROR' || s.state === 'CRASHED') && <p className="mt-1 truncate text-xs text-danger" title={s.lastError}>{s.lastError}</p>}
      </td>
      <td className="hidden px-3 py-3 md:table-cell"><StateBadge state={s.state} /></td>
      <td className="hidden px-3 py-3 md:table-cell"><p>{softwareName(s.software)} {s.mcVersion && <span className="text-muted">{s.mcVersion}</span>}</p><p className="mt-0.5 text-xs text-muted">{tx('server-grid.java', { javaVersion: s.javaVersion })}</p></td>
      <td className="hidden px-3 py-3 tabular-nums lg:table-cell" data-testid="players-cell">{players?.[s.id] ? <span title={tx('server-grid.playersOnlineNowFrom')}>{players[s.id]!.online} / {players[s.id]!.max}</span> : <span className="text-muted" title={s.state === 'RUNNING' ? tx('server-grid.panelCannotAskServer') : tx('server-grid.shownWhileServerRuns')}>—</span>}</td>
      <td className="hidden px-3 py-3 xl:table-cell"><p className="truncate">{s.node.name}</p>{s.node.status !== 'ONLINE' && <p className="mt-0.5 text-xs text-warn">{s.node.status === 'OFFLINE' ? tx('server-grid.nodeOffline') : tx('server-grid.nodeStatusUnknown')}</p>}</td>
      <td className="hidden px-3 py-3 lg:table-cell">
        {s.address ? <div className="flex items-center gap-1"><code className="rounded bg-bg px-1.5 py-0.5 text-xs">{s.address}</code><CopyAddress text={s.address} /></div> : <span className="text-xs text-muted">{s.addressNote ?? '—'}</span>}
      </td>
      <td className="hidden px-3 py-3 text-xs tabular-nums xl:table-cell"><Sparkline values={trends?.[s.id]?.cpu ?? []} label={tx('server-grid.cpu')} max={s.cpuPercent} className="mb-1 block text-accent" />{l && typeof l.cpuPercent === 'number' ? <span title={tn('server-grid.cpuLimitTitle', s.cpuPercent / 100, { pct: s.cpuPercent })}>{Math.round(l.cpuPercent)}%</span> : <span className="text-muted" title={tx('server-grid.cpuLimit')}>{tn('server-grid.coresLimit', s.cpuPercent / 100)}</span>}</td>
      <td className="hidden px-3 py-3 md:table-cell"><Usage used={l?.memoryBytes} limit={l?.memoryLimitBytes} limitText={mb(s.memoryMb)} label={tx('server-grid.memory')} /><Sparkline values={trends?.[s.id]?.memory ?? []} label={tx('server-grid.memory')} className="mt-1 block text-ok" /></td>
      <td className="hidden px-3 py-3 2xl:table-cell"><Usage used={l?.diskUsedBytes} limit={s.diskMb * 1024 * 1024} limitText={mb(s.diskMb)} label={tx('server-grid.disk')} /></td>
      <td className="w-[5.5rem] px-2 py-3 text-right md:w-auto md:px-3">{canOn(s.id, 'servers.power', 'servers.kill') && <div className="ml-auto flex w-[4.75rem] justify-end md:w-auto"><PowerButtons server={s} onDone={reload} onError={onError} compact /></div>}</td>
    </tr>
  );
}

export function ServerGrid({ items, canReorder, onReorder, reload, onError, selectable = false, selected = new Set<string>(), onToggle = () => undefined, onToggleAll = () => undefined, favorites, onFavorite, trends, players }: {
  items: ServerDto[]; canReorder: boolean; onReorder: (from: number, to: number) => void; reload: () => void; onError: (m: string) => void;
  selectable?: boolean; selected?: ReadonlySet<string>; onToggle?: (id: string) => void; onToggleAll?: (on: boolean) => void;
} & Extras) {
  const { t } = useT();
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 4 } }), useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }));
  function end(e: DragEndEvent) {
    if (!e.over || e.active.id === e.over.id) return;
    const from = items.findIndex((s) => s.id === e.active.id), to = items.findIndex((s) => s.id === e.over?.id);
    if (from >= 0 && to >= 0) onReorder(from, to);
  }
  const th = 'px-3 py-2 font-medium';
  return (
    <div className="overflow-x-auto rounded-xl border border-border bg-surface">
      <DndContext id="servers-grid" sensors={sensors} collisionDetection={closestCenter} onDragEnd={end}>
        <SortableContext items={items.map((s) => s.id)} strategy={verticalListSortingStrategy}>
          <table className="w-full text-left text-sm">
            <thead className="text-xs text-muted">
              <tr>
                <th className="w-8" aria-label={t('server-grid.reorder2')} />
                {selectable && <th className="w-8 pl-1"><input type="checkbox" aria-label={t('server-grid.selectAllServersList')} checked={items.length > 0 && items.every((x) => selected.has(x.id))} onChange={(e) => onToggleAll(e.target.checked)} className="h-4 w-4" /></th>}
                <th className={th}>{t('server-grid.server')}</th><th className={cn(th, 'hidden md:table-cell')}>{t('server-grid.status')}</th>
                <th className={cn(th, 'hidden md:table-cell')}>{t('server-grid.software')}</th><th className={cn(th, 'hidden lg:table-cell')}>{t('server-grid.players')}</th><th className={cn(th, 'hidden xl:table-cell')}>{t('server-grid.node')}</th>
                <th className={cn(th, 'hidden lg:table-cell')}>{t('server-grid.address')}</th><th className={cn(th, 'hidden xl:table-cell')}>{t('server-grid.cpu')}</th>
                <th className={cn(th, 'hidden md:table-cell')}>{t('server-grid.memory')}</th><th className={cn(th, 'hidden 2xl:table-cell')}>{t('server-grid.disk')}</th>
                <th className={cn(th, 'text-right')}>{t('server-grid.actions')}</th>
              </tr>
            </thead>
            <tbody>{items.map((s) => <Row key={s.id} s={s} canReorder={canReorder} reload={reload} onError={onError} selectable={selectable} selected={selected.has(s.id)} onToggle={onToggle} favorites={favorites} onFavorite={onFavorite} trends={trends} players={players} />)}</tbody>
          </table>
        </SortableContext>
      </DndContext>
    </div>
  );
}

/** A titled, collapsible section of the list (used when the list is grouped). */
export function GroupSection({ id, label, count, children }: { id: string; label: string; count: number; children: React.ReactNode }) {
  const key = `enderite.group.${id}`;
  const [open, setOpen] = useState(true);
  useEffect(() => { try { setOpen(localStorage.getItem(key) !== 'closed'); } catch { /* storage blocked: stays open */ } }, [key]);
  const toggle = () => setOpen((o) => { try { localStorage.setItem(key, o ? 'closed' : 'open'); } catch { /* not remembered */ } return !o; });
  return (
    <section aria-label={label} data-testid="server-group" data-group={label} className="space-y-2">
      <h2 className="text-sm font-medium">
        <button type="button" onClick={toggle} aria-expanded={open} className="flex items-center gap-1.5 rounded px-1 py-1 hover:bg-surface-2">
          {open ? <ChevronDown size={15} aria-hidden /> : <ChevronRight size={15} aria-hidden />}{label}<span className="text-xs font-normal text-muted">{count}</span>
        </button>
      </h2>
      {open && children}
    </section>
  );
}
