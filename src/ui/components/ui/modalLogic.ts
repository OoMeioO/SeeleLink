/**
 * modalLogic.ts — pure helpers for the shared modal layer.
 *
 * Kept free of React/DOM imports so it can be unit-tested in the node
 * environment (see tests/unit/modalLogic.test.ts).
 */

export type ModalCloseReason = 'backdrop' | 'escape' | 'close-button' | 'cancel' | 'discard';

export interface DiscardGuardOptions {
  dirty?: boolean;
  confirmDiscard?: boolean;
  reason: ModalCloseReason;
}

/**
 * Form dialogs must never lose input silently. Any close path (backdrop,
 * Escape, X, Cancel) triggers a discard confirmation when the form is dirty.
 */
export function shouldConfirmDiscard({ dirty, confirmDiscard = true, reason }: DiscardGuardOptions): boolean {
  return !!dirty && confirmDiscard !== false && reason !== 'discard';
}

/** Elements that can receive focus inside a dialog. */
export const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(',');

/** Compute the next focus index for a Tab/Shift+Tab trap. */
export function nextFocusIndex(count: number, current: number, shift: boolean): number {
  if (count <= 0) return -1;
  if (current < 0 || current >= count) return shift ? count - 1 : 0;
  return shift ? (current - 1 + count) % count : (current + 1) % count;
}

/** Modal stack z-index: base 1000 + 10 per depth. */
export function modalZIndex(stackIndex: number): number {
  return 1000 + Math.max(0, stackIndex) * 10;
}

/** True when a mousedown happened on the backdrop itself, not inside the panel. */
export function isBackdropTarget(target: EventTarget | null, currentTarget: EventTarget | null): boolean {
  return !!target && target === currentTarget;
}