'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import { cn } from '@/lib/utils';

export interface TabDef { key: string; label: string }

/**
 * The tab strip of a page. On a phone it scrolls sideways with a fade at the edge that has more tabs behind it, and the current tab is
 * kept in view; on a tablet it becomes a column on the left, and on a large screen it is a sticky row.
 */
export function ScrollTabs({ label, tabs, current, onSelect }: { label: string; tabs: TabDef[]; current: string; onSelect: (key: string) => void }) {
  const nav = useRef<HTMLElement>(null);
  const [fade, setFade] = useState({ left: false, right: false });
  const measure = useCallback(() => {
    const el = nav.current; if (!el) return;
    setFade({ left: el.scrollLeft > 4, right: el.scrollLeft + el.clientWidth < el.scrollWidth - 4 });
  }, []);
  useEffect(() => {
    const el = nav.current; if (!el) return;
    el.querySelector<HTMLElement>('[aria-current="page"]')?.scrollIntoView({ inline: 'center', block: 'nearest' });
    measure();
  }, [current, tabs.length, measure]);
  useEffect(() => { window.addEventListener('resize', measure); return () => window.removeEventListener('resize', measure); }, [measure]);
  return (
    <div className="sticky top-[3.1rem] z-20 -mx-4 bg-bg/95 backdrop-blur sm:-mx-6 md:static md:mx-0 md:w-44 md:shrink-0 md:self-start md:bg-transparent md:backdrop-blur-none lg:sticky lg:top-0 lg:-mx-8 lg:w-auto lg:bg-bg/95 lg:backdrop-blur">
      <nav ref={nav} aria-label={label} onScroll={measure} className="flex gap-1 overflow-x-auto overscroll-x-contain border-b border-border px-4 [scrollbar-width:none] sm:px-6 md:flex-col md:overflow-visible md:border-b-0 md:border-r md:px-0 lg:flex-row lg:overflow-x-auto lg:border-b lg:border-r-0 lg:px-8">
        {tabs.map((t) => (
          <button key={t.key} type="button" onClick={() => onSelect(t.key)} aria-current={current === t.key ? 'page' : undefined}
            className={cn('-mb-px whitespace-nowrap border-b-2 px-3 py-2 text-sm md:mb-0 md:-me-px md:border-b-0 md:border-e-2 md:text-start lg:-mb-px lg:me-0 lg:border-b-2 lg:border-e-0',
              current === t.key ? 'border-accent text-fg' : 'border-transparent text-muted hover:text-fg')}>{t.label}</button>
        ))}
      </nav>
      <span aria-hidden data-testid="tabs-fade-left" className={cn('pointer-events-none absolute inset-y-0 left-0 w-8 bg-gradient-to-r from-bg to-transparent transition-opacity md:hidden lg:hidden', fade.left ? 'opacity-100' : 'opacity-0')} />
      <span aria-hidden data-testid="tabs-fade-right" className={cn('pointer-events-none absolute inset-y-0 right-0 w-8 bg-gradient-to-l from-bg to-transparent transition-opacity md:hidden lg:hidden', fade.right ? 'opacity-100' : 'opacity-0')} />
    </div>
  );
}
