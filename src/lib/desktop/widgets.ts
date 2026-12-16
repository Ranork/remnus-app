// The page side of the desktop widgets (src-tauri/src/widgets.rs). Browser-only helpers:
// each call imports the Tauri API on demand and rejects outside the desktop shell, so a
// caller checks `isDesktopShell()` first or treats a rejection as "not available".

import { APP_HREF_RE } from './widgetTarget';

export type WidgetMode = 'desktop' | 'top';

export interface WidgetInfo {
  id: string;
  /** The widget page's query string (`db=…&v=…`), empty while it shows nothing. */
  query: string;
  /** What it shows, by name. */
  label: string;
  mode: WidgetMode;
  /** How solid the background is, in percent (20–100). */
  opacity: number;
}

type TauriInternals = { metadata?: { currentWindow?: { label?: string } } };

function internals(): TauriInternals | null {
  if (typeof window === 'undefined') return null;
  return ((window as unknown as { __TAURI_INTERNALS__?: TauriInternals }).__TAURI_INTERNALS__) ?? null;
}

export function isDesktopShell(): boolean {
  return internals() !== null;
}

const WIDGET_LABEL_PREFIX = 'widget-';

/** This window's widget id, when the page runs in a widget window. */
export function currentWidgetId(): string | null {
  const label = internals()?.metadata?.currentWindow?.label;
  return label?.startsWith(WIDGET_LABEL_PREFIX) ? label.slice(WIDGET_LABEL_PREFIX.length) : null;
}

async function call<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  if (!isDesktopShell()) throw new Error('Not in the desktop app');
  const { invoke } = await import('@tauri-apps/api/core');
  return invoke<T>(command, args);
}

export function listWidgets(): Promise<WidgetInfo[]> {
  return call('widget_list');
}

let support: Promise<boolean> | null = null;

/**
 * Whether this desktop app has widgets at all. The web app ships ahead of the desktop
 * release that brings them, so an older shell answers "not allowed" — then every widget
 * entry point stays hidden. Asked once per page.
 */
export function widgetsSupported(): Promise<boolean> {
  if (!isDesktopShell()) return Promise.resolve(false);
  support ??= listWidgets().then(
    () => true,
    () => false
  );
  return support;
}

export function getWidget(id: string): Promise<WidgetInfo | null> {
  return call('widget_get', { id });
}

/** Opens a new widget window. `autostartEnabled`: this first widget switched autostart on. */
export function createWidget(query = '', label = ''): Promise<{ id: string; autostartEnabled: boolean }> {
  return call('widget_create', { query, label });
}

export function updateWidget(
  id: string,
  change: { query?: string; label?: string; mode?: WidgetMode; opacity?: number },
): Promise<void> {
  return call('widget_update', {
    id,
    query: change.query ?? null,
    label: change.label ?? null,
    mode: change.mode ?? null,
    opacity: change.opacity ?? null,
  });
}

export function removeWidget(id: string): Promise<void> {
  return call('widget_remove', { id });
}

/** Show one widget, or every widget when `id` is left out. */
export function showWidgets(id?: string): Promise<void> {
  return call('widget_show', { id: id ?? null });
}

/** Bring the main window forward and open `href` there (an app path, see APP_HREF_RE). */
export function openInMainWindow(href?: string): Promise<void> {
  const safe = href && APP_HREF_RE.test(href) ? href : null;
  return call('widget_open_in_main', { href: safe });
}

export function getAutostart(): Promise<boolean> {
  return call('autostart_get');
}

export function setAutostart(enabled: boolean): Promise<void> {
  return call('autostart_set', { enabled });
}
