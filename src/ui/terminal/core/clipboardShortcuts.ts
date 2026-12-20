/**
 * Platform-aware terminal copy/paste shortcut routing.
 *
 * The terminal must keep the shell's native bindings:
 *  - macOS: Cmd+V pastes; Ctrl+V stays literal-next (0x16).
 *  - Windows/Linux: Ctrl+V pastes; Win/Super+V must pass through to the OS
 *    (clipboard history) instead of being hijacked by the terminal.
 *  - Ctrl+Shift+C / Ctrl+Shift+V remain forced copy/paste aliases.
 *
 * Pure function so every platform/modifier combination can be unit-tested.
 */

export type TerminalClipboardAction =
  | 'copy-selection'
  | 'suppress'
  | 'sigint'
  | 'paste'
  | 'pass';

export interface TerminalClipboardInput {
  platform: 'darwin' | 'win32' | 'linux' | string;
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  hasSelection: boolean;
}

export function resolveTerminalClipboardShortcut(input: TerminalClipboardInput): TerminalClipboardAction {
  const { platform, ctrlKey, metaKey, shiftKey, altKey, hasSelection } = input;
  if (altKey) return 'pass';

  const key = (input.key || '').toLowerCase();
  if (key !== 'c' && key !== 'v') return 'pass';

  const isMac = platform === 'darwin';
  // macOS primary = Cmd; Ctrl is secondary (Ctrl+C selection copy,
  // Ctrl+Shift+V forced paste). Windows/Linux primary = Ctrl; Win/Super
  // (metaKey) must never be treated as Ctrl.
  const primary = isMac ? (metaKey && !ctrlKey) : (ctrlKey && !metaKey);
  const secondary = isMac ? (ctrlKey && !metaKey) : false;
  if (!primary && !secondary) return 'pass';

  if (shiftKey) {
    if (key === 'c') return hasSelection ? 'copy-selection' : 'suppress';
    return 'paste'; // Cmd+Shift+V / Ctrl+Shift+V
  }

  if (key === 'c') {
    if (hasSelection) return 'copy-selection';
    if (isMac && metaKey) return 'suppress'; // Cmd+C without selection: no-op
    return 'sigint'; // Ctrl+C without selection
  }

  // key === 'v', no shift
  if (isMac && secondary) return 'pass'; // Ctrl+V = literal-next on macOS
  return 'paste';
}