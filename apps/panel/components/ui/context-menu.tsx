'use client';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { LucideIcon } from 'lucide-react';
import { cn } from '@/lib/utils';

export type MenuItem =
  | { separator: true }
  | { label: string; icon?: LucideIcon; hint?: string; danger?: boolean; disabled?: boolean; onSelect: () => void };

/** A right-click / "⋯" menu at a screen position. Arrow keys move, Enter selects, Esc or an outside click closes. */
export function ContextMenu({ x, y, items, onClose, label }: { x: number; y: number; items: MenuItem[]; onClose: () => void; label: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: x, top: y });
  const actionable = items.map((it, i) => ({ it, i })).filter((r) => !('separator' in r.it) && !r.it.disabled).map((r) => r.i);
  const [active, setActive] = useState<number>(actionable[0] ?? -1);

  useLayoutEffect(() => {
    const el = ref.current; if (!el) return;
    const r = el.getBoundingClientRect();
    setPos({ left: Math.max(4, Math.min(x, window.innerWidth - r.width - 4)), top: Math.max(4, Math.min(y, window.innerHeight - r.height - 4)) });
  }, [x, y]);
  useEffect(() => {
    ref.current?.focus();
    const away = (e: Event) => { if (!ref.current?.contains(e.target as Node)) onClose(); };
    const close = () => onClose();
    document.addEventListener('pointerdown', away, true);
    window.addEventListener('blur', close); window.addEventListener('resize', close); window.addEventListener('scroll', close, true);
    return () => { document.removeEventListener('pointerdown', away, true); window.removeEventListener('blur', close); window.removeEventListener('resize', close); window.removeEventListener('scroll', close, true); };
  }, [onClose]);

  const move = (d: 1 | -1) => {
    if (actionable.length === 0) return;
    const at = actionable.indexOf(active);
    setActive(actionable[(at + d + actionable.length) % actionable.length] ?? -1);
  };
  const choose = (i: number) => { const it = items[i]; if (it && !('separator' in it) && !it.disabled) { onClose(); it.onSelect(); } };

  return (
    <div ref={ref} role="menu" aria-label={label} tabIndex={-1} style={{ left: pos.left, top: pos.top }}
      onContextMenu={(e) => e.preventDefault()}
      onKeyDown={(e) => {
        if (e.key === 'ArrowDown') { e.preventDefault(); move(1); }
        else if (e.key === 'ArrowUp') { e.preventDefault(); move(-1); }
        else if (e.key === 'Home') { e.preventDefault(); setActive(actionable[0] ?? -1); }
        else if (e.key === 'End') { e.preventDefault(); setActive(actionable[actionable.length - 1] ?? -1); }
        else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); choose(active); }
        else if (e.key === 'Escape' || e.key === 'Tab') { e.preventDefault(); onClose(); }
      }}
      className="fade-in fixed z-50 min-w-[13rem] max-w-[18rem] rounded-lg border border-border bg-surface p-1 text-sm shadow-2xl outline-none">
      {items.map((it, i) => 'separator' in it ? <div key={i} role="separator" className="my-1 h-px bg-border" /> : (
        <button key={i} type="button" role="menuitem" disabled={it.disabled} aria-disabled={it.disabled}
          onMouseEnter={() => !it.disabled && setActive(i)} onClick={() => choose(i)}
          className={cn('flex w-full items-center gap-2 rounded-md px-2.5 py-1.5 text-left disabled:cursor-default disabled:opacity-40', active === i && 'bg-surface-2', it.danger && 'text-danger')}>
          {it.icon ? <it.icon size={14} aria-hidden className="shrink-0" /> : <span className="w-3.5 shrink-0" />}
          <span className="flex-1 truncate">{it.label}</span>
          {it.hint && <span className="text-xs text-muted">{it.hint}</span>}
        </button>
      ))}
    </div>
  );
}
