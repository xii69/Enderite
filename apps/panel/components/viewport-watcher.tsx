'use client';
import { useEffect } from 'react';
import { keyboardOpen } from '@/lib/viewport';

/** Marks the page with data-kb while the on-screen keyboard is open, so bars fixed to the bottom can step aside (see globals.css). */
export function ViewportWatcher() {
  useEffect(() => {
    let max = window.innerHeight;
    const update = () => {
      max = Math.max(max, window.innerHeight);
      const a = document.activeElement;
      const textFocused = !!a && (a.tagName === 'TEXTAREA' || (a.tagName === 'INPUT' && !['checkbox', 'radio', 'button', 'submit', 'file', 'range'].includes((a as HTMLInputElement).type)) || (a as HTMLElement).isContentEditable);
      const vv = window.visualViewport;
      const open = keyboardOpen({ innerHeight: window.innerHeight, vvHeight: vv?.height ?? window.innerHeight, vvTop: vv?.offsetTop ?? 0, maxInnerHeight: max, textFocused, coarse: window.matchMedia('(pointer: coarse)').matches });
      if (open) document.documentElement.dataset.kb = '1'; else delete document.documentElement.dataset.kb;
    };
    const events = ['focusin', 'focusout', 'resize'] as const;
    for (const e of events) window.addEventListener(e, update);
    window.visualViewport?.addEventListener('resize', update);
    return () => { for (const e of events) window.removeEventListener(e, update); window.visualViewport?.removeEventListener('resize', update); delete document.documentElement.dataset.kb; };
  }, []);
  return null;
}
