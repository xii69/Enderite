'use client';
import { useEffect, useState } from 'react';
import { api } from '@/lib/api';
import type { NoteList } from '@/lib/notifications';

/**
 * The newest notifications, fetched once for everything on the page that shows them (the bell of the desktop and of the
 * phone layout, the phone menu's badge). One request every 30 s however many of them there are.
 */
export interface Feed { list: NoteList | null; error: string }
const EMPTY: Feed = { list: null, error: '' };
let feed: Feed = EMPTY;
const listeners = new Set<(f: Feed) => void>();
let timer: ReturnType<typeof setInterval> | undefined;
let running: Promise<void> | null = null;
let again = false;
/** Counts up when the last listener leaves: an answer asked for before that (perhaps by someone else's session) is dropped. */
let generation = 0;

const publish = (f: Feed) => { feed = f; listeners.forEach((l) => l(f)); };

/** Fetches now. A call while a fetch is under way asks for one more after it, because that one may predate the change. */
export function refreshNotifications(): Promise<void> {
  if (running) { again = true; return running; }
  const g = generation;
  const run: Promise<void> = api<NoteList>('GET', '/notifications?limit=15')
    .then((list) => { if (g === generation) publish({ list, error: '' }); }, (e: Error) => { if (g === generation) publish({ list: feed.list, error: e.message }); })
    .then(() => {
      if (g !== generation) return undefined;
      running = null;
      if (!again) return undefined;
      again = false; return refreshNotifications();
    });
  running = run;
  return run;
}

const onChange = () => void refreshNotifications(); // the Notifications page changes the same state

export function useNotificationFeed(): Feed {
  const [value, setValue] = useState(feed);
  useEffect(() => {
    listeners.add(setValue); setValue(feed);
    if (listeners.size === 1) {
      void refreshNotifications();
      timer = setInterval(() => { if (document.visibilityState === 'visible') void refreshNotifications(); }, 30_000);
      window.addEventListener('enderite:notifications', onChange);
    }
    return () => {
      listeners.delete(setValue);
      if (listeners.size) return;
      clearInterval(timer); window.removeEventListener('enderite:notifications', onChange);
      generation++; running = null; again = false; feed = EMPTY;
    };
  }, []);
  return value;
}
