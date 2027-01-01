'use client';
import React, { useLayoutEffect, useRef } from 'react';
import { Plus } from 'lucide-react';
import { cn } from '@/lib/cn';

// The calendar on a phone (Mobile PWA phase 2, F11): the period as a list of days, one
// under the other, instead of a seven-column grid that showed three or four days at a
// time and cut every title at ten characters. Days with cards list them in full; the
// others shrink to one line that still has its "+". It opens on today. A desktop widget's
// list layout is the same list, `dense` and with only the days that have cards.
//
// Layout only — the cards themselves (and what a tap or the menu does) come from
// CalendarView through `renderCard`, so the board's card language stays in one place.

export interface AgendaDay {
  date: Date;
  /** YYYY-MM-DD, the value a new card on this day gets. */
  dayStr: string;
  pages: Array<{ id: string }>;
}

export default function CalendarAgenda({
  days,
  todayStr,
  locale,
  todayLabel,
  addLabel,
  emptyLabel,
  dense = false,
  onCreate,
  renderCard,
}: {
  days: AgendaDay[];
  todayStr: string;
  locale: string;
  todayLabel: string;
  addLabel: string;
  /** Shown when there is no day to list. */
  emptyLabel: string;
  /** Mouse-sized rows (a desktop widget); a touch screen keeps the finger-sized ones. */
  dense?: boolean;
  /** Absent for a Viewer. */
  onCreate?: (dayStr: string) => void;
  renderCard: (page: any, dayStr: string) => React.ReactNode;
}) {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const firstDay = days[0]?.dayStr;

  // Open on today when it is in the period, else at the top; again on every period change.
  useLayoutEffect(() => {
    const container = scrollRef.current;
    if (!container) return;
    const today = container.querySelector<HTMLElement>('[data-agenda-today]');
    container.scrollTop = today ? today.offsetTop : 0;
  }, [firstDay]);

  const dayFormat = new Intl.DateTimeFormat(locale, { weekday: 'long', day: 'numeric', month: 'long' });

  return (
    <div ref={scrollRef} className="relative flex-1 min-h-0 overflow-y-auto overflow-x-hidden overscroll-contain pb-6">
      {days.length === 0 && <p className="px-2 py-6 text-center text-ui text-fg-3">{emptyLabel}</p>}
      <ol className="flex flex-col">
        {days.map(({ date, dayStr, pages }) => {
          const isToday = dayStr === todayStr;
          const isPast = dayStr < todayStr;
          const isWeekend = date.getDay() === 0 || date.getDay() === 6;
          const label = dayFormat.format(date);
          return (
            <li
              key={dayStr}
              data-agenda-day={dayStr}
              data-agenda-today={isToday ? '' : undefined}
              className={cn('border-b border-line', pages.length > 0 && (dense ? 'pb-2' : 'pb-3'))}
            >
              <div className={cn('flex items-center gap-2.5', dense ? 'min-h-8 pointer-coarse:min-h-11' : 'min-h-11')}>
                <span
                  aria-hidden
                  className={cn(
                    'inline-flex size-7 shrink-0 items-center justify-center rounded-full text-xs font-medium tabular-nums',
                    isToday ? 'bg-signal font-semibold text-signal-fg' : isPast || isWeekend ? 'text-fg-4' : 'text-fg-2',
                  )}
                >
                  {date.getDate()}
                </span>
                <h4
                  aria-current={isToday ? 'date' : undefined}
                  className={cn(
                    'min-w-0 flex-1 truncate text-sm',
                    isToday ? 'font-semibold text-fg' : pages.length > 0 && !isPast ? 'font-medium text-fg-2' : 'text-fg-3',
                  )}
                >
                  {label.charAt(0).toLocaleUpperCase(locale) + label.slice(1)}
                </h4>
                {isToday && (
                  <span className="shrink-0 rounded-full bg-signal-soft px-2 py-0.5 text-2xs font-semibold text-signal-text">
                    {todayLabel}
                  </span>
                )}
                {onCreate && (
                  <button
                    type="button"
                    onClick={() => onCreate(dayStr)}
                    aria-label={`${addLabel}: ${label}`}
                    title={addLabel}
                    className={cn(
                      'flex shrink-0 cursor-pointer items-center justify-center rounded-control text-fg-3 transition-colors hover:bg-hover hover:text-fg active:bg-hover',
                      dense ? 'mr-1 size-7 pointer-coarse:-mr-1.5 pointer-coarse:size-11' : '-mr-1.5 size-11',
                    )}
                  >
                    <Plus size={18} />
                  </button>
                )}
              </div>
              {pages.length > 0 && (
                <div className={cn('flex flex-col', dense ? 'gap-1 pl-2' : 'gap-2 pl-9.5')}>
                  {pages.map((page) => (
                    <React.Fragment key={page.id}>{renderCard(page, dayStr)}</React.Fragment>
                  ))}
                </div>
              )}
            </li>
          );
        })}
      </ol>
    </div>
  );
}
