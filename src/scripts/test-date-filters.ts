/**
 * Regression check for date filters (`src/lib/dateFilters.ts`, applied by
 * `src/lib/tableFilters.ts`). No database.
 *
 *   npm run test:date-filters
 */
import {
  addDaysToDay,
  changeOperator,
  defaultDayForFilters,
  formatDateFilterValue,
  parseDateFilterValue,
  resolveDateFilterDay,
  todayInTimeZone,
} from '@/lib/dateFilters';
import { applyFilters, type FilterSpec } from '@/lib/tableFilters';

let passed = 0;
const failures: string[] = [];
function eq(label: string, actual: unknown, expected: unknown) {
  if (JSON.stringify(actual) === JSON.stringify(expected)) {
    passed += 1;
    console.log(`  ok   ${label}`);
  } else {
    failures.push(label);
    console.log(`  FAIL ${label} — got ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}`);
  }
}

const TODAY = '2026-12-23';
const DATES = [
  '2026-12-19', '2026-12-20', '2026-12-21T09:00', '2026-12-23', '2026-12-23T23:59',
  '2026-12-10/2026-12-25', '2026-12-10/2026-12-12', '2027-01-04', '', null, 'someday',
];
const rows = DATES.map((d) => ({ properties: { d } as Record<string, unknown> }));
const f = (operator: FilterSpec['operator'], value?: string): FilterSpec => ({ columnId: 'd', operator, value });
const shown = (...filters: FilterSpec[]) => applyFilters(rows, filters, TODAY).map((r) => r.properties.d);

console.log('values:');
for (const v of ['today', 'today-3', 'today+30', '2026-12-23']) eq(`${v} round-trips`, formatDateFilterValue(parseDateFilterValue(v)!), v);
eq('today-0 is today', formatDateFilterValue(parseDateFilterValue('today-0')!), 'today');
for (const v of ['', 'tomorrow', 'today-', 'today-9999', '2026-02-30', '2026-12', '23.12.2026', '2026-12-23T10:00']) {
  eq(`"${v}" is no date value`, parseDateFilterValue(v), null);
}
eq('counts back over a month edge', resolveDateFilterDay('today-3', '2027-01-01'), '2026-12-29');
eq('counts over a leap day', addDaysToDay('2028-02-28', 2), '2028-03-01');

console.log('rows:');
eq('from 3 days ago: recent, future and still-running', shown(f('on_or_after', 'today-3')), [
  '2026-12-20', '2026-12-21T09:00', '2026-12-23', '2026-12-23T23:59', '2026-12-10/2026-12-25', '2027-01-04',
]);
eq('until today: a range counts from its start', shown(f('on_or_before', 'today')), [
  '2026-12-19', '2026-12-20', '2026-12-21T09:00', '2026-12-23', '2026-12-23T23:59', '2026-12-10/2026-12-25', '2026-12-10/2026-12-12',
]);
eq('on today: with a time, and inside a range', shown(f('on', 'today')), ['2026-12-23', '2026-12-23T23:59', '2026-12-10/2026-12-25']);
eq('two filters make a window', shown(f('on_or_after', 'today-3'), f('on_or_before', 'today-1')), [
  '2026-12-20', '2026-12-21T09:00', '2026-12-10/2026-12-25',
]);
eq('an exact date', shown(f('on_or_after', '2027-01-01')), ['2027-01-04']);
eq('no value yet: not applied', shown(f('on_or_after', '')).length, rows.length);
eq('the next day the same filter moves on', applyFilters(rows, [f('on_or_after', 'today-3')], '2026-12-24').some((r) => r.properties.d === '2026-12-20'), false);
eq('text filters still work', shown(f('contains', '2027')), ['2027-01-04']);

console.log('new rows:');
eq('today when the filter allows it', defaultDayForFilters([f('on_or_after', 'today-3')], TODAY), TODAY);
eq('the first day of a future window', defaultDayForFilters([f('on_or_after', 'today+7')], TODAY), '2026-12-30');
eq('the last day of a past window', defaultDayForFilters([f('on_or_before', 'today-7')], TODAY), '2026-12-16');
eq('the exact day', defaultDayForFilters([f('on', '2027-02-01')], TODAY), '2027-02-01');
eq('an impossible window gives no date', defaultDayForFilters([f('on_or_after', 'today+2'), f('on_or_before', 'today-2')], TODAY), null);
eq('no date filter, no date', defaultDayForFilters([f('is_not_empty')], TODAY), null);

console.log('changing the operator:');
eq('text → date starts at today', changeOperator({ value: '2026-1' }, 'on'), { operator: 'on', value: 'today' });
eq('date → date keeps the day', changeOperator({ value: 'today-3' }, 'on_or_before'), { operator: 'on_or_before', value: 'today-3' });
eq('date → text drops the token', changeOperator({ value: 'today-3' }, 'contains'), { operator: 'contains', value: '' });

console.log('time zones:');
const lateEvening = new Date('2026-12-22T21:30:00Z');
eq('Istanbul is already on the next day', todayInTimeZone('Europe/Istanbul', lateEvening), '2026-12-23');
eq('no zone: UTC', todayInTimeZone(null, lateEvening), '2026-12-22');
eq('a made-up zone: UTC', todayInTimeZone('Not/AZone', lateEvening), '2026-12-22');

console.log(`\n${passed} passed, ${failures.length} failed`);
if (failures.length) process.exit(1);
