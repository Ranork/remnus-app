'use client';

import { useSyncExternalStore } from 'react';
import { localToday, todayInTimeZone } from '@/lib/dateFilters';

/**
 * Today on this device (`YYYY-MM-DD`), re-rendering when the day changes — a desktop
 * widget or a tab can stay open for days. Checked once a minute instead of with one timer
 * aimed at midnight: such a timer runs late after the computer has slept.
 */
const CHECK_MS = 60_000;
const listeners = new Set<() => void>();
let timer: ReturnType<typeof setInterval> | null = null;

const notify = () => listeners.forEach((listener) => listener());

function subscribe(listener: () => void) {
  listeners.add(listener);
  if (!timer) {
    timer = setInterval(notify, CHECK_MS);
    window.addEventListener('focus', notify);
    document.addEventListener('visibilitychange', notify);
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size || !timer) return;
    clearInterval(timer);
    timer = null;
    window.removeEventListener('focus', notify);
    document.removeEventListener('visibilitychange', notify);
  };
}

const getSnapshot = () => localToday();
// The server does not know the device's zone: both sides start from the UTC day, so the
// markup hydrates cleanly, and the device's own day follows right after.
const getServerSnapshot = () => todayInTimeZone(null);

export function useToday(): string {
  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
}
