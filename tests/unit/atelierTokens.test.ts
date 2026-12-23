import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync, statSync } from 'fs';
import { resolve } from 'path';
import { builtinDesignThemes, atelierTheme, atelierLightTheme } from '../../src/ui/themes/design-themes';
import { airbnbTheme } from '../../src/ui/themes/design-themes/airbnb';
import {
  ATELIER_DARK_COLORS,
  ATELIER_LIGHT_COLORS,
  ATELIER_FONT_SANS,
  ATELIER_FONT_MONO,
  ATELIER_SHADOWS_DARK,
  ATELIER_SHADOWS_LIGHT,
  TERMINAL_ANSI_PALETTE,
  TERMINAL_FIXED_THEME,
  PROTOCOL_BADGE_COLORS,
  PROTOCOL_BADGE_COLORS_LIGHT,
  ATELIER_THEME_ID,
  ATELIER_LIGHT_THEME_ID,
  DESIGN_THEME_STORAGE_KEY,
  DESIGN_THEME_MIGRATION_KEY,
  resolveDesignThemeId,
  migrateDesignThemePreference,
  deriveAccentTokens,
  withAlpha,
  type ThemeStorageLike,
} from '../../src/ui/themes/tokens';
import { darkTheme, lightTheme, colors, generateCSSVariables, applyMorandi, MORANDI_SCHEMES } from '../../src/ui/themes/theme';
import {
  applyDesignThemeColors,
  getThemeFromDesignTheme,
} from '../../src/ui/themes/ThemeProvider';
import { buildTerminalTheme } from '../../src/ui/terminal/core/useTerminalTheme';
import {
  DEFAULT_LAYOUT_PRESET,
  LAYOUT_PRESET_STORAGE_KEY,
  getLayoutPreset,
  setLayoutPreset,
  normalizeLayoutPreset,
  isLayoutPreset,
} from '../../src/ui/store/uiPrefs';

// ── WCAG 2.x contrast helper ─────────────────────────────────────────────────

function luminance(hex: string): number {
  const h = hex.replace('#', '');
  const channels = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255);
  const [r, g, b] = channels.map((c) => (c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4)));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(fg: string, bg: string): number {
  const l1 = luminance(fg);
  const l2 = luminance(bg);
  const [hi, lo] = l1 > l2 ? [l1, l2] : [l2, l1];
  return (hi + 0.05) / (lo + 0.05);
}

class MemoryStorage implements ThemeStorageLike {
  private map = new Map<string, string>();
  getItem(key: string): string | null {
    return this.map.has(key) ? this.map.get(key)! : null;
  }
  setItem(key: string, value: string): void {
    this.map.set(key, value);
  }
  removeItem(key: string): void {
    this.map.delete(key);
  }
  entries(): Record<string, string> {
    return Object.fromEntries(this.map.entries());
  }
}

// ── Atelier themes & tokens ──────────────────────────────────────────────────

describe('Atelier design themes', () => {
  it('registers Atelier dark/light at the top while keeping the 16 legacy themes', () => {
    expect(builtinDesignThemes).toHaveLength(18);
    expect(builtinDesignThemes[0].id).toBe(ATELIER_THEME_ID);
    expect(builtinDesignThemes[1].id).toBe(ATELIER_LIGHT_THEME_ID);
    const ids = builtinDesignThemes.map((t) => t.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const legacy of ['airbnb', 'airbnb-light', 'linear', 'linear-light', 'stripe', 'claude', 'apple', 'apple-light', 'macey-aurora']) {
      expect(ids).toContain(legacy);
    }
  });

  it('exposes the exact ids, names and modes from implementation-spec §4.4', () => {
    expect(atelierTheme.id).toBe('atelier');
    expect(atelierTheme.name).toBe('Atelier 曜石');
    expect(atelierTheme.mode).toBe('dark');
    expect(atelierTheme.source).toBe('builtin');
    expect(atelierLightTheme.id).toBe('atelier-light');
    expect(atelierLightTheme.name).toBe('Atelier 月白');
    expect(atelierLightTheme.mode).toBe('light');
  });

  it('uses the §3.1 dark palette values', () => {
    const c = atelierTheme.tokens.colors;
    expect(c.bg).toBe('#0E0F12');
    expect(c.bgSecondary).toBe('#131418');
    expect(c.bgTertiary).toBe('#17191E');
    expect(c.bgElevated).toBe('#1D2026');
    expect(c.bgHover).toBe('#1F232B');
    expect(c.bgActive).toBe('#262B35');
    expect(c.bgSelected).toBe('#7FA8FF1F');
    expect(c.surface).toBe('#17191E');
    expect(c.surfaceOverlay).toBe('rgba(20, 22, 27, 0.86)');
    expect(c.border).toBe('#262A33');
    expect(c.borderLight).toBe('#1C1F26');
    expect(c.borderStrong).toBe('#333843');
    expect(c.borderHover).toBe('#3D4450');
    expect(c.primary).toBe('#7FA8FF');
    expect(c.primaryHover).toBe('#9BBDFF');
    expect(c.primaryActive).toBe('#5E8EF0');
    expect(c.primarySubtle).toBe('#7FA8FF1F');
    expect(c.primaryBorder).toBe('#7FA8FF55');
    expect(c.onPrimary).toBe('#0B1020');
    expect(c.success).toBe('#5BC98B');
    expect(c.warning).toBe('#E0A458');
    expect(c.error).toBe('#E5646A');
    expect(c.danger).toBe('#E5646A');
    expect(c.text).toBe('#ECEDEF');
    expect(c.textSecondary).toBe('#A6AAB3');
    expect(c.textTertiary).toBe('#7C818C');
    expect(c.textMuted).toBe('#6A6F7A');
    expect(c.textPlaceholder).toBe('#555A64');
    expect(c.textInverse).toBe('#0B0C0F');
    expect(c.textDisabled).toBe('#4A4F59');
    expect(c.input).toBe('#121418');
    expect(c.inputBorder).toBe('#2A2F39');
    expect(c.scrollbar).toBe('#2E333D');
    expect(c.scrollbarHover).toBe('#3D4450');
    expect(c.focusRing).toBe('#7FA8FF99');
    expect(c.overlay).toBe('rgba(6, 7, 9, 0.6)');
    expect(c.terminal).toEqual({ bg: '#0B0C0F', text: '#D8DCE3' });
  });

  it('uses the §3.1 light palette values', () => {
    const c = atelierLightTheme.tokens.colors;
    expect(c.bg).toBe('#F7F7F8');
    expect(c.bgSecondary).toBe('#F1F2F4');
    expect(c.bgTertiary).toBe('#EBECEF');
    expect(c.bgElevated).toBe('#FFFFFF');
    expect(c.bgHover).toBe('#ECEDF0');
    expect(c.bgActive).toBe('#E2E4E9');
    expect(c.bgSelected).toBe('#2456D614');
    expect(c.surface).toBe('#FFFFFF');
    expect(c.surfaceHover).toBe('#F5F6F8');
    expect(c.surfaceActive).toBe('#ECEEF2');
    expect(c.surfaceOverlay).toBe('rgba(255, 255, 255, 0.9)');
    expect(c.border).toBe('#E3E5EA');
    expect(c.borderLight).toBe('#ECEEF2');
    expect(c.borderStrong).toBe('#CDD1D9');
    expect(c.borderHover).toBe('#B9BEC9');
    expect(c.primary).toBe('#2456D6');
    expect(c.primaryHover).toBe('#1C47B8');
    expect(c.primaryActive).toBe('#163A9A');
    expect(c.primarySubtle).toBe('#2456D614');
    expect(c.primaryBorder).toBe('#2456D640');
    expect(c.onPrimary).toBe('#FFFFFF');
    expect(c.success).toBe('#177A4A');
    expect(c.warning).toBe('#9A5B0B');
    expect(c.error).toBe('#C8343C');
    expect(c.text).toBe('#16181D');
    expect(c.textSecondary).toBe('#525866');
    expect(c.textTertiary).toBe('#6B7180');
    expect(c.textMuted).toBe('#7A808D');
    expect(c.textPlaceholder).toBe('#9AA0AB');
    expect(c.textInverse).toBe('#FFFFFF');
    expect(c.textDisabled).toBe('#B4B9C2');
    expect(c.input).toBe('#FFFFFF');
    expect(c.inputBorder).toBe('#D5D8DF');
    expect(c.scrollbar).toBe('#C9CDD5');
    expect(c.scrollbarHover).toBe('#AEB4BF');
    expect(c.focusRing).toBe('#2456D666');
    expect(c.overlay).toBe('rgba(15, 18, 25, 0.35)');
    // Terminal stays dark in light mode.
    expect(c.terminal).toEqual({ bg: '#0B0C0F', text: '#D8DCE3' });
  });

  it('provides typography, spacing, radius, shadow and motion tokens', () => {
    expect(atelierTheme.tokens.font?.family).toBe(ATELIER_FONT_SANS);
    expect(atelierTheme.tokens.font?.mono).toBe(ATELIER_FONT_MONO);
    expect(ATELIER_FONT_SANS).toContain('Geist');
    expect(ATELIER_FONT_MONO).toBe('"Geist Mono", "JetBrains Mono", "SF Mono", "Cascadia Code", Consolas, monospace');
    expect(atelierTheme.tokens.font?.size).toEqual({ xs: 11, sm: 12, md: 13, lg: 15, xl: 20 });
    expect(atelierTheme.tokens.spacing).toEqual({ xs: 4, sm: 8, md: 12, lg: 16, xl: 20 });
    expect(atelierTheme.tokens.radius).toEqual({ sm: 6, md: 8, lg: 12 });
    expect(atelierLightTheme.tokens.radius).toEqual({ sm: 6, md: 8, lg: 12 });
    expect(atelierTheme.tokens.visuals?.shadows).toEqual(ATELIER_SHADOWS_DARK);
    expect(atelierLightTheme.tokens.visuals?.shadows).toEqual(ATELIER_SHADOWS_LIGHT);
    expect(atelierTheme.tokens.visuals?.transition).toBe('var(--dur-fast) var(--ease-standard)');
    expect(atelierLightTheme.tokens.visuals?.transition).toBe('var(--dur-fast) var(--ease-standard)');
  });

  it('meets WCAG contrast ratios from §3.1', () => {
    const d = ATELIER_DARK_COLORS;
    expect(contrast(d.text!, d.bg!)).toBeCloseTo(16.36, 1);
    expect(contrast(d.textSecondary!, d.bg!)).toBeCloseTo(8.23, 1);
    expect(contrast(d.textTertiary!, d.bg!)).toBeCloseTo(4.91, 1);
    expect(contrast(d.primary!, d.bg!)).toBeCloseTo(8.17, 1);
    expect(contrast(d.error!, d.bg!)).toBeCloseTo(5.81, 1);
    expect(contrast(d.onPrimary!, d.primary!)).toBeGreaterThanOrEqual(4.5);

    const l = ATELIER_LIGHT_COLORS;
    expect(contrast(l.text!, l.bg!)).toBeCloseTo(16.59, 1);
    expect(contrast(l.textSecondary!, l.bg!)).toBeCloseTo(6.66, 1);
    expect(contrast(l.textTertiary!, l.surface!)).toBeCloseTo(4.88, 1);
    expect(contrast(l.primary!, l.bg!)).toBeCloseTo(5.81, 1);
    expect(contrast(l.error!, l.surface!)).toBeCloseTo(5.23, 1);
    expect(contrast(l.onPrimary!, l.primary!)).toBeGreaterThanOrEqual(4.5);
  });

  it('defines protocol badge colors per §3.2', () => {
    expect(PROTOCOL_BADGE_COLORS).toEqual({
      ssh: '#7FA8FF', serial: '#E0A458', netserial: '#BB9AF7', android: '#9ECE6A',
      ftp: '#7DCFFF', ir: '#F07178', device: '#A6AAB3',
    });
    expect(PROTOCOL_BADGE_COLORS_LIGHT).toEqual({
      ssh: '#2456D6', serial: '#9A5B0B', netserial: '#6D3FC4', android: '#3E7A1E',
      ftp: '#1A6E96', ir: '#B23A44', device: '#525866',
    });
  });
});

// ── Fixed ANSI palette ───────────────────────────────────────────────────────

describe('fixed terminal ANSI palette', () => {
  it('matches §3.3 exactly', () => {
    expect(TERMINAL_ANSI_PALETTE).toEqual({
      black: '#16171A', red: '#F07178', green: '#9ECE6A', yellow: '#E0AF68',
      blue: '#7AA2F7', magenta: '#BB9AF7', cyan: '#7DCFFF', white: '#C0CAF5',
      brightBlack: '#3B4048', brightRed: '#FF8B91', brightGreen: '#B4E07F', brightYellow: '#F2C57F',
      brightBlue: '#9AB8FF', brightMagenta: '#D0B4FF', brightCyan: '#9BE0FF', brightWhite: '#E6ECFF',
    });
    expect(TERMINAL_FIXED_THEME.cursor).toBe('#ECEDEF');
    expect(TERMINAL_FIXED_THEME.selectionBackground).toBe('#7FA8FF40');
    expect(TERMINAL_FIXED_THEME.background).toBe('#0B0C0F');
    expect(TERMINAL_FIXED_THEME.foreground).toBe('#D8DCE3');
  });

  it('keeps ANSI colors fixed regardless of UI theme', () => {
    const dark = buildTerminalTheme(ATELIER_DARK_COLORS.terminal);
    const light = buildTerminalTheme(ATELIER_LIGHT_COLORS.terminal);
    expect(dark.background).toBe('#0B0C0F');
    expect(dark.foreground).toBe('#D8DCE3');
    expect(light.background).toBe('#0B0C0F');
    expect(light.foreground).toBe('#D8DCE3');
    for (const key of Object.keys(TERMINAL_ANSI_PALETTE) as Array<keyof typeof TERMINAL_ANSI_PALETTE>) {
      expect(dark[key]).toBe(TERMINAL_ANSI_PALETTE[key]);
      expect(light[key]).toBe(TERMINAL_ANSI_PALETTE[key]);
    }
    expect(dark.blue).toBe('#7AA2F7');
    expect(dark.red).toBe('#F07178');
    expect(light.cursor).toBe('#ECEDEF');
    expect(light.selectionBackground).toBe('#7FA8FF40');
  });

  it('falls back to the fixed terminal surface when no terminal tokens exist', () => {
    const t = buildTerminalTheme(undefined);
    expect(t.background).toBe('#0B0C0F');
    expect(t.foreground).toBe('#D8DCE3');
    expect(t.cursorAccent).toBe('#0B0C0F');
  });
});

// ── CSS variables & legacy fallbacks ─────────────────────────────────────────

describe('generateCSSVariables (Atelier + legacy fallbacks)', () => {
  it('outputs the full §3.1 dark variable set', () => {
    const vars = generateCSSVariables(darkTheme);
    expect(vars['--bg']).toBe('#0E0F12');
    expect(vars['--bg-secondary']).toBe('#131418');
    expect(vars['--bg-tertiary']).toBe('#17191E');
    expect(vars['--bg-elevated']).toBe('#1D2026');
    expect(vars['--bg-hover']).toBe('#1F232B');
    expect(vars['--bg-active']).toBe('#262B35');
    expect(vars['--bg-selected']).toBe('#7FA8FF1F');
    expect(vars['--surface']).toBe('#17191E');
    expect(vars['--surface-hover']).toBe('#1F232B');
    expect(vars['--surface-active']).toBe('#262B35');
    expect(vars['--surface-overlay']).toBe('rgba(20, 22, 27, 0.86)');
    expect(vars['--border']).toBe('#262A33');
    expect(vars['--border-light']).toBe('#1C1F26');
    expect(vars['--border-strong']).toBe('#333843');
    expect(vars['--border-hover']).toBe('#3D4450');
    expect(vars['--primary']).toBe('#7FA8FF');
    expect(vars['--primary-hover']).toBe('#9BBDFF');
    expect(vars['--primary-active']).toBe('#5E8EF0');
    expect(vars['--primary-subtle']).toBe('#7FA8FF1F');
    expect(vars['--primary-border']).toBe('#7FA8FF55');
    expect(vars['--on-primary']).toBe('#0B1020');
    expect(vars['--success']).toBe('#5BC98B');
    expect(vars['--warning']).toBe('#E0A458');
    expect(vars['--error']).toBe('#E5646A');
    expect(vars['--danger']).toBe('#E5646A');
    expect(vars['--text']).toBe('#ECEDEF');
    expect(vars['--text-secondary']).toBe('#A6AAB3');
    expect(vars['--text-tertiary']).toBe('#7C818C');
    expect(vars['--text-muted']).toBe('#6A6F7A');
    expect(vars['--text-placeholder']).toBe('#555A64');
    expect(vars['--text-inverse']).toBe('#0B0C0F');
    expect(vars['--text-disabled']).toBe('#4A4F59');
    expect(vars['--input']).toBe('#121418');
    expect(vars['--input-border']).toBe('#2A2F39');
    expect(vars['--input-placeholder']).toBe('#555A64');
    expect(vars['--scrollbar']).toBe('#2E333D');
    expect(vars['--scrollbar-hover']).toBe('#3D4450');
    expect(vars['--focus-ring']).toBe('#7FA8FF99');
    expect(vars['--overlay']).toBe('rgba(6, 7, 9, 0.6)');
    expect(vars['--terminal-bg']).toBe('#0B0C0F');
    expect(vars['--terminal-text']).toBe('#D8DCE3');
  });

  it('outputs the full §3.1 light variable set', () => {
    const vars = generateCSSVariables(lightTheme);
    expect(vars['--bg']).toBe('#F7F7F8');
    expect(vars['--bg-secondary']).toBe('#F1F2F4');
    expect(vars['--surface']).toBe('#FFFFFF');
    expect(vars['--surface-overlay']).toBe('rgba(255, 255, 255, 0.9)');
    expect(vars['--border']).toBe('#E3E5EA');
    expect(vars['--primary']).toBe('#2456D6');
    expect(vars['--primary-subtle']).toBe('#2456D614');
    expect(vars['--primary-border']).toBe('#2456D640');
    expect(vars['--on-primary']).toBe('#FFFFFF');
    expect(vars['--text']).toBe('#16181D');
    expect(vars['--text-tertiary']).toBe('#6B7180');
    expect(vars['--terminal-bg']).toBe('#0B0C0F');
    expect(vars['--terminal-text']).toBe('#D8DCE3');
    expect(vars['--badge-ssh']).toBe('#2456D6');
  });

  it('outputs font, type, spacing, radius, motion and badge tokens', () => {
    const vars = generateCSSVariables(darkTheme);
    expect(vars['--font-sans']).toBe(ATELIER_FONT_SANS);
    expect(vars['--font-mono']).toBe(ATELIER_FONT_MONO);
    expect(vars['--text-display']).toBe('20px');
    expect(vars['--text-title']).toBe('16px');
    expect(vars['--text-heading']).toBe('14px');
    expect(vars['--text-body']).toBe('13px');
    expect(vars['--text-label']).toBe('12px');
    expect(vars['--text-caption']).toBe('11px');
    expect(vars['--text-overline']).toBe('10.5px');
    expect(vars['--space-1']).toBe('2px');
    expect(vars['--space-5']).toBe('12px');
    expect(vars['--space-11']).toBe('48px');
    expect(vars['--radius-sm']).toBe('6px');
    expect(vars['--radius-md']).toBe('8px');
    expect(vars['--radius-lg']).toBe('12px');
    expect(vars['--radius-full']).toBe('9999px');
    expect(vars['--dur-instant']).toBe('90ms');
    expect(vars['--dur-fast']).toBe('150ms');
    expect(vars['--dur-normal']).toBe('220ms');
    expect(vars['--dur-slow']).toBe('320ms');
    expect(vars['--ease-standard']).toBe('cubic-bezier(0.2, 0, 0, 1)');
    expect(vars['--ease-emphasized']).toBe('cubic-bezier(0.2, 0.8, 0.2, 1)');
    expect(vars['--transition']).toBe('var(--dur-fast) var(--ease-standard)');
    expect(vars['--badge-ssh']).toBe('#7FA8FF');
    expect(vars['--badge-ssh-bg']).toBe('#7FA8FF24');
  });

  it('derives new tokens from primary for legacy themes without leaking Atelier blue', () => {
    const legacy = getThemeFromDesignTheme(airbnbTheme);
    expect(legacy.name).toBe('dark');
    expect(legacy.colors.primary).toBe('#FF385C');
    expect(legacy.colors.primarySubtle).toBe('#FF385C1F');
    expect(legacy.colors.primaryBorder).toBe('#FF385C55');
    expect(legacy.colors.onPrimary).toBe('#FFFFFF');
    expect(legacy.colors.surfaceOverlay).toBe(airbnbTheme.tokens.colors.bgElevated);
    expect(legacy.colors.terminal).toEqual({ bg: '#0B0C0F', text: '#D8DCE3' });

    const vars = generateCSSVariables(legacy);
    expect(vars['--primary-subtle']).toBe('#FF385C1F');
    expect(vars['--primary-border']).toBe('#FF385C55');
    expect(vars['--on-primary']).toBe('#FFFFFF');
    expect(vars['--surface-overlay']).toBe(airbnbTheme.tokens.colors.bgElevated);
    expect(vars['--primary-subtle']).not.toBe('#7FA8FF1F');
  });

  it('keeps explicitly provided design-theme tokens intact', () => {
    const atelierColors = applyDesignThemeColors(darkTheme.colors, atelierTheme.tokens.colors);
    expect(atelierColors.primarySubtle).toBe('#7FA8FF1F');
    expect(atelierColors.primaryBorder).toBe('#7FA8FF55');
    expect(atelierColors.onPrimary).toBe('#0B1020');
    expect(atelierColors.surfaceOverlay).toBe('rgba(20, 22, 27, 0.86)');
  });

  it('builds Atelier Light through ThemeProvider with light name and light badge palette', () => {
    const t = getThemeFromDesignTheme(atelierLightTheme);
    expect(t.name).toBe('light');
    expect(t.colors.bg).toBe('#F7F7F8');
    expect(t.colors.primary).toBe('#2456D6');
    expect(t.colors.terminal).toEqual({ bg: '#0B0C0F', text: '#D8DCE3' });
    expect(t.font.mono).toBe(ATELIER_FONT_MONO);
    const vars = generateCSSVariables(t);
    expect(vars['--bg']).toBe('#F7F7F8');
    expect(vars['--on-primary']).toBe('#FFFFFF');
    expect(vars['--badge-netserial']).toBe('#6D3FC4');
  });

  it('keeps darkTheme/lightTheme and legacy colors objects in sync with Atelier', () => {
    expect(darkTheme.colors.bg).toBe('#0E0F12');
    expect(darkTheme.colors.primary).toBe('#7FA8FF');
    expect(lightTheme.colors.bg).toBe('#F7F7F8');
    expect(lightTheme.colors.primary).toBe('#2456D6');
    expect(colors.dark.bg).toBe('#0E0F12');
    expect(colors.light.bg).toBe('#F7F7F8');
    expect(darkTheme.font.mono).toBe(ATELIER_FONT_MONO);
  });

  it('updates derived accent tokens when applying a Morandi scheme', () => {
    const scheme = MORANDI_SCHEMES[1];
    const morandi = applyMorandi(darkTheme.colors, scheme);
    expect(morandi.primary).toBe(scheme.dark.primary);
    expect(morandi.primarySubtle).toBe(withAlpha(scheme.dark.primary, 0.12));
    expect(morandi.primaryBorder).toBe(deriveAccentTokens(scheme.dark.primary).primaryBorder);
  });
});

// ── Default theme migration ──────────────────────────────────────────────────

describe('default theme migration', () => {
  const knownIds = builtinDesignThemes.map((t) => t.id);

  it('gives brand-new installs Atelier and records the migration marker', () => {
    const storage = new MemoryStorage();
    expect(migrateDesignThemePreference(storage, knownIds)).toBe('atelier');
    expect(storage.getItem(DESIGN_THEME_STORAGE_KEY)).toBe('atelier');
    expect(storage.getItem(DESIGN_THEME_MIGRATION_KEY)).toBe('1');
  });

  it('keeps an existing stored theme id untouched (old user choice wins)', () => {
    const storage = new MemoryStorage();
    storage.setItem(DESIGN_THEME_STORAGE_KEY, 'linear');
    storage.setItem('seelelink-zoom', '120');
    expect(migrateDesignThemePreference(storage, knownIds)).toBe('linear');
    expect(storage.getItem(DESIGN_THEME_STORAGE_KEY)).toBe('linear');
    expect(storage.getItem(DESIGN_THEME_MIGRATION_KEY)).toBe('1');
  });

  it('keeps a stored light theme id untouched', () => {
    const storage = new MemoryStorage();
    storage.setItem(DESIGN_THEME_STORAGE_KEY, 'apple-light');
    expect(migrateDesignThemePreference(storage, knownIds)).toBe('apple-light');
  });

  it('preserves the old implicit Airbnb default for existing users without a stored theme', () => {
    const storage = new MemoryStorage();
    storage.setItem('seelelink-zoom', '100');
    expect(resolveDesignThemeId(storage, knownIds)).toBe('airbnb');
    expect(migrateDesignThemePreference(storage, knownIds)).toBe('airbnb');
    expect(storage.getItem(DESIGN_THEME_STORAGE_KEY)).toBe('airbnb');
  });

  it('uses Atelier after migration even if the theme key was cleared', () => {
    const storage = new MemoryStorage();
    storage.setItem(DESIGN_THEME_MIGRATION_KEY, '1');
    storage.setItem('seelelink-zoom', '100');
    expect(resolveDesignThemeId(storage, knownIds)).toBe('atelier');
  });

  it('falls back to Atelier for unknown stored ids on a fresh install', () => {
    const storage = new MemoryStorage();
    storage.setItem(DESIGN_THEME_STORAGE_KEY, 'does-not-exist');
    expect(migrateDesignThemePreference(storage, knownIds)).toBe('atelier');
    expect(storage.getItem(DESIGN_THEME_STORAGE_KEY)).toBe('atelier');
  });

  it('is idempotent across repeated launches', () => {
    const storage = new MemoryStorage();
    const first = migrateDesignThemePreference(storage, knownIds);
    const second = migrateDesignThemePreference(storage, knownIds);
    expect(first).toBe('atelier');
    expect(second).toBe('atelier');
    storage.setItem(DESIGN_THEME_STORAGE_KEY, 'claude');
    expect(migrateDesignThemePreference(storage, knownIds)).toBe('claude');
    expect(storage.entries()[DESIGN_THEME_STORAGE_KEY]).toBe('claude');
  });
});

// ── Layout preset storage ────────────────────────────────────────────────────

describe('layout preset preference (classic fallback foundation)', () => {
  it('defaults to omni', () => {
    expect(DEFAULT_LAYOUT_PRESET).toBe('omni');
    const storage = new MemoryStorage();
    expect(getLayoutPreset(storage)).toBe('omni');
  });

  it('persists classic and omni under the documented storage key', () => {
    const storage = new MemoryStorage();
    expect(setLayoutPreset('classic', storage)).toBe('classic');
    expect(storage.getItem(LAYOUT_PRESET_STORAGE_KEY)).toBe('classic');
    expect(getLayoutPreset(storage)).toBe('classic');
    expect(setLayoutPreset('omni', storage)).toBe('omni');
    expect(getLayoutPreset(storage)).toBe('omni');
  });

  it('normalizes invalid values back to omni', () => {
    expect(isLayoutPreset('omni')).toBe(true);
    expect(isLayoutPreset('classic')).toBe(true);
    expect(isLayoutPreset('compact')).toBe(false);
    expect(normalizeLayoutPreset('compact')).toBe('omni');
    expect(normalizeLayoutPreset(null)).toBe('omni');
    const storage = new MemoryStorage();
    storage.setItem(LAYOUT_PRESET_STORAGE_KEY, 'bogus');
    expect(getLayoutPreset(storage)).toBe('omni');
  });
});

// ── Bundled font assets ──────────────────────────────────────────────────────

describe('bundled fonts', () => {
  const root = resolve(__dirname, '../..');
  const fontsDir = resolve(root, 'src/ui/assets/fonts');

  it('ships Geist, Geist Mono and JetBrains Mono woff2 subsets with licenses', () => {
    for (const file of [
      'geist-latin-wght-normal.woff2',
      'geist-mono-latin-wght-normal.woff2',
      'jetbrains-mono-latin-wght-normal.woff2',
      'Geist-LICENSE.txt',
      'GeistMono-LICENSE.txt',
      'JetBrainsMono-LICENSE.txt',
    ]) {
      const p = resolve(fontsDir, file);
      expect(existsSync(p), `${file} exists`).toBe(true);
      expect(statSync(p).size).toBeGreaterThan(100);
    }
  });

  it('declares @font-face rules in index.css and uses the Atelier font stacks', () => {
    const css = readFileSync(resolve(root, 'src/ui/index.css'), 'utf-8');
    expect(css).toContain("font-family: 'Geist'");
    expect(css).toContain("font-family: 'Geist Mono'");
    expect(css).toContain("font-family: 'JetBrains Mono'");
    expect(css).toContain('geist-latin-wght-normal.woff2');
    expect(css).toContain('geist-mono-latin-wght-normal.woff2');
    expect(css).toContain('jetbrains-mono-latin-wght-normal.woff2');
    expect(css).toContain('font-display: swap');
    expect(css).toContain('var(--font-sans');
    expect(css).toContain('outline: 2px solid var(--focus-ring');
    expect(css).toContain('prefers-reduced-motion: reduce');
  });
});
