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
 * | Focus search / palette (Omni)       | Cmd+F / Ctrl+F (outside terminal) | Ctrl+F (outside terminal) |
 * | Paste into terminal                 | Cmd+V (Ctrl+V = literal-next) | Ctrl+V / Ctrl+Shift+V |
 *
 * The function is intentionally free of DOM/React imports so it can be
 * unit-tested for every platform by passing `platform` explicitly.
 */

export type ShortcutPlatform = 'darwin' | 'win32' | 'linux' | string;

export type GlobalShortcutAction =
  | 'command-palette'
  | 'new-connection'
  | 'open-settings'
  | 'shortcut-sheet'
  | 'toggle-inspector'
  | 'toggle-sidebar'
  | 'toggle-split';

export type ShortcutAction =
  | 'close-tab'
  | 'next-tab'
  | 'prev-tab'
  | 'focus-search'
  | GlobalShortcutAction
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

  // Global command shortcuts (N0): work from any page, including the terminal.
  // macOS accepts Cmd (and Ctrl as a compatibility alias); Windows/Linux use Ctrl
  // only and never steal Win/Super combinations.
  const primaryModifier = isMac ? (metaKey || ctrlKey) : (ctrlKey && !metaKey);
  if (primaryModifier && !shiftKey) {
    if (key === 'k') return 'command-palette';
    if (key === 'n') return 'new-connection';
    if (key === ',') return 'open-settings';
    if (key === '/') return 'shortcut-sheet';
    if (key === 'i') return 'toggle-inspector';
    if (key === 'b') return 'toggle-sidebar';
    if (key === '\\') return 'toggle-split';
  }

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

// ── Shortcut labels & reference sheet (⌘/) ───────────────────────────────────

/** Human-readable key combo for the active platform (for palette rows & sheets). */
export function getShortcutLabel(action: GlobalShortcutAction | 'close-tab' | 'next-tab' | 'prev-tab' | 'focus-search', platform: ShortcutPlatform): string {
  const isMac = platform === 'darwin';
  switch (action) {
    case 'command-palette': return isMac ? '⌘K' : 'Ctrl+K';
    case 'new-connection': return isMac ? '⌘N' : 'Ctrl+N';
    case 'open-settings': return isMac ? '⌘,' : 'Ctrl+,';
    case 'shortcut-sheet': return isMac ? '⌘/' : 'Ctrl+/';
    case 'toggle-inspector': return isMac ? '⌘I' : 'Ctrl+I';
    case 'toggle-sidebar': return isMac ? '⌘B' : 'Ctrl+B';
    case 'toggle-split': return isMac ? '⌘\\' : 'Ctrl+\\';
    case 'close-tab': return isMac ? '⌘W' : 'Ctrl+W';
    case 'next-tab': return 'Ctrl+Tab';
    case 'prev-tab': return 'Ctrl+Shift+Tab';
    case 'focus-search': return isMac ? '⌘F' : 'Ctrl+F';
  }
}

export interface ShortcutReferenceItem {
  /** `KeyboardEvent.key`-style action identifier. */
  action: GlobalShortcutAction | 'close-tab' | 'next-tab' | 'prev-tab' | 'focus-search';
  keys: string;
  label: string;
  note?: string;
}

/** Platform-aware shortcut cheat sheet rendered by the ⌘/ panel. */
export function shortcutReference(platform: ShortcutPlatform): ShortcutReferenceItem[] {
  const isMac = platform === 'darwin';
  return [
    { action: 'command-palette', keys: getShortcutLabel('command-palette', platform), label: '打开命令面板' },
    { action: 'new-connection', keys: getShortcutLabel('new-connection', platform), label: '新建连接' },
    { action: 'open-settings', keys: getShortcutLabel('open-settings', platform), label: '打开设置' },
    { action: 'shortcut-sheet', keys: getShortcutLabel('shortcut-sheet', platform), label: '快捷键速查' },
    { action: 'toggle-inspector', keys: getShortcutLabel('toggle-inspector', platform), label: '切换检查器', note: 'Omni 布局' },
    { action: 'toggle-sidebar', keys: getShortcutLabel('toggle-sidebar', platform), label: '侧栏：展开 / 仅图标 / 隐藏', note: 'Omni 布局（循环切换）' },
    { action: 'toggle-split', keys: getShortcutLabel('toggle-split', platform), label: '切换左右分屏', note: '需要至少两个终端会话' },
    { action: 'close-tab', keys: getShortcutLabel('close-tab', platform), label: '关闭当前会话 / 标签', note: isMac ? '终端内同样生效' : '终端内使用 Ctrl+Shift+W' },
    { action: 'next-tab', keys: getShortcutLabel('next-tab', platform), label: '下一个会话' },
    { action: 'prev-tab', keys: getShortcutLabel('prev-tab', platform), label: '上一个会话' },
    { action: 'focus-search', keys: getShortcutLabel('focus-search', platform), label: '搜索（经典聚焦搜索框 / Omni 打开命令面板）', note: '终端内保留给终端' },
  ];
}
