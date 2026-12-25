/**
 * uiStore.ts — UI shell state (N0: palette / shortcuts / inspector placeholders)
 *
 * N0 scope: command palette visibility, shortcut sheet visibility, inspector
 * placeholder, sidebar placeholder, layout preset state and recent connections.
 * N1 will extend this store with activeView, unread, splitLayout, etc. while
 * keeping these fields stable.
 *
 * Persistence keys (localStorage; config.yaml `settings.ui` is synced by App
 * for layoutPreset via uiGetConfig/uiSetConfig):
 *  - seelelink-layout-preset (delegated to uiPrefs.ts)
 *  - seelelink-sidebar-collapsed
 *  - seelelink-inspector-open
 *  - seelelink-recent-connections
 */
import { create } from 'zustand';
import type { LayoutPreset, OmniActiveView } from '../types';
import {
  getLayoutPreset,
  normalizeLayoutPreset,
  setLayoutPreset as persistLayoutPreset,
} from './uiPrefs';

export const SIDEBAR_COLLAPSED_STORAGE_KEY = 'seelelink-sidebar-collapsed';
export const SIDEBAR_MODE_STORAGE_KEY = 'seelelink-sidebar-mode';
/**
 * Left sidebar mode: expanded (names + panel) / icons (48px rail).
 * Owner 12-25: no fully-hidden state — the sidebar collapses at most to the
 * icon-only rail.
 */
export type SidebarMode = 'expanded' | 'icons';
export const INSPECTOR_OPEN_STORAGE_KEY = 'seelelink-inspector-open';
export const RECENT_CONNECTIONS_STORAGE_KEY = 'seelelink-recent-connections';
export const SPLIT_LAYOUT_STORAGE_KEY = 'seelelink-split-layout';
export const ACTIVE_VIEW_STORAGE_KEY = 'seelelink-active-view';
export const MAX_RECENT_CONNECTIONS = 8;

/** Omni tool ids that render the docked domain/session shell (sidebar visible). */
const RESTORABLE_VIEW_TOOL_IDS = new Set([
  'ssh', 'powershell', 'cmd', 'websocket', 'serial', 'netserial',
  'android', 'ir', 'device', 'ftp',
]);

function readRestoredActiveView(): OmniActiveView {
  try {
    if (typeof localStorage === 'undefined') return 'home';
    const raw = localStorage.getItem(ACTIVE_VIEW_STORAGE_KEY);
    if (!raw) return 'home';
    const parsed = JSON.parse(raw);
    if (parsed && parsed.kind === 'tool' && typeof parsed.id === 'string' && RESTORABLE_VIEW_TOOL_IDS.has(parsed.id)) {
      return { kind: 'tool', id: parsed.id };
    }
    return 'home';
  } catch {
    return 'home';
  }
}

/**
 * Persist the last restorable (sidebar-visible) Omni view so reload returns
 * to the working domain instead of always resetting to Home. Settings/tool
 * views (which hide the app sidebar and keep no persisted sub-state) and Home
 * are intentionally not stored.
 */
export function persistRestorableActiveView(view: OmniActiveView | null): void {
  try {
    if (typeof localStorage === 'undefined') return;
    if (!view || view === 'home' || view.kind !== 'tool' || !RESTORABLE_VIEW_TOOL_IDS.has(view.id)) return;
    localStorage.setItem(ACTIVE_VIEW_STORAGE_KEY, JSON.stringify({ kind: 'tool', id: view.id }));
  } catch {
    /* ignore quota/security errors */
  }
}

function readStoredBool(key: string, fallback: boolean): boolean {
  try {
    if (typeof localStorage === 'undefined') return fallback;
    const raw = localStorage.getItem(key);
    if (raw === null) return fallback;
    return raw === '1';
  } catch {
    return fallback;
  }
}

function writeStoredBool(key: string, value: boolean): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(key, value ? '1' : '0');
  } catch {
    /* ignore quota/security errors */
  }
}

function readRecentConnections(): string[] {
  try {
    if (typeof localStorage === 'undefined') return [];
    const raw = localStorage.getItem(RECENT_CONNECTIONS_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((id): id is string => typeof id === 'string' && id.length > 0)
      .slice(0, MAX_RECENT_CONNECTIONS);
  } catch {
    return [];
  }
}

function writeRecentConnections(ids: string[]): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(RECENT_CONNECTIONS_STORAGE_KEY, JSON.stringify(ids.slice(0, MAX_RECENT_CONNECTIONS)));
  } catch {
    /* ignore quota/security errors */
  }
}

/** Normalize a stored/legacy sidebar preference into the two-state model. */
export function normalizeSidebarMode(raw: string | null | undefined, legacyCollapsed: boolean): SidebarMode {
  if (raw === 'expanded' || raw === 'icons') return raw;
  // Legacy 'hidden' mode and the legacy boolean collapse preference clamp
  // to the icon-only rail (no fully-hidden sidebar state).
  if (raw === 'hidden' || legacyCollapsed) return 'icons';
  return 'expanded';
}

function readSidebarMode(): SidebarMode {
  try {
    if (typeof localStorage === 'undefined') return 'expanded';
    return normalizeSidebarMode(
      localStorage.getItem(SIDEBAR_MODE_STORAGE_KEY),
      readStoredBool(SIDEBAR_COLLAPSED_STORAGE_KEY, false),
    );
  } catch {
    return 'expanded';
  }
}

function writeSidebarMode(mode: SidebarMode): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(SIDEBAR_MODE_STORAGE_KEY, mode);
  } catch { /* ignore */ }
  writeStoredBool(SIDEBAR_COLLAPSED_STORAGE_KEY, mode === 'icons');
}

function readSplitLayout(): string[] | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    const raw = localStorage.getItem(SPLIT_LAYOUT_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return null;
    const keys = parsed.filter((k): k is string => typeof k === 'string' && k.length > 0);
    return keys.length > 0 ? keys : null;
  } catch {
    return null;
  }
}

function writeSplitLayout(keys: string[] | null): void {
  try {
    if (typeof localStorage === 'undefined') return;
    if (!keys || keys.length === 0) {
      localStorage.removeItem(SPLIT_LAYOUT_STORAGE_KEY);
      return;
    }
    localStorage.setItem(SPLIT_LAYOUT_STORAGE_KEY, JSON.stringify(keys));
  } catch {
    /* ignore quota/security errors */
  }
}

export interface UiState {
  /** Command palette (⌘K) visibility. */
  paletteOpen: boolean;
  /** Shortcut cheat sheet (⌘/) visibility. */
  shortcutsOpen: boolean;
  /** Inspector panel state (placeholder in N0; consumed in N1/N2). */
  inspectorOpen: boolean;
  /** Sidebar collapse state (legacy boolean; true when sidebarMode === 'icons'). */
  sidebarCollapsed: boolean;
  /** Two-state sidebar mode (expanded / icons); never fully hidden. */
  sidebarMode: SidebarMode;
  /** Layout preset (omni default / classic fallback). */
  layoutPreset: LayoutPreset;
  /** Recently opened connection ids, most recent first. */
  recentConnectionIds: string[];
  /** Omni active view: home / a session / a tool-library view. */
  activeView: OmniActiveView;
  /** Unread markers keyed by session key (cleared when a session is activated). */
  unread: Record<string, boolean>;
  /** N2 split-pane session keys (1–3 panes; null = single pane). */
  splitLayout: string[] | null;

  setActiveView: (view: OmniActiveView) => void;
  setUnread: (sessionKey: string, unread: boolean) => void;
  clearUnread: (sessionKey: string) => void;
  setSplitLayout: (keys: string[] | null) => void;
  setPaletteOpen: (open: boolean) => void;
  togglePalette: () => void;
  setShortcutsOpen: (open: boolean) => void;
  toggleShortcuts: () => void;
  setInspectorOpen: (open: boolean) => void;
  toggleInspector: () => boolean;
  setSidebarCollapsed: (collapsed: boolean) => void;
  toggleSidebar: () => void;
  setSidebarMode: (mode: SidebarMode) => void;
  /** Toggle expanded ↔ icons (global bar [≡] / ⌘B). */
  cycleSidebarMode: () => SidebarMode;
  /** Update layout preset state + localStorage (config.yaml sync is done by App). */
  setLayoutPreset: (preset: LayoutPreset | string) => LayoutPreset;
  /** Update layout preset state without writing localStorage (e.g. hydration). */
  hydrateLayoutPreset: (preset: LayoutPreset | string) => LayoutPreset;
  markConnectionUsed: (connId: string) => void;
  closeOverlays: () => void;
}

export const useUiStore = create<UiState>((set, get) => ({
  paletteOpen: false,
  shortcutsOpen: false,
  inspectorOpen: readStoredBool(INSPECTOR_OPEN_STORAGE_KEY, true),
  sidebarCollapsed: readSidebarMode() === 'icons',
  sidebarMode: readSidebarMode(),
  layoutPreset: getLayoutPreset(),
  recentConnectionIds: readRecentConnections(),
  activeView: readRestoredActiveView(),
  unread: {},
  splitLayout: readSplitLayout(),

  setActiveView: (view) => set({ activeView: view }),
  setUnread: (sessionKey, unread) => set((state) => {
    if (!sessionKey) return state;
    if (!unread) {
      if (!state.unread[sessionKey]) return state;
      const next = { ...state.unread };
      delete next[sessionKey];
      return { unread: next };
    }
    return { unread: { ...state.unread, [sessionKey]: true } };
  }),
  clearUnread: (sessionKey) => set((state) => {
    if (!sessionKey || !state.unread[sessionKey]) return state;
    const next = { ...state.unread };
    delete next[sessionKey];
    return { unread: next };
  }),
  setSplitLayout: (keys) => {
    const clean = Array.isArray(keys) ? keys.filter((k) => typeof k === 'string' && k.length > 0) : null;
    const value = clean && clean.length > 0 ? clean : null;
    writeSplitLayout(value);
    set({ splitLayout: value });
  },

  setPaletteOpen: (open) => set({ paletteOpen: open }),
  togglePalette: () => set((state) => ({ paletteOpen: !state.paletteOpen })),
  setShortcutsOpen: (open) => set({ shortcutsOpen: open }),
  toggleShortcuts: () => set((state) => ({ shortcutsOpen: !state.shortcutsOpen })),

  setInspectorOpen: (open) => {
    writeStoredBool(INSPECTOR_OPEN_STORAGE_KEY, open);
    set({ inspectorOpen: open });
  },
  toggleInspector: () => {
    const next = !get().inspectorOpen;
    writeStoredBool(INSPECTOR_OPEN_STORAGE_KEY, next);
    set({ inspectorOpen: next });
    return next;
  },

  setSidebarCollapsed: (collapsed) => {
    const mode: SidebarMode = collapsed ? 'icons' : 'expanded';
    writeSidebarMode(mode);
    set({ sidebarCollapsed: collapsed, sidebarMode: mode });
  },
  toggleSidebar: () => {
    const next = !get().sidebarCollapsed;
    const mode: SidebarMode = next ? 'icons' : 'expanded';
    writeSidebarMode(mode);
    set({ sidebarCollapsed: next, sidebarMode: mode });
  },
  setSidebarMode: (mode) => {
    const next: SidebarMode = mode === 'icons' || (mode as string) === 'hidden' ? 'icons' : 'expanded';
    writeSidebarMode(next);
    set({ sidebarMode: next, sidebarCollapsed: next === 'icons' });
  },
  cycleSidebarMode: () => {
    const cur = get().sidebarMode;
    const next: SidebarMode = cur === 'expanded' ? 'icons' : 'expanded';
    writeSidebarMode(next);
    set({ sidebarMode: next, sidebarCollapsed: next === 'icons' });
    return next;
  },

  setLayoutPreset: (preset) => {
    const normalized = normalizeLayoutPreset(preset);
    persistLayoutPreset(normalized);
    set({ layoutPreset: normalized });
    return normalized;
  },
  hydrateLayoutPreset: (preset) => {
    const normalized = normalizeLayoutPreset(preset);
    set({ layoutPreset: normalized });
    return normalized;
  },

  markConnectionUsed: (connId) => {
    if (!connId) return;
    const next = [connId, ...get().recentConnectionIds.filter((id) => id !== connId)]
      .slice(0, MAX_RECENT_CONNECTIONS);
    writeRecentConnections(next);
    set({ recentConnectionIds: next });
  },

  closeOverlays: () => set({ paletteOpen: false, shortcutsOpen: false }),
}));

/** Test helper: reset the store to a clean default state. */
export function resetUiStoreForTests(): void {
  try {
    if (typeof localStorage !== 'undefined') localStorage.removeItem(ACTIVE_VIEW_STORAGE_KEY);
  } catch { /* ignore */ }
  useUiStore.setState({
    paletteOpen: false,
    shortcutsOpen: false,
    inspectorOpen: true,
    sidebarCollapsed: false,
    sidebarMode: 'expanded',
    layoutPreset: 'omni',
    recentConnectionIds: [],
    activeView: 'home',
    unread: {},
    splitLayout: null,
  });
}
