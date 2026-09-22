/**
 * Built-in Design Themes
 *
 * Export all available built-in themes
 */
import type { DesignTheme } from '../types';

import { airbnbTheme, airbnbThemeLight } from './airbnb';
import { linearTheme, linearThemeLight } from './linear';
import { stripeTheme, stripeThemeLight } from './stripe';
import { claudeTheme, claudeThemeLight } from './claude';
import { maceyAuroraTheme } from './macey-aurora';
import { maceyWabiTheme } from './macey-wabi';
import { maceyEditorialTheme } from './macey-editorial';
import { maceyPolaroidTheme } from './macey-polaroid';
import { maceyVinylTheme } from './macey-vinyl';
import { maceyPickerTheme } from './macey-picker';

export const builtinDesignThemes: DesignTheme[] = [
  airbnbTheme,
  airbnbThemeLight,
  linearTheme,
  linearThemeLight,
  stripeTheme,
  stripeThemeLight,
  claudeTheme,
  claudeThemeLight,
  // Macey-Home series — 6 signature visual identities
  maceyAuroraTheme,
  maceyWabiTheme,
  maceyEditorialTheme,
  maceyPolaroidTheme,
  maceyVinylTheme,
  maceyPickerTheme,
];

export { airbnbTheme, airbnbThemeLight } from './airbnb';
export { linearTheme, linearThemeLight } from './linear';
export { stripeTheme, stripeThemeLight } from './stripe';
export { claudeTheme, claudeThemeLight } from './claude';
export { maceyAuroraTheme } from './macey-aurora';
export { maceyWabiTheme } from './macey-wabi';
export { maceyEditorialTheme } from './macey-editorial';
export { maceyPolaroidTheme } from './macey-polaroid';
export { maceyVinylTheme } from './macey-vinyl';
export { maceyPickerTheme } from './macey-picker';
