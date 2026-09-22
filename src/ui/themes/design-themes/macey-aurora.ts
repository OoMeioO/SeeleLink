/**
 * Macey-Home「极光夜空」Design Theme
 *
 * Deep-night blue, flowing aurora (teal→violet→pink), starfield,
 * glassmorphism. Dark-locked identity (auroras only appear at night).
 *
 * Signature: animated aurora bands + glass cards + starfield grit.
 * Source: macey-home style-web/aurora/src/index.css (HSL → hex converted).
 */
import type { DesignTheme } from '../types';

export const maceyAuroraTheme: DesignTheme = {
  id: 'macey-aurora',
  name: 'Macey 极光夜空',
  description: '深夜蓝 · 流动极光 · 玻璃拟态 · 星空',
  source: 'builtin',
  mode: 'dark',
  swatches: ['#2BE0B0', '#7A5AF8', '#E85AC2'],
  tokens: {
    colors: {
      // Deep night, aurora-tinted card layers (glassmorphism base)
      bg: '#070A0F',
      bgSecondary: '#0D1017',
      bgTertiary: '#141824',
      bgElevated: '#101017',
      bgHover: '#171D2B',
      bgActive: '#1E2535',
      bgSelected: '#2BE0B022',

      surface: '#101017',
      surfaceHover: '#171D2B',
      surfaceActive: '#1E2535',

      border: '#22242C',
      borderLight: '#191C24',
      borderStrong: '#33384A',
      borderHover: '#2A2F3D',

      // Teal aurora primary
      primary: '#2BE0B0',
      primaryHover: '#4FE8C2',
      primaryActive: '#1FC99C',

      success: '#2BE0B0',
      warning: '#E8C94F',
      error: '#F0556E',
      danger: '#E0405A',

      text: '#EEF1F7',
      textSecondary: '#A8B0C0',
      textTertiary: '#6E768A',
      textMuted: '#5A6173',
      textPlaceholder: '#5A6173',
      textInverse: '#0B0E16',
      textDisabled: '#454B5C',

      input: '#141824',
      inputBorder: '#22242C',
      inputPlaceholder: '#5A6173',

      scrollbar: '#33384A',
      scrollbarHover: '#454B5C',

      focusRing: 'rgba(43, 224, 176, 0.45)',
      overlay: 'rgba(3, 5, 9, 0.6)',
    },
    font: {
      family: '-apple-system, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", system-ui, sans-serif',
      size: { xs: 11, sm: 12, md: 13, lg: 14, xl: 16 },
    },
    spacing: { xs: 4, sm: 8, md: 12, lg: 16, xl: 20 },
    radius: { sm: 10, md: 14, lg: 18 },
    // Aurora identity: teal glow + layered night shadows + glass-motion
    visuals: {
      shadows: {
        sm: '0 2px 8px rgba(3,5,9,0.5)',
        md: '0 8px 28px rgba(3,5,9,0.55)',
        lg: '0 20px 60px rgba(3,5,9,0.65)',
      },
      glow: '0 0 0 1px rgba(43,224,176,0.35), 0 0 28px rgba(122,90,248,0.28)',
      transition: '0.18s cubic-bezier(0.22, 1, 0.36, 1)',
    },
  },
};