'use client';
import { useCallback, useEffect, useState } from 'react';
import { api } from '@/lib/api';

/** How many notification entries this administrator has not read (kept fresh; changes elsewhere in the panel update it at once). */
export function useUnread(): number {
  const [n, setN] = useState(0);
  const load = useCallback(() => api<{ unread: number }>('GET', '/notifications?limit=1').then((r) => setN(r.unread), () => { /* the bell shows the error */ }), []);
  useEffect(() => {
    void load();
    const t = setInterval(() => { if (document.visibilityState === 'visible') void load(); }, 30_000);
    window.addEventListener('enderite:notifications', load);
    return () => { clearInterval(t); window.removeEventListener('enderite:notifications', load); };
  }, [load]);
  return n;
}
