/**
 * uiPrefs.ts — N0 storage foundation for UI preferences (layout preset)
 *
 * N0 only persists the classic-layout fallback switch; N1's Omni shell will
 * consume `getLayoutPreset()` / `useLayoutPreset()` to choose between the Omni
 * layout and the existing protocol-tab (classic) layout. The same value is
 * also stored in config.yaml under `settings.ui.layoutPreset` via
 * `window.electronAPI.uiSetConfig` (localStorage is the fallback).
 */
import type { LayoutPreset } from '../types';

export type { LayoutPreset };

export const LAYOUT_PRESET_STORAGE_KEY = 'seelelink-layout-preset';
export const DEFAULT_LAYOUT_PRESET: LayoutPreset = 'omni';

export function isLayoutPreset(value: unknown): value is LayoutPreset {
  return value === 'omni' || value === 'classic';
}

export function normalizeLayoutPreset(value: unknown): LayoutPreset {
  return isLayoutPreset(value) ? value : DEFAULT_LAYOUT_PRESET;
}

type LayoutStorage = Pick<Storage, 'getItem' | 'setItem'>;

function resolveStorage(storage?: LayoutStorage | null): LayoutStorage | null {
  if (storage) return storage;
  try {
    if (typeof localStorage !== 'undefined') return localStorage;
  } catch {
    /* storage unavailable */
  }
  return null;
}

export function getLayoutPreset(storage?: LayoutStorage | null): LayoutPreset {
  const store = resolveStorage(storage);
  if (!store) return DEFAULT_LAYOUT_PRESET;
  try {
    return normalizeLayoutPreset(store.getItem(LAYOUT_PRESET_STORAGE_KEY));
  } catch {
    return DEFAULT_LAYOUT_PRESET;
  }
}

export function setLayoutPreset(
  preset: LayoutPreset,
  storage?: LayoutStorage | null,
): LayoutPreset {
  const normalized = normalizeLayoutPreset(preset);
  const store = resolveStorage(storage);
  if (store) {
    try {
      store.setItem(LAYOUT_PRESET_STORAGE_KEY, normalized);
    } catch {
      /* ignore quota/security errors */
    }
  }
  return normalized;
}
