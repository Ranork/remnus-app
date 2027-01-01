// What a desktop widget shows, as the `/widget/<id>?…` query carries it. Plain module, safe
// on the server (the widget page reads it) and in the browser (the settings write it).
//
// The desktop shell stores the query string as given and only checks its characters
// (src-tauri/src/widgets.rs → is_widget_query); the meaning lives here. Ids only, never a
// path: the page builds every path itself.

export type WidgetTarget =
  /** `layout`: a calendar view laid out for the widget, instead of as the view itself is. */
  | { kind: 'db'; id: string; viewId: string | null; layout?: WidgetCalendarLayout }
  | { kind: 'page'; id: string }
  | { kind: 'dashboard'; id: string };

/** A widget's own calendar layouts: one row of days, or the days with cards as a list. Both start today. */
export type WidgetCalendarLayout = 'week' | 'list';

/** How many days each layout covers. */
export const WIDGET_LAYOUT_DAYS: Record<WidgetCalendarLayout, number> = { week: 7, list: 30 };

/** Each layout as `d=` carries it (`7` is in the addresses of widgets people already have). */
const LAYOUT_PARAM: Record<WidgetCalendarLayout, string> = { week: '7', list: 'list' };

/** Ids of workspace items, databases, views and widgets: the shell's character set. */
const ID_RE = /^[A-Za-z0-9_-]{1,64}$/;

export function isSafeId(value: unknown): value is string {
  return typeof value === 'string' && ID_RE.test(value);
}

type SearchParams = Record<string, string | string[] | undefined>;

function single(params: SearchParams, key: string): string | null {
  const value = params[key];
  const one = Array.isArray(value) ? value[0] : value;
  return isSafeId(one) ? one : null;
}

/** The target in a widget page's query; null when it names nothing (a new widget). */
export function parseWidgetTarget(params: SearchParams): WidgetTarget | null {
  const db = single(params, 'db');
  if (db) {
    const target: WidgetTarget = { kind: 'db', id: db, viewId: single(params, 'v') };
    const d = single(params, 'd');
    const layout = (Object.keys(LAYOUT_PARAM) as WidgetCalendarLayout[]).find((key) => LAYOUT_PARAM[key] === d);
    return layout ? { ...target, layout } : target;
  }
  const page = single(params, 'page');
  if (page) return { kind: 'page', id: page };
  const dashboard = single(params, 'dashboard');
  if (dashboard) return { kind: 'dashboard', id: dashboard };
  return null;
}

/** The query string for a target, without `?` — what the shell stores. */
export function widgetQuery(target: WidgetTarget | null): string {
  if (!target) return '';
  if (target.kind === 'db') {
    return `db=${target.id}${target.viewId ? `&v=${target.viewId}` : ''}${target.layout ? `&d=${LAYOUT_PARAM[target.layout]}` : ''}`;
  }
  if (target.kind === 'page') return `page=${target.id}`;
  return `dashboard=${target.id}`;
}

/** Background opacity of a widget, in percent: the shell keeps it and adds `o=` to the address. */
export const WIDGET_OPACITY_MIN = 20;
export const WIDGET_OPACITY_MAX = 100;

export function clampOpacity(value: number): number {
  if (!Number.isFinite(value)) return WIDGET_OPACITY_MAX;
  return Math.min(WIDGET_OPACITY_MAX, Math.max(WIDGET_OPACITY_MIN, Math.round(value)));
}

/** `o=` on a widget page's address; fully solid when it is missing or not a number. */
export function parseWidgetOpacity(params: SearchParams): number {
  const value = params.o;
  const one = Array.isArray(value) ? value[0] : value;
  return one && /^\d{1,3}$/.test(one) ? clampOpacity(Number(one)) : WIDGET_OPACITY_MAX;
}

export function widgetPath(widgetId: string, target: WidgetTarget | null, opacity = WIDGET_OPACITY_MAX): string {
  const parts = [widgetQuery(target)];
  if (opacity < WIDGET_OPACITY_MAX) parts.push(`o=${clampOpacity(opacity)}`);
  const query = parts.filter(Boolean).join('&');
  return query ? `/widget/${widgetId}?${query}` : `/widget/${widgetId}`;
}

/** Where the same thing lives in the app (the main window). */
export function appHrefOf(target: WidgetTarget): string {
  if (target.kind === 'db') return target.viewId ? `/db/${target.id}?v=${target.viewId}` : `/db/${target.id}`;
  if (target.kind === 'page') return `/page/${target.id}`;
  return `/dashboard/${target.id}`;
}

/**
 * An app path a widget may ask the main window to open: a content page, a database row,
 * or `/app`. Checked by the main window before it navigates (and by the shell before it
 * forwards), so a widget can never send it anywhere else.
 */
export const APP_HREF_RE = /^\/(?:app|page\/[A-Za-z0-9_-]{1,64}|dashboard\/[A-Za-z0-9_-]{1,64}|db\/[A-Za-z0-9_-]{1,64}(?:\/[A-Za-z0-9_-]{1,64})?(?:\?v=[A-Za-z0-9_-]{1,64})?)$/;
