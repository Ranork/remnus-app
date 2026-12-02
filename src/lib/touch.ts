/**
 * True on a touch-first screen (a phone or tablet), read when a control opens. For what
 * CSS cannot decide — e.g. whether opening a menu should pull up the keyboard. Styling
 * uses the `pointer-coarse:` variant / `@media (pointer: coarse)` instead.
 */
export function isCoarsePointer(): boolean {
  return typeof window !== 'undefined' && window.matchMedia('(pointer: coarse)').matches;
}
