// When a reminder fires. Pure functions, no database — shared by the cron, the desktop
// poll, the settings UI and `npm run test:reminders`.
//
// A date value in Remnus carries no time zone: a date column holds "2026-12-10", a
// datetime column "2026-12-10T14:30" (a range is "start/end"; only the start counts).
// Both are wall-clock times in the zone of the person reading them, so a reminder is
// worked out in the zone saved on its rule. A date-only value counts as 09:00 that day.
// A value an agent wrote with an explicit zone ("…Z", "…+03:00") is an exact instant.

/** The time of day a date-only value is reminded at, in the rule's zone. */
export const ALL_DAY_HOUR = 9;

/** "Remind me" choices for a datetime column, in minutes before the time. */
export const DATETIME_OFFSETS = [0, 5, 15, 30, 60, 120, 1440] as const;
/** "Remind me" choices for a date column: 09:00 on the day, or that many days before. */
export const DATE_OFFSETS = [0, 1440, 2880, 10080] as const;

export const DEFAULT_DATETIME_OFFSET = 15;
export const DEFAULT_DATE_OFFSET = 0;

/** How late a reminder may still go out (a cron run that came late, an app opened later). */
export const DELIVERY_LOOKBACK_MS = 30 * 60 * 1000;

export function offsetsFor(columnType: string): readonly number[] {
  return columnType === 'datetime' ? DATETIME_OFFSETS : DATE_OFFSETS;
}

export function isAllowedOffset(columnType: string, offset: number): boolean {
  return offsetsFor(columnType).includes(offset);
}

/** Longest "before" any column type offers — bounds the card reminder scan. */
export const MAX_OFFSET_MINUTES = Math.max(...DATETIME_OFFSETS, ...DATE_OFFSETS);

type SchemaColumn = { id: string; type?: string };

/**
 * The date column a card reminder counts from: the one already on the person's card
 * reminder, else the column their calendar reminder is on, else the calendar the card was
 * opened from (`preferred`), else the database's first date/datetime column. Null when the
 * database has no date column at all (no card reminder can be offered).
 */
export function pickReminderColumn(
  schema: readonly SchemaColumn[],
  opts: { cardColumnId?: string | null; ruleColumnIds?: readonly string[]; preferred?: string | null } = {},
): SchemaColumn | null {
  const dateCols = schema.filter((c) => c.type === 'date' || c.type === 'datetime');
  const byId = (id?: string | null) => (id ? dateCols.find((c) => c.id === id) ?? null : null);
  return (
    byId(opts.cardColumnId)
    ?? (opts.ruleColumnIds ?? []).map((id) => byId(id)).find((c) => c !== null)
    ?? byId(opts.preferred)
    ?? dateCols[0]
    ?? null
  );
}

export function isValidTimeZone(tz: unknown): tz is string {
  if (typeof tz !== 'string' || tz.length === 0 || tz.length > 64) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

type Parts = { year: number; month: number; day: number; hour: number; minute: number };

const partFormatters = new Map<string, Intl.DateTimeFormat>();
function partsFormatter(tz: string): Intl.DateTimeFormat {
  let f = partFormatters.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      hourCycle: 'h23',
      year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
    });
    partFormatters.set(tz, f);
  }
  return f;
}

/** The wall clock in `tz` at `instant`. */
export function wallClockAt(instant: number, tz: string): Parts {
  const out: Record<string, number> = {};
  for (const p of partsFormatter(tz).formatToParts(new Date(instant))) {
    if (p.type !== 'literal') out[p.type] = Number(p.value);
  }
  return { year: out.year, month: out.month, day: out.day, hour: out.hour === 24 ? 0 : out.hour, minute: out.minute };
}

/** How far `tz` is ahead of UTC at `instant`, in ms. */
function zoneOffsetAt(instant: number, tz: string): number {
  const w = wallClockAt(instant, tz);
  const asUtc = Date.UTC(w.year, w.month - 1, w.day, w.hour, w.minute);
  return asUtc - Math.floor(instant / 60000) * 60000;
}

/**
 * The instant a wall-clock time in `tz` happens. A time skipped by a DST jump lands just
 * after the gap; a repeated hour resolves to its first occurrence.
 */
export function zonedToInstant(p: Parts, tz: string): number {
  const guess = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute);
  const day = 86_400_000;
  // The zone's offset a day either side of the moment: equal on almost every day, the
  // two sides of a DST change otherwise.
  const before = zoneOffsetAt(guess - day, tz);
  const after = zoneOffsetAt(guess + day, tz);
  const matches = [guess - before, guess - after].filter((c) => {
    const w = wallClockAt(c, tz);
    return w.year === p.year && w.month === p.month && w.day === p.day && w.hour === p.hour && w.minute === p.minute;
  });
  if (matches.length > 0) return Math.min(...matches);
  // Skipped by a spring-forward jump: read with the offset from before the jump, which
  // lands the same distance past the gap.
  return guess - before;
}

/** "YYYY-MM-DD" of `instant` in `tz` — the form a date value's first ten characters take. */
export function localDateString(instant: number, tz: string): string {
  const w = wallClockAt(instant, tz);
  return `${w.year}-${String(w.month).padStart(2, '0')}-${String(w.day).padStart(2, '0')}`;
}

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const DATETIME_RE = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})/;
const EXPLICIT_ZONE_RE = /(Z|[+-]\d{2}:?\d{2})$/;

export type ParsedEvent = { at: number; allDay: boolean };

/**
 * When a cell's value happens, in `tz`. Null for an empty or unreadable value. A
 * datetime column holding a bare date (a card dropped on a day) counts as all-day.
 */
export function parseEventTime(value: unknown, tz: string): ParsedEvent | null {
  if (typeof value !== 'string') return null;
  const start = value.split('/')[0]?.trim();
  if (!start) return null;

  const dt = DATETIME_RE.exec(start);
  if (dt) {
    if (EXPLICIT_ZONE_RE.test(start)) {
      const at = Date.parse(start);
      return Number.isNaN(at) ? null : { at, allDay: false };
    }
    const [, y, mo, d, h, mi] = dt.map(Number);
    if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59) return null;
    return { at: zonedToInstant({ year: y, month: mo, day: d, hour: h, minute: mi }, tz), allDay: false };
  }

  const date = DATE_RE.exec(start);
  if (date) {
    const [, y, mo, d] = date.map(Number);
    if (mo < 1 || mo > 12 || d < 1 || d > 31) return null;
    return { at: zonedToInstant({ year: y, month: mo, day: d, hour: ALL_DAY_HOUR, minute: 0 }, tz), allDay: true };
  }
  return null;
}

/** When the reminder for `event` goes out. */
export function fireTimeOf(event: ParsedEvent, offsetMinutes: number): number {
  return event.at - offsetMinutes * 60_000;
}

/**
 * The span of date strings (first ten characters of a value) that can hold an event
 * whose reminder fires in (from, to] — a cheap SQL prefilter; the exact check is
 * `fireTimeOf`. Padded a day each side so neither zones nor 09:00 can push one out.
 */
export function candidateDateRange(from: number, to: number, offsetMinutes: number, tz: string): { lo: string; hi: string } {
  const day = 86_400_000;
  const offset = offsetMinutes * 60_000;
  return {
    lo: localDateString(from + offset - day, tz),
    hi: localDateString(to + offset + day, tz),
  };
}

/**
 * Whether a reminder firing at `fireAt` is due on a check made at `now`: it has come,
 * it is not older than the lookback, and it is not from before the rule existed (a new
 * rule does not fire for everything of the last half hour).
 */
export function isDue(fireAt: number, now: number, ruleCreatedAt: number): boolean {
  return fireAt <= now && fireAt > now - DELIVERY_LOOKBACK_MS && fireAt >= ruleCreatedAt;
}

type Translate = (key: string, values?: Record<string, string | number>) => string;

/** A "remind me" choice in words (the `Reminders` namespace). */
export function offsetLabel(t: Translate, columnType: string, offsetMinutes: number): string {
  if (columnType === 'datetime') {
    if (offsetMinutes === 0) return t('atTime');
    if (offsetMinutes < 60) return t('minutesBefore', { count: offsetMinutes });
    if (offsetMinutes < 1440) return t('hoursBefore', { count: offsetMinutes / 60 });
    return t('dayBefore');
  }
  if (offsetMinutes === 0) return t('onTheDay');
  if (offsetMinutes === 1440) return t('dayBeforeAt9');
  if (offsetMinutes === 10080) return t('weekBeforeAt9');
  return t('daysBeforeAt9', { count: Math.round(offsetMinutes / 1440) });
}
