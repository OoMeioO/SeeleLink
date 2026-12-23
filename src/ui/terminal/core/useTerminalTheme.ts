/**
 * useTerminalTheme.ts — Fixed ANSI 16-color palette + Atelier terminal surface
 *
 * The ANSI palette no longer follows the UI theme's primary/error/success
 * tokens: shell tooling (`ls --color`, `git diff`, prompts) stays stable across
 * all UI themes. Only the terminal background/foreground come from the
 * `terminal.*` theme tokens (which stay dark in light mode as well).
 */
import { useMemo } from 'react';
import { useTheme } from '../../themes';
import {
  TERMINAL_ANSI_PALETTE,
  TERMINAL_FIXED_THEME,
} from '../../themes/tokens';

export interface TerminalThemeTokens {
  bg?: string;
  text?: string;
}

export function buildTerminalTheme(terminal?: TerminalThemeTokens) {
  const background = terminal?.bg || TERMINAL_FIXED_THEME.background;
  const foreground = terminal?.text || TERMINAL_FIXED_THEME.foreground;

  return {
    ...TERMINAL_ANSI_PALETTE,
    background,
    foreground,
    cursor: TERMINAL_FIXED_THEME.cursor,
    cursorAccent: background,
    selectionBackground: TERMINAL_FIXED_THEME.selectionBackground,
    selectionForeground: TERMINAL_FIXED_THEME.selectionForeground,
  };
}

export function useTerminalTheme() {
  const { theme } = useTheme();
  const terminal = theme.colors.terminal;
  const bg = terminal?.bg;
  const text = terminal?.text;

  return useMemo(() => buildTerminalTheme({ bg, text }), [bg, text]);
}
