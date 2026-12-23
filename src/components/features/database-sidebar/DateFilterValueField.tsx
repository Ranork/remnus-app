'use client';
import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { Input } from '@/components/ui/input';
import { SimpleSelect } from '@/components/ui/select';
import { MAX_DATE_FILTER_DAYS, formatDateFilterValue, localToday, parseDateFilterValue } from '@/lib/dateFilters';

type Mode = 'today' | 'ago' | 'ahead' | 'exact';

/** What picking "days ago" / "days from now" starts from, before the number is changed. */
const DEFAULT_DAYS = 3;

/**
 * The day a date filter compares with: today, a number of days before or after it, or one
 * fixed date. Shared by the view's filter panel, the table's column menu and the dashboard
 * block editor, so all three write the same values (`src/lib/dateFilters.ts`).
 */
export default function DateFilterValueField({ value, onChange }: { value: string; onChange: (value: string) => void }) {
  const t = useTranslations('Database');
  // The number while it is being typed: an emptied field is not a value yet.
  const [draft, setDraft] = useState<string | null>(null);

  const parsed = parseDateFilterValue(value);
  const days = parsed?.kind === 'relative' ? parsed.days : 0;
  const mode: Mode | '' = !parsed ? '' : parsed.kind === 'exact' ? 'exact' : days < 0 ? 'ago' : days > 0 ? 'ahead' : 'today';
  const emitDays = (amount: number, direction: 'ago' | 'ahead') =>
    onChange(formatDateFilterValue({ kind: 'relative', days: direction === 'ago' ? -amount : amount }));

  const pickMode = (next: Mode) => {
    setDraft(null);
    if (next === 'today') onChange('today');
    else if (next === 'exact') onChange(localToday());
    else emitDays(Math.abs(days) || DEFAULT_DAYS, next);
  };

  return (
    <div className="flex flex-wrap items-center gap-1.5">
      {(mode === 'ago' || mode === 'ahead') && (
        <Input
          size="sm"
          type="number"
          inputMode="numeric"
          min={1}
          max={MAX_DATE_FILTER_DAYS}
          value={draft ?? String(Math.abs(days))}
          onChange={(e) => {
            setDraft(e.target.value);
            const amount = Number(e.target.value);
            if (Number.isInteger(amount) && amount >= 1 && amount <= MAX_DATE_FILTER_DAYS) emitDays(amount, mode);
          }}
          onBlur={() => setDraft(null)}
          aria-label={t('dateFilterDays')}
          className="w-16 shrink-0"
        />
      )}
      <SimpleSelect
        value={mode}
        onValueChange={(v) => pickMode(v as Mode)}
        options={[
          { value: 'today', label: t('today') },
          { value: 'ago', label: t('dateFilterDaysAgo') },
          { value: 'ahead', label: t('dateFilterDaysFromNow') },
          { value: 'exact', label: t('dateFilterExact') },
        ]}
        size="sm"
        className="min-w-0 flex-1 shrink"
      />
      {mode === 'exact' && (
        <Input
          size="sm"
          type="date"
          value={parsed?.kind === 'exact' ? parsed.date : ''}
          onChange={(e) => { if (parseDateFilterValue(e.target.value)) onChange(e.target.value); }}
          aria-label={t('dateFilterExact')}
          className="w-full basis-full scheme-dark"
        />
      )}
    </div>
  );
}
