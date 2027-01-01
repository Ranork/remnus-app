/**
 * Desktop widgets: what a widget's `/widget/<id>?…` query means, and which app paths a
 * widget may ask the main window to open, and its opacity (src/lib/desktop/widgetTarget.ts). The shell
 * checks the same characters in Rust (src-tauri/src/widgets.rs); the main window
 * navigates only on `APP_HREF_RE`. Pure — no database.
 *
 *   npm run test:widget-target
 */
import assert from 'node:assert/strict';
import { APP_HREF_RE, appHrefOf, parseWidgetOpacity, parseWidgetTarget, widgetPath, widgetQuery } from '@/lib/desktop/widgetTarget';

let passed = 0;
const check = (label: string, actual: unknown, expected: unknown) => {
  assert.deepEqual(actual, expected, `${label}: got ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}`);
  passed++;
};

// ── query → target ──
check('database + view', parseWidgetTarget({ db: 'db_1', v: 'view-2' }), { kind: 'db', id: 'db_1', viewId: 'view-2' });
check('database alone', parseWidgetTarget({ db: 'db_1' }), { kind: 'db', id: 'db_1', viewId: null });
check('seven days from today', parseWidgetTarget({ db: 'x', v: 'y', d: '7' }), { kind: 'db', id: 'x', viewId: 'y', layout: 'week' });
check('list from today', parseWidgetTarget({ db: 'x', v: 'y', d: 'list' }), { kind: 'db', id: 'x', viewId: 'y', layout: 'list' });
check('the saved address of a 7-day widget stays', widgetQuery({ kind: 'db', id: 'x', viewId: 'y', layout: 'week' }), 'db=x&v=y&d=7');
check('other layouts ignored', parseWidgetTarget({ db: 'x', d: '30' }), { kind: 'db', id: 'x', viewId: null });
check('a layout means nothing on a page', parseWidgetTarget({ page: 'p', d: '7' }), { kind: 'page', id: 'p' });
check('page', parseWidgetTarget({ page: 'p1' }), { kind: 'page', id: 'p1' });
check('dashboard', parseWidgetTarget({ dashboard: 'd1' }), { kind: 'dashboard', id: 'd1' });
check('nothing', parseWidgetTarget({}), null);
check('array takes the first', parseWidgetTarget({ page: ['a', 'b'] }), { kind: 'page', id: 'a' });
check('unsafe id dropped', parseWidgetTarget({ page: '../admin' }), null);
check('unsafe view dropped', parseWidgetTarget({ db: 'x', v: 'a b' }), { kind: 'db', id: 'x', viewId: null });
check('too long', parseWidgetTarget({ page: 'a'.repeat(65) }), null);

// ── target → query → target ──
for (const target of [
  { kind: 'db', id: 'abc', viewId: 'v1' },
  { kind: 'db', id: 'abc', viewId: null },
  { kind: 'db', id: 'abc', viewId: 'v1', layout: 'week' },
  { kind: 'db', id: 'abc', viewId: null, layout: 'week' },
  { kind: 'db', id: 'abc', viewId: 'v1', layout: 'list' },
  { kind: 'page', id: 'p' },
  { kind: 'dashboard', id: 'd' },
] as const) {
  const query = widgetQuery(target);
  check(`round trip ${query}`, parseWidgetTarget(Object.fromEntries(new URLSearchParams(query))), target);
  // The shell's character check (widgets.rs → is_widget_query).
  check(`shell accepts ${query}`, /^[A-Za-z0-9_=&-]{0,300}$/.test(query), true);
}
check('empty query', widgetQuery(null), '');
check('path without content', widgetPath('w1', null), '/widget/w1');
check('path with content', widgetPath('w1', { kind: 'page', id: 'p' }), '/widget/w1?page=p');

// ── opacity (`o=`, what the shell appends to the address) ──
check('opacity missing', parseWidgetOpacity({}), 100);
check('opacity 80', parseWidgetOpacity({ o: '80' }), 80);
check('opacity floor', parseWidgetOpacity({ o: '5' }), 20);
check('opacity ceiling', parseWidgetOpacity({ o: '250' }), 100);
check('opacity junk', parseWidgetOpacity({ o: '80;x' }), 100);
check('opacity negative', parseWidgetOpacity({ o: '-1' }), 100);
check('path solid', widgetPath('w1', { kind: 'page', id: 'p' }, 100), '/widget/w1?page=p');
check('path see-through', widgetPath('w1', { kind: 'page', id: 'p' }, 60), '/widget/w1?page=p&o=60');
check('path see-through, empty', widgetPath('w1', null, 60), '/widget/w1?o=60');
check('opacity round trip', parseWidgetOpacity(Object.fromEntries(new URLSearchParams('db=a&v=b&o=45'))), 45);

// ── app paths a widget may open in the main window ──
for (const target of [
  { kind: 'db', id: 'abc', viewId: 'v1' },
  { kind: 'db', id: 'abc', viewId: null },
  { kind: 'page', id: 'p' },
  { kind: 'dashboard', id: 'd' },
] as const) {
  check(`opens ${appHrefOf(target)}`, APP_HREF_RE.test(appHrefOf(target)), true);
}
for (const ok of ['/app', '/db/a/b', '/page/x_y-z']) check(`allowed ${ok}`, APP_HREF_RE.test(ok), true);
for (const bad of [
  '//evil.com',
  'https://evil.com',
  '/\\evil.com',
  '/admin',
  '/api/auth/signout',
  '/w/abc',
  '/page/a/b',
  '/db/a?v=1&x=2',
  '/page/a?next=/admin',
  '/page/../admin',
  '',
]) {
  check(`refused ${JSON.stringify(bad)}`, APP_HREF_RE.test(bad), false);
}

console.log(`widget target: ${passed} checks passed`);
