/**
 * theme.ts — SeeleLink Unified Theme System
 *
 * 统一 Theme 接口 + 完整的 darkTheme/lightTheme 数据 + CSS 变量生成。
 *
 * 三套来源已合并：
 *  - types.ts (旧): surface, surfaceHover, borderLight  …
 *  - theme.ts (旧): bgSecondary, textSecondary, input*, scrollbar … (generateCSSVariables)
 *  - src/ui/theme.ts (VSCode 风格): createStyles, colors 对象 (独立存在)
 *
 * 现在：darkTheme / lightTheme 包含完整的 color token，
 * generateCSSVariables 生成所有 CSS 变量供 primitives 使用，
 * useThemeStyles 读取 theme.colors.* 供 App.tsx 使用。
 */
import type { Theme } from './types';
import { getUiMetrics } from '../platform';
import {
  ATELIER_DARK_COLORS,
  ATELIER_LIGHT_COLORS,
  ATELIER_FONT_SANS,
  ATELIER_FONT_MONO,
  ATELIER_FONT_SIZE,
  ATELIER_SPACING,
  ATELIER_RADIUS,
  ATELIER_SPACE_SCALE,
  ATELIER_RADIUS_FULL,
  ATELIER_TYPE_SCALE,
  ATELIER_SHADOWS_DARK,
  ATELIER_MOTION,
  DEFAULT_MONO_FONT_STACK,
  TERMINAL_FIXED_THEME,
  PROTOCOL_BADGE_COLORS,
  PROTOCOL_BADGE_COLORS_LIGHT,
  withAlpha,
  deriveAccentTokens,
} from './tokens';

// 平台 UI 度量（macOS 按 HIG：13pt 正文 / 6-10 圆角 / 24px 状态栏 / 260 侧栏）
const PLATFORM = typeof window !== 'undefined' ? window.electronAPI?.platform : undefined;
const UI = getUiMetrics(PLATFORM);

// ── Dark Theme (Atelier Obsidian defaults) ───────────────────────────────────
export const darkTheme: Theme = {
  name: 'dark',
  colors: {
    ...ATELIER_DARK_COLORS,
    // Required color fields (DesignThemeColors makes them optional)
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

// ── Light Theme (Atelier Porcelain defaults) ─────────────────────────────────
export const lightTheme: Theme = {
  name: 'light',
  colors: {
    ...ATELIER_LIGHT_COLORS,
    bg: ATELIER_LIGHT_COLORS.bg!,
    bgSecondary: ATELIER_LIGHT_COLORS.bgSecondary!,
    bgTertiary: ATELIER_LIGHT_COLORS.bgTertiary!,
    bgElevated: ATELIER_LIGHT_COLORS.bgElevated!,
    bgHover: ATELIER_LIGHT_COLORS.bgHover!,
    bgActive: ATELIER_LIGHT_COLORS.bgActive!,
    bgSelected: ATELIER_LIGHT_COLORS.bgSelected!,
    surface: ATELIER_LIGHT_COLORS.surface!,
    surfaceHover: ATELIER_LIGHT_COLORS.surfaceHover!,
    surfaceActive: ATELIER_LIGHT_COLORS.surfaceActive!,
    border: ATELIER_LIGHT_COLORS.border!,
    borderLight: ATELIER_LIGHT_COLORS.borderLight!,
    borderStrong: ATELIER_LIGHT_COLORS.borderStrong!,
    borderHover: ATELIER_LIGHT_COLORS.borderHover!,
    primary: ATELIER_LIGHT_COLORS.primary!,
    primaryHover: ATELIER_LIGHT_COLORS.primaryHover!,
    primaryActive: ATELIER_LIGHT_COLORS.primaryActive!,
    success: ATELIER_LIGHT_COLORS.success!,
    warning: ATELIER_LIGHT_COLORS.warning!,
    error: ATELIER_LIGHT_COLORS.error!,
    danger: ATELIER_LIGHT_COLORS.danger!,
    text: ATELIER_LIGHT_COLORS.text!,
    textSecondary: ATELIER_LIGHT_COLORS.textSecondary!,
    textTertiary: ATELIER_LIGHT_COLORS.textTertiary!,
    textMuted: ATELIER_LIGHT_COLORS.textMuted!,
    textPlaceholder: ATELIER_LIGHT_COLORS.textPlaceholder!,
    textInverse: ATELIER_LIGHT_COLORS.textInverse!,
    textDisabled: ATELIER_LIGHT_COLORS.textDisabled!,
    input: ATELIER_LIGHT_COLORS.input!,
    inputBorder: ATELIER_LIGHT_COLORS.inputBorder!,
    inputPlaceholder: ATELIER_LIGHT_COLORS.inputPlaceholder!,
    scrollbar: ATELIER_LIGHT_COLORS.scrollbar!,
    scrollbarHover: ATELIER_LIGHT_COLORS.scrollbarHover!,
    focusRing: ATELIER_LIGHT_COLORS.focusRing!,
    overlay: ATELIER_LIGHT_COLORS.overlay!,
    terminal: ATELIER_LIGHT_COLORS.terminal!,
  },
  spacing: { ...ATELIER_SPACING },
  radius: { ...ATELIER_RADIUS },
  font: {
    family: ATELIER_FONT_SANS,
    mono: ATELIER_FONT_MONO,
    size: { ...ATELIER_FONT_SIZE },
  },
};

// ── CSS Variable Generator ─────────────────────────────────────────────────────
// Generates CSS custom properties for primitives.tsx which uses var(--xxx) directly.
export function generateCSSVariables(theme: Theme): Record<string, string> {
  const vars: Record<string, string> = {};
  const c = theme.colors;

  // Background
  vars['--bg'] = c.bg;
  vars['--bg-secondary'] = c.bgSecondary;
  vars['--bg-tertiary'] = c.bgTertiary;
  vars['--bg-elevated'] = c.bgElevated;
  vars['--bg-hover'] = c.bgHover;
  vars['--bg-active'] = c.bgActive;
  vars['--bg-selected'] = c.bgSelected;

  // Surface (expose for consistency even though primitives use bg variants)
  vars['--surface'] = c.surface;
  vars['--surface-hover'] = c.surfaceHover;
  vars['--surface-active'] = c.surfaceActive;

  // Border
  vars['--border'] = c.border;
  vars['--border-light'] = c.borderLight;
  vars['--border-strong'] = c.borderStrong;
  vars['--border-hover'] = c.borderHover;

  // Primary
  vars['--primary'] = c.primary;
  vars['--primary-hover'] = c.primaryHover;
  vars['--primary-active'] = c.primaryActive;

  // Extended accent tokens — legacy themes derive them from `primary` so the
  // Atelier palette never leaks into the other 16 themes.
  const derivedAccent = deriveAccentTokens(c.primary);
  vars['--primary-subtle'] = c.primarySubtle || derivedAccent.primarySubtle;
  vars['--primary-border'] = c.primaryBorder || derivedAccent.primaryBorder;
  vars['--on-primary'] = c.onPrimary || derivedAccent.onPrimary;

  // Extended surface / border tokens
  vars['--surface-overlay'] = c.surfaceOverlay || c.bgElevated;
  vars['--border-hairline'] = c.borderHairline || c.borderLight;

  // Semantic
  vars['--success'] = c.success;
  vars['--warning'] = c.warning;
  vars['--error'] = c.error;
  vars['--danger'] = c.danger;

  // Text
  vars['--text'] = c.text;
  vars['--text-secondary'] = c.textSecondary;
  vars['--text-tertiary'] = c.textTertiary;
  vars['--text-muted'] = c.textMuted;
  vars['--text-placeholder'] = c.textPlaceholder;
  vars['--text-inverse'] = c.textInverse;
  vars['--text-disabled'] = c.textDisabled;

  // Input
  vars['--input'] = c.input;
  vars['--input-border'] = c.inputBorder;
  vars['--input-placeholder'] = c.inputPlaceholder;

  // Scrollbar
  vars['--scrollbar'] = c.scrollbar;
  vars['--scrollbar-hover'] = c.scrollbarHover;

  // Overlay
  vars['--focus-ring'] = c.focusRing;
  vars['--overlay'] = c.overlay;

  // Terminal (always dark)
  vars['--terminal-bg'] = c.terminal?.bg || TERMINAL_FIXED_THEME.background;
  vars['--terminal-text'] = c.terminal?.text || TERMINAL_FIXED_THEME.foreground;

  // Protocol badge accents (theme-aware)
  const badgePalette = theme.name === 'light' ? PROTOCOL_BADGE_COLORS_LIGHT : PROTOCOL_BADGE_COLORS;
  Object.entries(badgePalette).forEach(([key, value]) => {
    vars[`--badge-${key}`] = value;
    vars[`--badge-${key}-bg`] = withAlpha(value, 0.14);
  });

  // Spacing (legacy 5-step + 4px-grid space scale)
  Object.entries(theme.spacing).forEach(([key, value]) => {
    vars[`--spacing-${key}`] = `${value}px`;
  });
  Object.entries(ATELIER_SPACE_SCALE).forEach(([key, value]) => {
    vars[`--space-${key}`] = `${value}px`;
  });

  // Border radius
  Object.entries(theme.radius).forEach(([key, value]) => {
    vars[`--radius-${key}`] = `${value}px`;
  });
  vars['--radius-full'] = `${ATELIER_RADIUS_FULL}px`;

  // Font stacks
  const monoStack = theme.font.mono || DEFAULT_MONO_FONT_STACK;
  vars['--font-family'] = theme.font.family;
  vars['--font-sans'] = theme.font.family;
  vars['--font-family-mono'] = monoStack;
  vars['--font-mono'] = monoStack;

  // Font sizes
  Object.entries(theme.font.size).forEach(([key, value]) => {
    vars[`--font-size-${key}`] = `${value}px`;
  });

  // Role-based type scale
  Object.entries(ATELIER_TYPE_SCALE).forEach(([role, token]) => {
    vars[`--text-${role}`] = `${token.size}px`;
    vars[`--leading-${role}`] = `${token.lineHeight}`;
    vars[`--weight-${role}`] = `${token.weight}`;
    if (token.letterSpacing) vars[`--tracking-${role}`] = token.letterSpacing;
  });

  // Motion
  vars['--dur-instant'] = ATELIER_MOTION.durInstant;
  vars['--dur-fast'] = ATELIER_MOTION.durFast;
  vars['--dur-normal'] = ATELIER_MOTION.durNormal;
  vars['--dur-slow'] = ATELIER_MOTION.durSlow;
  vars['--ease-standard'] = ATELIER_MOTION.easeStandard;
  vars['--ease-emphasized'] = ATELIER_MOTION.easeEmphasized;
  vars['--transition'] = ATELIER_MOTION.transition;

  return vars;
}

// Re-export type for consumers
export type { Theme } from './types';

// ── Old Design Tokens (for compatibility with App.tsx createStyles) ─────────────────────
// These tokens were in the original src/ui/theme.ts; stacks now follow Atelier.
export const typography = {
  fontFamily: ATELIER_FONT_SANS,
  fontFamilyMono: ATELIER_FONT_MONO,
  size: { xs: 10, sm: 11, base: UI.baseFontSize, md: 13, lg: UI.baseFontSize >= 13 ? 15 : 14, xl: 16, xxl: 18, title: 20 },
  weight: { regular: 400, medium: 500, semibold: 600, bold: 700 },
  lineHeight: { tight: 1.2, normal: 1.5, relaxed: 1.75 },
};

export const spacing = {
  xxs: 4, xs: 6, sm: 8, md: 12, lg: 16, xl: 20, xxl: 28,
};

export const radius = {
  sm: UI.radiusSm,
  md: UI.radiusMd,
  lg: UI.radiusLg,
  full: 9999,
};

export const shadows = { ...ATELIER_SHADOWS_DARK };

export const transitions = {
  fast: '90ms cubic-bezier(0.2, 0, 0, 1)',
  normal: '150ms cubic-bezier(0.2, 0, 0, 1)',
  slow: '220ms cubic-bezier(0.2, 0, 0, 1)',
};

// Re-export aliases for consumers that use Typography/Spacing naming
export const Typography = {
  fontSize: typography.size,
  fontWeight: typography.weight,
  lineHeight: typography.lineHeight,
};

export const Spacing = spacing;
export const BorderRadius = radius;
export const Shadows = shadows;
export const Transitions = transitions;

// ── Backward-compatible color objects (used by App.tsx + createStyles) ─────────────────────
// Values are now synced with darkTheme/lightTheme to ensure single source of truth.
export const colors = {
  light: {
    ...ATELIER_LIGHT_COLORS,
    bg: ATELIER_LIGHT_COLORS.bg!,
    bgSecondary: ATELIER_LIGHT_COLORS.bgSecondary!,
    bgTertiary: ATELIER_LIGHT_COLORS.bgTertiary!,
    bgElevated: ATELIER_LIGHT_COLORS.bgElevated!,
    bgHover: ATELIER_LIGHT_COLORS.bgHover!,
    bgActive: ATELIER_LIGHT_COLORS.bgActive!,
    bgSelected: ATELIER_LIGHT_COLORS.bgSelected!,
    surface: ATELIER_LIGHT_COLORS.surface!,
    surfaceHover: ATELIER_LIGHT_COLORS.surfaceHover!,
    surfaceActive: ATELIER_LIGHT_COLORS.surfaceActive!,
    text: ATELIER_LIGHT_COLORS.text!,
    textSecondary: ATELIER_LIGHT_COLORS.textSecondary!,
    textTertiary: ATELIER_LIGHT_COLORS.textTertiary!,
    textMuted: ATELIER_LIGHT_COLORS.textMuted!,
    textPlaceholder: ATELIER_LIGHT_COLORS.textPlaceholder!,
    textInverse: ATELIER_LIGHT_COLORS.textInverse!,
    textDisabled: ATELIER_LIGHT_COLORS.textDisabled!,
    border: ATELIER_LIGHT_COLORS.border!,
    borderLight: ATELIER_LIGHT_COLORS.borderLight!,
    borderStrong: ATELIER_LIGHT_COLORS.borderStrong!,
    borderHover: ATELIER_LIGHT_COLORS.borderHover!,
    primary: ATELIER_LIGHT_COLORS.primary!,
    primaryHover: ATELIER_LIGHT_COLORS.primaryHover!,
    primaryActive: ATELIER_LIGHT_COLORS.primaryActive!,
    primarySubtle: ATELIER_LIGHT_COLORS.primarySubtle!,
    primaryBorder: ATELIER_LIGHT_COLORS.primaryBorder!,
    onPrimary: ATELIER_LIGHT_COLORS.onPrimary!,
    success: ATELIER_LIGHT_COLORS.success!,
    warning: ATELIER_LIGHT_COLORS.warning!,
    error: ATELIER_LIGHT_COLORS.error!,
    danger: ATELIER_LIGHT_COLORS.danger!,
    focusRing: ATELIER_LIGHT_COLORS.focusRing!,
    overlay: ATELIER_LIGHT_COLORS.overlay!,
    input: ATELIER_LIGHT_COLORS.input!,
    inputBorder: ATELIER_LIGHT_COLORS.inputBorder!,
    inputPlaceholder: ATELIER_LIGHT_COLORS.inputPlaceholder!,
    scrollbar: ATELIER_LIGHT_COLORS.scrollbar!,
    scrollbarHover: ATELIER_LIGHT_COLORS.scrollbarHover!,
    surfaceOverlay: ATELIER_LIGHT_COLORS.surfaceOverlay!,
    borderHairline: ATELIER_LIGHT_COLORS.borderHairline!,
    terminal: ATELIER_LIGHT_COLORS.terminal!,
  },
  dark: {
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
    text: ATELIER_DARK_COLORS.text!,
    textSecondary: ATELIER_DARK_COLORS.textSecondary!,
    textTertiary: ATELIER_DARK_COLORS.textTertiary!,
    textMuted: ATELIER_DARK_COLORS.textMuted!,
    textPlaceholder: ATELIER_DARK_COLORS.textPlaceholder!,
    textInverse: ATELIER_DARK_COLORS.textInverse!,
    textDisabled: ATELIER_DARK_COLORS.textDisabled!,
    border: ATELIER_DARK_COLORS.border!,
    borderLight: ATELIER_DARK_COLORS.borderLight!,
    borderStrong: ATELIER_DARK_COLORS.borderStrong!,
    borderHover: ATELIER_DARK_COLORS.borderHover!,
    primary: ATELIER_DARK_COLORS.primary!,
    primaryHover: ATELIER_DARK_COLORS.primaryHover!,
    primaryActive: ATELIER_DARK_COLORS.primaryActive!,
    primarySubtle: ATELIER_DARK_COLORS.primarySubtle!,
    primaryBorder: ATELIER_DARK_COLORS.primaryBorder!,
    onPrimary: ATELIER_DARK_COLORS.onPrimary!,
    success: ATELIER_DARK_COLORS.success!,
    warning: ATELIER_DARK_COLORS.warning!,
    error: ATELIER_DARK_COLORS.error!,
    danger: ATELIER_DARK_COLORS.danger!,
    focusRing: ATELIER_DARK_COLORS.focusRing!,
    overlay: ATELIER_DARK_COLORS.overlay!,
    input: ATELIER_DARK_COLORS.input!,
    inputBorder: ATELIER_DARK_COLORS.inputBorder!,
    inputPlaceholder: ATELIER_DARK_COLORS.inputPlaceholder!,
    scrollbar: ATELIER_DARK_COLORS.scrollbar!,
    scrollbarHover: ATELIER_DARK_COLORS.scrollbarHover!,
    surfaceOverlay: ATELIER_DARK_COLORS.surfaceOverlay!,
    borderHairline: ATELIER_DARK_COLORS.borderHairline!,
    terminal: ATELIER_DARK_COLORS.terminal!,
  },
};

// ── createStyles (App.tsx relies on this) ───────────────────────────────────────────
export function createStyles(theme: Theme['colors']) {
  // Uses unified Theme['colors'] to match darkTheme/lightTheme values
  const t = theme as typeof colors.light;
  return {
    container: {
      // 高度用 100%(配合 index.css 里 html/body/#root 的 height:100%),
      // 不用 100vh:浏览器模式下容器带 CSS zoom 时 vh 不随缩放补偿,会把底部顶出/留空。
      display: 'flex', flexDirection: 'column' as const, height: '100%',
      backgroundColor: t.bg, color: t.text,
      fontFamily: typography.fontFamily, fontSize: typography.size.base, overflow: 'hidden',
    },
    titleBar: {
      height: UI.titleBarHeight, backgroundColor: t.bgSecondary, borderBottom: `1px solid ${t.border}`,
      display: 'flex', alignItems: 'center', padding: `0 ${spacing.sm}`,
      gap: spacing.xs, WebkitAppRegion: 'drag' as const, userSelect: 'none' as const,
    },
    logo: {
      display: 'flex', alignItems: 'center', gap: spacing.xxs,
      fontSize: typography.size.sm, fontWeight: typography.weight.medium, color: t.text,
    },
    menuBar: { display: 'flex', alignItems: 'center', gap: 1, marginLeft: spacing.md, WebkitAppRegion: 'no-drag' as const },
    menuItem: {
      padding: `${spacing.xxs}px ${spacing.sm}px`, fontSize: typography.size.sm,
      color: t.textSecondary, borderRadius: radius.sm, cursor: 'pointer',
      transition: transitions.fast, border: 'none', background: 'transparent',
    },
    content: { flex: 1, display: 'flex', overflow: 'hidden' },
    sidebar: {
      width: UI.sidebarWidth, backgroundColor: t.bgSecondary, borderRight: `1px solid ${t.border}`,
      display: 'flex', flexDirection: 'column' as const, overflow: 'hidden',
    },
    sidebarHeader: {
      height: 36, padding: `0 ${spacing.sm}`, borderBottom: `1px solid ${t.border}`,
      display: 'flex', alignItems: 'center', justifyContent: 'space-between',
    },
    sidebarTitle: {
      fontSize: typography.size.xs, fontWeight: typography.weight.semibold,
      color: t.textSecondary, textTransform: 'uppercase' as const, letterSpacing: '0.5px',
    },
    sidebarContent: { flex: 1, overflow: 'auto', padding: `${spacing.xxs}px 0` },
    searchBar: { padding: `${spacing.xs}px ${spacing.sm}px`, borderBottom: `1px solid ${t.border}` },
    searchInput: {
      width: '100%', padding: `${spacing.xxs}px ${spacing.xs}px`, height: 24,
      fontSize: typography.size.sm, fontFamily: 'inherit',
      backgroundColor: t.bg, color: t.text, border: `1px solid ${t.border}`,
      borderRadius: radius.sm, outline: 'none', transition: transitions.fast,
      boxSizing: 'border-box' as const,
    },
    connectionItem: {
      display: 'flex', alignItems: 'center', gap: spacing.sm,
      padding: `${spacing.xs}px ${spacing.sm}px`, cursor: 'pointer',
      transition: 'background-color 0.08s', backgroundColor: 'transparent',
      border: 'none', width: '100%', textAlign: 'left' as const, color: t.text,
      // macOS：列表行内缩 + 圆角选中，贴近原生侧栏
      ...(UI.sidebarItemInset > 0
        ? { margin: `0 ${UI.sidebarItemInset}px`, width: `calc(100% - ${UI.sidebarItemInset * 2}px)`, borderRadius: UI.radiusSm }
        : {}),
    },
    connectionItemHover: { backgroundColor: t.bgHover },
    connectionItemActive: { backgroundColor: t.bgSelected },
    connectionName: {
      fontSize: typography.size.sm, fontWeight: typography.weight.regular,
      color: 'inherit', flex: 1, overflow: 'hidden',
      textOverflow: 'ellipsis', whiteSpace: 'nowrap' as const,
    },
    connectionStatus: { width: 6, height: 6, borderRadius: '50%', flexShrink: 0 },
    tabBar: {
      display: 'flex', backgroundColor: t.bgSecondary, borderBottom: `1px solid ${t.border}`,
      padding: `0 ${spacing.xxs}`, gap: 1, overflowX: 'auto', overflowY: 'hidden', minHeight: 36,
    },
    tab: {
      display: 'flex', alignItems: 'center', gap: spacing.xs,
      padding: `${spacing.xs}px ${spacing.md}px`, fontSize: typography.size.sm,
      color: t.textSecondary, cursor: 'pointer', borderBottom: '2px solid transparent',
      transition: transitions.fast, whiteSpace: 'nowrap' as const, height: 35,
    },
    tabHover: { backgroundColor: t.bgHover },
    tabActive: { color: t.text, borderBottomColor: t.primary, backgroundColor: t.bg },
    tabClose: {
      width: 14, height: 14, borderRadius: radius.sm, display: 'flex',
      alignItems: 'center', justifyContent: 'center', fontSize: 9,
    },
    mainArea: { flex: 1, display: 'flex', flexDirection: 'column' as const, overflow: 'hidden' },
    terminalContainer: { flex: 1, overflow: 'hidden', backgroundColor: t.bg, borderTop: `1px solid ${t.border}` },
    statusBar: {
      height: UI.statusBarHeight, backgroundColor: t.bgSecondary, borderTop: `1px solid ${t.border}`,
      display: 'flex', alignItems: 'center', padding: `0 ${spacing.sm}`, gap: spacing.lg,
      fontSize: UI.statusBarFontSize, color: t.textSecondary,
    },
    statusItem: { display: 'flex', alignItems: 'center', gap: spacing.xxs },
    button: {
      padding: `${spacing.xs}px ${spacing.sm}px`, fontSize: typography.size.sm,
      backgroundColor: t.bgSecondary, color: t.text, border: `1px solid ${t.border}`,
      borderRadius: radius.sm, cursor: 'pointer', transition: transitions.fast,
    },
    buttonPrimary: {
      padding: `${spacing.xs}px ${spacing.sm}px`, fontSize: typography.size.sm,
      backgroundColor: t.primary, color: (t as { onPrimary?: string }).onPrimary || '#FFFFFF', border: 'none',
      borderRadius: radius.sm, cursor: 'pointer', transition: transitions.fast,
    },
    buttonSecondary: {
      padding: `${spacing.xs}px ${spacing.sm}px`, fontSize: typography.size.sm,
      backgroundColor: 'transparent', color: t.text, border: `1px solid ${t.border}`,
      borderRadius: radius.sm, cursor: 'pointer', transition: transitions.fast,
    },
    buttonAdd: {
      padding: `${spacing.xxs}px ${spacing.xs}px`, fontSize: typography.size.xs,
      backgroundColor: 'transparent', color: t.textSecondary,
      border: `1px dashed ${t.border}`, borderRadius: radius.sm,
      cursor: 'pointer', transition: transitions.fast,
    },
    input: {
      width: '100%', padding: `${spacing.xs}px ${spacing.sm}px`,
      fontSize: typography.size.sm, fontFamily: 'inherit',
      backgroundColor: t.bg, color: t.text, border: `1px solid ${t.border}`,
      borderRadius: radius.sm, outline: 'none', transition: transitions.fast,
      boxSizing: 'border-box' as const,
    },
    select: {
      width: '100%', padding: `${spacing.xs}px ${spacing.sm}px`,
      fontSize: typography.size.sm, fontFamily: 'inherit',
      backgroundColor: t.bg, color: t.text, border: `1px solid ${t.border}`,
      borderRadius: radius.sm, outline: 'none', cursor: 'pointer',
      boxSizing: 'border-box' as const,
    },
    modal: {
      position: 'fixed' as const, top: 0, left: 0, right: 0, bottom: 0,
      backgroundColor: t.overlay, display: 'flex', alignItems: 'center',
      justifyContent: 'center', zIndex: 1000,
    },
    modalContent: {
      backgroundColor: t.surface, border: `1px solid ${t.border}`,
      borderRadius: radius.md, padding: spacing.lg,
      minWidth: 400, maxWidth: 600, boxShadow: shadows.lg,
    },
    modalTitle: {
      fontSize: typography.size.lg, fontWeight: typography.weight.semibold,
      color: t.text, marginBottom: spacing.md,
    },
    modalFooter: {
      display: 'flex', justifyContent: 'flex-end', gap: spacing.sm, marginTop: spacing.lg,
    },
  };
}

export type ThemeColors = typeof colors.light;
export type ThemeName = 'light' | 'dark';

// ── Morandi Color Schemes ─────────────────────────────────────────────────────────

export interface MorandiScheme {
  /** Unique identifier */
  id: string;
  /** Display name */
  name: string;
  /** Short label shown in UI */
  label: string;
  /** Description */
  description: string;
  /**
   * Color swatch preview (3 dots: primary, success, warning).
   * error = shift(primary, +180°), danger = darker(shift(primary, +180°)).
   */
  swatches: [string, string, string];
  /** Three core colors for dark theme */
  dark: {
    /** Scheme's primary hue — used for primary, primaryHover, primaryActive */
    primary: string;
    primaryHover: string;
    primaryActive: string;
    /** Complementary of primary — used for success */
    success: string;
    /** Triadic of primary — used for warning */
    warning: string;
    /** Complementary of primary — used for error */
    error: string;
    /** Darker complementary — used for danger */
    danger: string;
  };
  /** Three core colors for light theme */
  light: {
    primary: string;
    primaryHover: string;
    primaryActive: string;
    success: string;
    warning: string;
    error: string;
    danger: string;
  };
}

export const MORANDI_SCHEMES: MorandiScheme[] = [
  {
    id: 'default',
    name: '希儿',
    label: '希儿',
    description: '薰衣草紫 — 默认色系',
    swatches: ['#9878D8', '#D06888', '#58A898'],
    dark:  { primary: '#A888E8', primaryHover: '#C0A0F2', primaryActive: '#8060D0', success: '#D06888', warning: '#58A898', error: '#E07848', danger: '#D05838' },
    light: { primary: '#6040B8', primaryHover: '#5030A8', primaryActive: '#402098', success: '#A84060', warning: '#308878', error: '#B82020', danger: '#981010' },
  },
  {
    id: 'blue',
    name: 'Blue',
    label: '纯蓝',
    description: '纯净蓝色 — 经典沉稳',
    swatches: ['#5888E0', '#E08848', '#88E0B8'],
    dark:  { primary: '#7090F0', primaryHover: '#90A8F8', primaryActive: '#5078D8', success: '#E08848', warning: '#88E0B8', error: '#E05858', danger: '#C83838' },
    light: { primary: '#2848C0', primaryHover: '#1838B0', primaryActive: '#0828A0', success: '#A06818', warning: '#288878', error: '#A82020', danger: '#881010' },
  },
];

/** Get a Morandi scheme by id */
export function getMorandiScheme(id: string): MorandiScheme {
  return MORANDI_SCHEMES.find(s => s.id === id) ?? MORANDI_SCHEMES[0];
}

/**
 * Apply Morandi accent colors to a base theme.
 * Returns a new colors object with primary/success/warning/error/danger overridden.
 */
export function applyMorandi(
  baseColors: Theme['colors'],
  scheme: MorandiScheme
): Theme['colors'] {
  const isDark = baseColors.bg === darkTheme.colors.bg;
  const ac = isDark ? scheme.dark : scheme.light;
  const derived = deriveAccentTokens(ac.primary);
  return {
    ...baseColors,
    primary: ac.primary,
    primaryHover: ac.primaryHover,
    primaryActive: ac.primaryActive,
    primarySubtle: derived.primarySubtle,
    primaryBorder: derived.primaryBorder,
    success: ac.success,
    warning: ac.warning,
    error: ac.error,
    danger: ac.danger,
  };
}

/**
 * Determine if a background color needs white or dark text.
 * Uses perceived luminance formula (ITU-R BT.709).
 */
export function textColorForBg(bg: string): string {
  if (!bg) return '#FFFFFF';
  const hex = bg.replace('#', '');
  if (hex.length !== 6) return '#FFFFFF';
  const r = parseInt(hex.slice(0, 2), 16) / 255;
  const g = parseInt(hex.slice(2, 4), 16) / 255;
  const b = parseInt(hex.slice(4, 6), 16) / 255;
  // Perceived luminance
  const lum = 0.2126 * (r <= 0.03928 ? r / 12.92 : Math.pow((r + 0.055) / 1.055, 2.4))
             + 0.7152 * (g <= 0.03928 ? g / 12.92 : Math.pow((g + 0.055) / 1.055, 2.4))
             + 0.0722 * (b <= 0.03928 ? b / 12.92 : Math.pow((b + 0.055) / 1.055, 2.4));
  return lum > 0.35 ? '#333333' : '#FFFFFF';
}
