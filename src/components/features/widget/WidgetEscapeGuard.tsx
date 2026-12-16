'use client';

import { useEffect } from 'react';
import { currentWidgetId, openInMainWindow } from '@/lib/desktop/widgets';

/**
 * Mounted by the app shell. A desktop widget window is never meant to show the app
 * itself; content inside a widget sends full pages to the main window (`WidgetHost`).
 * Should a navigation still land a widget window here, the page goes to the main window
 * and the widget goes back to what it was showing.
 */
export default function WidgetEscapeGuard() {
  useEffect(() => {
    const id = currentWidgetId();
    if (!id) return;
    void openInMainWindow(window.location.pathname + window.location.search).catch(() => {});
    if (window.history.length > 1) window.history.back();
    else window.location.replace(`/widget/${id}`);
  }, []);
  return null;
}
