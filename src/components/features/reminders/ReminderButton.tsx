'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Bell, BellRing } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Tooltip } from '@/components/ui/tooltip';
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { toast } from '@/components/ui/toast';
import { setMyReminder } from '@/lib/actions/reminders';
import { offsetLabel, offsetsFor } from '@/lib/reminders/schedule';
import { currentPushSubscription, deviceTimeZone, REMINDERS_CHANGED_EVENT } from '@/lib/pwa/push';
import { desktopRemindersEnabled, isTauriShell } from '@/lib/pwa/desktopNotifications';

/** Whether this device will actually show a reminder (push subscribed, or the desktop app). */
async function deviceWillNotify(): Promise<boolean> {
  if (isTauriShell()) return desktopRemindersEnabled();
  return !!(await currentPushSubscription().catch(() => null));
}

/**
 * The calendar's bell: the person's own "remind me of every card" on the calendar's date
 * column. `offset` is the current choice (null = off, undefined = not loaded yet); it
 * comes with the calendar's recurrence load, so the bell costs no read of its own.
 */
export default function ReminderButton({
  databaseId,
  databaseName,
  column,
  offset,
  onChange,
}: {
  databaseId: string;
  databaseName: string;
  column: { id: string; type: string };
  offset: number | null | undefined;
  onChange: (offset: number | null) => void;
}) {
  const t = useTranslations('Reminders');
  const [saving, setSaving] = useState(false);
  const on = typeof offset === 'number';
  const label = on ? t('calendarButtonOn', { when: offsetLabel(t, column.type, offset) }) : t('calendarButton');

  async function choose(next: number | null) {
    if (saving || next === (offset ?? null)) return;
    const previous = offset ?? null;
    onChange(next);
    setSaving(true);
    try {
      await setMyReminder({ databaseId, columnId: column.id, offsetMinutes: next, timezone: deviceTimeZone() });
      window.dispatchEvent(new Event(REMINDERS_CHANGED_EVENT));
      if (next === null) {
        toast({ title: t('removedToast', { database: databaseName }) });
      } else {
        const ready = await deviceWillNotify();
        toast({
          title: t('savedToast', { database: databaseName }),
          description: ready ? undefined : t('enableHint'),
          tone: 'success',
          timeout: ready ? undefined : 8000,
        });
      }
    } catch {
      onChange(previous);
      toast({ title: t('saveFailed'), tone: 'error' });
    } finally {
      setSaving(false);
    }
  }

  return (
    <DropdownMenu>
      <Tooltip content={label}>
        <DropdownMenuTrigger
          render={
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={label}
              className="pointer-coarse:size-11 data-popup-open:bg-hover data-popup-open:text-fg"
            />
          }
        >
          {on ? <BellRing className="text-signal-text" /> : <Bell />}
        </DropdownMenuTrigger>
      </Tooltip>
      <DropdownMenuContent align="end" className="w-64">
        {/* A GroupLabel must sit inside a Menu.Group — Base UI throws when the menu opens otherwise. */}
        <DropdownMenuGroup>
          <DropdownMenuLabel>{t('menuTitle')}</DropdownMenuLabel>
          <DropdownMenuCheckboxItem checked={!on} closeOnClick onCheckedChange={() => choose(null)}>
            {t('off')}
          </DropdownMenuCheckboxItem>
          {offsetsFor(column.type).map((minutes) => (
            <DropdownMenuCheckboxItem
              key={minutes}
              checked={offset === minutes}
              closeOnClick
              onCheckedChange={() => choose(minutes)}
            >
              {offsetLabel(t, column.type, minutes)}
            </DropdownMenuCheckboxItem>
          ))}
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        <p className="px-2.5 pt-1 pb-1.5 text-xs leading-relaxed text-fg-3">{t('menuHint')}</p>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
