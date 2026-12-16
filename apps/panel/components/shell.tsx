'use client';
import { InstallBanner } from '@/components/install-app';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { Bell, BellRing, Boxes, HeartPulse, Coffee, Copy, Database, Gem, HardDrive, Layers, ScrollText, LayoutDashboard, LogOut, Network, Server, Settings, Users } from 'lucide-react';
import type { Permission } from '@enderite/shared';
import { Fragment, useEffect, useRef, useState } from 'react';
import { Search } from 'lucide-react';
import { useAuth } from '@/components/auth-provider';
import { CommandPalette } from '@/components/command-palette';
import { ShortcutsDialog } from '@/components/shortcuts-dialog';
import { GO_KEYS, GO_WINDOW_MS, interpretKey } from '@/lib/shortcuts';
import { NotificationBell } from '@/components/notification-bell';
import { MobileNav } from '@/components/mobile-nav';
import { ViewportWatcher } from '@/components/viewport-watcher';
import { cn } from '@/lib/utils';
import { useT } from '@/components/appearance-provider';
import type { MessageKey } from '@/lib/i18n';

export interface NavItem { href: string; label: string; icon: typeof Server; any?: Permission[]; group: string }
/** The catalogue key of a page's name ("/" is the dashboard). */
export const navKey = (href: string) => `nav.${href === '/' ? 'dashboard' : href.slice(1)}` as MessageKey;
export const groupKey = (group: string) => `nav.group.${group}` as MessageKey;

export const NAV: NavItem[] = [
  { href: '/', label: 'Dashboard', icon: LayoutDashboard, group: 'Servers' },
  { href: '/servers', label: 'Servers', icon: Boxes, any: ['servers.view'], group: 'Servers' },
  { href: '/templates', label: 'Templates', icon: Copy, any: ['servers.create', 'templates.manage'], group: 'Servers' },
  { href: '/nodes', label: 'Nodes', icon: Server, any: ['nodes.view', 'nodes.manage'], group: 'Infrastructure' },
  { href: '/storage', label: 'Storage', icon: HardDrive, any: ['nodes.view', 'nodes.manage'], group: 'Infrastructure' },
  { href: '/java', label: 'Java', icon: Coffee, any: ['java.manage', 'servers.settings', 'servers.create'], group: 'Infrastructure' },
  { href: '/networks', label: 'Networks', icon: Network, any: ['networks.manage'], group: 'Infrastructure' },
  { href: '/databases', label: 'Databases', icon: Database, any: ['databases.manage', 'databases.query'], group: 'Data' },
  { href: '/redis', label: 'Redis', icon: Layers, any: ['redis.manage', 'redis.query'], group: 'Data' },
  { href: '/notifications', label: 'Notifications', icon: BellRing, any: ['servers.view', 'nodes.view', 'nodes.manage', 'alerts.manage'], group: 'Tools' },
  { href: '/alerts', label: 'Alerts', icon: Bell, any: ['alerts.manage'], group: 'Tools' },
  { href: '/admins', label: 'Admins', icon: Users, any: ['admins.manage'], group: 'Administration' },
  { href: '/audit', label: 'Audit', icon: ScrollText, any: ['audit.view'], group: 'Administration' },
  { href: '/health', label: 'Health', icon: HeartPulse, any: ['servers.view', 'nodes.view', 'nodes.manage'], group: 'Administration' },
  { href: '/settings', label: 'Settings', icon: Settings, group: 'Administration' },
];

/** Sidebar on large screens, compact top bar plus a scrollable bottom tab bar on phones. */
export function Shell({ children }: { children: React.ReactNode }) {
  const path = usePathname();
  const { me, logout, can } = useAuth();
  const { t } = useT();
  const items = NAV.filter((n) => !n.any || can(...n.any));
  const [palette, setPalette] = useState(false);
  const [help, setHelp] = useState(false);
  const router = useRouter();
  const goPending = useRef<number | null>(null);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); setPalette((p) => !p); return; }
      const pending = goPending.current !== null && Date.now() - goPending.current < GO_WINDOW_MS;
      const r = interpretKey(e, pending);
      goPending.current = r.pending ? Date.now() : null;
      if (r.action?.type === 'help') { e.preventDefault(); setHelp(true); }
      else if (r.action?.type === 'go') {
        const t = GO_KEYS[r.action.key];
        if (t && (!t.any || can(...t.any))) { e.preventDefault(); router.push(t.href); }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [can, router]);
  // The tab title names the page, so several Enderite tabs can be told apart. Pages with a better name (a server) set their own.
  useEffect(() => {
    const cur = NAV.filter((n) => (n.href === '/' ? path === '/' : path === n.href || path.startsWith(`${n.href}/`))).sort((a, b) => b.href.length - a.href.length)[0];
    document.title = cur ? `${t(navKey(cur.href))} · Enderite` : 'Enderite';
  }, [path, t]);
  const isActive = (href: string) => (href === '/' ? path === '/' : path.startsWith(href));
  return (
    <div className="min-h-dvh lg:flex">
      <aside className="sticky top-0 z-30 hidden h-dvh w-60 shrink-0 flex-col border-r border-border bg-surface px-3 py-4 lg:flex">
        <Brand />
        <button type="button" onClick={() => setPalette(true)} className="mt-4 flex items-center gap-2 rounded-md border border-border px-2.5 py-1.5 text-sm text-muted hover:bg-surface-2 hover:text-fg" aria-label={t('shell.quickJumpKeys')}>
          <Search size={14} aria-hidden /><span>{t('shell.search')}</span><kbd className="ml-auto rounded border border-border px-1 text-[10px]">Ctrl K</kbd>
        </button>
        <button type="button" onClick={() => setHelp(true)} className="mt-1 flex items-center gap-2 rounded-md px-2.5 py-1 text-xs text-muted hover:bg-surface-2 hover:text-fg" aria-label={t('shell.shortcuts')}><span>{t('shell.shortcuts')}</span><kbd className="ml-auto rounded border border-border px-1 text-[10px]">?</kbd></button>
        <nav aria-label={t('shell.main')} className="mt-3 flex flex-1 flex-col gap-0.5 overflow-y-auto">
          {items.map(({ href, icon: Icon, group }, i) => (
            <Fragment key={href}>
              {i > 0 && items[i - 1]!.group !== group && <p className="mt-3 px-2.5 pb-0.5 text-[10px] font-medium uppercase tracking-wider text-muted/70" aria-hidden>{t(groupKey(group))}</p>}
              <Link href={href} aria-current={isActive(href) ? 'page' : undefined}
                className={cn('flex items-center gap-2.5 rounded-md px-2.5 py-1.5 text-sm transition-colors', isActive(href) ? 'bg-surface-2 text-fg' : 'text-muted hover:bg-surface-2 hover:text-fg')}>
                <Icon size={16} aria-hidden /><span>{t(navKey(href))}</span>
              </Link>
            </Fragment>
          ))}
        </nav>
        <div className="flex items-center gap-2 border-t border-border px-2 pt-3 text-xs text-muted">
          <span className="truncate" title={me?.username}>{me?.username}{me?.isOwner ? ` · ${t('common.owner')}` : ''}</span>
          <span className="ml-auto flex items-center gap-0.5"><NotificationBell /><button onClick={() => void logout()} className="rounded-md p-1.5 hover:bg-surface-2 hover:text-fg" aria-label={t('shell.signOut')}><LogOut size={15} /></button></span>
        </div>
      </aside>

      <header className="sticky top-0 z-30 flex items-center justify-between border-b border-border bg-surface/95 px-4 py-2.5 backdrop-blur lg:hidden">
        <Brand />
        <span className="flex items-center gap-1">
          <button onClick={() => setPalette(true)} className="rounded-md p-2 text-muted hover:bg-surface-2 hover:text-fg" aria-label={t('shell.quickJump')}><Search size={16} /></button>
          <NotificationBell />
          <button onClick={() => void logout()} className="rounded-md p-2 text-muted hover:bg-surface-2 hover:text-fg" aria-label={t('shell.signOut')}><LogOut size={16} /></button>
        </span>
      </header>
      <ViewportWatcher />
      <CommandPalette open={palette} onClose={() => setPalette(false)} />
      {help && <ShortcutsDialog onClose={() => setHelp(false)} />}

      <main className="min-w-0 flex-1 px-4 pb-24 pt-5 sm:px-6 lg:px-8 lg:pb-8 lg:pt-8 2xl:px-10">
        <div className="mx-auto w-full max-w-[1680px]"><InstallBanner />{children}</div>
      </main>

      <MobileNav items={items} isActive={isActive} onSignOut={() => void logout()} username={me?.username} />
    </div>
  );
}

function Brand() {
  return (
    <div className="flex items-center gap-2 px-2">
      <span className="grid h-7 w-7 place-items-center rounded-md bg-accent/15 text-accent"><Gem size={15} aria-hidden /></span>
      <span className="font-semibold">Enderite</span>
    </div>
  );
}
