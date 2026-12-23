'use client';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { LogOut, MoreHorizontal } from 'lucide-react';
import { Modal } from '@/components/ui/modal';
import { badge } from '@/lib/notifications';
import { useUnread } from '@/lib/use-unread';
import { cn } from '@/lib/utils';
import { windowsSettled } from '@/lib/back-layer';
import { CategoryGlyph } from '@/components/icons';
import { categoryOf, navKey, type NavItem } from '@/components/shell';
import { useT } from '@/components/appearance-provider';

/** The pages that get a button of their own on a phone; everything else sits behind "More". */
export const PRIMARY = ['/', '/servers', '/notifications'];

/** Phone navigation: three main pages, then a sheet with the rest. It steps aside while the keyboard is open. */
export function MobileNav({ items, isActive, onSignOut, username }: { items: NavItem[]; isActive: (href: string) => boolean; onSignOut: () => void; username?: string }) {
  const { t } = useT();
  const [more, setMore] = useState(false);
  const router = useRouter();
  const unread = useUnread();
  const main = PRIMARY.map((h) => items.find((i) => i.href === h)).filter((i): i is NavItem => !!i);
  const rest = items.filter((i) => !PRIMARY.includes(i.href));
  const restActive = rest.some((i) => isActive(i.href));
  const tab = 'relative flex flex-1 flex-col items-center justify-center gap-0.5 px-2 text-[11px]';
  return (
    <>
      <nav aria-label={t('shell.mainMobile')} className="bottom-chrome fixed inset-x-0 bottom-0 z-30 flex h-[calc(var(--nav-h)+env(safe-area-inset-bottom))] border-t border-border bg-surface/95 px-1 pb-[env(safe-area-inset-bottom)] backdrop-blur lg:hidden">
        {main.map(({ href }) => (
          <Link key={href} href={href} aria-current={isActive(href) ? 'page' : undefined} className={cn(tab, isActive(href) ? 'text-accent' : 'text-muted')}>
            <span className="relative"><CategoryGlyph category={categoryOf(href)} size={19} />{href === '/notifications' && unread > 0 && <span className="absolute -right-2.5 -top-1.5 grid h-4 min-w-4 place-items-center rounded-full bg-danger px-1 text-[10px] font-medium text-white" data-testid="nav-unread">{badge(unread)}</span>}</span>
            <span>{t(navKey(href))}</span>
          </Link>
        ))}
        <button type="button" onClick={() => setMore(true)} aria-haspopup="dialog" className={cn(tab, restActive ? 'text-accent' : 'text-muted')}>
          <MoreHorizontal size={19} aria-hidden /><span>{t('shell.more')}</span>
        </button>
      </nav>
      {more && (
        <Modal title={t('shell.more')} onClose={() => setMore(false)}>
          <ul className="grid grid-cols-3 gap-2" aria-label={t('shell.morePages')}>
            {rest.map(({ href }) => (
              <li key={href}><Link href={href} onClick={(e) => { if (e.ctrlKey || e.metaKey || e.shiftKey) return; e.preventDefault(); setMore(false); void windowsSettled().then(() => router.push(href)); }} aria-current={isActive(href) ? 'page' : undefined}
                className={cn('flex h-full min-h-[4.5rem] flex-col items-center justify-center gap-1.5 rounded-lg border border-border px-2 py-3 text-center text-xs', isActive(href) ? 'border-accent text-accent' : 'text-fg hover:bg-surface-2')}>
                <CategoryGlyph category={categoryOf(href)} size={20} /><span className="break-words">{t(navKey(href))}</span></Link></li>
            ))}
          </ul>
          <button type="button" onClick={() => { setMore(false); void windowsSettled().then(onSignOut); }} className="flex w-full items-center justify-center gap-2 rounded-lg border border-border px-3 py-2.5 text-sm text-muted hover:bg-surface-2 hover:text-fg">
            <LogOut size={15} aria-hidden />{username ? t('shell.signOutAs', { user: username }) : t('shell.signOut')}
          </button>
        </Modal>
      )}
    </>
  );
}
