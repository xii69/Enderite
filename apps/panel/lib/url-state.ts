import { useCallback, useSyncExternalStore } from 'react';

/**
 * Page state that lives in the URL's query string, so the browser's back/forward buttons (and a mouse's side
 * buttons) step through it instead of leaving the page. Changes are pushed as history entries.
 */
const EVENT = 'enderite:urlchange';

/** Applies `patch` to a query string: null/undefined/'' removes a key. Pure, so it can be tested. */
export function patchSearch(search: string, patch: Record<string, string | null | undefined>): string {
  const p = new URLSearchParams(search);
  for (const [k, v] of Object.entries(patch)) {
    if (v === null || v === undefined || v === '') p.delete(k); else p.set(k, v);
  }
  const s = p.toString();
  return s ? `?${s}` : '';
}

const subscribe = (cb: () => void) => {
  window.addEventListener('popstate', cb);
  window.addEventListener(EVENT, cb);
  return () => { window.removeEventListener('popstate', cb); window.removeEventListener(EVENT, cb); };
};
const snapshot = () => window.location.search;
const serverSnapshot = () => '';

export function useUrlParams(): { get: (name: string) => string | null; set: (patch: Record<string, string | null | undefined>, mode?: 'push' | 'replace') => void } {
  const search = useSyncExternalStore(subscribe, snapshot, serverSnapshot);
  const get = useCallback((name: string) => new URLSearchParams(search).get(name), [search]);
  const set = useCallback((patch: Record<string, string | null | undefined>, mode: 'push' | 'replace' = 'push') => {
    const next = patchSearch(window.location.search, patch);
    if (next === window.location.search) return;
    const url = `${window.location.pathname}${next}${window.location.hash}`;
    if (mode === 'replace') window.history.replaceState(null, '', url); else window.history.pushState(null, '', url);
    window.dispatchEvent(new Event(EVENT));
  }, []);
  return { get, set };
}
