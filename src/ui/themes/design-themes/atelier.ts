/**
 * Atelier — SeeleLink's default design language
 *
 * Two modes sharing the same geometry, typography and motion tokens:
 *  - Atelier 曜石 (dark): graphite surfaces + moon-blue accent
 *  - Atelier 月白 (light): cool paper white + deep blue accent
 *
 * Colors are fully opaque; the terminal keeps its own fixed dark ANSI palette.
 */
import type { DesignTheme } from '../types';
import {
  ATELIER_DARK_COLORS,
  ATELIER_LIGHT_COLORS,
  ATELIER_FONT_SANS,
  ATELIER_FONT_MONO,
  ATELIER_FONT_SIZE,
  ATELIER_SPACING,
  ATELIER_RADIUS,
  ATELIER_SHADOWS_DARK,
  ATELIER_SHADOWS_LIGHT,
  ATELIER_MOTION,
  ATELIER_THEME_ID,
  ATELIER_LIGHT_THEME_ID,
} from '../tokens';

export const atelierTheme: DesignTheme = {
  id: ATELIER_THEME_ID,
  name: 'Atelier 曜石',
  description: '石墨基底 + 月蓝单强调，高端克制的开发者工具观感',
  source: 'builtin',
  swatches: ['#7FA8FF', '#5BC98B', '#E0A458'],
  mode: 'dark',
  tokens: {
    colors: ATELIER_DARK_COLORS,
    font: {
      family: ATELIER_FONT_SANS,
      mono: ATELIER_FONT_MONO,
      size: ATELIER_FONT_SIZE,
    },
    spacing: ATELIER_SPACING,
    radius: ATELIER_RADIUS,
    visuals: {
      shadows: ATELIER_SHADOWS_DARK,
      glow: '0 0 0 2px #7FA8FF99',
      transition: ATELIER_MOTION.transition,
    },
  },
};

export const atelierLightTheme: DesignTheme = {
  ...atelierTheme,
  id: ATELIER_LIGHT_THEME_ID,
  name: 'Atelier 月白',
  description: '冷调纸白 + 深蓝强调，清透安静的高端浅色',
  swatches: ['#2456D6', '#177A4A', '#9A5B0B'],
  mode: 'light',
  tokens: {
    ...atelierTheme.tokens,
    colors: ATELIER_LIGHT_COLORS,
    visuals: {
      shadows: ATELIER_SHADOWS_LIGHT,
      glow: '0 0 0 2px #2456D666',
      transition: ATELIER_MOTION.transition,
    },
  },
};
