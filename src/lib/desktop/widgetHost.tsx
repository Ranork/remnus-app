'use client';

import { createContext, useCallback, useContext } from 'react';
import { useRouter } from 'next/navigation';
import { openInMainWindow } from './widgets';
import type { WidgetCalendarLayout } from './widgetTarget';

// Content rendered inside a desktop widget window (`/widget/<id>`) is the app's own —
// DatabaseView, the page editor — so it navigates like the app does: `router.push` to a
// full page. In a widget that would load the whole app shell into a 360-pixel window, so
// such a page opens in the main window instead and the widget keeps showing what it shows.

const InWidgetContext = createContext(false);
const WidgetCalendarLayoutContext = createContext<WidgetCalendarLayout | undefined>(undefined);

export function WidgetHost({ calendarLayout, children }: { calendarLayout?: WidgetCalendarLayout; children: React.ReactNode }) {
  return (
    <InWidgetContext.Provider value>
      <WidgetCalendarLayoutContext.Provider value={calendarLayout}>{children}</WidgetCalendarLayoutContext.Provider>
    </InWidgetContext.Provider>
  );
}

/** How a widget lays out its calendar; undefined: the view's own layout (and everywhere outside a widget). */
export function useWidgetCalendarLayout(): WidgetCalendarLayout | undefined {
  return useContext(WidgetCalendarLayoutContext);
}

/** True inside a desktop widget's content: lay out compactly, leave app chrome out. */
export function useInWidget(): boolean {
  return useContext(InWidgetContext);
}

/** `router.push` to an app page, except in a widget: there it opens in the main window. */
export function useOpenAppPage(): (href: string) => void {
  const router = useRouter();
  const inWidget = useContext(InWidgetContext);
  return useCallback(
    (href: string) => {
      if (inWidget) void openInMainWindow(href).catch(() => {});
      else router.push(href);
    },
    [router, inWidget]
  );
}
