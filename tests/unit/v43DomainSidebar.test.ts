/**
 * v4.3 Omni shell regression tests (Owner R-0001 / item 90).
 *
 * Covers the 9-domain left sidebar (SSH / 终端 / WebSocket separated) + two-state toggle, global bar (5
 * controls), home simplification, hidden empty SessionTabs, settings tools
 * section, private-tool folds and the Omni status bar.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';
import {
  useUiStore,
  resetUiStoreForTests,
  normalizeSidebarMode,
  SIDEBAR_MODE_STORAGE_KEY,
  SIDEBAR_COLLAPSED_STORAGE_KEY,
  type SidebarMode,
} from '../../src/ui/store/uiStore';
import { SETTINGS_SECTIONS, SETTINGS_TOOLS } from '../../src/ui/components/settingsModel';
import {
  DOMAINS,
  buildDomainSavedRows,
  buildExtraDomainSessions,
  domainForConnType,
  domainForSessionKind,
  domainForToolId,
} from '../../src/ui/components/domainModel';
import { matchesLibraryFilter, libraryFilterLabel } from '../../src/ui/components/libraryModel';
import type { SavedConn } from '../../src/ui/types';
import type { WorkSession } from '../../src/ui/store/workspaceStore';

const read = (rel: string) => readFileSync(resolve(__dirname, '../..', rel), 'utf-8');

class MemoryStorage {
  private map = new Map<string, string>();
  getItem(k: string) { return this.map.has(k) ? this.map.get(k)! : null; }
  setItem(k: string, v: string) { this.map.set(k, v); }
  removeItem(k: string) { this.map.delete(k); }
}

describe('v4.3 sidebar two-state store', () => {
  beforeEach(() => {
    resetUiStoreForTests();
    vi.unstubAllGlobals();
  });

  it('toggles expanded ↔ icons and persists the mode (no hidden state)', () => {
    const storage = new MemoryStorage();
    vi.stubGlobal('localStorage', storage);
    expect(useUiStore.getState().sidebarMode).toBe('expanded');
    expect(useUiStore.getState().sidebarCollapsed).toBe(false);

    expect(useUiStore.getState().cycleSidebarMode()).toBe('icons');
    expect(useUiStore.getState().sidebarMode).toBe('icons');
    expect(useUiStore.getState().sidebarCollapsed).toBe(true);
    expect(storage.getItem(SIDEBAR_MODE_STORAGE_KEY)).toBe('icons');
    expect(storage.getItem(SIDEBAR_COLLAPSED_STORAGE_KEY)).toBe('1');

    expect(useUiStore.getState().cycleSidebarMode()).toBe('expanded');
    expect(useUiStore.getState().sidebarMode).toBe('expanded');
    expect(useUiStore.getState().sidebarCollapsed).toBe(false);
    expect(storage.getItem(SIDEBAR_COLLAPSED_STORAGE_KEY)).toBe('0');
  });

  it('setSidebarMode keeps the legacy collapsed flag in sync and clamps legacy hidden to icons', () => {
    useUiStore.getState().setSidebarMode('hidden' as SidebarMode);
    expect(useUiStore.getState().sidebarMode).toBe('icons');
    expect(useUiStore.getState().sidebarCollapsed).toBe(true);
    useUiStore.getState().setSidebarMode('icons');
    expect(useUiStore.getState().sidebarMode).toBe('icons');
    expect(useUiStore.getState().sidebarCollapsed).toBe(true);
    useUiStore.getState().setSidebarCollapsed(true);
    expect(useUiStore.getState().sidebarMode).toBe('icons');
    useUiStore.getState().setSidebarCollapsed(false);
    expect(useUiStore.getState().sidebarMode).toBe('expanded');
    useUiStore.getState().toggleSidebar();
    expect(useUiStore.getState().sidebarMode).toBe('icons');
    useUiStore.getState().toggleSidebar();
    expect(useUiStore.getState().sidebarMode).toBe('expanded');
  });

  it('normalizes legacy stored modes to expanded/icons only', () => {
    expect(normalizeSidebarMode('hidden', false)).toBe('icons');
    expect(normalizeSidebarMode(null, true)).toBe('icons');
    expect(normalizeSidebarMode('icons', false)).toBe('icons');
    expect(normalizeSidebarMode('expanded', true)).toBe('expanded');
    expect(normalizeSidebarMode(null, false)).toBe('expanded');
  });
});

describe('v4.3 domain + settings catalog', () => {
  it('exposes 9 domains with SSH, 终端 and WebSocket separated', () => {
    expect(DOMAINS.map(d => `${d.id}:${d.label}:${d.icon}`)).toEqual([
      'ssh:SSH:ssh',
      'terminal:终端:terminal',
      'websocket:WebSocket:websocket',
      'serial:串口:cable',
      'tailnet:Tailnet:network',
      'android:Android:smartphone',
      'ir:IR:ir',
      'device:设备:device',
      'ftp:FTP:folder',
    ]);
  });

  it('keeps SSH, terminal and WebSocket connections in separate domains/lists', () => {
    const ssh = DOMAINS.find(d => d.id === 'ssh')!;
    const terminal = DOMAINS.find(d => d.id === 'terminal')!;
    const websocket = DOMAINS.find(d => d.id === 'websocket')!;
    expect(ssh.connTypes).toEqual(['ssh']);
    expect(ssh.sessionKinds).toEqual(['ssh']);
    expect(ssh.libraryFilter).toBe('ssh');
    expect(terminal.connTypes).toEqual(['powershell', 'cmd']);
    expect(terminal.sessionKinds).toEqual(['powershell', 'cmd']);
    expect(terminal.libraryFilter).toBe('terminal');
    expect(websocket.connTypes).toEqual(['websocket']);
    expect(websocket.sessionKinds).toEqual(['websocket']);
    expect(websocket.libraryFilter).toBe('websocket');

    expect(domainForSessionKind('ssh')).toBe('ssh');
    expect(domainForSessionKind('cmd')).toBe('terminal');
    expect(domainForSessionKind('powershell')).toBe('terminal');
    expect(domainForSessionKind('websocket')).toBe('websocket');
    expect(domainForConnType('ssh')).toBe('ssh');
    expect(domainForConnType('cmd')).toBe('terminal');
    expect(domainForConnType('websocket')).toBe('websocket');
    expect(domainForToolId('ssh')).toBe('ssh');
    expect(domainForToolId('cmd')).toBe('terminal');
    expect(domainForToolId('websocket')).toBe('websocket');

    const connections: SavedConn[] = [
      { id: 'c-ssh', name: 'prod', type: 'ssh', host: '10.0.0.1' },
      { id: 'c-ps', name: 'PowerShell', type: 'powershell' },
      { id: 'c-cmd', name: 'Zsh', type: 'cmd' },
      { id: 'c-ws', name: 'WS', type: 'websocket', url: 'ws://localhost:9000' },
    ];
    const sshRows = buildDomainSavedRows({ connections, domain: 'ssh', recentConnectionIds: [] });
    const terminalRows = buildDomainSavedRows({ connections, domain: 'terminal', recentConnectionIds: [] });
    const websocketRows = buildDomainSavedRows({ connections, domain: 'websocket', recentConnectionIds: [] });
    expect(sshRows.map(r => r.conn.id)).toEqual(['c-ssh']);
    expect(terminalRows.map(r => r.conn.id).sort()).toEqual(['c-cmd', 'c-ps']);
    expect(websocketRows.map(r => r.conn.id)).toEqual(['c-ws']);

    const sshSession: WorkSession = { key: 's-ssh', kind: 'ssh', connId: 'ssh-1', title: 'prod', conn: connections[0] };
    const cmdSession: WorkSession = {
      key: 's-cmd', kind: 'cmd', connId: 'cmd-temp', title: 'Zsh',
      conn: { id: 'local-cmd', name: 'Zsh', type: 'cmd' },
    };
    expect(buildExtraDomainSessions({ sessions: [sshSession, cmdSession], savedRows: sshRows, domain: 'ssh' })).toEqual([]);
    expect(buildExtraDomainSessions({ sessions: [sshSession, cmdSession], savedRows: terminalRows, domain: 'terminal' }).map(s => s.key)).toEqual(['s-cmd']);

    const meta = { favorite: false, groupId: null, lastUsedAt: 0 };
    expect(matchesLibraryFilter(connections[0], 'ssh', meta, [])).toBe(true);
    expect(matchesLibraryFilter(connections[2], 'ssh', meta, [])).toBe(false);
    expect(matchesLibraryFilter(connections[0], 'terminal', meta, [])).toBe(false);
    expect(matchesLibraryFilter(connections[1], 'terminal', meta, [])).toBe(true);
    expect(matchesLibraryFilter(connections[2], 'terminal', meta, [])).toBe(true);
    expect(matchesLibraryFilter(connections[3], 'terminal', meta, [])).toBe(false);
    expect(matchesLibraryFilter(connections[3], 'websocket', meta, [])).toBe(true);
    expect(matchesLibraryFilter(connections[2], 'websocket', meta, [])).toBe(false);
    expect(libraryFilterLabel('terminal')).toBe('终端');
    expect(libraryFilterLabel('websocket')).toBe('WebSocket');
  });

  it('has 6 settings sections and 3 embedded tools', () => {
    expect(SETTINGS_SECTIONS.map(s => s.id)).toEqual(['general', 'appearance', 'integrations', 'tools', 'workspace', 'about']);
    expect(SETTINGS_TOOLS.map(t => t.id)).toEqual(['presets', 'logs', 'ir-library']);
  });
});

describe('v4.3 static surfaces', () => {
  const app = read('src/ui/App.tsx');
  const sidebar = read('src/ui/components/LibrarySidebar.tsx');
  const globalBar = read('src/ui/components/GlobalBar.tsx');
  const tabs = read('src/ui/components/SessionTabs.tsx');
  const home = read('src/ui/components/HomePage.tsx');

  it('global bar renders only the 5 controls and hides + 新建 in settings', () => {
    expect(globalBar).toContain('data-testid="global-sidebar-toggle"');
    expect(globalBar).toContain('data-testid="global-view-name"');
    expect(globalBar).toContain('data-testid="omnibar"');
    expect(globalBar).toContain('data-testid="global-new-connection"');
    expect(globalBar).toContain('data-testid="global-settings-button"');
    expect(globalBar).toContain('{showNewConnection && (');
    expect(app).toContain('showNewConnection={!omniSettingsView}');
    for (const removed of ['layout-switch-', 'global-theme-button', 'service-capsule', 'adb-capsule']) {
      expect(globalBar).not.toContain(removed);
    }
  });

  it('domain rail is a fixed 48px icon rail + collapsible 128px label column + 240px panel', () => {
    expect(sidebar).toContain('data-testid="domain-rail-tip"');
    expect(sidebar).toContain('data-testid="domain-rail"');
    expect(sidebar).toContain('data-testid="domain-icon-rail"');
    expect(sidebar).toContain('data-testid="domain-labels"');
    expect(sidebar).toContain('mode === \'expanded\'');
    expect(sidebar).toContain('const expanded = mode === \'expanded\';');
    expect(sidebar).toContain('width: expanded ? 176 : 48');
    expect(sidebar).toContain('width: 48,');
    expect(sidebar).toContain('width: 128,');
    expect(sidebar).toContain('width: 240');
    expect(sidebar).toContain('transition: animate ? \'width 180ms cubic-bezier(0.2, 0, 0, 1)\' : \'none\'');
    expect(sidebar).toContain('aria-current={active ? \'page\' : undefined}');
    expect(sidebar).not.toContain('aria-pressed={active');
    expect(sidebar).toContain('<Icon size={18} />');
    expect(sidebar).not.toContain('size={17}');
    expect(sidebar).toContain('aria-hidden={expanded ? undefined : \'true\'}');
    expect(globalBar).toContain('aria-expanded={sidebarMode === \'expanded\' ? \'true\' : \'false\'}');
    expect(globalBar).toContain('aria-controls="library-sidebar"');
    expect(sidebar).toContain('onNewWebsocket?: () => void;');
    expect(app).toContain('onNewWebsocket={() => openConnectionForm(\'websocket\')}');
  });

  it('shortcuts label reflects two-state sidebar toggle (expanded / icons)', () => {
    const shortcuts = read('src/ui/shortcuts.ts');
    expect(shortcuts).toContain('侧栏：展开 / 折叠为图标栏');
    expect(shortcuts).toContain('Omni 布局（切换）');
    expect(shortcuts).not.toContain('仅图标 / 隐藏');
  });

  it('private tools are folded by default (empty foldOpen map)', () => {
    expect(sidebar).toContain('useState<Record<string, boolean>>({})');
    expect(sidebar).toContain('aria-expanded={open ? \'true\' : \'false\'}');
    expect(sidebar).toContain('<SerialPresetBar connId={activeSerialConnId} active={!!activeSerialConnId} layout="panel" />');
    expect(sidebar).toContain('<QuickKeys deviceId={activeAndroidTab.deviceId} execAdb={androidExecAdb} compact />');
    expect(sidebar).toContain('data-testid="device-trust-button"');
    expect(sidebar).toContain('aria-label="设备 Token"');
  });

  it('serial presets / android quick keys leave the page in Omni (kept in classic)', () => {
    expect(app).toContain('showSerialPresets={!isOmni}');
    expect(app).toContain('showQuickKeys={!isOmni}');
    expect(read('src/ui/terminal/panel/TerminalPanel.tsx')).toContain('showSerialPresets &&');
    expect(read('src/ui/components/AndroidPage.tsx')).toContain('{showQuickKeys && (');
  });

  it('SessionTabs is hidden when empty and has no right-side tools', () => {
    expect(app).toContain('{isOmni && sessions.length > 0 && (');
    expect(tabs).toContain('if (tabs.length === 0) return null;');
    expect(tabs).not.toContain('session-tabs-split');
    expect(tabs).not.toContain('session-tabs-inspector');
    expect(tabs).not.toContain('session-tabs-new');
  });

  it('home is simplified: no quick cards / banner / design sentence; empty state has primary button', () => {
    expect(home).toContain('从左侧选择功能，或新建连接。');
    expect(home).toContain('data-testid="home-new-connection"');
    expect(home).not.toContain('home-quick-');
    expect(home).not.toContain('omni-first-run-hint');
    expect(home).not.toContain('协议只是连接的属性');
    expect(app).toContain('已启用新布局 Omni，可在 设置 → 外观 切回经典布局');
    expect(app).toContain('top: sessions.length > 0 ? ui.sessionTabBarHeight : 0');
  });

  it('settings owns the left column and embeds presets / log sessions / IR library / ADB Bridge', () => {
    expect(app).toContain('!omniSettingsView');
    expect(app).toContain('data-testid="settings-tool-panel-presets"');
    expect(app).toContain('data-testid="settings-tool-panel-logs"');
    expect(app).toContain('data-testid="settings-tool-panel-ir-library"');
    expect(app).toContain('<AdbBridgeSettings');
    expect(app).toContain('settingsSection === \'tools\'');
  });

  it('goTool and window:switchTab route tools to Settings in Omni', () => {
    expect(app).toContain("if (id === 'presets' || id === 'logs' || id === 'ir-library') {");
    expect(app).toContain("setSettingsSection('tools');");
    expect(app).toContain("if (id === 'adb-bridge') {");
    expect(app).toContain("setSettingsSection('integrations');");
    expect(app).toContain("if (toolId === 'presets' || toolId === 'logs' || toolId === 'ir-library') {");
  });

  it('Omni status bar keeps status/endpoint/protocol left and sessions/connections right', () => {
    expect(app).toContain('data-testid="omni-status-bar"');
    expect(app).toContain('data-testid="status-session-count"');
    expect(app).toContain('data-testid="status-log-recording"');
    expect(app).toContain('{sessions.length} 个会话 · {savedConns.length} 个连接');
    expect(app).toContain("activeStatusPane ? activeStatusPane.statusLabel : '就绪'");
  });

  it('IR session has a 更多 → 指令库 light entry in PaneHeader', () => {
    const paneHeader = read('src/ui/components/PaneHeader.tsx');
    expect(paneHeader).toContain('data-testid="pane-ir-library"');
    expect(paneHeader).toContain('onOpenIrLibrary');
    expect(read('src/ui/components/SessionArea.tsx')).toContain('onOpenIrLibrary={pane.kind === \'ir\' ? onOpenIrLibrary : undefined}');
    expect(app).toContain('onOpenIrLibrary={() => goTool(\'ir-library\')}');
  });

  it('command palette direct entries for IR 指令库 and ADB Bridge are wired to goTool (HIGH-01 / MED-01)', () => {
    expect(app).toContain("openIrLibrary: () => goTool('ir-library')");
    expect(app).toContain("openAdbBridge: () => applySwitchTab('adb-bridge')");
    expect(app).toContain("if ((tab as string) === 'ir-library') {");
    expect(read('src/ui/commandActions.ts')).toContain("id: 'ui:openIrLibrary'");
    expect(read('src/ui/commandActions.ts')).toContain("id: 'ui:openAdbBridge'");
    expect(read('src/ui/components/commandPaletteModel.ts')).toContain("tab: 'ir-library', label: 'IR 指令库'");
  });

  it('Android panel renders connect errors even when the device list is non-empty (MED-02)', () => {
    expect(sidebar).toContain('data-testid="domain-empty-android"');
    expect(sidebar).toContain('data-testid="domain-error-android"');
    expect(sidebar).toContain('role="alert"');
    expect(sidebar).toContain('{androidError && (');
    expect(read('src/ui/store/androidStore.ts')).toContain('if (!get().error) set({ manualIp: \'\' });');
  });
});
