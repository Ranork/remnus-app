'use client';
import { useCallback, useEffect, useMemo, useRef } from 'react';

// On a touch screen, an open layer (the card preview over a board) gets its own history
// entry, so Android's system back — or a back swipe — closes the layer instead of leaving
// the board under it (Mobile PWA phase 2, F7). A mouse-driven desktop is left as it was.
//
// The entry is the same URL with a marker in `history.state`. It spreads the current
// state, so Next's App Router keeps its own fields (`__NA` and the tree) and, when back
// pops to the entry below, simply restores the same page.

const KEY = '__remnusLayer';

function onTop(token: string | null): boolean {
  return !!token && (window.history.state as Record<string, unknown> | null)?.[KEY] === token;
}

export function useBackClosesLayer(isOpen: boolean, close: () => void) {
  const closeRef = useRef(close);
  useEffect(() => {
    closeRef.current = close;
  });
  const tokenRef = useRef<string | null>(null);

  useEffect(() => {
    if (!isOpen) {
      // Closed some other way (deleted, switched away…): take our entry back off, unless
      // a navigation has already replaced it.
      const token = tokenRef.current;
      tokenRef.current = null;
      if (onTop(token)) window.history.back();
      return;
    }
    if (!window.matchMedia('(pointer: coarse)').matches) return;

    const token = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
    tokenRef.current = token;
    window.history.pushState({ ...(window.history.state ?? {}), [KEY]: token }, '');
    const onPop = () => {
      if (tokenRef.current !== token || onTop(token)) return;
      tokenRef.current = null;
      closeRef.current();
    };
    window.addEventListener('popstate', onPop);
    return () => window.removeEventListener('popstate', onPop);
  }, [isOpen]);

  /** Close from the UI (×, the backdrop, Escape): goes back over our entry if it is there. */
  const requestClose = useCallback(() => {
    if (onTop(tokenRef.current)) window.history.back();
    else closeRef.current();
  }, []);

  /**
   * Leaving the layer for another page: returns true when the caller should REPLACE the
   * layer's entry (router.replace) rather than push one, so back returns to the board.
   */
  const releaseForNavigation = useCallback((): boolean => {
    const replace = onTop(tokenRef.current);
    tokenRef.current = null;
    return replace;
  }, []);

  return useMemo(() => ({ requestClose, releaseForNavigation }), [requestClose, releaseForNavigation]);
}
