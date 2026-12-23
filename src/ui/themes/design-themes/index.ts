/**
 * Built-in Design Themes
 *
 * Export all available built-in themes
 */
import type { DesignTheme } from '../types';

import { atelierTheme, atelierLightTheme } from './atelier';
import { airbnbTheme, airbnbThemeLight } from './airbnb';
import { linearTheme, linearThemeLight } from './linear';
import { stripeTheme, stripeThemeLight } from './stripe';
import { claudeTheme, claudeThemeLight } from './claude';
import { appleTheme, appleThemeLight } from './apple';
import { maceyAuroraTheme } from './macey-aurora';
import { maceyWabiTheme } from './macey-wabi';
import { maceyEditorialTheme } from './macey-editorial';
import { maceyPolaroidTheme } from './macey-polaroid';
import { maceyVinylTheme } from './macey-vinyl';
import { maceyPickerTheme } from './macey-picker';

export const builtinDesignThemes: DesignTheme[] = [
  // Atelier — default visual system (Obsidian dark / Porcelain light)
  atelierTheme,
  atelierLightTheme,
  airbnbTheme,
  airbnbThemeLight,
  linearTheme,
  linearThemeLight,
  stripeTheme,
  stripeThemeLight,
  claudeTheme,
  claudeThemeLight,
  // Apple / macOS 系统观感
  appleTheme,
  appleThemeLight,
  // Macey-Home series — 6 signature visual identities
  maceyAuroraTheme,
  maceyWabiTheme,
  maceyEditorialTheme,
  maceyPolaroidTheme,
  maceyVinylTheme,
  maceyPickerTheme,
];

export { atelierTheme, atelierLightTheme } from './atelier';
export { airbnbTheme, airbnbThemeLight } from './airbnb';
export { linearTheme, linearThemeLight } from './linear';
export { stripeTheme, stripeThemeLight } from './stripe';
export { claudeTheme, claudeThemeLight } from './claude';
export { appleTheme, appleThemeLight } from './apple';
export { maceyAuroraTheme } from './macey-aurora';
export { maceyWabiTheme } from './macey-wabi';
export { maceyEditorialTheme } from './macey-editorial';
export { maceyPolaroidTheme } from './macey-polaroid';
export { maceyVinylTheme } from './macey-vinyl';
export { maceyPickerTheme } from './macey-picker';
