/**
 * Regression tests for the Kiana GUI acceptance round 1 findings
 * (BLK-01, HIGH-01/02/03, MED-01..04, LOW-01/02).
 *
 * Most of these are static/source-surface assertions (the project runs unit
 * tests in the Node environment, without jsdom); runtime GUI verification is
 * covered by the isolated Electron regression harness.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { SessionArea } from '../../src/ui/components/SessionArea';
import type { SessionPaneModel } from '../../src/ui/components/sessionAreaModel';

const read = (rel: string) => readFileSync(resolve(__dirname, '../..', rel), 'utf-8');

const MAIN = read('electron/main.cjs');
const INSPECTOR = read('src/ui/components/Inspector.tsx');
const APP = read('src/ui/App.tsx');
const LIBRARY = read('src/ui/components/LibrarySidebar.tsx');
const DEVICE_CTX = read('src/ui/components/DeviceContext.tsx');
const DEVICE_PAGE = read('src/ui/components/DevicePage.tsx');
const NETSERIAL_PAGE = read('src/ui/components/NetSerialPage.tsx');
const SESSION_TABS = read('src/ui/components/SessionTabs.tsx');
const PANE_HEADER = read('src/ui/components/PaneHeader.tsx');
const ANDROID_STORE = read('src/ui/store/androidStore.ts');
const WORKSPACE_STORE = read('src/ui/store/workspaceStore.ts');
const INDEX_CSS = read('src/ui/index.css');
const SESSION_AREA = read('src/ui/components/SessionArea.tsx');
const TERMINAL_CORE = read('src/ui/terminal/core/TerminalCore.tsx');
const TERMINAL_PANEL = read('src/ui/terminal/panel/TerminalPanel.tsx');

describe('BLK-01 Inspector stable Zustand selector', () => {
  it('does not filter inside the useTransferStore selector', () => {
    expect(INSPECTOR).not.toMatch(/useTransferStore\(\s*s\s*=>\s*s\.active\.filter/);
    expect(INSPECTOR).toContain('const activeTransfers = useTransferStore(s => s.active);');
    expect(INSPECTOR).toMatch(/useMemo\(\s*\(\)\s*=>\s*activeTransfers\.filter\(t => t\.connId === session\.connId\)/);
  });

  it('keeps all Inspector capability panels and embedded Tailnet status', () => {
    for (const token of [
      'data-inspector-panel="details"', 'data-inspector-panel="files"',
      'data-inspector-panel="logs"', 'data-inspector-panel="transfer"',
      'data-inspector-panel="control"', 'data-inspector-panel="ir-log"',
      '<NetSerialStatusBar', 'embedded',
    ]) {
      expect(INSPECTOR, token).toContain(token);
    }
  });
});

describe('HIGH-01 android:connect / android:disconnect IPC handlers', () => {
  it('registers local IPC handlers with backend cleanup', () => {
    expect(MAIN).toMatch(/ipcMain\.handle\('android:connect'/);
    expect(MAIN).toMatch(/ipcMain\.handle\('android:disconnect'/);
    const idx = MAIN.indexOf("ipcMain.handle('android:disconnect'");
    expect(idx).toBeGreaterThan(-1);
    const block = MAIN.slice(idx, idx + 900);
    expect(block).toContain('androidConnections.get(connId)');
    expect(block).toContain('scrcpyManager.stop(deviceId)');
    expect(block).toContain("cmd: 'android:disconnect'");
  });

  it('androidStore registers connect and swallows disconnect IPC rejection', async () => {
    vi.resetModules();
    vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} });
    const androidConnect = vi.fn(async () => ({ ok: true }));
    const androidDisconnect = vi.fn(() => Promise.reject(new Error('No handler registered')));
    const execAdb = vi.fn(async (args: string[]) => {
      let stdout = '';
      if (args[0] === 'devices') stdout = 'List of devices attached\nMOCK123\tdevice product:mock model:Pixel_8 device:mock\n';
      else if (args.includes('getprop')) stdout = 'Pixel 8\n';
      return { ok: true, stdout, stderr: '', code: 0 };
    });
    const execAdbScreenshot = vi.fn(async () => ({ ok: true, screenshot: 'BASE64' }));
    vi.stubGlobal('window', { electronAPI: { execAdb, execAdbScreenshot, androidConnect, androidDisconnect } });

    const { useAndroidStore } = await import('../../src/ui/store/androidStore');
    await useAndroidStore.getState().connect({ id: 'MOCK123', type: 'usb', status: 'connected', model: 'Pixel 8' } as any);
    const tab = useAndroidStore.getState().tabs[0];
    expect(tab).toBeTruthy();
    expect(androidConnect).toHaveBeenCalledWith(tab.id, 'MOCK123');

    expect(() => useAndroidStore.getState().disconnectTab(tab.id)).not.toThrow();
    await Promise.resolve();
    await Promise.resolve();
    expect(androidDisconnect).toHaveBeenCalledWith(tab.id);
    expect(useAndroidStore.getState().tabs).toHaveLength(0);
    expect(ANDROID_STORE).toContain('.catch(() => {})');
    expect(WORKSPACE_STORE).toContain('androidDisconnect');
  });
});

describe('HIGH-02 Android / Device Agent Omni PaneHeader + Inspector', () => {
  it('Android active tab switches activeView to a session in Omni', () => {
    expect(APP).toContain("const key = 'android-' + androidActiveTabId;");
    expect(APP).toMatch(/isOmni[\s\S]{0,220}setActiveView\(\{ kind: 'session', key \}\)/);
  });

  it('DeviceContext activates the session view when connecting/activating a device tab', () => {
    expect(DEVICE_CTX).toContain("import { useUiStore } from '../store/uiStore';");
    expect(DEVICE_CTX).toMatch(/connect[\s\S]{0,1200}layoutPreset === 'omni'[\s\S]{0,200}setActiveView\(\{ kind: 'session', key: DEVICE_KEY_PREFIX \+ dev\.key \}\)/);
    expect(DEVICE_CTX).toMatch(/activateTab[\s\S]{0,500}setActiveView\(\{ kind: 'session', key: DEVICE_KEY_PREFIX \+ key \}\)/);
  });

  it('missing-session fallback reads live store state so child sync effects are not clobbered', () => {
    expect(APP).toContain('const current = useUiStore.getState().activeView;');
    expect(APP).toMatch(/useWorkspaceStore\.getState\(\)\.sessions\.some\(s => s\.key === current\.key\)/);
  });
});

describe('HIGH-03 Omni Device Agent Token entry', () => {
  it('LibrarySidebar exposes a visible token input in the device discovery section', () => {
    expect(LIBRARY).toContain('aria-label="设备 Token"');
    expect(LIBRARY).toContain('placeholder="agent token（留空使用已保存）"');
    expect(LIBRARY).toContain('deviceCtx.token');
    expect(LIBRARY).toContain('deviceCtx.setToken');
  });

  it('DevicePage not-connected state also exposes the token input', () => {
    expect(DEVICE_PAGE).toContain('aria-label="设备 Token"');
    expect(DEVICE_PAGE).toContain('placeholder="agent token（留空使用已保存）"');
    expect(DEVICE_PAGE).toContain('setToken(e.target.value)');
  });
});

describe('MED-01 connection row action panel + edit modal', () => {
  it('LibrarySidebar menu contains all §5.3 actions', () => {
    for (const label of ['连接', '断开', '重连', '复制地址', '编辑', '克隆', '用预设运行', '在新分屏打开', '导出日志']) {
      expect(LIBRARY, label).toContain(`</> ${label}`.replace('</> ', '')); // label text is present in menu buttons
    }
    for (const cb of [
      'onOpenConnection(conn)', 'onDisconnectConnection?.(conn)', 'onReconnectConnection?.(conn)',
      'onCopyEndpoint?.(conn)', 'onEditConnection?.(conn)', 'onCloneConnection?.(conn)',
      'onRunPresetWithConnection?.(conn)', 'onOpenInSplit?.(conn)', 'onExportLog?.(conn)',
    ]) {
      expect(LIBRARY, cb).toContain(cb);
    }
  });

  it('App wires edit/clone/copy/disconnect/reconnect/preset/split/export handlers', () => {
    for (const token of [
      'openEditConnection', 'cloneConnection', 'copyConnectionEndpoint', 'disconnectConnection',
      'reconnectConnection', 'runPresetWithConnection', 'openConnectionInSplit', 'exportConnectionLog',
      'onEditConnection={openEditConnection}', 'onCloneConnection=', 'onExportLog={exportConnectionLog}',
    ]) {
      expect(APP, token).toContain(token);
    }
  });

  it('row action menu is scoped to the clicked row and cloned connections are deduped', () => {
    expect(LIBRARY).toContain('const menuKey = `${scope}:${conn.id}`;');
    // v4.3: per-domain saved/recent list renders rows under the 'saved' scope.
    expect(LIBRARY).toContain("renderConnectionRow(row, 'saved')");
    expect(APP).toContain('prev.some(c => c.id === clone.id) ? prev : [...prev, clone]');
  });

  it('NewConnectionModal is localized and supports editing an existing connection', () => {
    expect(APP).toContain('title={editing ? \'编辑连接\' : \'新建连接\'}');
    expect(APP).toContain('submitLabel="保存"');
    expect(APP).toContain('cancelLabel="取消"');
    expect(APP).toContain('label="名称"');
    expect(APP).toContain('label="主机"');
    expect(APP).toContain('label="端口"');
    expect(APP).toContain('label="用户名"');
    expect(APP).toContain('label="密码"');
    expect(APP).toContain('label="波特率"');
    expect(APP).toContain('id: editing ? editing.id : base.id');
  });
});

describe('MED-02 narrow window (<960px) rail/drawer + Inspector overlay', () => {
  it('App tracks narrow width and renders a drawer/rail', () => {
    expect(APP).toContain('window.innerWidth < 960');
    expect(APP).toContain('const [narrowDrawerOpen, setNarrowDrawerOpen] = useState(false);');
    expect(APP).toContain('const effectiveSidebarCollapsed = isNarrow ? !narrowDrawerOpen : false;');
    expect(APP).toContain('data-testid="library-drawer-backdrop"');
    expect(APP).toContain('data-inspector-overlay={isNarrow ? \'true\' : \'false\'}');
    expect(APP).toContain('style={inspectorVisible ? (isNarrow ? undefined : { marginRight: ui.inspectorWidth }) : undefined}');
  });

  it('LibrarySidebar supports overlay drawer styling', () => {
    expect(LIBRARY).toContain('overlay?: boolean;');
    expect(LIBRARY).toContain('...(overlay ? {');
    expect(LIBRARY).toContain('position: \'absolute\' as const');
  });
});

describe('MED-03 input focus ring', () => {
  it('domain panel inputs do not suppress focus box-shadow/outline inline', () => {
    // v4.3: the old library search box is gone (Omnibar covers search); panel
    // inputs (manual IP / trust host / token) must keep the shared focus ring.
    expect(LIBRARY).not.toContain("outline: 'none'");
    expect(LIBRARY).not.toContain("boxShadow: 'none'");
    expect(LIBRARY).toContain('panelInputStyle');
  });

  it('input focus ring is immediate (no 150ms transition delay)', () => {
    const idx = INDEX_CSS.indexOf('input:focus, select:focus, textarea:focus');
    expect(idx).toBeGreaterThan(-1);
    const block = INDEX_CSS.slice(idx, idx + 420);
    expect(block).toContain('box-shadow: 0 0 0 2px');
    expect(block).toContain('transition: none;');
  });
});

describe('MED-04 hit targets >=24 / icon buttons >=28', () => {
  it('LibrarySidebar and shared chrome use compliant button sizes', () => {
    expect(LIBRARY).toMatch(/const refreshBtnStyle: React\.CSSProperties = \{\s*width: 28, height: 28/);
    expect(LIBRARY).toMatch(/const miniBtnStyle: React\.CSSProperties = \{\s*height: 28/);
    expect(LIBRARY).toContain('width: 28, height: 28, padding: 0, border: \'none\', borderRadius: 6');
    expect(LIBRARY).toContain('width: 28, height: 28, padding: 0, borderRadius: 6, border: \'1px solid var(--border, #262A33)\'');
    expect(LIBRARY).toContain('minHeight: 28,');
    expect(SESSION_TABS).toContain('width: 28, height: 28, padding: 0, flexShrink: 0');
    expect(PANE_HEADER).toMatch(/const iconBtnStyle: React\.CSSProperties = \{\s*width: 28,\s*height: 28,/);
    // Classic status bar is 24px tall on macOS; its inline theme-gallery
    // button stays 24px (status-bar level, not a settings/panel action).
    expect(APP).toContain('padding: \'0 6px\', minHeight: 24');
  });
});

describe('LOW-01 / LOW-02 copy fixes', () => {
  it('NetSerialPage no longer claims the status lives in a top status bar', () => {
    expect(NETSERIAL_PAGE).not.toContain('会话顶部状态栏');
    expect(NETSERIAL_PAGE).not.toContain('在会话顶部可查看状态机');
    expect(NETSERIAL_PAGE).toContain('窗格头（PaneHeader）');
    expect(NETSERIAL_PAGE).toContain('检查器（Inspector）');
  });

  it('NewConnectionModal title/labels/buttons are Chinese-first', () => {
    expect(APP).not.toContain('title="New Connection"');
    expect(APP).not.toContain('submitLabel="Save"');
    expect(APP).not.toContain('label="Name"');
    expect(APP).not.toContain('label="Username"');
    expect(APP).toContain('未检测到串口');
    expect(APP).toContain('请选择…');
  });
});

describe('MED-R1 TerminalPanel keep-alive across session/tool/home switches', () => {
  const PANE: SessionPaneModel = {
    key: 'cmd-1', connId: 'tab-1', kind: 'cmd', title: '本地 Shell',
    endpoint: 'local', kindLabel: '本地 Shell', badge: 'terminal', icon: 'terminal',
    terminal: true, status: 'connected', statusLabel: '已连接', active: true,
  };

  it('SessionArea always renders the same wrapper (never fragment vs div)', () => {
    expect(SESSION_AREA).not.toContain('return <>{children}</>');
    expect(SESSION_AREA).not.toContain('passthrough');
    expect(SESSION_AREA).toContain('const hasPanes = panes.length > 0;');
    expect(SESSION_AREA).toContain("display: hasPanes ? 'flex' : 'none'");
    // headers + content slots are always rendered so children stay reconciled
    expect(SESSION_AREA).toContain('data-testid="session-area-headers"');
    expect(SESSION_AREA).toContain('data-testid="session-area-content"');
    expect(SESSION_AREA).toContain('{children}');
  });

  it('SessionArea renders the same root/content slots for home/tool, single and split views (runtime SSR)', () => {
    const child = React.createElement('div', { 'data-testid': 'keepalive-child' }, 'keepalive');
    const empty = renderToStaticMarkup(React.createElement(SessionArea, { panes: [], children: child }));
    const single = renderToStaticMarkup(React.createElement(SessionArea, { panes: [PANE], children: child }));
    const split = renderToStaticMarkup(React.createElement(SessionArea, {
      panes: [PANE, { ...PANE, key: 'ssh-2', connId: 'tab-2', kind: 'ssh', title: 'prod-web' }],
      children: child,
    }));
    for (const html of [empty, single, split]) {
      // Root element type must never flip between Fragment and <div> (React would remount the subtree).
      expect(html.startsWith('<div data-testid="session-area"')).toBe(true);
      expect(html).toContain('data-testid="session-area-headers"');
      expect(html).toContain('data-testid="session-area-content"');
      // Keep-alive children always sit inside the content slot at the same fiber depth.
      const contentIdx = html.indexOf('data-testid="session-area-content"');
      const childIdx = html.indexOf('data-testid="keepalive-child"');
      expect(contentIdx).toBeGreaterThan(-1);
      expect(childIdx).toBeGreaterThan(contentIdx);
    }
    expect(empty).toContain('data-pane-count="0"');
    expect(empty).toMatch(/data-testid="session-area-headers"[^>]*display:none/);
    expect(single).toContain('data-pane-count="1"');
    expect(single).toMatch(/data-testid="session-area-headers"[^>]*display:flex/);
    expect(single).toContain('data-testid="pane-header"');
    expect(split).toContain('data-pane-count="2"');
    expect(split).toContain('data-split="true"');
  });

  it('App keeps one TerminalPanel inside SessionArea and never toggles passthrough', () => {
    expect(APP).not.toContain('passthrough={');
    expect(APP).not.toContain('activeView === \'home\' || activeView.kind !== \'session\' || sessionPanes.length === 0');
    expect(APP.match(/<TerminalPanel\b/g)?.length).toBe(1);
    expect(APP.match(/<SessionArea\b/g)?.length).toBe(1);
    expect(APP).toContain('<SessionArea');
    expect(APP).toContain('panes={sessionPanes}');
    // TerminalPanel sits inside SessionArea's children (before </SessionArea>)
    const areaStart = APP.indexOf('<SessionArea');
    const areaEnd = APP.indexOf('</SessionArea>', areaStart);
    const termIdx = APP.indexOf('<TerminalPanel', areaStart);
    expect(areaStart).toBeGreaterThan(-1);
    expect(areaEnd).toBeGreaterThan(areaStart);
    expect(termIdx).toBeGreaterThan(areaStart);
    expect(termIdx).toBeLessThan(areaEnd);
  });

  it('App gives every SessionArea child a stable key so conditionals never shift TerminalPanel/keep-alive fibers', () => {
    const areaStart = APP.indexOf('<SessionArea');
    const areaEnd = APP.indexOf('</SessionArea>', areaStart);
    expect(areaStart).toBeGreaterThan(-1);
    expect(areaEnd).toBeGreaterThan(areaStart);
    const area = APP.slice(areaStart, areaEnd);
    for (const key of [
      'key="terminal-panel-host"',
      'key="ssh-follow-panel"',
      'key="netserial-status-bar"',
      'key="keep-alive-android"',
      'key="keep-alive-ftp"',
      'key="keep-alive-device"',
      'key="keep-alive-netserial"',
      'key="keep-alive-ir"',
      'key="keep-alive-presets"',
      'key="keep-alive-logs"',
    ]) {
      expect(area, key).toContain(key);
    }
    // Slots rendered through helper functions are keyed on their returned roots.
    expect(APP).toContain('key="settings-page"');
    expect(APP).toContain('key="websocket-protocol-page"');
    expect(APP).toContain('key="empty-content"');
    // TerminalPanel's host div is the keyed element that wraps the single panel instance.
    const hostIdx = area.indexOf('key="terminal-panel-host"');
    const panelIdx = area.indexOf('<TerminalPanel');
    expect(hostIdx).toBeGreaterThan(-1);
    expect(panelIdx).toBeGreaterThan(hostIdx);
  });

  it('TerminalCore registers onReady once on mount and TerminalPanel never reconnects on re-render', () => {
    expect(TERMINAL_CORE).toContain('Registers onReady once on mount (empty deps array), never on re-renders.');
    expect(TERMINAL_CORE).toContain('initedRef.current');
    expect(TERMINAL_CORE.match(/onReady\(tabId, handle\)/g)?.length).toBe(1);
    // The init effect is keyed only by tabId and guards with initedRef; it never reruns on prop/state re-renders.
    expect(TERMINAL_CORE).toMatch(/if \(!containerRef\.current \|\| initedRef\.current\) return;/);
    expect(TERMINAL_CORE).toContain('}, [tabId]);');
    expect(TERMINAL_CORE).toContain('initedRef.current = false;');
    // IPC listeners are guarded by ipcReadyRef so re-renders don't re-subscribe.
    expect(TERMINAL_PANEL).toContain('ipcReadyRef');
    expect(TERMINAL_PANEL).toContain('if (ipcReadyRef.current.has(key)) continue;');
    // One TerminalCore per tab, keyed by tab id; all tabs stay mounted and only visibility toggles.
    expect(TERMINAL_PANEL).toContain('key={tab.id}');
    expect(TERMINAL_PANEL).toContain("display: visible ? 'flex' : 'none'");
    expect(TERMINAL_PANEL).toContain('if (!tab.isConnected)');
    expect(TERMINAL_PANEL.match(/<TerminalCore/g)?.length).toBe(1);
  });
});
