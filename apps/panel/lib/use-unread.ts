'use client';
import { useNotificationFeed } from '@/lib/notification-feed';

/** How many notification entries this administrator has not read (kept fresh; changes elsewhere in the panel update it at once). */
export function useUnread(): number {
  return useNotificationFeed().list?.unread ?? 0;
}
