'use client';

import { useEffect, useRef } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { reminderText } from '@/lib/reminders/text';
import { deviceTimeZone, REMINDERS_CHANGED_EVENT } from '@/lib/pwa/push';
import { desktopRemindersEnabled, ensureDesktopPermission, isTauriShell, showDesktopNotification } from '@/lib/pwa/desktopNotifications';

type DueItem = {
  id: string;
  title: string;
  databaseName: string;
  eventAt: number;
  allDay: boolean;
  timezone: string;
  url: string;
};

/** With a rule: once a minute. Without: rarely, in case one is made in another window. */
const POLL_WITH_RULES_MS = 60_000;
const POLL_WITHOUT_RULES_MS = 10 * 60_000;
const FIRST_POLL_DELAY_MS = 5_000;

/**
 * Desktop-only reminder notifications. The desktop WebView cannot take Web Push, so while
 * the app runs (it hides to the tray instead of quitting) this asks /api/reminders/due and
 * shows each due reminder as a system notification through the Tauri plugin. The server
 * claims what it returns for the 'desktop' channel, so nothing shows twice. Renders nothing.
 */
export default function DesktopReminders() {
  const t = useTranslations('Reminders');
  const locale = useLocale();
  // Read at notification time, so a language switch neither restarts the poll nor is missed.
  const words = useRef({ t, locale });
  useEffect(() => {
    words.current = { t, locale };
  }, [t, locale]);

  useEffect(() => {
    if (!isTauriShell()) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stopped = false;
    let permissionAsked = false;

    async function poll() {
      let next = POLL_WITHOUT_RULES_MS;
      try {
        if (desktopRemindersEnabled()) {
          const res = await fetch(`/api/reminders/due?tz=${encodeURIComponent(deviceTimeZone())}`, {
            cache: 'no-store',
            credentials: 'same-origin',
          });
          // Signed out or a project window: stop until the next page load.
          if (res.status === 401) return;
          const data = res.ok && res.headers.get('content-type')?.includes('application/json')
            ? ((await res.json()) as { hasRules: boolean; reminders: DueItem[] })
            : null;
          if (data?.hasRules) next = POLL_WITH_RULES_MS;
          if (data?.reminders.length) {
            if (!permissionAsked) {
              permissionAsked = true;
              await ensureDesktopPermission();
            }
            for (const item of data.reminders) {
              const { t: translate, locale: lang } = words.current;
              const text = reminderText(translate as unknown as Parameters<typeof reminderText>[0], lang, item);
              await showDesktopNotification(text.title, text.body);
            }
          }
        }
      } catch {
        // Offline or the server hiccuped: try again on the next tick.
        next = POLL_WITH_RULES_MS;
      }
      if (!stopped) timer = setTimeout(poll, next);
    }

    function pollSoon() {
      if (timer) clearTimeout(timer);
      timer = setTimeout(poll, 1_000);
    }

    timer = setTimeout(poll, FIRST_POLL_DELAY_MS);
    window.addEventListener(REMINDERS_CHANGED_EVENT, pollSoon);
    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
      window.removeEventListener(REMINDERS_CHANGED_EVENT, pollSoon);
    };
  }, []);

  return null;
}
