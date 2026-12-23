import type { FilterOperator } from '@/lib/types/views';

/**
 * Date filters that move with the calendar ("from 3 days ago"). Pure — no React, no
 * database — because the same rules run in a database view (client) and in a dashboard
 * (server); see `tableFilters.ts`.
 *
 * A filter's value is a string, stored as the user meant it and resolved to a day only
 * when rows are filtered: `today` · `today-3` · `today+30` · `YYYY-MM-DD`. "Today" is the
 * caller's: a view uses the device's day (`useToday`), a dashboard the reader's time zone.
 * Days are compared as `YYYY-MM-DD` strings; date values carry no time zone.
 */

export type DateFilterOperator = Extract<FilterOperator, 'on' | 'on_or_after' | 'on_or_before'>;

export const DATE_FILTER_OPERATORS: readonly DateFilterOperator[] = ['on_or_after', 'on_or_before', 'on'];

export function isDateFilterOperator(operator: string): operator is DateFilterOperator {
  return (DATE_FILTER_OPERATORS as readonly string[]).includes(operator);
}

export function isDateColumnType(type: unknown): boolean {
  return type === 'date' || type === 'datetime';
}

export type DateFilterValue = { kind: 'relative'; days: number } | { kind: 'exact'; date: string };

/** Ten years either way: far enough for any plan, short enough to stay a real date. */
export const MAX_DATE_FILTER_DAYS = 3650;

const RELATIVE_RE = /^today(?:([+-])(\d{1,4}))?$/;
const YMD_RE = /^(\d{4})-(\d{2})-(\d{2})/;

/** The leading `YYYY-MM-DD` of a stored date value, when it names a real day. */
export function dayOf(value: string): string | null {
  const m = YMD_RE.exec(value);
  if (!m) return null;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return d.toISOString().slice(0, 10) === m[0] ? m[0] : null;
}

export function addDaysToDay(day: string, days: number): string {
  const [y, m, d] = day.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

export function parseDateFilterValue(value: string | null | undefined): DateFilterValue | null {
  const text = (value ?? '').trim();
  const relative = RELATIVE_RE.exec(text);
  if (relative) {
    const amount = Number(relative[2] ?? 0);
    if (amount > MAX_DATE_FILTER_DAYS) return null;
    return { kind: 'relative', days: relative[1] === '-' && amount ? -amount : amount };
  }
  const date = dayOf(text);
  return date && date === text ? { kind: 'exact', date } : null;
}

export function formatDateFilterValue(value: DateFilterValue): string {
  if (value.kind === 'exact') return value.date;
  if (value.days === 0) return 'today';
  return `today${value.days > 0 ? '+' : ''}${value.days}`;
}

/** The day a filter value means today, or null when there is nothing to compare with yet. */
export function resolveDateFilterDay(value: string | null | undefined, today: string): string | null {
  const parsed = parseDateFilterValue(value);
  if (!parsed) return null;
  return parsed.kind === 'exact' ? parsed.date : addDaysToDay(today, parsed.days);
}

/**
 * Whether a row's date passes. A multi-day value (`start/end`) counts for every day it
 * covers, so something that began last week and is still running is not "past".
 */
export function matchesDateFilter(raw: unknown, operator: DateFilterOperator, day: string): boolean {
  if (typeof raw !== 'string') return false;
  const [rawStart, rawEnd] = raw.split('/');
  const start = dayOf(rawStart);
  if (!start) return false;
  const last = rawEnd ? dayOf(rawEnd) : null;
  const end = last && last > start ? last : start;
  if (operator === 'on_or_after') return end >= day;
  if (operator === 'on_or_before') return start <= day;
  return start <= day && end >= day;
}

/**
 * The date a row created under these filters (all on one column) should start with, so it
 * does not vanish the moment it is added: today when the filters allow it, otherwise the
 * nearest day they do. Null when no date filter applies or none can satisfy them all.
 */
export function defaultDayForFilters(
  filters: { operator: string; value?: string }[],
  today: string,
): string | null {
  let from: string | null = null;
  let to: string | null = null;
  for (const f of filters) {
    if (!isDateFilterOperator(f.operator)) continue;
    const day = resolveDateFilterDay(f.value, today);
    if (!day) continue;
    if (f.operator !== 'on_or_before' && (!from || day > from)) from = day;
    if (f.operator !== 'on_or_after' && (!to || day < to)) to = day;
  }
  if (!from && !to) return null;
  if (from && to && from > to) return null;
  if (from && today < from) return from;
  if (to && today > to) return to;
  return today;
}

/** True when a filter's meaning changes from one day to the next. */
export function isRelativeDateFilter(filter: { operator: string; value?: string }): boolean {
  return isDateFilterOperator(filter.operator) && parseDateFilterValue(filter.value)?.kind === 'relative';
}

/** The operator and value a new filter on this kind of column starts with. */
export function newFilterFor(columnType: unknown): { operator: FilterOperator; value: string } {
  return isDateColumnType(columnType) ? { operator: 'on_or_after', value: 'today' } : { operator: 'contains', value: '' };
}

/** What changes when a filter's operator does: a date operator needs a date to compare with. */
export function changeOperator(
  filter: { value?: string },
  operator: FilterOperator,
): { operator: FilterOperator; value: string } {
  const value = filter.value ?? '';
  if (isDateFilterOperator(operator)) return { operator, value: parseDateFilterValue(value) ? value : 'today' };
  // `today-3` means nothing to a text comparison.
  return { operator, value: parseDateFilterValue(value)?.kind === 'relative' ? '' : value };
}

/** The current day (`YYYY-MM-DD`) in an IANA time zone; UTC when the zone is unknown. */
export function todayInTimeZone(timeZone: string | null | undefined, now: Date = new Date()): string {
  if (timeZone) {
    try {
      const parts = new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(now);
      const part = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
      const day = dayOf(`${part('year')}-${part('month')}-${part('day')}`);
      if (day) return day;
    } catch {
      // Not a zone this runtime knows.
    }
  }
  return now.toISOString().slice(0, 10);
}

/** The current day on this machine's clock. */
export function localToday(now: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}
