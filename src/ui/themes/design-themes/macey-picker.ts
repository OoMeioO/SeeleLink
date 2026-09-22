/**
 * Macey-Home「拾光者」Design Theme
 *
 * Warm dim room, amber glow, dark umber surfaces - a collector's study at
 * dusk. Dark identity with warm-halo lighting.
 *
 * Source: macey-home style-web/picker/src/index.css (colors from body
 * + radial warm glows; amber primary derived from the picker's accent).
 */
import type { DesignTheme } from '../types';

export const maceyPickerTheme: DesignTheme = {
  id: 'macey-picker',
  name: 'Macey 拾光者',
  description: '暖昏暗室 · 琥珀微光 · 收藏者书桌',
  source: 'builtin',
  mode: 'dark',
  swatches: ['#E8A33D', '#12100E', '#8A5A3B'],
  tokens: {
    colors: {
      // Warm dark umber, amber glows from corners (radial gradients)
      bg: '#12100E',
      bgSecondary: '#191612',
      bgTertiary: '#201C17',
      bgElevated: '#1C1813',
      bgHover: '#27221C',
      bgActive: '#2F2A22',
      bgSelected: '#E8A33D22',

      surface: '#1C1813',
      surfaceHover: '#24201A',
      surfaceActive: '#2C2720',

      border: '#38312A',
      borderLight: '#2A2520',
      borderStrong: '#4A4238',
      borderHover: '#413A31',

      // Amber study lamp primary
      primary: '#E8A33D',
      primaryHover: '#F0B25A',
      primaryActive: '#D19032',

      success: '#E8A33D',
      warning: '#E8C94F',
      error: '#D05A4C',
      danger: '#BC4A3E',

      text: '#ECE6DA',
      textSecondary: '#B5AC9C',
      textTertiary: '#7E7465',
      textMuted: '#6A6153',
      textPlaceholder: '#6A6153',
      textInverse: '#1B1711',
      textDisabled: '#524B40',

      input: '#201C17',
      inputBorder: '#38312A',
      inputPlaceholder: '#6A6153',

      scrollbar: '#423A30',
      scrollbarHover: '#524939',

      focusRing: 'rgba(232, 163, 61, 0.45)',
      overlay: 'rgba(8, 6, 4, 0.6)',
    },
    font: {
      family: '-apple-system, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", system-ui, sans-serif',
      size: { xs: 11, sm: 12, md: 13, lg: 14, xl: 16 },
    },
    spacing: { xs: 4, sm: 8, md: 12, lg: 16, xl: 24 },
    radius: { sm: 4, md: 6, lg: 10 },
    // Picker: dim-room warm-halo shadows, amber study-lamp glow
    visuals: {
      shadows: {
        sm: '0 2px 8px rgba(8,6,4,0.5)',
        md: '0 10px 30px rgba(8,6,4,0.55)',
        lg: '0 24px 64px rgba(8,6,4,0.65)',
      },
      glow: '0 0 0 1px rgba(232,163,61,0.30), 0 0 32px rgba(232,163,61,0.18)',
      transition: '0.2s cubic-bezier(0.22, 1, 0.36, 1)',
    },
  },
};