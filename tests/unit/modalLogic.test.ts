import { describe, it, expect, beforeEach } from 'vitest';
import {
  shouldConfirmDiscard,
  nextFocusIndex,
  modalZIndex,
  isBackdropTarget,
} from '../../src/ui/components/ui/modalLogic';
import {
  pushModal,
  popModal,
  isTopModal,
  hasOpenModal,
  resetModalStackForTests,
} from '../../src/ui/components/ui/modalStack';

describe('modal close policy', () => {
  it('confirms discard only when dirty and the close reason is not the discard itself', () => {
    expect(shouldConfirmDiscard({ dirty: true, reason: 'escape' })).toBe(true);
    expect(shouldConfirmDiscard({ dirty: true, reason: 'backdrop' })).toBe(true);
    expect(shouldConfirmDiscard({ dirty: true, reason: 'cancel' })).toBe(true);
    expect(shouldConfirmDiscard({ dirty: true, reason: 'close-button' })).toBe(true);
    expect(shouldConfirmDiscard({ dirty: true, reason: 'discard' })).toBe(false);
    expect(shouldConfirmDiscard({ dirty: false, reason: 'escape' })).toBe(false);
    expect(shouldConfirmDiscard({ dirty: true, confirmDiscard: false, reason: 'escape' })).toBe(false);
  });
});

describe('focus trap math', () => {
  it('wraps forward and backward', () => {
    expect(nextFocusIndex(3, 0, false)).toBe(1);
    expect(nextFocusIndex(3, 2, false)).toBe(0);
    expect(nextFocusIndex(3, 0, true)).toBe(2);
    expect(nextFocusIndex(3, 2, true)).toBe(1);
  });

  it('starts at the first/last item when focus is outside the scope', () => {
    expect(nextFocusIndex(3, -1, false)).toBe(0);
    expect(nextFocusIndex(3, -1, true)).toBe(2);
    expect(nextFocusIndex(0, 0, false)).toBe(-1);
  });
});

describe('modal stack', () => {
  beforeEach(() => resetModalStackForTests());

  it('tracks the topmost modal and depth-based z-index', () => {
    expect(hasOpenModal()).toBe(false);
    expect(pushModal('a')).toBe(0);
    expect(hasOpenModal()).toBe(true);
    expect(isTopModal('a')).toBe(true);
    expect(pushModal('b')).toBe(1);
    expect(isTopModal('a')).toBe(false);
    expect(isTopModal('b')).toBe(true);
    expect(modalZIndex(0)).toBe(1000);
    expect(modalZIndex(1)).toBe(1010);
    popModal('b');
    expect(isTopModal('a')).toBe(true);
    popModal('a');
    expect(hasOpenModal()).toBe(false);
  });

  it('is idempotent for the same id', () => {
    expect(pushModal('a')).toBe(0);
    expect(pushModal('a')).toBe(0);
    expect(modalZIndex(0)).toBe(1000);
  });
});

describe('backdrop hit test', () => {
  it('only matches the backdrop itself', () => {
    const backdrop = {};
    const panel = {};
    expect(isBackdropTarget(backdrop, backdrop)).toBe(true);
    expect(isBackdropTarget(panel, backdrop)).toBe(false);
    expect(isBackdropTarget(null, backdrop)).toBe(false);
  });
});