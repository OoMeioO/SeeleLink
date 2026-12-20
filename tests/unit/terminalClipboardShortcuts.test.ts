import { describe, it, expect } from 'vitest';
import {
  resolveTerminalClipboardShortcut,
  type TerminalClipboardInput,
} from '../../src/ui/terminal/core/clipboardShortcuts';

function input(overrides: Partial<TerminalClipboardInput>): TerminalClipboardInput {
  return {
    platform: 'win32',
    key: 'v',
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    altKey: false,
    hasSelection: false,
    ...overrides,
  };
}

describe('terminal clipboard modifier routing (D-2 / condition 7)', () => {
  describe('macOS', () => {
    it('Cmd+V pastes', () => {
      expect(resolveTerminalClipboardShortcut(input({ platform: 'darwin', key: 'v', metaKey: true }))).toBe('paste');
    });

    it('Ctrl+V remains literal-next (passes through)', () => {
      expect(resolveTerminalClipboardShortcut(input({ platform: 'darwin', key: 'v', ctrlKey: true }))).toBe('pass');
    });

    it('Cmd+Shift+V and Ctrl+Shift+V paste', () => {
      expect(resolveTerminalClipboardShortcut(input({ platform: 'darwin', key: 'V', metaKey: true, shiftKey: true }))).toBe('paste');
      expect(resolveTerminalClipboardShortcut(input({ platform: 'darwin', key: 'V', ctrlKey: true, shiftKey: true }))).toBe('paste');
    });

    it('Ctrl+C copies a selection but is SIGINT without one', () => {
      expect(resolveTerminalClipboardShortcut(input({ platform: 'darwin', key: 'c', ctrlKey: true, hasSelection: true }))).toBe('copy-selection');
      expect(resolveTerminalClipboardShortcut(input({ platform: 'darwin', key: 'c', ctrlKey: true, hasSelection: false }))).toBe('sigint');
    });

    it('Cmd+C copies a selection and is a no-op without one', () => {
      expect(resolveTerminalClipboardShortcut(input({ platform: 'darwin', key: 'c', metaKey: true, hasSelection: true }))).toBe('copy-selection');
      expect(resolveTerminalClipboardShortcut(input({ platform: 'darwin', key: 'c', metaKey: true, hasSelection: false }))).toBe('suppress');
    });
  });

  describe('Windows / Linux', () => {
    for (const platform of ['win32', 'linux']) {
      it(`${platform}: Ctrl+V pastes, Win/Super+V passes through`, () => {
        expect(resolveTerminalClipboardShortcut(input({ platform, key: 'v', ctrlKey: true }))).toBe('paste');
        expect(resolveTerminalClipboardShortcut(input({ platform, key: 'v', metaKey: true }))).toBe('pass');
      });

      it(`${platform}: Ctrl+Shift+V pastes, Win/Super+Shift+V passes through`, () => {
        expect(resolveTerminalClipboardShortcut(input({ platform, key: 'V', ctrlKey: true, shiftKey: true }))).toBe('paste');
        expect(resolveTerminalClipboardShortcut(input({ platform, key: 'V', metaKey: true, shiftKey: true }))).toBe('pass');
      });

      it(`${platform}: Ctrl+C copies a selection and is SIGINT without one`, () => {
        expect(resolveTerminalClipboardShortcut(input({ platform, key: 'c', ctrlKey: true, hasSelection: true }))).toBe('copy-selection');
        expect(resolveTerminalClipboardShortcut(input({ platform, key: 'c', ctrlKey: true, hasSelection: false }))).toBe('sigint');
      });

      it(`${platform}: Win/Super+C is not hijacked`, () => {
        expect(resolveTerminalClipboardShortcut(input({ platform, key: 'c', metaKey: true, hasSelection: true }))).toBe('pass');
      });

      it(`${platform}: Ctrl+Shift+C copies only with a selection`, () => {
        expect(resolveTerminalClipboardShortcut(input({ platform, key: 'C', ctrlKey: true, shiftKey: true, hasSelection: true }))).toBe('copy-selection');
        expect(resolveTerminalClipboardShortcut(input({ platform, key: 'C', ctrlKey: true, shiftKey: true, hasSelection: false }))).toBe('suppress');
      });
    }
  });

  it('Alt combinations and unrelated keys pass through', () => {
    expect(resolveTerminalClipboardShortcut(input({ platform: 'win32', key: 'v', ctrlKey: true, altKey: true }))).toBe('pass');
    expect(resolveTerminalClipboardShortcut(input({ platform: 'win32', key: 'x', ctrlKey: true }))).toBe('pass');
    expect(resolveTerminalClipboardShortcut(input({ platform: 'win32', key: 'v' }))).toBe('pass');
  });
});