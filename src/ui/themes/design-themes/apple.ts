/**
 * Apple-inspired Design Theme
 *
 * macOS system look：SF 字体、系统蓝、中性灰表面、6/8/10 圆角、
 * 克制的阴影与 13px 正文。深色对应 macOS Dark，浅色对应 Light。
 */
import type { DesignTheme } from '../types';

export const appleTheme: DesignTheme = {
  id: 'apple',
  name: 'Apple',
  description: 'macOS 系统观感：SF 字体、系统蓝、中性灰表面',
  source: 'builtin',
  swatches: ['#0A84FF', '#30D158', '#FF9F0A'],
  mode: 'dark',
  tokens: {
    colors: {
      bg: '#1C1C1E',
      bgSecondary: '#232326',
      bgTertiary: '#2C2C2E',
      bgElevated: '#323236',
      bgHover: '#3A3A3E',
      bgActive: '#414146',
      bgSelected: '#0A84FF2E',

      surface: '#232326',
      surfaceHover: '#2C2C2E',
      surfaceActive: '#323236',

      border: '#3A3A3C',
      borderLight: '#2C2C2E',
      borderStrong: '#48484A',
      borderHover: '#545456',

      primary: '#0A84FF',
      primaryHover: '#409CFF',
      primaryActive: '#0060DF',

      success: '#30D158',
      warning: '#FF9F0A',
      error: '#FF453A',
      danger: '#D70015',

      text: '#F5F5F7',
      textSecondary: '#A1A1A6',
      textTertiary: '#6E6E73',
      textMuted: '#5A5A5F',
      textPlaceholder: '#48484A',
      textInverse: '#FFFFFF',
      textDisabled: '#3A3A3C',

      input: '#2C2C2E',
      inputBorder: '#3A3A3C',
      inputPlaceholder: '#6E6E73',

      scrollbar: '#48484A',
      scrollbarHover: '#5A5A5E',

      focusRing: 'rgba(10, 132, 255, 0.45)',
      overlay: 'rgba(0, 0, 0, 0.5)',
    },
    font: {
      family: '-apple-system, BlinkMacSystemFont, "SF Pro Text", "Helvetica Neue", "PingFang SC", sans-serif',
      size: { xs: 11, sm: 12, md: 13, lg: 15, xl: 17 },
    },
    spacing: { xs: 4, sm: 8, md: 12, lg: 16, xl: 20 },
    radius: { sm: 6, md: 8, lg: 10 },
    visuals: {
      shadows: {
        sm: '0 1px 2px rgba(0, 0, 0, 0.3)',
        md: '0 4px 14px rgba(0, 0, 0, 0.35)',
        lg: '0 12px 40px rgba(0, 0, 0, 0.45)',
      },
      glow: '0 0 0 3px rgba(10, 132, 255, 0.25)',
      transition: '150ms cubic-bezier(0.25, 0.1, 0.25, 1)',
    },
  },
};

export const appleThemeLight: DesignTheme = {
  ...appleTheme,
  id: 'apple-light',
  name: 'Apple Light',
  description: 'macOS 浅色系统观感：白色表面、系统蓝、柔和分隔线',
  swatches: ['#007AFF', '#34C759', '#FF9500'],
  mode: 'light',
  tokens: {
    ...appleTheme.tokens,
    colors: {
      bg: '#FFFFFF',
      bgSecondary: '#F2F2F7',
      bgTertiary: '#E9E9EC',
      bgElevated: '#FFFFFF',
      bgHover: '#EFEFF4',
      bgActive: '#E5E5EA',
      bgSelected: '#007AFF22',

      surface: '#FFFFFF',
      surfaceHover: '#F5F5F7',
      surfaceActive: '#EBEBF0',

      border: '#D8D8DC',
      borderLight: '#E5E5EA',
      borderStrong: '#C7C7CC',
      borderHover: '#B8B8BE',

      primary: '#007AFF',
      primaryHover: '#0066D6',
      primaryActive: '#0055B3',

      success: '#34C759',
      warning: '#FF9500',
      error: '#FF3B30',
      danger: '#D70015',

      text: '#1D1D1F',
      textSecondary: '#6E6E73',
      textTertiary: '#8E8E93',
      textMuted: '#AEAEB2',
      textPlaceholder: '#C7C7CC',
      textInverse: '#FFFFFF',
      textDisabled: '#D1D1D6',

      input: '#FFFFFF',
      inputBorder: '#D8D8DC',
      inputPlaceholder: '#AEAEB2',

      scrollbar: '#C7C7CC',
      scrollbarHover: '#AEAEB2',

      focusRing: 'rgba(0, 122, 255, 0.35)',
      overlay: 'rgba(0, 0, 0, 0.2)',
    },
    visuals: {
      shadows: {
        sm: '0 1px 2px rgba(0, 0, 0, 0.06)',
        md: '0 4px 14px rgba(0, 0, 0, 0.10)',
        lg: '0 12px 40px rgba(0, 0, 0, 0.16)',
      },
      glow: '0 0 0 3px rgba(0, 122, 255, 0.20)',
      transition: '150ms cubic-bezier(0.25, 0.1, 0.25, 1)',
    },
  },
};
