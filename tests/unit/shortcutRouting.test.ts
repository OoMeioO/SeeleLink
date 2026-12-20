import { describe, it, expect } from 'vitest';
import { resolveShortcut, type ShortcutInput } from '../../src/ui/shortcuts';

function input(overrides: Partial<ShortcutInput>): ShortcutInput {
  return {
    platform: 'win32',
    key: '',
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    altKey: false,
    inTerminal: false,
    hasActiveTab: true,
    hasModal: false,
    ...overrides,
  };
}

describe('platform-aware shortcut routing', () => {
  describe('tab close (D-1)', () => {
    it('macOS: Cmd+W closes the tab even when the terminal is focused', () => {
      expect(resolveShortcut(input({ platform: 'darwin', key: 'w', metaKey: true, inTerminal: true })))
        .toBe('close-tab');
    });

    it('macOS: Ctrl+W is left to the shell (readline delete-word)', () => {
      expect(resolveShortcut(input({ platform: 'darwin', key: 'w', ctrlKey: true, inTerminal: true })))
        .toBeNull();
    });

    it('macOS: Ctrl+W outside the terminal is not a tab-close shortcut', () => {
      expect(resolveShortcut(input({ platform: 'darwin', key: 'w', ctrlKey: true, inTerminal: false })))
        .toBeNull();
    });

    it('macOS: Cmd+Shift+W stays reserved for the native close-window menu item', () => {
      expect(resolveShortcut(input({ platform: 'darwin', key: 'W', metaKey: true, shiftKey: true, inTerminal: true })))
        .toBeNull();
    });

    it('Windows: Ctrl+W closes the tab when focus is outside the terminal', () => {
      expect(resolveShortcut(input({ platform: 'win32', key: 'w', ctrlKey: true, inTerminal: false })))
        .toBe('close-tab');
    });

    it('Windows: Ctrl+W reaches the shell when the terminal is focused', () => {
      expect(resolveShortcut(input({ platform: 'win32', key: 'w', ctrlKey: true, inTerminal: true })))
        .toBeNull();
    });

    it('Windows: Ctrl+Shift+W closes the tab even when the terminal is focused', () => {
      expect(resolveShortcut(input({ platform: 'win32', key: 'W', ctrlKey: true, shiftKey: true, inTerminal: true })))
        .toBe('close-tab');
    });

    it('Linux: mirrors the Windows tab-close matrix', () => {
      expect(resolveShortcut(input({ platform: 'linux', key: 'w', ctrlKey: true, inTerminal: false })))
        .toBe('close-tab');
      expect(resolveShortcut(input({ platform: 'linux', key: 'w', ctrlKey: true, inTerminal: true })))
        .toBeNull();
      expect(resolveShortcut(input({ platform: 'linux', key: 'W', ctrlKey: true, shiftKey: true, inTerminal: true })))
        .toBe('close-tab');
    });

    it('Ctrl+Shift+W is also an alias outside the terminal', () => {
      expect(resolveShortcut(input({ platform: 'win32', key: 'W', ctrlKey: true, shiftKey: true, inTerminal: false })))
        .toBe('close-tab');
      expect(resolveShortcut(input({ platform: 'linux', key: 'W', ctrlKey: true, shiftKey: true, inTerminal: false })))
        .toBe('close-tab');
    });

    it('does nothing when there is no active tab', () => {
      expect(resolveShortcut(input({ platform: 'darwin', key: 'w', metaKey: true, hasActiveTab: false })))
        .toBeNull();
      expect(resolveShortcut(input({ platform: 'win32', key: 'w', ctrlKey: true, hasActiveTab: false })))
        .toBeNull();
    });
  });

  describe('tab cycling (D-3)', () => {
    it('Ctrl+Tab / Ctrl+Shift+Tab cycle tabs from inside the terminal on every platform', () => {
      for (const platform of ['darwin', 'win32', 'linux']) {
        expect(resolveShortcut(input({ platform, key: 'Tab', ctrlKey: true, inTerminal: true })))
          .toBe('next-tab');
        expect(resolveShortcut(input({ platform, key: 'Tab', ctrlKey: true, shiftKey: true, inTerminal: true })))
          .toBe('prev-tab');
      }
    });

    it('Ctrl+Tab also cycles when focus is outside the terminal', () => {
      expect(resolveShortcut(input({ platform: 'win32', key: 'Tab', ctrlKey: true, inTerminal: false })))
        .toBe('next-tab');
    });

    it('Cmd+Tab is left to the macOS application switcher', () => {
      expect(resolveShortcut(input({ platform: 'darwin', key: 'Tab', metaKey: true })))
        .toBeNull();
    });
  });

  describe('search', () => {
    it('focuses search outside the terminal on macOS and Windows/Linux', () => {
      expect(resolveShortcut(input({ platform: 'darwin', key: 'f', metaKey: true }))).toBe('focus-search');
      expect(resolveShortcut(input({ platform: 'darwin', key: 'f', ctrlKey: true }))).toBe('focus-search');
      expect(resolveShortcut(input({ platform: 'win32', key: 'f', ctrlKey: true }))).toBe('focus-search');
      expect(resolveShortcut(input({ platform: 'linux', key: 'f', ctrlKey: true }))).toBe('focus-search');
    });

    it('leaves Ctrl/Cmd+F to the terminal when it is focused', () => {
      expect(resolveShortcut(input({ platform: 'darwin', key: 'f', metaKey: true, inTerminal: true }))).toBeNull();
      expect(resolveShortcut(input({ platform: 'win32', key: 'f', ctrlKey: true, inTerminal: true }))).toBeNull();
    });

    it('does not hijack Win/Super+F on Windows/Linux', () => {
      expect(resolveShortcut(input({ platform: 'win32', key: 'f', metaKey: true }))).toBeNull();
      expect(resolveShortcut(input({ platform: 'linux', key: 'f', metaKey: true }))).toBeNull();
    });

    it('still accepts Ctrl+F on macOS outside the terminal', () => {
      expect(resolveShortcut(input({ platform: 'darwin', key: 'f', ctrlKey: true }))).toBe('focus-search');
    });
  });

  describe('IME composition (D-3)', () => {
    it('ignores every routed shortcut while composing', () => {
      for (const platform of ['darwin', 'win32', 'linux']) {
        expect(resolveShortcut(input({ platform, key: 'Tab', ctrlKey: true, isComposing: true }))).toBeNull();
        expect(resolveShortcut(input({ platform, key: 'Tab', ctrlKey: true, shiftKey: true, isComposing: true }))).toBeNull();
        expect(resolveShortcut(input({ platform, key: 'f', ctrlKey: true, isComposing: true }))).toBeNull();
      }
      expect(resolveShortcut(input({ platform: 'darwin', key: 'w', metaKey: true, isComposing: true }))).toBeNull();
      expect(resolveShortcut(input({ platform: 'win32', key: 'w', ctrlKey: true, isComposing: true }))).toBeNull();
      expect(resolveShortcut(input({ platform: 'win32', key: 'W', ctrlKey: true, shiftKey: true, isComposing: true }))).toBeNull();
    });
  });

  it('a modal dialog owns the keyboard', () => {
    expect(resolveShortcut(input({ platform: 'darwin', key: 'w', metaKey: true, hasModal: true })))
      .toBeNull();
    expect(resolveShortcut(input({ platform: 'win32', key: 'Tab', ctrlKey: true, hasModal: true })))
      .toBeNull();
  });

  it('Alt combinations are never routed', () => {
    expect(resolveShortcut(input({ platform: 'win32', key: 'w', ctrlKey: true, altKey: true })))
      .toBeNull();
  });
});