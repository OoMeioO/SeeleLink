/**
 * Macey-Home「黑胶唱片」Design Theme
 *
 * Midnight vinyl deck, warm amber turntable lamp, grain. Dark identity.
 *
 * Signature: record grooves, amber pad ring, warm-halo shadows.
 * Source: macey-home style-web/vinyl/src/index.css (HSL → hex converted).
 */
import type { DesignTheme } from '../types';

export const maceyVinylTheme: DesignTheme = {
  id: 'macey-vinyl',
  name: 'Macey 黑胶唱片',
  description: '墨夜黑胶 · 琥珀暖灯 · 唱针沟槽',
  source: 'builtin',
  mode: 'dark',
  swatches: ['#F5A623', '#3A3A96', '#111'],
  tokens: {
    colors: {
      bg: '#0F0F13',
      bgSecondary: '#15151B',
      bgTertiary: '#1D1D26',
      bgElevated: '#16161D',
      bgHover: '#22222C',
      bgActive: '#2A2A36',
      bgSelected: '#F5A62322',

      surface: '#16161D',
      surfaceHover: '#1D1D26',
      surfaceActive: '#24242F',

      border: '#29292F',
      borderLight: '#201F28',
      borderStrong: '#3A3A44',
      borderHover: '#32323C',

      // Amber turntable lamp primary
      primary: '#F5A623',
      primaryHover: '#F7B84A',
      primaryActive: '#D98F1A',

      success: '#F5A623',
      warning: '#E8C94F',
      error: '#E8623E',
      danger: '#D14E2E',

      text: '#EBE4D7',
      textSecondary: '#B3AC9C',
      textTertiary: '#7A7466',
      textMuted: '#66604F',
      textPlaceholder: '#6B6557',
      textInverse: '#211F17',
      textDisabled: '#504B40',

      input: '#1D1D26',
      inputBorder: '#29292F',
      inputPlaceholder: '#6B6557',

      scrollbar: '#3A3A44',
      scrollbarHover: '#4A4A58',

      focusRing: 'rgba(245, 166, 35, 0.45)',
      overlay: 'rgba(5, 5, 8, 0.6)',
    },
    font: {
      family: '-apple-system, "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", system-ui, sans-serif',
      size: { xs: 11, sm: 12, md: 13, lg: 14, xl: 16 },
    },
    spacing: { xs: 4, sm: 8, md: 12, lg: 16, xl: 20 },
    radius: { sm: 6, md: 10, lg: 14 },
    // Vinyl: warm-halo amber shadows, matte-black depth, turntable motion
    visuals: {
      shadows: {
        sm: '0 2px 6px rgba(0,0,0,0.55)',
        md: '0 8px 26px rgba(0,0,0,0.6)',
        lg: '0 20px 56px rgba(0,0,0,0.7)',
      },
      glow: '0 0 0 1px rgba(245,166,35,0.30), 0 0 30px rgba(245,166,35,0.20)',
      transition: '0.18s cubic-bezier(0.22, 1, 0.36, 1)',
    },
  },
};