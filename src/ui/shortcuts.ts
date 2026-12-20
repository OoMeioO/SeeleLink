/**
 * Pure, platform-aware keyboard shortcut routing.
 *
 * The old shortcut matrix assumed one binding set for every platform. That
 * breaks readline: Ctrl+W is delete-word and Ctrl+V is literal-next in the
 * terminal. The routing below keeps the shell bindings intact while still
 * giving each platform a discoverable tab-close shortcut.
 *
 * Platform matrix (also documented in docs/shortcuts.md):
 *
 * | Action                              | macOS                  | Windows / Linux          |
 * |-------------------------------------|------------------------|--------------------------|
 * | Close active tab, focus outside UI  | Cmd+W                  | Ctrl+W                   |
 * | Close active tab, terminal focused  | Cmd+W                  | Ctrl+Shift+W             |
 * | Close window                        | Cmd+Shift+W (native)   | Alt+F4 / window button   |
 * | Cycle tabs (forward / backward)     | Ctrl+Tab / Ctrl+Shift+Tab | Ctrl+Tab / Ctrl+Shift+Tab |
 * | Focus search                        | Cmd+F / Ctrl+F (outside terminal) | Ctrl+F (outside terminal) |
 * | Paste into terminal                 | Cmd+V (Ctrl+V = literal-next) | Ctrl+V / Ctrl+Shift+V |
 *
 * The function is intentionally free of DOM/React imports so it can be
 * unit-tested for every platform by passing `platform` explicitly.
 */

export type ShortcutPlatform = 'darwin' | 'win32' | 'linux' | string;

export type ShortcutAction =
  | 'close-tab'
  | 'next-tab'
  | 'prev-tab'
  | 'focus-search'
  | null;

export interface ShortcutInput {
  /** Host platform: `darwin`, `win32`, `linux` (or an empty string when unknown). */
  platform: ShortcutPlatform;
  /** `KeyboardEvent.key` (case-insensitive handling below). */
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  /** True when the event target is inside `.xterm`. */
  inTerminal: boolean;
  /** True when there is an active connection tab that can be closed. */
  hasActiveTab: boolean;
  /** True when a modal dialog currently owns the keyboard. */
  hasModal: boolean;
  /**
   * True while an IME composition is active (`KeyboardEvent.isComposing` or
   * keyCode 229). Shortcut routing must not steal composition keys.
   */
  isComposing?: boolean;
}

/**
 * Resolve a keydown event to an application shortcut action.
 *
 * Returns `null` when the event must be left alone (so the terminal / shell
 * keeps its native behavior).
 */
export function resolveShortcut(input: ShortcutInput): ShortcutAction {
  const { platform, ctrlKey, metaKey, shiftKey, altKey, inTerminal, hasActiveTab, hasModal } = input;
  // Never steal keys during an IME composition (Chinese/Japanese input), or a
  // Ctrl+Tab while composing would switch tabs and drop the composition.
  if (hasModal || altKey || input.isComposing) return null;

  const key = (input.key || '').toLowerCase();
  const isMac = platform === 'darwin';

  // Tab cycling: capture-phase handler, so it works even when xterm has focus.
  // Deliberately Ctrl-only: Cmd+Tab is the macOS application switcher.
  if (ctrlKey && !metaKey && key === 'tab') {
    return shiftKey ? 'prev-tab' : 'next-tab';
  }

  // Search: leave Ctrl/Cmd+F to the shell when the terminal is focused.
  // macOS accepts both Cmd+F and Ctrl+F; Windows/Linux accept Ctrl+F only
  // (Win+F is a system shortcut and must pass through).
  const searchModifier = isMac ? (ctrlKey || metaKey) : (ctrlKey && !metaKey);
  if (searchModifier && key === 'f' && !shiftKey && !inTerminal) {
    return 'focus-search';
  }

  if (key !== 'w') return null;

  if (isMac) {
    // Cmd+W closes the active tab even when the terminal is focused.
    // Ctrl+W must reach the shell as readline delete-word.
    // Cmd+Shift+W is reserved for the native "close window" menu item.
    if (metaKey && !ctrlKey && !shiftKey && hasActiveTab) return 'close-tab';
    return null;
  }

  // Windows / Linux
  if (!ctrlKey || metaKey) return null;
  if (shiftKey) {
    // Ctrl+Shift+W closes the tab from anywhere, including the terminal.
    return hasActiveTab ? 'close-tab' : null;
  }
  // Plain Ctrl+W closes the tab only when focus is outside the terminal.
  // Inside the terminal it is readline delete-word and must reach the shell.
  if (inTerminal) return null;
  return hasActiveTab ? 'close-tab' : null;
}