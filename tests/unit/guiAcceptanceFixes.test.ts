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
    expect(LIBRARY).toContain("renderConnectionRow(row, 'favorites')");
    expect(LIBRARY).toContain("renderConnectionRow(row, 'recent')");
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
    expect(APP).toContain('const effectiveSidebarCollapsed = isNarrow ? !narrowDrawerOpen : sidebarCollapsed;');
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

describe('MED-03 library search focus ring', () => {
  it('search input does not suppress focus box-shadow/outline inline', () => {
    const idx = LIBRARY.indexOf('data-testid="library-search"');
    expect(idx).toBeGreaterThan(-1);
    const block = LIBRARY.slice(idx, idx + 520);
    expect(block).not.toContain('boxShadow');
    expect(block).not.toContain("outline: 'none'");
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
    expect(LIBRARY).toContain('minHeight: 24,');
    expect(LIBRARY).toContain('minHeight: 28,');
    expect(SESSION_TABS).toContain('width: 28, height: 28, padding: 0, flexShrink: 0');
    expect(PANE_HEADER).toMatch(/const iconBtnStyle: React\.CSSProperties = \{\s*width: 28,\s*height: 28,/);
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
