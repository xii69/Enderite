'use client';
import Link from 'next/link';
import { Check, Trash2 } from 'lucide-react';
import { eventLabel, noteHref, type Note } from '@/lib/notifications';
import { cn, timeAgo } from '@/lib/utils';
import { useT } from '@/components/appearance-provider';

/** One notification: the text leads to the page that explains it; the two buttons mark it read or delete it (for this administrator only). */
export function NoteRow({ n, onRead, onDelete, onOpen, selected, onSelect, serverName }: {
  n: Note; onRead: (n: Note) => void; onDelete: (n: Note) => void; onOpen?: () => void;
  selected?: boolean; onSelect?: (n: Note, on: boolean) => void; serverName?: string;
}) {
  const { t } = useT();
  return (
    <li className={cn('flex items-stretch gap-1 px-2', n.unread && 'bg-accent/5')} data-testid="note-row" data-unread={n.unread ? '1' : '0'}>
      {onSelect && <label className="flex items-center px-1"><input type="checkbox" checked={!!selected} onChange={(e) => onSelect(n, e.target.checked)} aria-label={t('notif-ui.select', { title: n.title })} className="h-4 w-4" /></label>}
      <Link href={noteHref(n)} onClick={onOpen} className="min-w-0 flex-1 rounded-md px-1.5 py-2 hover:bg-surface-2">
        <p className="flex flex-wrap items-center gap-x-1.5 text-sm">
          <span className={cn('break-words', n.unread && 'font-medium')}>{n.title}</span>
          {n.count > 1 && <span className="rounded bg-surface-2 px-1 text-[10px] text-muted" data-testid="note-count">×{n.count}</span>}
          {n.unread && <span className="rounded bg-accent/15 px-1 text-[10px] text-accent">{t('notif-ui.new')}</span>}
        </p>
        <p className="mt-0.5 line-clamp-2 break-words text-xs text-muted">{n.text}</p>
        <p className="mt-0.5 text-[11px] text-muted">
          <time dateTime={n.createdAt}>{timeAgo(n.createdAt)}</time>
          {n.count > 1 && <> · {t('notif-ui.since')} <time dateTime={n.firstAt}>{timeAgo(n.firstAt)}</time></>}
          {serverName ? <> · {serverName}</> : <> · {eventLabel(n.event)}</>}
        </p>
      </Link>
      <div className="flex shrink-0 flex-col justify-center gap-0.5 py-1">
        {n.unread && <button type="button" onClick={() => onRead(n)} aria-label={t('notif-ui.markRead', { title: n.title })} title={t('notif-ui.markRead2')} className="grid h-8 w-8 place-items-center rounded-md text-muted hover:bg-surface-2 hover:text-fg"><Check size={15} aria-hidden /></button>}
        <button type="button" onClick={() => onDelete(n)} aria-label={t('notif-ui.delete', { title: n.title })} title={t('common.delete')} className="grid h-8 w-8 place-items-center rounded-md text-muted hover:bg-danger/10 hover:text-danger"><Trash2 size={15} aria-hidden /></button>
      </div>
    </li>
  );
}
