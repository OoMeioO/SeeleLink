/**
 * Macey-Home「拍立得」Design Theme
 *
 * Instant-photo aesthetic: warm porcelain paper, walnut brown, celadon
 * pocket accent, hand-written feel. Light identity.
 *
 * Signature: photo-frame cards, warm shadow, dotted borders.
 * Source: macey-home style-web/polaroid/src/index.css (HSL → hex converted).
 */
import type { DesignTheme } from '../types';

export const maceyPolaroidTheme: DesignTheme = {
  id: 'macey-polaroid',
  name: 'Macey 拍立得',
  description: '烤漆相纸 · 胡桃棕 · 青瓷口袋',
  source: 'builtin',
  mode: 'light',
  swatches: ['#A2623F', '#4A3B2E', '#C9E1DB'],
  tokens: {
    colors: {
      bg: '#F3ECDD',
      bgSecondary: '#EDE4D2',
      bgTertiary: '#E5DAC4',
      bgElevated: '#FDF8EE',
      bgHover: '#E4D9C5',
      bgActive: '#DBD0B8',
      bgSelected: '#A2623F1A',

      surface: '#FDF8EE',
      surfaceHover: '#F3ECDD',
      surfaceActive: '#E4D9C5',

      border: '#E0D7C5',
      borderLight: '#EBE2D2',
      borderStrong: '#C9BDA3',
      borderHover: '#D2C6AC',

      // Walnut primary
      primary: '#A2623F',
      primaryHover: '#B4704A',
      primaryActive: '#8D5434',

      success: '#4E7A68',
      warning: '#B8983E',
      error: '#B4553C',
      danger: '#9C4530',

      text: '#4A3B2E',
      textSecondary: '#776756',
      textTertiary: '#A99C87',
      textMuted: '#8E806E',
      textPlaceholder: '#C4B9A5',
      textInverse: '#FDF8EE',
      textDisabled: '#D2C8B4',

      input: '#FDF8EE',
      inputBorder: '#E0D7C5',
      inputPlaceholder: '#C4B9A5',

      scrollbar: '#CDBFa8',
      scrollbarHover: '#B9AD94',

      focusRing: 'rgba(162, 98, 63, 0.35)',
      overlay: 'rgba(56, 43, 33, 0.35)',
    },
    font: {
      family: '"LXGW WenKai", "Kaiti SC", "STKaiti", "KaiTi", "PingFang SC", "Microsoft YaHei", sans-serif',
      size: { xs: 11, sm: 12, md: 13, lg: 14, xl: 16 },
    },
    spacing: { xs: 4, sm: 8, md: 12, lg: 16, xl: 24 },
    radius: { sm: 3, md: 5, lg: 8 },
    // Polaroid: warm photo-frame shadows, walnut glow, hand-felt easing
    visuals: {
      shadows: {
        sm: '0 2px 6px rgba(56,43,33,0.12)',
        md: '0 8px 24px rgba(56,43,33,0.16)',
        lg: '0 18px 48px rgba(56,43,33,0.22)',
      },
      glow: '0 0 0 1px rgba(162,98,63,0.20), 0 4px 20px rgba(162,98,63,0.12)',
      transition: '0.2s cubic-bezier(0.22, 1, 0.36, 1)',
    },
  },
};