'use client';
import { useEffect } from 'react';

// Marks `<html data-keyboard="open">` while a phone's on-screen keyboard is up, so the
// bottom nav and the floating buttons can step aside (`.hide-with-keyboard`) and leave
// the space above the keyboard to what is being typed (Mobile PWA phase 2, F12).
//
// "Open" = a text field has focus on a touch screen AND the visual viewport has shrunk by
// more than a keyboard's worth since nothing was focused. Both are needed: iOS keeps the
// layout viewport when the keyboard opens (only visualViewport shrinks), Android Chrome
// resizes either one depending on `interactive-widget`, and a hardware keyboard shrinks
// nothing, so focus alone would hide the nav for no reason.

const KEYBOARD_MIN_PX = 120;

function isTextEntry(el: Element | null): boolean {
  if (!(el instanceof HTMLElement)) return false;
  if (el.isContentEditable) return true;
  if (el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) return true;
  if (!(el instanceof HTMLInputElement)) return false;
  return !['checkbox', 'radio', 'range', 'color', 'file', 'button', 'submit', 'reset', 'image', 'hidden'].includes(el.type);
}

export function useSoftKeyboardFlag(): void {
  useEffect(() => {
    const vv = window.visualViewport;
    const coarse = window.matchMedia('(pointer: coarse)');
    if (!vv) return;
    const root = document.documentElement;
    const height = () => vv.height * vv.scale;
    let baseline = height();
    let frame = 0;

    const update = () => {
      frame = 0;
      const typing = coarse.matches && isTextEntry(document.activeElement);
      // With nothing focused the keyboard is down, so the current height is the full one
      // (this also follows rotation and window resizes).
      if (!typing) baseline = height();
      const open = typing && baseline - height() > KEYBOARD_MIN_PX;
      if (open) root.dataset.keyboard = 'open';
      else delete root.dataset.keyboard;
    };
    // focusout fires before the next field's focusin: wait a frame so moving between two
    // fields doesn't flash the nav back for an instant.
    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(update);
    };

    vv.addEventListener('resize', schedule);
    document.addEventListener('focusin', schedule);
    document.addEventListener('focusout', schedule);
    return () => {
      if (frame) cancelAnimationFrame(frame);
      vv.removeEventListener('resize', schedule);
      document.removeEventListener('focusin', schedule);
      document.removeEventListener('focusout', schedule);
      delete root.dataset.keyboard;
    };
  }, []);
}
