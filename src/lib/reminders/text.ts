// The words of a reminder notification. Shared by the server (push, worded in the
// device's language with `createTranslator`) and the desktop app (the Reminders
// namespace on the client), so both say the same thing.
import { localDateString } from './schedule';

type Translate = (key: string, values?: Record<string, string | number>) => string;

export type ReminderTextInput = {
  title: string;
  databaseName: string;
  eventAt: number;
  allDay: boolean;
  timezone: string;
  now?: number;
};

/** A notification's title and body: the card's title, then when and in which calendar. */
export function reminderText(t: Translate, locale: string, input: ReminderTextInput): { title: string; body: string } {
  const now = input.now ?? Date.now();
  const tz = input.timezone;
  const eventDay = localDateString(input.eventAt, tz);
  const today = localDateString(now, tz);
  const tomorrow = localDateString(now + 86_400_000, tz);

  const time = new Intl.DateTimeFormat(locale, { timeZone: tz, hour: '2-digit', minute: '2-digit' }).format(input.eventAt);
  const date = new Intl.DateTimeFormat(locale, { timeZone: tz, weekday: 'short', day: 'numeric', month: 'short' }).format(input.eventAt);

  let when: string;
  if (input.allDay) {
    when = eventDay === today ? t('whenToday') : eventDay === tomorrow ? t('whenTomorrow') : date;
  } else {
    when = eventDay === today
      ? t('whenTodayAt', { time })
      : eventDay === tomorrow
        ? t('whenTomorrowAt', { time })
        : t('whenDateAt', { date, time });
  }

  const title = input.title.trim() || t('untitled');
  const body = input.databaseName.trim() ? t('notificationBody', { when, database: input.databaseName.trim() }) : when;
  return { title, body };
}
