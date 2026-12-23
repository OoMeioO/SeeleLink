/**
 * layoutRouting.ts — TabType → layout target mapping (N1)
 *
 * Keeps `window:switchTab` (and the command palette page switcher) able to
 * reach every TabType in both the Omni and Classic layouts:
 *  - session tabs (ssh/serial/netserial/shell/websocket/android/ftp/device/ir)
 *    focus an existing session of that kind or open the corresponding view,
 *    and set the unified library filter;
 *  - presets/logs → tool library views;
 *  - settings → settings page;
 *  - adb-bridge → ADB Bridge tool view (Classic falls back to Settings, where
 *    the existing embedded ADB Bridge block lives).
 */
import type { TabType } from './App';
import type { LayoutPreset, LibraryFilter, OmniActiveView, OmniToolId } from './types';

export const ALL_TAB_TYPES: TabType[] = [
  'ssh', 'serial', 'netserial', 'powershell', 'cmd', 'websocket',
  'android', 'ftp', 'device', 'adb-bridge', 'ir', 'presets', 'logs', 'settings',
];

export interface TabRoute {
  /** TabType passed to window:switchTab. */
  tab: TabType;
  /** activeTab value used in the Classic layout (preserves original pages). */
  classicTab: TabType;
  /** activeTab value used in the Omni layout. */
  omniTab: TabType;
  kind: 'session' | 'tool' | 'settings';
  libraryFilter: LibraryFilter;
  toolId: OmniToolId;
}

export const TAB_ROUTES: Record<TabType, TabRoute> = {
  ssh: { tab: 'ssh', classicTab: 'ssh', omniTab: 'ssh', kind: 'session', libraryFilter: 'ssh', toolId: 'ssh' },
  serial: { tab: 'serial', classicTab: 'serial', omniTab: 'serial', kind: 'session', libraryFilter: 'serial', toolId: 'serial' },
  netserial: { tab: 'netserial', classicTab: 'netserial', omniTab: 'netserial', kind: 'session', libraryFilter: 'netserial', toolId: 'netserial' },
  powershell: { tab: 'powershell', classicTab: 'powershell', omniTab: 'powershell', kind: 'session', libraryFilter: 'powershell', toolId: 'powershell' },
  cmd: { tab: 'cmd', classicTab: 'cmd', omniTab: 'cmd', kind: 'session', libraryFilter: 'cmd', toolId: 'cmd' },
  websocket: { tab: 'websocket', classicTab: 'websocket', omniTab: 'websocket', kind: 'session', libraryFilter: 'websocket', toolId: 'websocket' },
  android: { tab: 'android', classicTab: 'android', omniTab: 'android', kind: 'session', libraryFilter: 'android', toolId: 'android' },
  ftp: { tab: 'ftp', classicTab: 'ftp', omniTab: 'ftp', kind: 'session', libraryFilter: 'ftp', toolId: 'ftp' },
  device: { tab: 'device', classicTab: 'device', omniTab: 'device', kind: 'session', libraryFilter: 'device', toolId: 'device' },
  ir: { tab: 'ir', classicTab: 'ir', omniTab: 'ir', kind: 'session', libraryFilter: 'ir', toolId: 'ir' },
  presets: { tab: 'presets', classicTab: 'presets', omniTab: 'presets', kind: 'tool', libraryFilter: 'all', toolId: 'presets' },
  logs: { tab: 'logs', classicTab: 'logs', omniTab: 'logs', kind: 'tool', libraryFilter: 'all', toolId: 'logs' },
  settings: { tab: 'settings', classicTab: 'settings', omniTab: 'settings', kind: 'settings', libraryFilter: 'all', toolId: 'settings' },
  // ADB Bridge is a tool-library view in Omni; Classic keeps it inside Settings.
  'adb-bridge': { tab: 'adb-bridge', classicTab: 'settings', omniTab: 'adb-bridge', kind: 'tool', libraryFilter: 'all', toolId: 'adb-bridge' },
};

export function resolveTabRoute(tab: TabType): TabRoute {
  return TAB_ROUTES[tab] || TAB_ROUTES.settings;
}

export interface SwitchTabOptions {
  layoutPreset: LayoutPreset;
  /** True when at least one open session matches the requested session kind. */
  hasSessionOfKind?: boolean;
  /** Key of the session to focus (usually the latest session of that kind). */
  sessionKey?: string | null;
}

export interface SwitchTabPlan {
  activeTab: TabType;
  /** Omni active view to apply; null in Classic (activeTab is enough). */
  activeView: OmniActiveView | null;
  libraryFilter: LibraryFilter;
  /** Session key to activate, when focusing an existing session in Omni. */
  sessionKey?: string | null;
}

/** Compute the layout-specific target for a TabType without side effects. */
export function planSwitchTab(tab: TabType, opts: SwitchTabOptions): SwitchTabPlan {
  const route = resolveTabRoute(tab);
  if (opts.layoutPreset !== 'omni') {
    return {
      activeTab: route.classicTab,
      activeView: null,
      libraryFilter: 'all',
    };
  }
  if (route.kind === 'session' && opts.hasSessionOfKind && opts.sessionKey) {
    return {
      activeTab: route.omniTab,
      activeView: { kind: 'session', key: opts.sessionKey },
      libraryFilter: route.libraryFilter,
      sessionKey: opts.sessionKey,
    };
  }
  return {
    activeTab: route.omniTab,
    activeView: { kind: 'tool', id: route.toolId },
    libraryFilter: route.libraryFilter,
  };
}

/** Tool view label used by GlobalBar's current-view name. */
export function toolViewLabel(id: OmniToolId): string {
  switch (id) {
    case 'presets': return '预设';
    case 'logs': return '日志会话';
    case 'ir-library': return 'IR 指令库';
    case 'adb-bridge': return 'ADB Bridge';
    case 'settings': return '设置';
    case 'ssh': return 'SSH';
    case 'serial': return 'Serial';
    case 'netserial': return 'Tailnet 串口';
    case 'powershell': return 'PowerShell';
    case 'cmd': return '本地 Shell';
    case 'websocket': return 'WebSocket';
    case 'android': return 'Android';
    case 'ftp': return 'FTP';
    case 'device': return '设备';
    case 'ir': return 'IR 红外';
    default: return String(id);
  }
}
