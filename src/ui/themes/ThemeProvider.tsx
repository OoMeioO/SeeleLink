/**
 * ThemeProvider - Unified Theme System
 *
 * Features:
 * - Design Theme based theming (Airbnb, Linear, Stripe, Claude, etc.)
 * - CSS Variables for ALL properties (colors, spacing, radius, font)
 * - Persistent preference
 * - Backward compatible: exports theme/styles interfaces for existing components
 */
import React, { createContext, useContext, useState, useEffect, useCallback, useMemo } from 'react';
import {
  generateCSSVariables,
  colors, createStyles,
  type Theme,
} from './theme.js';
import { builtinDesignThemes } from './design-themes';
import type { DesignTheme, DesignThemeColors } from './types';
import {
  ATELIER_DARK_COLORS,
  ATELIER_FONT_SANS,
  ATELIER_FONT_MONO,
  ATELIER_FONT_SIZE,
  ATELIER_SPACING,
  ATELIER_RADIUS,
  ATELIER_SHADOWS_DARK,
  ATELIER_SHADOWS_LIGHT,
  ATELIER_MOTION,
  DEFAULT_DESIGN_THEME_ID,
  DESIGN_THEME_STORAGE_KEY,
  DESIGN_THEME_MIGRATION_KEY,
  migrateDesignThemePreference,
  deriveAccentTokens,
} from './tokens';

interface UnifiedContextValue {
  // Theme state
  designTheme: DesignTheme | null;
  setDesignTheme: (theme: DesignTheme | null) => void;
  availableDesignThemes: DesignTheme[];
  // Computed theme for components
  theme: Theme;
  colors: Theme['colors'];
  styles: ReturnType<typeof createStyles>;
}

const ThemeContext = createContext<UnifiedContextValue | null>(null);
const DESIGN_THEME_KEY = DESIGN_THEME_STORAGE_KEY;

/** Atelier Obsidian — default theme when no preference is stored. */
const defaultTheme: Theme = {
  name: 'dark',
  colors: {
    ...ATELIER_DARK_COLORS,
    bg: ATELIER_DARK_COLORS.bg!,
    bgSecondary: ATELIER_DARK_COLORS.bgSecondary!,
    bgTertiary: ATELIER_DARK_COLORS.bgTertiary!,
    bgElevated: ATELIER_DARK_COLORS.bgElevated!,
    bgHover: ATELIER_DARK_COLORS.bgHover!,
    bgActive: ATELIER_DARK_COLORS.bgActive!,
    bgSelected: ATELIER_DARK_COLORS.bgSelected!,
    surface: ATELIER_DARK_COLORS.surface!,
    surfaceHover: ATELIER_DARK_COLORS.surfaceHover!,
    surfaceActive: ATELIER_DARK_COLORS.surfaceActive!,
    border: ATELIER_DARK_COLORS.border!,
    borderLight: ATELIER_DARK_COLORS.borderLight!,
    borderStrong: ATELIER_DARK_COLORS.borderStrong!,
    borderHover: ATELIER_DARK_COLORS.borderHover!,
    primary: ATELIER_DARK_COLORS.primary!,
    primaryHover: ATELIER_DARK_COLORS.primaryHover!,
    primaryActive: ATELIER_DARK_COLORS.primaryActive!,
    success: ATELIER_DARK_COLORS.success!,
    warning: ATELIER_DARK_COLORS.warning!,
    error: ATELIER_DARK_COLORS.error!,
    danger: ATELIER_DARK_COLORS.danger!,
    text: ATELIER_DARK_COLORS.text!,
    textSecondary: ATELIER_DARK_COLORS.textSecondary!,
    textTertiary: ATELIER_DARK_COLORS.textTertiary!,
    textMuted: ATELIER_DARK_COLORS.textMuted!,
    textPlaceholder: ATELIER_DARK_COLORS.textPlaceholder!,
    textInverse: ATELIER_DARK_COLORS.textInverse!,
    textDisabled: ATELIER_DARK_COLORS.textDisabled!,
    input: ATELIER_DARK_COLORS.input!,
    inputBorder: ATELIER_DARK_COLORS.inputBorder!,
    inputPlaceholder: ATELIER_DARK_COLORS.inputPlaceholder!,
    scrollbar: ATELIER_DARK_COLORS.scrollbar!,
    scrollbarHover: ATELIER_DARK_COLORS.scrollbarHover!,
    focusRing: ATELIER_DARK_COLORS.focusRing!,
    overlay: ATELIER_DARK_COLORS.overlay!,
    terminal: ATELIER_DARK_COLORS.terminal!,
  },
  spacing: { ...ATELIER_SPACING },
  radius: { ...ATELIER_RADIUS },
  font: {
    family: ATELIER_FONT_SANS,
    mono: ATELIER_FONT_MONO,
    size: { ...ATELIER_FONT_SIZE },
  },
};

/** Apply design theme colors to base theme */
export function applyDesignThemeColors(
  base: Theme['colors'],
  designColors: DesignThemeColors
): Theme['colors'] {
  const result = { ...base };

  Object.entries(designColors).forEach(([key, value]) => {
    if (value !== undefined) {
      (result as Record<string, unknown>)[key] = value;
    }
  });

  // New Atelier tokens are optional on legacy themes: derive them from the
  // theme's own primary color instead of inheriting Atelier's blue.
  if (!designColors.primarySubtle || !designColors.primaryBorder || !designColors.onPrimary) {
    const derived = deriveAccentTokens(result.primary);
    if (!designColors.primarySubtle) result.primarySubtle = derived.primarySubtle;
    if (!designColors.primaryBorder) result.primaryBorder = derived.primaryBorder;
    if (!designColors.onPrimary) result.onPrimary = derived.onPrimary;
  }
  if (!designColors.surfaceOverlay) result.surfaceOverlay = result.bgElevated;
  if (!designColors.borderHairline) result.borderHairline = result.borderLight;
  if (!designColors.terminal) result.terminal = base.terminal;

  return result;
}

/** Default visual tokens (elegance layer): Atelier shadows, focus ring, motion. */
export const defaultVisuals = {
  shadows: { ...ATELIER_SHADOWS_DARK },
  glow: '0 0 0 2px #7FA8FF99',
  transition: ATELIER_MOTION.transition,
};

function isLightDesignTheme(designTheme: DesignTheme | null): boolean {
  if (!designTheme) return false;
  if (designTheme.mode) return designTheme.mode === 'light';
  return designTheme.id.includes('light');
}

function getDefaultDesignTheme(): DesignTheme {
  return (
    builtinDesignThemes.find((t) => t.id === DEFAULT_DESIGN_THEME_ID) ||
    builtinDesignThemes[0]
  );
}

function loadInitialDesignTheme(): DesignTheme | null {
  try {
    if (typeof localStorage === 'undefined') return getDefaultDesignTheme();
    const knownIds = builtinDesignThemes.map((t) => t.id);
    const id = migrateDesignThemePreference(localStorage, knownIds);
    return builtinDesignThemes.find((t) => t.id === id) || getDefaultDesignTheme();
  } catch {
    return getDefaultDesignTheme();
  }
}

/** Get theme from design theme */
export function getThemeFromDesignTheme(designTheme: DesignTheme | null): Theme {
  if (!designTheme) return defaultTheme;

  const base = defaultTheme;

  // Apply design theme colors
  const themeColors = designTheme.tokens.colors
    ? applyDesignThemeColors(base.colors, designTheme.tokens.colors)
    : base.colors;

  // Apply design theme spacing (merge with base so all keys present)
  const spacing = { ...base.spacing, ...designTheme.tokens.spacing };

  // Apply design theme radius (merge with base so all keys present)
  const radius = { ...base.radius, ...designTheme.tokens.radius };

  // Apply design theme font (with defaults)
  const font = designTheme.tokens.font
    ? {
        family: designTheme.tokens.font.family || base.font.family,
        mono: designTheme.tokens.font.mono || base.font.mono,
        size: { ...base.font.size, ...designTheme.tokens.font.size },
      }
    : base.font;

  return {
    name: isLightDesignTheme(designTheme) ? 'light' : 'dark',
    colors: themeColors,
    spacing,
    radius,
    font,
  };
}

export function ThemeProvider({ children }: { children: React.ReactNode }) {
  // Design theme state — new installs get Atelier; existing users keep their
  // stored theme (legacy users without a stored id keep the old Airbnb default).
  const [designTheme, setDesignThemeState] = useState<DesignTheme | null>(() => loadInitialDesignTheme());

  // Compute full theme from design theme
  const theme = useMemo(() => {
    return getThemeFromDesignTheme(designTheme);
  }, [designTheme]);

  // Old color palette for App.tsx (backward compat)
  const oldColors = useMemo(() => {
    const c = theme.colors;
    return {
      bg: c.bg,
      bgSecondary: c.bgSecondary,
      bgTertiary: c.bgTertiary,
      bgElevated: c.bgElevated,
      bgHover: c.bgHover,
      bgActive: c.bgActive,
      bgSelected: c.bgSelected,
      surface: c.surface,
      surfaceHover: c.surfaceHover,
      surfaceActive: c.surfaceActive,
      text: c.text,
      textSecondary: c.textSecondary,
      textTertiary: c.textTertiary,
      textMuted: c.textMuted,
      textPlaceholder: c.textPlaceholder,
      textInverse: c.textInverse,
      textDisabled: c.textDisabled,
      border: c.border,
      borderLight: c.borderLight,
      borderStrong: c.borderStrong,
      borderHover: c.borderHover,
      primary: c.primary,
      primaryHover: c.primaryHover,
      primaryActive: c.primaryActive,
      success: c.success,
      warning: c.warning,
      error: c.error,
      danger: c.danger,
      focusRing: c.focusRing,
      overlay: c.overlay,
      input: c.input,
      inputBorder: c.inputBorder,
      inputPlaceholder: c.inputPlaceholder,
      scrollbar: c.scrollbar,
      scrollbarHover: c.scrollbarHover,
      // createStyles takes the full Theme['colors'] shape incl. terminal
      terminal: c.terminal,
    };
  }, [theme]);

  const styles = useMemo(() => createStyles(oldColors), [oldColors]);

  // Set design theme and persist. `null` resets to the default (Atelier) and
  // persists it explicitly so "restore default" also sticks for legacy users.
  const setDesignTheme = useCallback((newTheme: DesignTheme | null) => {
    const resolved = newTheme || getDefaultDesignTheme();
    setDesignThemeState(resolved);
    try {
      localStorage.setItem(DESIGN_THEME_KEY, resolved.id);
      localStorage.setItem(DESIGN_THEME_MIGRATION_KEY, '1');
    } catch {
      /* storage unavailable — keep in-memory selection */
    }
  }, []);

  // Apply ALL CSS variables to :root
  useEffect(() => {
    const vars = generateCSSVariables(theme);
    const root = document.documentElement;

    // Remove all existing CSS variables
    const allVars = Object.keys(vars);
    allVars.forEach(k => root.style.removeProperty(k));

    // Set new CSS variables
    Object.entries(vars).forEach(([key, value]) => {
      root.style.setProperty(key, value);
    });

    // Elegance tokens (shadows / glow / motion) — prefer theme-specified,
    // fall back to Atelier defaults matching the active dark/light mode.
    const isDark = !isLightDesignTheme(designTheme);
    const primary = theme.colors.primary || '#7FA8FF';
    const visuals = designTheme?.tokens.visuals;
    const fallbackShadows = isDark ? ATELIER_SHADOWS_DARK : ATELIER_SHADOWS_LIGHT;
    const glow = visuals?.glow || `0 0 0 2px ${theme.colors.focusRing || `${primary}99`}`;
    root.style.setProperty('--shadow-xs', visuals?.shadows?.xs || fallbackShadows.xs);
    root.style.setProperty('--shadow-sm', visuals?.shadows?.sm || fallbackShadows.sm);
    root.style.setProperty('--shadow-md', visuals?.shadows?.md || fallbackShadows.md);
    root.style.setProperty('--shadow-lg', visuals?.shadows?.lg || fallbackShadows.lg);
    root.style.setProperty('--glow', glow);
    root.style.setProperty('--transition', visuals?.transition || defaultVisuals.transition);

    root.setAttribute('data-theme', isLightDesignTheme(designTheme) ? 'light' : 'dark');
    root.setAttribute('data-design-theme', designTheme?.id || DEFAULT_DESIGN_THEME_ID);
  }, [theme, designTheme]);

  const value = useMemo(() => ({
    designTheme,
    setDesignTheme,
    availableDesignThemes: builtinDesignThemes,
    theme,
    colors: theme.colors,
    styles,
  }), [designTheme, setDesignTheme, theme, styles]);

  return (
    <ThemeContext.Provider value={value}>
      {children}
    </ThemeContext.Provider>
  );
}

// Hook to use theme
export function useTheme() {
  const context = useContext(ThemeContext);
  if (!context) {
    throw new Error('useTheme must be used within ThemeProvider');
  }
  return context;
}

// Alias: returns theme colors (backward compat)
export function useColors() {
  const { colors } = useTheme();
  return colors;
}
