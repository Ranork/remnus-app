'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { ExternalLink, LayoutGrid, LogIn, SearchX, SlidersHorizontal, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Tooltip } from '@/components/ui/tooltip';
import { EmptyState } from '@/components/ui/empty-state';
import { ConfirmDialog } from '@/components/features/ConfirmDialog';
import PageIcon from '@/components/features/PageIcon';
import { WidgetHost } from '@/lib/desktop/widgetHost';
import { getWidget, isDesktopShell, openInMainWindow, removeWidget, updateWidget } from '@/lib/desktop/widgets';
import { WIDGET_OPACITY_MAX, type WidgetTarget } from '@/lib/desktop/widgetTarget';
import { APP_THEMES } from '@/lib/themes';
import { createInteractionGate } from '@/lib/interactionGate';
import { useIsTauri } from '@/lib/hooks/useIsTauri';
import WidgetSettingsDialog from './WidgetSettingsDialog';

type WidgetState = 'ready' | 'empty' | 'missing' | 'signedOut';

/** How often a widget asks whether anything changed (plus whenever it gets focus). */
const POLL_MS = 30_000;

/**
 * Keeps a widget current without the app's activity heartbeat: a widget on the desktop is
 * always "visible", so it must not count as use. It asks the cheap change signal
 * (`/api/activity/changes`, a few bytes) and re-renders only when the number moves — and
 * not while someone is typing or dragging in it (`interactionGate`).
 */
function useLiveRefresh(enabled: boolean, paused: boolean) {
  const router = useRouter();
  const pausedRef = useRef(paused);
  useEffect(() => {
    pausedRef.current = paused;
  });

  useEffect(() => {
    if (!enabled) return;
    let last = 0;
    let pending = false;
    const refresh = () => {
      if (pausedRef.current) {
        pending = true;
        return;
      }
      pending = false;
      router.refresh();
    };
    const gate = createInteractionGate(() => {
      if (pending) refresh();
    });
    const tick = async () => {
      if (document.visibilityState !== 'visible') return;
      try {
        const res = await fetch('/api/activity/changes', { cache: 'no-store' });
        if (!res.ok) return;
        const { v } = (await res.json()) as { v?: unknown };
        if (typeof v !== 'number' || v <= 0) return;
        if (last === 0 || v <= last) {
          last = Math.max(last, v);
          if (pending && !gate.isBlocked()) refresh();
          return;
        }
        last = v;
        if (gate.isBlocked()) pending = true;
        else refresh();
      } catch {
        // Offline or asleep: the next tick tries again.
      }
    };
    void tick();
    const timer = setInterval(tick, POLL_MS);
    window.addEventListener('focus', tick);
    return () => {
      clearInterval(timer);
      window.removeEventListener('focus', tick);
      gate.dispose();
    };
  }, [enabled, router]);
}

const THEME_COOKIE_RE = /(?:^|;\s*)remnus_theme=([^;]+)/;
const THEMES = new Set<string>(APP_THEMES.map((theme) => theme.value));

/**
 * A widget wears the app's theme, and changes with it: the theme is a cookie the main
 * window and the widgets share, so a widget re-reads it whenever it could have changed
 * (the cookie store's change event where there is one, focus, and a slow check). With no
 * choice made, the system's light/dark decides, as on the app's first paint — and a
 * re-render of the root layout, which puts its server-side default back, is undone at once.
 */
function useAppTheme() {
  useEffect(() => {
    const root = document.documentElement;
    const wanted = () => {
      const fromCookie = document.cookie.match(THEME_COOKIE_RE)?.[1];
      if (fromCookie && THEMES.has(fromCookie)) return fromCookie;
      return window.matchMedia('(prefers-color-scheme: light)').matches ? 'catppuccin' : 'remnus';
    };
    const apply = () => {
      const theme = wanted();
      if (root.dataset.theme !== theme) root.dataset.theme = theme;
    };
    apply();
    const observer = new MutationObserver(apply);
    observer.observe(root, { attributes: true, attributeFilter: ['data-theme'] });
    const store = (window as unknown as { cookieStore?: EventTarget }).cookieStore;
    store?.addEventListener('change', apply);
    const scheme = window.matchMedia('(prefers-color-scheme: light)');
    scheme.addEventListener('change', apply);
    window.addEventListener('focus', apply);
    const timer = setInterval(apply, 5_000);
    return () => {
      observer.disconnect();
      store?.removeEventListener('change', apply);
      scheme.removeEventListener('change', apply);
      window.removeEventListener('focus', apply);
      clearInterval(timer);
    };
  }, []);
}

/**
 * See-through surfaces: the desk and the sheet mixed with transparency (the desktop
 * window itself is clear). Menus and dialogs portal out of the widget and stay solid,
 * and so do cards, which keeps their text readable on any wallpaper. Every theme derives
 * desk and sheet from the same two ramp steps, so this follows the theme.
 */
function glassStyle(opacity: number): React.CSSProperties | undefined {
  if (opacity >= WIDGET_OPACITY_MAX) return undefined;
  return {
    '--color-desk': `color-mix(in srgb, var(--color-neutral-950) ${opacity}%, transparent)`,
    '--color-sheet': `color-mix(in srgb, var(--color-neutral-850) ${opacity}%, transparent)`,
  } as React.CSSProperties;
}

/**
 * The chrome of a desktop widget window: a thin bar on the desk (drag it to move the
 * window; the window resizes from any edge) and one sheet with the content. The bar
 * names what is shown and holds "open in Remnus", the settings and remove.
 *
 * Content is the app's own (DatabaseView, the page editor, a dashboard) under
 * `WidgetHost`, which keeps full pages out of the widget: they open in the main window.
 */
export default function WidgetFrame({
  widgetId,
  state,
  target,
  title,
  subtitle,
  icon = null,
  iconColor = null,
  kind = 'page',
  href,
  opacity = WIDGET_OPACITY_MAX,
  children,
}: {
  widgetId: string;
  state: WidgetState;
  target: WidgetTarget | null;
  /** Background opacity in percent, from the address (`o=`). */
  opacity?: number;
  title?: string;
  subtitle?: string;
  icon?: string | null;
  iconColor?: string | null;
  kind?: 'database' | 'page' | 'dashboard';
  /** The same thing in the app, for "open in Remnus". */
  href?: string;
  children?: React.ReactNode;
}) {
  const t = useTranslations('Widgets');
  const router = useRouter();
  const desktop = useIsTauri();
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);
  // The settings' slider shows its value at once; after a save it stays (the address
  // carries the same value from then on), a cancel drops it.
  const [opacityPreview, setOpacityPreview] = useState<number | null>(null);
  const startDragRef = useRef<(() => void) | null>(null);

  useAppTheme();

  // Moving the window: the drag must start inside the mousedown, so the window handle is
  // fetched ahead of time.
  useEffect(() => {
    if (!isDesktopShell()) return;
    let cancelled = false;
    void import('@tauri-apps/api/window').then(({ getCurrentWindow }) => {
      if (cancelled) return;
      const win = getCurrentWindow();
      startDragRef.current = () => void win.startDragging().catch(() => {});
    });
    return () => {
      cancelled = true;
    };
  }, []);

  // Nothing to show yet: the content the shell kept (a reload that lost the query), or
  // straight to choosing it.
  useEffect(() => {
    if (state !== 'empty' || !isDesktopShell()) return;
    let cancelled = false;
    getWidget(widgetId)
      .then((info) => {
        if (cancelled) return;
        if (!info?.query) {
          setSettingsOpen(true);
          return;
        }
        const opacityParam = info.opacity < WIDGET_OPACITY_MAX ? `&o=${info.opacity}` : '';
        router.replace(`/widget/${widgetId}?${info.query}${opacityParam}`);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [state, widgetId, router]);

  // The name the widget is listed by (Settings › Desktop) follows what it shows.
  const name = title?.trim() ? title : t('untitled');
  const label = state === 'ready' ? (subtitle ? `${name} (${subtitle})` : name) : null;
  useEffect(() => {
    if (!label || !isDesktopShell()) return;
    void updateWidget(widgetId, { label }).catch(() => {});
  }, [widgetId, label]);

  // Signed in again from the main window: the next look at the widget shows the content.
  useEffect(() => {
    if (state !== 'signedOut') return;
    const onFocus = () => router.refresh();
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [state, router]);

  useLiveRefresh(state === 'ready', settingsOpen || confirmRemove);

  const onBarMouseDown = (e: React.MouseEvent) => {
    if (e.button !== 0 || e.detail > 1) return;
    if ((e.target as HTMLElement).closest('button, a, input, [role="button"]')) return;
    startDragRef.current?.();
  };

  // A plain link inside the content (a dashboard's list, a relation) leads to an app page:
  // that opens in the main window, the widget stays.
  const onLinkCapture = useCallback((e: React.MouseEvent) => {
    if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey) return;
    const anchor = (e.target as HTMLElement).closest?.('a[href]') as HTMLAnchorElement | null;
    if (!anchor) return;
    const url = new URL(anchor.href, window.location.href);
    if (url.origin !== window.location.origin || url.pathname.startsWith('/widget/')) return;
    e.preventDefault();
    e.stopPropagation();
    void openInMainWindow(url.pathname + url.search).catch(() => {});
  }, []);

  const barTitle = state === 'ready' ? name : 'Remnus';

  return (
    // The window is clear: the frame draws its own rounded edge.
    <div
      className="flex h-dvh flex-col overflow-hidden rounded-surface bg-desk text-fg shadow-[inset_0_0_0_1px_var(--elev-edge)]"
      style={glassStyle(opacityPreview ?? opacity)}
    >
      <header onMouseDown={onBarMouseDown} className="flex h-9 shrink-0 items-center gap-1.5 pr-1 pl-3 select-none">
        {state === 'ready' && <PageIcon icon={icon} iconColor={iconColor} size={14} fallbackType={kind} />}
        <span className="min-w-0 truncate text-ui font-medium text-fg-2" title={barTitle}>
          {barTitle}
        </span>
        {state === 'ready' && subtitle && <span className="min-w-0 truncate text-ui text-fg-4">{subtitle}</span>}
        <span className="flex-1" />
        {desktop && href && state === 'ready' && (
          <Tooltip content={t('openInApp')}>
            <Button variant="ghost" size="icon-sm" aria-label={t('openInApp')} onClick={() => void openInMainWindow(href).catch(() => {})}>
              <ExternalLink />
            </Button>
          </Tooltip>
        )}
        {state !== 'signedOut' && (
          <Tooltip content={t('settings')}>
            <Button variant="ghost" size="icon-sm" aria-label={t('settings')} onClick={() => setSettingsOpen(true)}>
              <SlidersHorizontal />
            </Button>
          </Tooltip>
        )}
        {desktop && (
          <Tooltip content={t('remove')}>
            <Button variant="ghost" size="icon-sm" aria-label={t('remove')} onClick={() => setConfirmRemove(true)}>
              <X />
            </Button>
          </Tooltip>
        )}
      </header>

      <main
        onClickCapture={onLinkCapture}
        className="relative mx-1 mb-1 flex min-h-0 flex-1 flex-col overflow-hidden rounded-surface bg-sheet shadow-sheet"
      >
        {state === 'ready' ? (
          <div className={kind === 'database' ? 'flex min-h-0 flex-1 flex-col overflow-hidden' : 'min-h-0 flex-1 overflow-y-auto'}>
            <WidgetHost calendarLayout={target?.kind === 'db' ? target.layout : undefined}>{children}</WidgetHost>
          </div>
        ) : (
          <div className="flex flex-1 items-center justify-center overflow-y-auto">
            {state === 'signedOut' ? (
              <EmptyState icon={<LogIn />} title={t('signedOutTitle')} description={t('signedOutDescription')}>
                {desktop && (
                  <Button size="sm" onClick={() => void openInMainWindow().catch(() => {})}>
                    {t('openRemnus')}
                  </Button>
                )}
              </EmptyState>
            ) : state === 'missing' ? (
              <EmptyState icon={<SearchX />} title={t('missingTitle')} description={t('missingDescription')}>
                <Button size="sm" onClick={() => setSettingsOpen(true)}>
                  {t('chooseOther')}
                </Button>
              </EmptyState>
            ) : (
              <EmptyState icon={<LayoutGrid />} title={t('emptyTitle')} description={desktop ? t('emptyDescription') : t('desktopOnly')}>
                <Button size="sm" variant="primary" onClick={() => setSettingsOpen(true)}>
                  {t('choose')}
                </Button>
              </EmptyState>
            )}
          </div>
        )}
      </main>

      {settingsOpen && (
        <WidgetSettingsDialog
          widgetId={widgetId}
          target={target}
          opacity={opacityPreview ?? opacity}
          onOpacityPreview={setOpacityPreview}
          onClose={() => setSettingsOpen(false)}
        />
      )}

      {confirmRemove && (
        <ConfirmDialog
          title={t('removeTitle')}
          description={t('removeDescription')}
          confirmLabel={t('removeConfirm')}
          cancelLabel={t('cancel')}
          onConfirm={() => removeWidget(widgetId)}
          onCancel={() => setConfirmRemove(false)}
        />
      )}
    </div>
  );
}
