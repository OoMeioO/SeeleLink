/**
 * Macey-Home「京都和风」Design Theme
 *
 * Washi-paper cream, ink, vermilion seal, wabi-sabi whitespace, enso circle.
 * Light-locked identity (washitsu only opens shoji by day).
 *
 * Signature: enso brush circle + vertical text + scroll gallery.
 * Source: macey-home style-web/wabi/src/index.css (HSL → hex converted).
 */
import type { DesignTheme } from '../types';

export const maceyWabiTheme: DesignTheme = {
  id: 'macey-wabi',
  name: 'Macey 京都和风',
  description: '和纸米白 · 墨色 · 朱红印章 · 侘寂留白',
  source: 'builtin',
  mode: 'light',
  swatches: ['#A63A28', '#4A3D30', '#8C7A63'],
  tokens: {
    colors: {
      // Washi paper, central light + faint fiber tones
      bg: '#F6F0E4',
      bgSecondary: '#EFE7D6',
      bgTertiary: '#E9E0CC',
      bgElevated: '#F8F4EA',
      bgHover: '#E3D8C2',
      bgActive: '#D9CDB4',
      bgSelected: '#A63A2818',

      surface: '#F8F4EA',
      surfaceHover: '#EFE7D6',
      surfaceActive: '#E3D8C2',

      border: '#D8CFBE',
      borderLight: '#E6DED0',
      borderStrong: '#C2B79F',
      borderHover: '#C9BDA4',

      // Vermilion seal primary
      primary: '#A63A28',
      primaryHover: '#BB4A36',
      primaryActive: '#8E2F20',

      success: '#4A7A5C',
      warning: '#B89A3E',
      error: '#A63A28',
      danger: '#8E2F20',

      text: '#392E26',
      textSecondary: '#6B5F52',
      textTertiary: '#A09382',
      textMuted: '#8C7A63',
      textPlaceholder: '#B4A795',
      textInverse: '#FCF8EF',
      textDisabled: '#C8BCAA',

      input: '#F8F4EA',
      inputBorder: '#D8CFBE',
      inputPlaceholder: '#B4A795',

      scrollbar: '#C9BDA4',
      scrollbarHover: '#B4A795',

      focusRing: 'rgba(166, 58, 40, 0.35)',
      overlay: 'rgba(46, 38, 30, 0.35)',
    },
    font: {
      family: '"LXGW WenKai", "Kaiti SC", "STKaiti", "KaiTi", "PingFang SC", "Microsoft YaHei", sans-serif',
      size: { xs: 11, sm: 12, md: 13, lg: 14, xl: 16 },
    },
    spacing: { xs: 4, sm: 8, md: 12, lg: 16, xl: 24 },
    radius: { sm: 2, md: 4, lg: 6 },
    // Wabi-sabi: soft washi shadows, faint vermilion glow, gentle easing
    visuals: {
      shadows: {
        sm: '0 1px 3px rgba(58,45,35,0.10)',
        md: '0 6px 20px rgba(58,45,35,0.12)',
        lg: '0 16px 44px rgba(58,45,35,0.16)',
      },
      glow: '0 0 0 1px rgba(166,58,40,0.25), 0 4px 20px rgba(166,58,40,0.14)',
      transition: '0.2s cubic-bezier(0.33, 1, 0.68, 1)',
    },
  },
};