import { useCallback, useRef, useSyncExternalStore } from 'react';
import { usePathname } from 'next/navigation';
import { onWindowEntry } from '@/lib/back-layer';

/**
 * Page state that lives in the URL's query string, so the browser's back/forward buttons (and a mouse's side
 * buttons) step through it instead of leaving the page. Changes are pushed as history entries.
 */
const EVENT = 'enderite:urlchange';

type Patch = Record<string, string | null | undefined>;

/** Applies `patch` to a query string: null/undefined/'' removes a key. Pure, so it can be tested. */
export function patchSearch(search: string, patch: Patch): string {
  const p = new URLSearchParams(search);
  for (const [k, v] of Object.entries(patch)) {
    if (v === null || v === undefined || v === '') p.delete(k); else p.set(k, v);
  }
  const s = p.toString();
  return s ? `?${s}` : '';
}

/** A page number from the address: anything that is not a whole number above zero is page 1. */
export function pageNumber(raw: string | null): number {
  return raw && /^[1-9]\d{0,8}$/.test(raw) ? Number(raw) : 1;
}

let watching = false;
/** The router changes the address without telling anyone (a menu link to the page you are on, for example), so its two calls are watched. */
function watchHistory() {
  if (watching) return;
  watching = true;
  for (const name of ['pushState', 'replaceState'] as const) {
    const original = window.history[name].bind(window.history);
    window.history[name] = (...args: Parameters<History['pushState']>) => {
      original(...args);
      queueMicrotask(() => window.dispatchEvent(new Event(EVENT))); // later: the router calls this while React is committing
    };
  }
}

const subscribe = (cb: () => void) => {
  watchHistory();
  window.addEventListener('popstate', cb);
  window.addEventListener(EVENT, cb);
  return () => { window.removeEventListener('popstate', cb); window.removeEventListener(EVENT, cb); };
};
const serverSnapshot = () => '';

/** Marks the history entry that opened something, so closing it can step back instead of adding one more entry. */
const OPENED = 'enderiteOpened';
const openedHere = () => (window.history.state as Record<string, string | undefined> | null)?.[OPENED];

export interface UrlParams {
  get: (name: string) => string | null;
  /** Changes some parameters and keeps the rest. */
  set: (patch: Patch, mode?: 'push' | 'replace') => void;
  /** Goes to a view that has these parameters and no others. */
  only: (params: Patch) => void;
  /** Opens something (a form, a file) that `close` closes again. */
  open: (patch: Patch) => void;
  /** Closes it: one step back when the current entry is the one that opened it, otherwise the address is corrected in place. */
  close: (...names: string[]) => void;
}

export function useUrlParams(): UrlParams {
  const path = usePathname();
  // While the browser moves to another page this one is still on screen for a moment: it must not read, or change, the other page's address.
  const last = useRef('');
  const snapshot = useCallback(() => {
    if (window.location.pathname === path) last.current = window.location.search;
    return last.current;
  }, [path]);
  const search = useSyncExternalStore(subscribe, snapshot, serverSnapshot);
  const get = useCallback((name: string) => new URLSearchParams(search).get(name), [search]);
  const go = useCallback((next: string, mode: 'push' | 'replace', opened?: string) => {
    if (window.location.pathname !== path || next === window.location.search) return;
    const url = `${window.location.pathname}${next}${window.location.hash}`;
    if (mode === 'replace') window.history.replaceState({ [OPENED]: openedHere() }, '', url); else if (onWindowEntry()) window.history.replaceState({ [OPENED]: opened }, '', url);
    else window.history.pushState({ [OPENED]: opened }, '', url);
    window.dispatchEvent(new Event(EVENT));
  }, [path]);
  const set = useCallback((patch: Patch, mode: 'push' | 'replace' = 'push') => go(patchSearch(window.location.search, patch), mode), [go]);
  const only = useCallback((params: Patch) => go(patchSearch('', params), 'push'), [go]);
  const open = useCallback((patch: Patch) => go(patchSearch(window.location.search, patch), 'push', Object.keys(patch).join()), [go]);
  const close = useCallback((...names: string[]) => {
    const p = new URLSearchParams(window.location.search);
    if (window.location.pathname !== path || !names.some((n) => p.has(n))) return;
    const opened = openedHere()?.split(',') ?? [];
    if (names.some((n) => opened.includes(n))) window.history.back();
    else go(patchSearch(window.location.search, Object.fromEntries(names.map((n) => [n, null]))), 'replace');
  }, [go, path]);
  return { get, set, only, open, close };
}

/** One view setting (a tab, a period, a node) kept in the address. The default value is left out of it. */
export function useUrlState<T extends string>(name: string, initial: T, allowed?: readonly T[]): [T, (v: T, mode?: 'push' | 'replace') => void] {
  const { get, set } = useUrlParams();
  const raw = get(name) as T | null;
  const value = raw !== null && (!allowed || allowed.includes(raw)) ? raw : initial;
  const change = useCallback((v: T, mode: 'push' | 'replace' = 'push') => set({ [name]: v === initial ? null : v }, mode), [set, name, initial]);
  return [value, change];
}

/** Something that is open or closed (a form, a dialog) kept in the address, with an optional id saying which one. Going back closes it. */
export function useUrlOpen(name: string): [string, (v: string | boolean) => void] {
  const { get, open, close } = useUrlParams();
  const change = useCallback((v: string | boolean) => { if (v) open({ [name]: v === true ? '1' : v }); else close(name); }, [open, close, name]);
  return [get(name) ?? '', change];
}
