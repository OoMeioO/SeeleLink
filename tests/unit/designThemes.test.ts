import { describe, it, expect } from 'vitest';
import { builtinDesignThemes } from '../../src/ui/themes/design-themes';
import { appleTheme, appleThemeLight } from '../../src/ui/themes/design-themes/apple';

describe('Apple design theme', () => {
  it('is registered in the builtin gallery with unique ids', () => {
    const ids = builtinDesignThemes.map((t) => t.id);
    expect(ids).toContain('apple');
    expect(ids).toContain('apple-light');
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('keeps the dark/light split for the gallery buckets', () => {
    expect(appleTheme.mode).toBe('dark');
    expect(appleThemeLight.mode).toBe('light');
  });

  it('uses macOS system colors and 13px SF type', () => {
    expect(appleTheme.tokens.colors.primary).toBe('#0A84FF');
    expect(appleThemeLight.tokens.colors.primary).toBe('#007AFF');
    expect(appleTheme.tokens.colors.success).toBe('#30D158');
    expect(appleThemeLight.tokens.colors.error).toBe('#FF3B30');
    expect(appleTheme.tokens.font?.family).toContain('-apple-system');
    expect(appleTheme.tokens.font?.size?.md).toBe(13);
  });

  it('uses concentric-friendly radii 6/8/10', () => {
    expect(appleTheme.tokens.radius).toEqual({ sm: 6, md: 8, lg: 10 });
    expect(appleThemeLight.tokens.radius).toEqual({ sm: 6, md: 8, lg: 10 });
  });

  it('provides soft system shadows and a focus glow', () => {
    expect(appleTheme.tokens.visuals?.shadows?.md).toContain('rgba');
    expect(appleTheme.tokens.visuals?.glow).toContain('rgba');
    expect(appleThemeLight.tokens.visuals?.shadows?.md).toContain('rgba');
  });

  it('exposes all required color tokens in both variants', () => {
    const required = ['bg', 'bgSecondary', 'surface', 'border', 'primary', 'text', 'textSecondary', 'input', 'scrollbar'];
    for (const key of required) {
      expect(appleTheme.tokens.colors[key as keyof typeof appleTheme.tokens.colors]).toBeTruthy();
      expect(appleThemeLight.tokens.colors[key as keyof typeof appleThemeLight.tokens.colors]).toBeTruthy();
    }
  });
});
