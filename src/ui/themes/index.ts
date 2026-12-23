// Theme System Exports
export { ThemeProvider, useTheme, useColors } from './ThemeProvider';
export { DesignThemeGallery } from './DesignThemeGallery';
export {
  // Unified theme (for reference)
  lightTheme, darkTheme, generateCSSVariables,
  type Theme,
  // Design tokens (shared)
  typography, spacing, radius, shadows, transitions,
  Typography, Spacing, BorderRadius, Shadows, Transitions,
  // Old color palette (for App.tsx compatibility)
  colors, createStyles,
  // Utility functions
  textColorForBg,
} from './theme';
// DESIGN.md Theme types and built-in themes
export type { DesignTheme, DesignThemeColors, DesignThemeSource, DesignThemeFont, DesignThemeSpacing, DesignThemeRadius } from './types';
export { builtinDesignThemes, atelierTheme, atelierLightTheme } from './design-themes';
export {
  ATELIER_THEME_ID,
  ATELIER_LIGHT_THEME_ID,
  DEFAULT_DESIGN_THEME_ID,
  ATELIER_DARK_COLORS,
  ATELIER_LIGHT_COLORS,
  ATELIER_FONT_SANS,
  ATELIER_FONT_MONO,
  ATELIER_FONT_SIZE,
  ATELIER_TYPE_SCALE,
  ATELIER_SPACE_SCALE,
  ATELIER_RADIUS,
  ATELIER_SHADOWS_DARK,
  ATELIER_SHADOWS_LIGHT,
  ATELIER_MOTION,
  TERMINAL_ANSI_PALETTE,
  TERMINAL_FIXED_THEME,
  PROTOCOL_BADGE_COLORS,
  PROTOCOL_BADGE_COLORS_LIGHT,
} from './tokens';
