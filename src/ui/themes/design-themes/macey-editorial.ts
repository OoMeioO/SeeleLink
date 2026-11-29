/**
 * Macey-Home「编辑刊物」Design Theme
 *
 * Editorial / publication aesthetic: warm paper white, ink, vermilion
 * masthead red, hairline rules, serif-first headlines. Light identity.
 *
 * Source: macey-home style-web/editorial/src/index.css (HSL → hex converted).
 */
import type { DesignTheme } from '../types';

export const maceyEditorialTheme: DesignTheme = {
  id: 'macey-editorial',
  name: 'Macey 编辑刊物',
  description: '纸白 · 墨色 · 刊物红 · 细线排印',
  source: 'builtin',
  mode: 'light',
  swatches: ['#C11D2E', '#23211E', '#8A8578'],
  tokens: {
    colors: {
      bg: '#FBFAF5',
      bgSecondary: '#F2EFE7',
      bgTertiary: '#ECE8DE',
      bgElevated: '#FFFFFF',
      bgHover: '#EFECE3',
      bgActive: '#E6E1D6',
      bgSelected: '#C11D2E14',

      surface: '#FFFFFF',
      surfaceHover: '#F7F4EC',
      surfaceActive: '#EFECE3',

      border: '#E5E1D8',
      borderLight: '#F0EDE5',
      borderStrong: '#CCC5B8',
      borderHover: '#D6D0C3',

      // Masthead red primary
      primary: '#C11D2E',
      primaryHover: '#D02A3C',
      primaryActive: '#A81826',

      success: '#3D6B4F',
      warning: '#B8841B',
      error: '#C11D2E',
      danger: '#A01122',

      text: '#23211E',
      textSecondary: '#5C5750',
      textTertiary: '#9A948A',
      textMuted: '#8A8578',
      textPlaceholder: '#BFB9AD',
      textInverse: '#FFFFFF',
      textDisabled: '#CEC8BC',

      input: '#FFFFFF',
      inputBorder: '#E5E1D8',
      inputPlaceholder: '#BFB9AD',

      scrollbar: '#D0C9BC',
      scrollbarHover: '#BFB9AD',

      focusRing: 'rgba(193, 29, 46, 0.35)',
      overlay: 'rgba(35, 33, 30, 0.35)',
    },
    font: {
      family: '-apple-system, "PingFang SC", "Hiragino Sans GB", "Songti SC", "SimSun", "Microsoft YaHei", serif',
      size: { xs: 11, sm: 12, md: 13, lg: 14, xl: 16 },
    },
    spacing: { xs: 4, sm: 8, md: 12, lg: 16, xl: 24 },
    radius: { sm: 2, md: 4, lg: 6 },
    // Editorial: crisp paper shadows, ink + masthead glow, refined easing
    visuals: {
      shadows: {
        sm: '0 1px 2px rgba(35,33,30,0.08)',
        md: '0 5px 18px rgba(35,33,30,0.10)',
        lg: '0 14px 40px rgba(35,33,30,0.16)',
      },
      glow: '0 0 0 1px rgba(193,29,46,0.18), 0 3px 16px rgba(193,29,46,0.10)',
      transition: '0.18s cubic-bezier(0.33, 1, 0.68, 1)',
    },
  },
};