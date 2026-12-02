/**
 * modalStack.ts — module-level overlay stack + body scroll lock.
 *
 * Only the topmost modal reacts to Escape/Tab; z-index is derived from the
 * stack depth so nested dialogs (e.g. a form's discard confirmation) stay on
 * top without each component guessing a number.
 */

import { modalZIndex } from './modalLogic';

let stack: string[] = [];
let lockCount = 0;
let previousOverflow = '';

/** Push a modal id; returns its stack index (idempotent for the same id). */
export function pushModal(id: string): number {
  const existing = stack.indexOf(id);
  if (existing >= 0) return existing;
  stack.push(id);
  return stack.length - 1;
}

export function popModal(id: string): void {
  const index = stack.indexOf(id);
  if (index >= 0) stack.splice(index, 1);
}

export function isTopModal(id: string): boolean {
  return stack.length > 0 && stack[stack.length - 1] === id;
}

export function hasOpenModal(): boolean {
  return stack.length > 0;
}

export function modalStackSize(): number {
  return stack.length;
}

/** Test helper: reset module-level state between cases. */
export function resetModalStackForTests(): void {
  stack = [];
  lockCount = 0;
  previousOverflow = '';
}

/** Lock body scrolling while at least one modal is open; returns an unlock fn. */
export function lockBodyScroll(): () => void {
  if (typeof document === 'undefined') return () => {};
  if (lockCount === 0) {
    previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
  }
  lockCount += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    lockCount = Math.max(0, lockCount - 1);
    if (lockCount === 0) document.body.style.overflow = previousOverflow;
  };
}

export { modalZIndex };