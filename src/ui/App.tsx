/**
 * SeeleLink - Main Application
 * 
 * VSCode + OpenClaw inspired minimalist design
 */

import React, { useState, useEffect, useCallback, useRef, useMemo } from 'react';
import '@xterm/xterm/css/xterm.css';
import './index.css';
import { useTheme } from './themes';
import { TerminalPanel, type TerminalPanelTab } from './terminal';
import { useWorkspaceStore, type SessionKind, type WorkSession } from './store/workspaceStore';
import { AndroidPage } from './components/AndroidPage';
import { AndroidDeviceSidebar } from './components/AndroidDeviceSidebar';
import { useAndroidStore } from './store/androidStore';
import { IRPage, type IRView } from './components/IRPage';
import { IRDeviceSidebar } from './components/IRDeviceSidebar';
import { AdbBridgeSettings } from './components/AdbBridgeSettings';
import { FtpPage } from './components/FtpPage';
import { PresetPage } from './components/PresetPage';
import { LogSessionsPage } from './components/LogSessionsPage';
import { DevicePage } from './components/DevicePage';
import { DeviceProvider, deviceTabBridge } from './components/DeviceContext';
import { DeviceSidebar } from './components/DeviceSidebar';
import { NetSerialSidebar } from './components/NetSerialSidebar';
import { NetSerialPage } from './components/NetSerialPage';
import { NetSerialStatusBar } from './components/NetSerialStatusBar';
import { useNetSerialStore } from './store/netSerialStore';
import { useSessionStatusStore } from './store/sessionStatusStore';
import {
  disconnectNetSerialSession,
  getSubscribedNetSerialIds,
  subscribeNetSerialStatus,
  unsubscribeNetSerialStatus,
} from './netSerialClient';
import {
  makeInitialNetSerialStatus,
  sameNetSerialEndpoint,
  isTerminalTabConnected,
  validateNetSerialConnectionInput,
} from './netSerialLogic';
import { DesignThemeGallery } from './themes/DesignThemeGallery';
import type { DesignTheme } from './themes/types';
import type { SavedConn, ComPortInfo, IRData, StartupConfig, AdbDeviceStatus, AdbBridgeTunnel, IRDevice, UpdateState, AppCapabilities, LayoutPreset, OperationPreset, LibraryFilter, OmniToolId, AndroidDevice } from './types';
import {
  DEFAULT_LAYOUT_PRESET,
  normalizeLayoutPreset,
} from './store/uiPrefs';
import {
  DEFAULT_SERIAL_BAUD,
  explicitSerialBaud,
  isAutoSerialBaud,
  evaluateSerialPortBinding,
  serialPortOptionLabel,
  serialBindingFieldsForPort,
  serialBaudOptions,
} from './serialIdentity';
import { useUiStore, persistRestorableActiveView } from './store/uiStore';
import { CommandPalette } from './components/CommandPalette';
import { ShortcutsSheet } from './components/ShortcutsSheet';
import { GlobalBar } from './components/GlobalBar';
import { LibrarySidebar } from './components/LibrarySidebar';
import { SessionTabs } from './components/SessionTabs';
import { HomePage } from './components/HomePage';
import { ProtocolPicker } from './components/ProtocolPicker';
import { SessionArea } from './components/SessionArea';
import { Inspector } from './components/Inspector';
import type { InspectorTabId } from './components/inspectorModel';
import {
  buildSessionPane,
  isTerminalSessionKind,
  resolveSplitPaneKeys,
  toggleSplitPaneKeys,
  type SessionPaneModel,
} from './components/sessionAreaModel';
import type { PaletteRow } from './components/commandPaletteModel';
import {
  SETTINGS_SECTIONS,
  SETTINGS_TOOLS,
  ZOOM_MAX,
  ZOOM_MIN,
  ZOOM_STEP,
  LANGUAGE_OPTIONS,
  buildThemeCards,
  buildZoomItems,
  getSettingsSection,
  motionPreferenceFromStorage,
  languageFromStorage,
  stepZoom,
  type SettingsSectionId,
  type SettingsToolId,
} from './components/settingsModel';
import {
  getDomain,
  domainForSessionKind,
  domainForToolId,
  domainOfActiveView,
  shouldNavigateOnDomainSelect,
  localShellOptions,
  type DomainId,
  type LocalShellOption,
} from './components/domainModel';
import {
  buildServiceCards,
  snapshotFromAppConfigs,
  describeIntegrationError,
} from './components/servicesModel';
import { recentProtocolsFromConnections, type ProtocolOptionId } from './components/protocolPickerModel';
import { planSwitchTab, toolViewLabel } from './layoutRouting';
import { connectionEndpoint, connectionKindLabel, resolveSerialSessionTitle } from './connectionFormat';
import type { CommandActionContext, NewConnectionTarget, PaletteTabType } from './commandActions';
import { isShellTabSupported, shellTabLabel, showInWindowMenu, showWindowControls, supportsGdiCapture, shouldShowTitleBar, getUiMetrics, windowChromeMode } from './platform';
import { resolveShortcut } from './shortcuts';
import { getCopyConfigAvailability } from './mcpConfig';
import type { SshFileEntry, WorkspaceItems, WorkspacePathItem, WorkspaceConfig } from './electronAPI';

// Lucide icons for consistent icon set
import {
  Monitor, Terminal as TerminalIcon, Cable, Command, Globe, Smartphone, Tv, Settings,
  Plus, Search, X, Minus, Square, Activity, FileText, Folder, LogOut, Info,
  ZoomIn, ZoomOut, RefreshCw, RotateCcw, Server, Database, Network, Monitor as MonitorIcon, TerminalSquare, Hash, HardDrive,
  Palette, Wrench, Power, Wifi, Download, Eye, EyeOff, LayoutTemplate,
} from 'lucide-react';
import { useTransferStore } from './store/transferStore';
import { FormDialog, OverlayRoot, hasOpenModal } from './components/ui';

// Tab type
export type TabType = 'ssh' | 'serial' | 'netserial' | 'powershell' | 'cmd' | 'websocket' | 'android' | 'ftp' | 'device' | 'adb-bridge' | 'ir' | 'presets' | 'logs' | 'settings';

// MCP Settings form state. `token` is only the editable input; `tokenSet`
// records whether the persisted config has a token and `tokenDirty` records
// whether the user actually edited the field (so saving an untouched field
// never clears the stored token).
type McpFormState = {
  enabled: boolean;
  host: string;
  port: number;
  token: string | null;
  tokenSet: boolean;
  tokenDirty: boolean;
  listening: boolean;
};
type McpSavedState = {
  enabled: boolean;
  host: string;
  port: number;
  tokenSet: boolean;
  listening: boolean;
};

function mcpConfigToForm(c: { enabled: boolean; host: string; port: number; tokenSet?: boolean; listening?: boolean }): McpFormState {
  const port = (c.port === undefined || c.port === null) ? 9381 : Number(c.port);
  return {
    enabled: !!c.enabled,
    host: c.host || '127.0.0.1',
    // Preserve an explicit 0 so validation can reject it instead of silently
    // turning it into 9381.
    port: Number.isFinite(port) ? port : 9381,
    token: null,
    tokenSet: !!c.tokenSet,
    tokenDirty: false,
    listening: !!c.listening,
  };
}

function mcpFormToSaved(s: McpFormState): McpSavedState {
  return { enabled: s.enabled, host: s.host, port: s.port, tokenSet: s.tokenSet, listening: s.listening };
}

// Helper: wrap Lucide icon in a fixed-size centering box
// Lucide SVG content sits slightly high within the 24x24 viewBox.
// paddingTop shifts icon down to align visual center with text baseline.
const iconWrap = (icon: React.ReactNode, color?: string) => (
  <span style={{ width: 16, height: 16, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
    <span style={{ paddingTop: 0.8, color: color || 'inherit' }}>{icon}</span>
  </span>
);

// Tab config with Lucide icon components (not pre-rendered, to allow dynamic coloring)
// Lucide icons are ForwardRefExoticComponent<LucideProps> — using a loose
// component type avoids the propTypes.size string|number mismatch.
const WORKSPACE_ITEM_LABELS: Record<keyof WorkspaceItems, { label: string; hint: string }> = {
  logs: { label: '会话日志', hint: '会话日志目录' },
  ftp: { label: 'FTP 下载', hint: 'FTP 文件默认下载目录' },
  tmp: { label: 'tmp 暂存', hint: '跨端/推送中转目录' },
  screenshots: { label: 'ADB 截图', hint: 'Android 截图保存目录' },
};

// 会话类型 → 导航页(全局标签栏点击时切页)
const SESSION_KIND_TO_TAB: Record<SessionKind, TabType> = {
  ssh: 'ssh', serial: 'serial', netserial: 'netserial', powershell: 'powershell', cmd: 'cmd',
  websocket: 'websocket', ftp: 'ftp', android: 'android', ir: 'ir', device: 'device',
};
const SESSION_ICON: Record<SessionKind, React.ComponentType<{ size?: number | string; color?: string; style?: React.CSSProperties }>> = {
  ssh: Monitor, serial: Cable, netserial: Network, powershell: TerminalIcon, cmd: TerminalSquare,
  websocket: Globe, ftp: Folder, android: Smartphone, ir: Tv, device: HardDrive,
};
// 显示"左侧配置区 + 会话标签栏"的页面(会话型);其余为全屏页(设置/日志/预设)
const SESSION_PAGES: TabType[] = ['ssh', 'serial', 'netserial', 'powershell', 'cmd', 'websocket', 'android', 'ftp', 'ir', 'device'];

// 会话型页面的 keep-alive 容器样式:页面组件常驻挂载,切走只 display:none。
// 这样切页不会卸载 FtpPage / AndroidPage 等,后端连接与页面状态(目录、传输
// 进度、设备画面)都保留,和 TerminalPanel 的处理方式一致。
const keepAliveStyle = (visible: boolean): React.CSSProperties => ({
  flex: 1, minHeight: 0, minWidth: 0,
  display: visible ? 'flex' : 'none',
  flexDirection: 'column',
});

// UI 缩放走哪条路:
//   Electron 外壳 → 主进程 webContents.setZoomFactor()(原生页面缩放:100vh、fixed 弹层
//                   都跟着一起缩,不会像 CSS zoom 那样把底部顶出窗口或底部留空);
//   Web UI(浏览器) → 没有这层 API,退回容器 CSS zoom(高度已改为 100%,见 index.css)。
const isElectronShell = typeof navigator !== 'undefined' && /electron/i.test(navigator.userAgent);

const TABS: { id: TabType; label: string; IconComponent: React.ComponentType<{ size?: number | string; color?: string }> }[] = [
  { id: 'ssh', label: 'SSH', IconComponent: Monitor },
  { id: 'serial', label: 'Serial', IconComponent: Cable },
  { id: 'netserial', label: 'Tailnet 串口', IconComponent: Network },
  { id: 'powershell', label: 'PowerShell', IconComponent: TerminalIcon },
  { id: 'cmd', label: 'Bash', IconComponent: Command },
  { id: 'websocket', label: 'WebSocket', IconComponent: Globe },
  { id: 'android', label: 'Android', IconComponent: Smartphone },
  { id: 'ftp', label: 'FTP', IconComponent: Database },
  { id: 'device', label: '设备', IconComponent: HardDrive },
  { id: 'ir', label: 'IR', IconComponent: Tv },
  { id: 'presets', label: '预设', IconComponent: Wrench },
  { id: 'logs', label: '日志', IconComponent: FileText },
  { id: 'settings', label: 'Settings', IconComponent: Settings },
];

// 底部状态栏的「传输中」指示器:FTP 页切走后下载仍在后台跑,这里显示进度,
// 点一下跳回 FTP 页。单独成组件,只有它会随进度事件重渲染,不拖累 App 树。
function TransferIndicator({ onOpen }: { onOpen: () => void }) {
  const { theme, styles } = useTheme();
  const colors = theme.colors;
  const active = useTransferStore(s => s.active);
  if (active.length === 0) return null;
  const first = active[0];
  const pct = first.total ? Math.round((first.sent / first.total) * 100) : 0;
  const title = active
    .map(t => `${t.op === 'download' ? '下载' : '上传'} ${t.file} ${t.total ? Math.round((t.sent / t.total) * 100) + '%' : ''}`)
    .join('\n') + '\n(点击回到 FTP 页)';
  return (
    <>
      <span
        onClick={onOpen}
        title={title}
        style={{ ...styles.statusItem, color: colors.primary, cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 4 }}
      >
        <Download size={11} style={{ verticalAlign: 'middle' }} />
        {first.op === 'download' ? '下载中' : '上传中'} {pct}%
        {active.length > 1 ? ` +${active.length - 1}` : ''}
      </span>
      <span>•</span>
    </>
  );
}

// ============================================================
// Main App Component
// ============================================================

export default function App() {
  const { theme, styles, designTheme, setDesignTheme, availableDesignThemes } = useTheme();
  const [showGallery, setShowGallery] = useState(false);
  // Destructure colors for convenience - theme.colors has all color tokens
  const colors = theme.colors;
  
  // State
  // Restore the last restorable Omni view (domain tool id) before first render
  // so activeTab/libraryFilter/selectedDomain match the restored activeView.
  const initialActiveView = useUiStore.getState().activeView;
  const initialRestoredDomain = initialActiveView !== 'home' && initialActiveView.kind === 'tool'
    ? domainForToolId(initialActiveView.id)
    : null;
  const [activeTab, setActiveTab] = useState<TabType>(() => (initialRestoredDomain ? getDomain(initialRestoredDomain).tab : 'ssh'));
  const [savedConns, setSavedConns] = useState<SavedConn[]>([]);
  const [showModal, setShowModal] = useState(false);
  const [newConnTab, setNewConnTab] = useState<TabType | null>(null);
  const [showProtocolPicker, setShowProtocolPicker] = useState(false);
  const [libraryFilter, setLibraryFilter] = useState<LibraryFilter>(() => (initialRestoredDomain ? getDomain(initialRestoredDomain).libraryFilter : 'all'));
  const [omniHintDismissed, setOmniHintDismissed] = useState(() => {
    try { return localStorage.getItem('seelelink-omni-hint-dismissed') === '1'; } catch { return false; }
  });
  const [settingsSection, setSettingsSection] = useState<SettingsSectionId>('integrations');
  const [uiLanguage, setUiLanguage] = useState<string>(() => languageFromStorage());
  const [reducedMotion, setReducedMotion] = useState<boolean>(() => motionPreferenceFromStorage().reducedMotion);
  const applySwitchTabRef = useRef<(tab: TabType) => void>(() => {});
  const [form, setForm] = useState({
    name: '', host: '', port: '22', username: '', password: '',
    serialPort: '', baudRate: '115200', serialLocationId: '', serialAdapterLabel: '',
    url: 'ws://localhost:8080'
  });
  const [editingConn, setEditingConn] = useState<SavedConn | null>(null);
  const [availableComPorts, setAvailableComPorts] = useState<ComPortInfo[]>([]);
  const [serialBaud, setSerialBaud] = useState(DEFAULT_SERIAL_BAUD);
  const [searchQuery, setSearchQuery] = useState('');
  const [apiReady, setApiReady] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const [authTokenInput, setAuthTokenInput] = useState('');
  const [browserWsUrl, setBrowserWsUrl] = useState('ws://localhost:9382');

  // 平台能力（窗口 chrome / 终端类型 / 功能显隐）
  const [caps, setCaps] = useState<AppCapabilities | null>(null);
  // 全屏状态（macOS 全屏时收起自绘标题栏）
  const [isFullScreen, setIsFullScreen] = useState(false);

  // 平台能力加载（窗口 chrome / 终端类型 / 功能显隐）
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const c = await window.electronAPI?.appGetCapabilities?.();
        if (!cancelled && c) {
          document.documentElement.dataset.platform = c.os;
          setCaps(c);
        }
      } catch (e) { /* 能力加载失败时退回平台字段 */ }
    })();
    return () => { cancelled = true; };
  }, [apiReady]);

  // 全屏状态：初始化 + 订阅主进程事件
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const v = await window.electronAPI?.windowIsFullScreen?.();
        if (!cancelled) setIsFullScreen(!!v);
      } catch (e) { /* ignore */ }
    })();
    const off = window.electronAPI?.onFullScreenChange?.((value) => setIsFullScreen(!!value));
    return () => { cancelled = true; off?.(); };
  }, []);

  const isMac = caps?.os === 'darwin' || (!caps && window.electronAPI?.platform === 'darwin');
  const ui = getUiMetrics(caps?.os || window.electronAPI?.platform);
  const inWindowMenu = showInWindowMenu(caps, isMac);
  const customWindowControls = showWindowControls(caps, isMac);
  const gdiSupported = supportsGdiCapture(caps, isMac);
  const titleBarVisible = shouldShowTitleBar(caps, isFullScreen, isMac);
  const visibleTabs = TABS
    .filter(t => isShellTabSupported(t.id, caps))
    .map(t => ({ ...t, label: shellTabLabel(t.id, caps, t.label) }));

  // Android 状态收口到 androidStore(左栏设备发现 + 右区会话);这里订阅以
  // 镜像进全局标签栏(WorkspaceStore),连接/断开/激活都改 store 触发。
  const androidTabs = useAndroidStore(s => s.tabs);
  const androidActiveTabId = useAndroidStore(s => s.activeTabId);

  // IR page state - lifted here so it survives tab switches
  const [irData, setIrData] = useState<IRData>({
    deviceTypes: [],
    commands: [],
    devices: [],
    sequences: [],
  });
  // IR 工作台视图(遥控器/指令库/序列/类型配置)
  const [irView, setIrView] = useState<IRView>('remote');

  // 应用版本(来自主进程 app:getInfo,用于 About/更新面板)
  const [appVersion, setAppVersion] = useState<string>('');

  // ADB Bridge 已保存隧道(Settings 内嵌,data.adbTunnels 持久化)与选中项
  const [tunnels, setTunnels] = useState<AdbBridgeTunnel[]>([]);
  const [selectedTunnelId, setSelectedTunnelId] = useState<string | null>(null);

  // Connect to WebBridge in browser mode with an explicitly entered token.
  // D-02: tokens are never read from / embedded in the URL.
  const connectBrowser = useCallback(async (rawToken: string) => {
    const wsToken = String(rawToken || '').trim();
    if (!wsToken) {
      setAuthError('请输入 WebBridge token 进行认证');
      return;
    }
    setAuthError(null);
    try {
      const { createWebAPI, getWebAPI } = await import('./webAPI');
      const api = createWebAPI(browserWsUrl, wsToken);
      // @ts-ignore - we're setting a runtime property
      window.electronAPI = api;
      const instance = getWebAPI();
      if (instance) {
        try {
          await instance.connect(browserWsUrl, wsToken);
          setApiReady(true);
          setAuthTokenInput('');
        } catch (err: any) {
          setAuthError(err?.message || 'Authentication failed. Invalid token.');
        }
      }
    } catch (err) {
      console.error('[App] Failed to initialize WebBridge API:', err);
      setAuthError('Failed to connect to WebBridge server.');
    }
  }, [browserWsUrl]);

  // Auto-detect environment and initialize API
  useEffect(() => {
    // If window.electronAPI already exists (Electron), do nothing
    if (window.electronAPI) {
      console.log('[App] Using Electron API');
      return;
    }

    // Otherwise, we're in browser mode - use WebBridge API
    const params = new URLSearchParams(window.location.search);
    let wsUrl = params.get('ws');
    if (!wsUrl) {
      // Derive WebBridge URL from current page hostname
      // e.g., if accessing http://192.0.2.1:9383, connect to ws://192.0.2.1:9382
      const host = window.location.hostname;
      wsUrl = `ws://${host}:9382`;
    }
    setBrowserWsUrl(wsUrl);
    setAuthError('请输入 WebBridge token 进行认证');
  }, []);

  // 读取应用版本(About / 更新面板共用)
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const info = await window.electronAPI?.appGetInfo?.();
        if (!cancelled && info?.version) setAppVersion(info.version);
      } catch (e) { /* 浏览器模式尚未连接时忽略 */ }
    })();
    return () => { cancelled = true; };
  }, [apiReady]);

  // Load IR data on mount + 在连接就绪(浏览器模式 WebSocket 认证完成)时重取:
  // 挂载时 WebBridge 可能还没认证,首次 irLoad 会失败 → irData 永远为空(指令库/类型配置空)。
  useEffect(() => {
    const loadIr = () => {
      window.electronAPI?.irLoad().then((data) => {
        if (data) setIrData(data as IRData);
      }).catch(console.error);
    };
    loadIr();
    window.addEventListener('seelelink:connected', loadIr);
    return () => window.removeEventListener('seelelink:connected', loadIr);
  }, []);

  // Control API / MCP 调试桥由 workspaceStore 统一同步(__seelelink_*)
  // 此处仅补一个导航页类型供调试读取
  useEffect(() => {
    (window as any).__seelelink_active_tab_type = activeTab;
  }, [activeTab]);

  const [windowCaptureMode, setWindowCaptureMode] = useState<'auto' | 'foreground' | 'gdi'>('auto');

  // Zoom state (50-200, default 100) — zoom implementation pending
  const [zoom, setZoom] = useState(() => {
    const stored = localStorage.getItem('seelelink-zoom');
    return stored ? parseInt(stored, 10) : 100;
  });
  const [zoomConfigLoaded, setZoomConfigLoaded] = useState(false);

  // 缩放等 UI 偏好持久化到 config.yaml(settings.ui),localStorage 作回退
  useEffect(() => {
    window.electronAPI?.uiGetConfig?.().then(cfg => {
      if (cfg && typeof cfg.zoom === 'number') {
        setZoom(cfg.zoom);
        localStorage.setItem('seelelink-zoom', String(cfg.zoom));
      }
    }).catch(() => {}).finally(() => setZoomConfigLoaded(true));
  }, []);
  useEffect(() => {
    localStorage.setItem('seelelink-zoom', String(zoom));
    // 初始配置读回前不要回写，避免 localStorage 默认 100 覆盖 config.yaml 里的缩放值。
    if (!zoomConfigLoaded) return;
    // 立即通知主进程应用原生页面缩放：macOS 标题栏的物理尺寸补偿与 renderer
    // 的 zoom 状态同步，若延迟 300ms 会让缩放切换瞬间标题栏与红绿灯错位。
    window.electronAPI?.uiSetConfig?.({ zoom }).catch(() => {});
  }, [zoom, zoomConfigLoaded]);

  // 布局预设（N0 仅存储与设置项；N1 的 Omni 外壳消费它；默认 Omni，经典布局为回退）
  const layoutPreset = useUiStore(s => s.layoutPreset);
  const setLayoutPresetState = useUiStore(s => s.setLayoutPreset);
  const paletteOpen = useUiStore(s => s.paletteOpen);
  const shortcutsOpen = useUiStore(s => s.shortcutsOpen);
  const recentConnectionIds = useUiStore(s => s.recentConnectionIds);
  const activeView = useUiStore(s => s.activeView);
  const setActiveView = useUiStore(s => s.setActiveView);
  const sidebarMode = useUiStore(s => s.sidebarMode);
  const cycleSidebarMode = useUiStore(s => s.cycleSidebarMode);
  const setSidebarMode = useUiStore(s => s.setSidebarMode);
  const [isNarrow, setIsNarrow] = useState(() => typeof window !== 'undefined' && window.innerWidth < 960);
  const [narrowDrawerOpen, setNarrowDrawerOpen] = useState(false);
  const inspectorOpen = useUiStore(s => s.inspectorOpen);
  const unreadMap = useUiStore(s => s.unread);
  const splitLayout = useUiStore(s => s.splitLayout);
  const setSplitLayout = useUiStore(s => s.setSplitLayout);
  const [inspectorTab, setInspectorTab] = useState<InspectorTabId>('details');
  // v4.3: selected functional domain + settings tool subview.
  const [selectedDomain, setSelectedDomain] = useState<DomainId>(initialRestoredDomain || 'terminal');
  const [settingsTool, setSettingsTool] = useState<SettingsToolId>('presets');
  const [irLibraryTab, setIrLibraryTab] = useState<'commands' | 'sequences' | 'types'>('commands');
  const isOmni = layoutPreset === 'omni';
  // Owner 12-25: no fully-hidden sidebar on wide windows — collapsed means
  // the 48px icon-only rail. Narrow windows still use an overlay drawer.
  const effectiveSidebarCollapsed = isNarrow ? !narrowDrawerOpen : false;
  const omniSettingsView = isOmni && activeView !== 'home' && activeView.kind === 'tool'
    && ['settings', 'presets', 'logs', 'ir-library', 'adb-bridge'].includes(activeView.id);
  const settingsToolView: SettingsToolId | null = isOmni && activeView !== 'home' && activeView.kind === 'tool'
    && (activeView.id === 'presets' || activeView.id === 'logs' || activeView.id === 'ir-library')
    ? activeView.id
    : null;
  const handleToggleSidebar = useCallback(() => {
    if (isNarrow) setNarrowDrawerOpen(v => !v);
    else cycleSidebarMode();
  }, [isNarrow, cycleSidebarMode]);
  useEffect(() => {
    const onResize = () => setIsNarrow(typeof window !== 'undefined' && window.innerWidth < 960);
    window.addEventListener('resize', onResize);
    onResize();
    return () => window.removeEventListener('resize', onResize);
  }, []);
  useEffect(() => {
    if (!isNarrow) setNarrowDrawerOpen(false);
  }, [isNarrow]);
  // Selecting a view (connection/tool/home) closes the narrow overlay drawer.
  useEffect(() => {
    if (isNarrow) setNarrowDrawerOpen(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeView]);
  const connectionMeta = useWorkspaceStore(s => s.connectionMeta);
  const connectionGroups = useWorkspaceStore(s => s.groups);
  const netSerialConfig = useNetSerialStore(s => s.config);
  const favoriteConnectionIds = useMemo(
    () => Object.entries(connectionMeta).filter(([, m]) => m.favorite).map(([id]) => id),
    [connectionMeta],
  );

  // 连接库元数据（favorite/groupId/lastUsedAt）在连接加载/导入/保存后合并，老配置无损
  useEffect(() => {
    useWorkspaceStore.getState().hydrateConnectionMeta(savedConns);
  }, [savedConns]);

  // N3 appearance preferences: language + manual reduced-motion flag.
  useEffect(() => {
    try { localStorage.setItem('seelelink-ui-language', uiLanguage); } catch { /* ignore */ }
  }, [uiLanguage]);
  useEffect(() => {
    try { localStorage.setItem('seelelink-reduced-motion', reducedMotion ? '1' : '0'); } catch { /* ignore */ }
    try { document.documentElement.dataset.reducedMotion = reducedMotion ? '1' : '0'; } catch { /* ignore */ }
  }, [reducedMotion]);
  useEffect(() => {
    const api = window.electronAPI;
    if (!api?.uiGetConfig) return;
    api.uiGetConfig().then(cfg => {
      if (cfg && cfg.layoutPreset != null) {
        setLayoutPresetState(normalizeLayoutPreset(cfg.layoutPreset));
      }
    }).catch(() => {});
  }, [setLayoutPresetState]);
  const updateLayoutPreset = useCallback((value: LayoutPreset | string) => {
    const preset = setLayoutPresetState(value);
    window.electronAPI?.uiSetConfig?.({ layoutPreset: preset }).catch(() => {});
  }, [setLayoutPresetState]);

  // Control API `window:switchTab` → 切换主导航页(之前未订阅,功能失效)
  // 与 irData/配置同款:浏览器模式挂载时 electronAPI 可能未就绪,连接就绪后重挂
  useEffect(() => {
    let off: unknown;
    const register = () => {
      if (!window.electronAPI?.onWindowSwitchTab) return;
      const r = window.electronAPI.onWindowSwitchTab((tab) => {
        applySwitchTabRef.current(tab as TabType);
      });
      off = r;
    };
    register();
    window.addEventListener('seelelink:connected', register);
    return () => {
      window.removeEventListener('seelelink:connected', register);
      try { if (typeof off === 'function') (off as () => void)(); } catch { /* noop */ }
    };
  }, []);

  // Menu state
  const [fileMenuOpen, setFileMenuOpen] = useState(false);
  const [editMenuOpen, setEditMenuOpen] = useState(false);

  // Status bar time — update every minute
  const [currentTime, setCurrentTime] = useState(() => new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }));
  useEffect(() => {
    const id = setInterval(() => {
      setCurrentTime(new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }));
    }, 30000);
    return () => clearInterval(id);
  }, []);
  const [viewMenuOpen, setViewMenuOpen] = useState(false);
  const [helpMenuOpen, setHelpMenuOpen] = useState(false);

  // ── 菜单动作 / Toast / 快捷键 ────────────────────────────────────────
  const [toastMsg, setToastMsg] = useState<string | null>(null);
  useEffect(() => {
    if (!toastMsg) return;
    const t = setTimeout(() => setToastMsg(null), 3200);
    return () => clearTimeout(t);
  }, [toastMsg]);
  const showToast = (msg: string) => setToastMsg(msg);
  // v4.3 P2: first-run Omni hint becomes a one-time toast (no blue banner).
  useEffect(() => {
    if (!isOmni || omniHintDismissed) return;
    setOmniHintDismissed(true);
    try { localStorage.setItem('seelelink-omni-hint-dismissed', '1'); } catch { /* ignore */ }
    showToast('已启用新布局 Omni，可在 设置 → 外观 切回经典布局');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOmni, omniHintDismissed]);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Edit 菜单作用于当前活动终端(xterm 注册到 window.__seelelinkTerminals)
  const activeTerminalActions = () => {
    try {
      const map = (window as any).__seelelinkTerminals as Map<string, { copy: () => void; paste: () => void; pasteText?: (text: string) => void; selectAll: () => void }> | undefined;
      return (map && activeConnTabId ? map.get(activeConnTabId) : null) || null;
    } catch { return null; }
  };

  // Edit 菜单: 优先作用于当前聚焦的输入框/文本域, 否则作用于活动终端。
  // 菜单按钮点击会让输入框失焦, 所以用 focusin 记住最后一个可编辑元素。
  const lastEditableRef = useRef<HTMLInputElement | HTMLTextAreaElement | null>(null);
  useEffect(() => {
    const onFocusIn = (e: FocusEvent) => {
      const t = e.target as HTMLElement | null;
      if (t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement) {
        // 焦点在终端内 → 清掉上次输入框, Edit 菜单回落到终端
        lastEditableRef.current = t.closest('.xterm') ? null : t;
      }
    };
    document.addEventListener('focusin', onFocusIn);
    return () => document.removeEventListener('focusin', onFocusIn);
  }, []);

  const focusedEditable = (): HTMLInputElement | HTMLTextAreaElement | null => {
    const active = document.activeElement;
    if ((active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement) && !active.closest('.xterm')) {
      return active;
    }
    const last = lastEditableRef.current;
    return last && last.isConnected ? last : null;
  };

  const insertIntoFocusedEditable = (text: string): boolean => {
    const el = focusedEditable();
    if (!el) return false;
    const start = el.selectionStart ?? el.value.length;
    const end = el.selectionEnd ?? start;
    const next = el.value.slice(0, start) + text + el.value.slice(end);
    const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
    if (setter) setter.call(el, next); else el.value = next;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    const pos = start + text.length;
    try { el.setSelectionRange(pos, pos); } catch { /* ignore */ }
    el.focus();
    return true;
  };

  const editCopy = () => {
    const el = focusedEditable();
    if (el) {
      try { el.focus(); document.execCommand('copy'); } catch { /* ignore */ }
      return;
    }
    const a = activeTerminalActions();
    if (a) a.copy(); else showToast('没有活动的终端标签');
  };

  const editPaste = async () => {
    const el = focusedEditable();
    if (el) {
      try {
        const text = await navigator.clipboard.readText();
        if (text) insertIntoFocusedEditable(text);
      } catch { /* ignore */ }
      return;
    }
    const a = activeTerminalActions();
    if (a) a.paste(); else showToast('没有活动的终端标签');
  };

  const editSelectAll = () => {
    const el = focusedEditable();
    if (el) { el.select(); return; }
    const a = activeTerminalActions();
    if (a) a.selectAll();
  };

  const exportConnections = () => {
    try {
      const blob = new Blob([JSON.stringify(savedConns, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url; a.download = 'seelelink-connections.json';
      document.body.appendChild(a); a.click(); a.remove();
      URL.revokeObjectURL(url);
      showToast('已导出 ' + savedConns.length + ' 条连接');
    } catch { showToast('导出失败'); }
    setFileMenuOpen(false);
  };

  const onImportFile = (ev: React.ChangeEvent<HTMLInputElement>) => {
    const file = ev.target.files?.[0];
    ev.target.value = '';
    if (!file) return;
    const reader = new FileReader();
    reader.onload = async () => {
      try {
        const arr = JSON.parse(String(reader.result));
        if (!Array.isArray(arr)) throw new Error('not array');
        let n = 0;
        for (const c of arr) {
          if (!c || typeof c.type !== 'string') continue;
          if (window.electronAPI?.saveConnection) await window.electronAPI.saveConnection(c as any);
          n++;
        }
        if (window.electronAPI?.loadConnections) {
          setSavedConns((await window.electronAPI.loadConnections()) || []);
        } else {
          setSavedConns(prev => { const ids = new Set(prev.map(p => p.id)); return [...prev, ...arr.filter((c: any) => !ids.has(c.id))]; });
        }
        showToast('导入 ' + n + ' 条连接');
      } catch { showToast('导入文件格式错误'); }
    };
    reader.readAsText(file);
  };

  const switchConnTab = (dir: number) => {
    if (!connTabs.length) return;
    const idx = connTabs.findIndex(t => t.id === activeConnTabId);
    const next = (idx < 0 ? 0 : (idx + dir + connTabs.length) % connTabs.length);
    wsActivate(connTabs[next].id);
  };

  // Terminal refs - kept for backward compat, actual refs are in TerminalPanel

  // Load saved connections
  useEffect(() => {
    window.electronAPI?.loadConnections().then(conns => {
      console.log('[App] loadConnections returned:', conns?.length, 'connections');
      setSavedConns(conns || []);
    }).catch(e => console.error('[App] loadConnections error:', e));
    window.electronAPI?.windowCaptureGetConfig().then(cfg => {
      if (cfg?.mode) setWindowCaptureMode(cfg.mode);
    }).catch(console.error);

    // Listen for connection changes from other clients (Web-App sync)
    const handleConnectionsChanged = () => {
      console.log('[App] connections changed event received');
      window.electronAPI?.loadConnections().then(setSavedConns).catch(console.error);
    };
    // Browser/WebBridge path: custom event dispatched by webAPI
    window.addEventListener('seelelink:connections-changed', handleConnectionsChanged);
    // Also reload connections when WebSocket reconnects (e.g., after page refresh)
    window.addEventListener('seelelink:connected', handleConnectionsChanged);
    // Electron renderer path: IPC listener from main process
    window.electronAPI?.onConnectionsChanged?.(handleConnectionsChanged);
    // WebBridge 断线提示(token 被重置 / 服务重启时给出明确反馈)
    const onWebBridgeDisconnected = (ev: Event) => {
      const detail = (ev as CustomEvent).detail;
      if (detail && detail.wasConnected) {
        showToast('WebBridge 已断开，3 秒后重连；若持续失败，请到 设置 → 集成 → WebBridge 重新复制访问地址');
      }
    };
    window.addEventListener('seelelink:disconnected', onWebBridgeDisconnected);
    return () => {
      window.removeEventListener('seelelink:connections-changed', handleConnectionsChanged);
      window.removeEventListener('seelelink:connected', handleConnectionsChanged);
      window.removeEventListener('seelelink:disconnected', onWebBridgeDisconnected);
    };
  }, []);

  // Window capture mode handler
  const handleWindowCaptureModeChange = async (mode: 'auto' | 'foreground' | 'gdi') => {
    setWindowCaptureMode(mode);
    await window.electronAPI?.windowCaptureSetConfig({ mode } as any);
  };

  // Handle terminal input — delegate to TerminalPanel via global
  const handleTerminalInput = useCallback((tabId: string, data: string) => {
    const send = (window as any).__terminalPanelInput;
    if (send) send(tabId, data);
  }, []);

  // Open connection
  // ── 统一会话注册表(workspaceStore):终端+FTP 原生,Android 镜像 ────────
  const sessions = useWorkspaceStore(s => s.sessions);
  const activeKey = useWorkspaceStore(s => s.activeKey);
  const wsOpen = useWorkspaceStore(s => s.open);
  const wsClose = useWorkspaceStore(s => s.close);
  const wsActivate = useWorkspaceStore(s => s.activate);
  const netSerialStatuses = useNetSerialStore(s => s.statuses);
  const sessionStatuses = useSessionStatusStore(s => s.statuses);

  const TERMINAL_KINDS: SessionKind[] = ['ssh', 'serial', 'netserial', 'powershell', 'cmd', 'websocket'];
  const terminalSessions = sessions.filter(s => TERMINAL_KINDS.includes(s.kind));
  const ftpSessions = sessions.filter(s => s.kind === 'ftp');
  const netSerialSessions = sessions.filter(s => s.kind === 'netserial');
  const activeNetSerialSession = netSerialSessions.find(s => s.key === activeKey) || null;
  const activeSession = sessions.find(s => s.key === activeKey) || null;
  const activeViewSession = activeView !== 'home' && activeView.kind === 'session'
    ? sessions.find(s => s.key === activeView.key) || null
    : null;
  const sessionMap = useMemo(() => new Map(sessions.map(s => [s.key, s])), [sessions]);
  const splitPaneKeys = useMemo(() => (isOmni
    ? resolveSplitPaneKeys({ sessions, splitLayout, activeKey, maxPanes: 2 })
    : []), [isOmni, sessions, splitLayout, activeKey]);
  const splitActive = isOmni
    && activeView !== 'home' && activeView.kind === 'session'
    && splitPaneKeys.length >= 2;
  const sessionPanes: SessionPaneModel[] = useMemo(() => {
    if (!isOmni || activeView === 'home' || activeView.kind !== 'session') return [];
    if (splitActive) {
      return splitPaneKeys
        .map(k => sessionMap.get(k))
        .filter((s): s is NonNullable<typeof s> => !!s)
        .map(s => buildSessionPane(s, activeKey, netSerialStatuses, sessionStatuses));
    }
    const target = activeViewSession || activeSession;
    return target ? [buildSessionPane(target, activeKey, netSerialStatuses, sessionStatuses)] : [];
  }, [isOmni, activeView, splitActive, splitPaneKeys, sessionMap, activeKey, netSerialStatuses, sessionStatuses, activeViewSession, activeSession]);
  const inspectorSession = isOmni && activeView !== 'home' && activeView.kind === 'session'
    ? (activeViewSession || activeSession)
    : null;
  const inspectorVisible = !!inspectorSession && inspectorOpen;
  const currentViewName = activeView === 'home'
    ? '连接库'
    : activeView.kind === 'session'
      ? (sessions.find(s => s.key === activeView.key)?.title
        || connectionKindLabel(sessions.find(s => s.key === activeView.key)?.kind || '')
        || '会话')
      : (() => {
          const d = domainForToolId(activeView.id);
          return d ? getDomain(d).label : toolViewLabel(activeView.id);
        })();
  const activeStatusPane = sessionPanes.find(p => p.key === activeKey) || sessionPanes[0] || null;
  const activeStatusDotClass = activeStatusPane?.status === 'connected'
    ? 'status-dot status-dot--ok'
    : activeStatusPane?.status === 'connecting' || activeStatusPane?.status === 'reconnecting'
      ? 'status-dot status-dot--warn'
      : activeStatusPane?.status === 'error'
        ? 'status-dot status-dot--err'
        : 'status-dot status-dot--idle';
  const activeConnTabId = terminalSessions.some(s => s.key === activeKey) ? activeKey : null;
  const activeFtpTabId = ftpSessions.some(s => s.key === activeKey) ? activeKey : null;

  // Persist the last restorable Omni view (domain tool id) so reload returns
  // to the working domain instead of always resetting to Home. Session views
  // map to their domain overview because sessions themselves are not persisted.
  useEffect(() => {
    if (!isOmni || activeView === 'home') return;
    if (activeView.kind === 'tool') {
      const d = domainForToolId(activeView.id);
      if (d) persistRestorableActiveView({ kind: 'tool', id: getDomain(d).toolId });
    } else if (activeView.kind === 'session') {
      const sess = sessions.find(s => s.key === activeView.key);
      if (sess) {
        const d = domainForSessionKind(sess.kind);
        persistRestorableActiveView({ kind: 'tool', id: getDomain(d).toolId });
      }
    }
  }, [isOmni, activeView, sessions]);

  // Unread markers: background terminal output (or output produced during a
  // visit that is still unacknowledged when leaving) marks the session tab
  // unread; activating a session clears it.
  const terminalOutputSeqRef = useRef<Map<string, number>>(new Map());
  const terminalSeenSeqRef = useRef<Map<string, number>>(new Map());
  const prevActiveSessionRef = useRef<string | null>(null);
  const activeSessionKindRef = useRef<SessionKind | null>(null);
  const markTerminalOutput = useCallback((tabId: string) => {
    if (!tabId) return;
    const seq = (terminalOutputSeqRef.current.get(tabId) || 0) + 1;
    terminalOutputSeqRef.current.set(tabId, seq);
    const ui = useUiStore.getState();
    const ws = useWorkspaceStore.getState();
    const view = ui.activeView;
    const isActive = ws.activeKey === tabId && view !== 'home' && view.kind === 'session' && view.key === tabId;
    if (!isActive) ui.setUnread(tabId, true);
  }, []);
  useEffect(() => {
    if (!isOmni) return;
    const nextKey = activeView !== 'home' && activeView.kind === 'session' ? activeView.key : null;
    const prevKey = prevActiveSessionRef.current;
    if (prevKey && prevKey !== nextKey) {
      const seq = terminalOutputSeqRef.current.get(prevKey) || 0;
      const seen = terminalSeenSeqRef.current.get(prevKey) || 0;
      if (seq > seen && sessions.some(s => s.key === prevKey)) {
        useUiStore.getState().setUnread(prevKey, true);
      }
    }
    prevActiveSessionRef.current = nextKey;
    if (nextKey) {
      const seq = terminalOutputSeqRef.current.get(nextKey) || 0;
      terminalSeenSeqRef.current.set(nextKey, seq);
      useUiStore.getState().clearUnread(nextKey);
    }
  }, [isOmni, activeView, sessions]);

  // 供 TerminalPanel 使用(合约不变)
  const connTabs: TerminalPanelTab[] = terminalSessions.map(s => ({
    id: s.key, connId: s.connId, conn: s.conn!, isConnected: false,
  }));
  // Global status bar derives connectivity from real transport state where
  // available (Tailnet serial) instead of only counting open terminal tabs.
  const connectedTerminalCount = connTabs.filter((tab) => isTerminalTabConnected(tab, netSerialStatuses, sessionStatuses)).length;
  const hasConnectedTerminal = connTabs.length > 0 && connectedTerminalCount > 0;
  const globalStatusText = connTabs.length === 0
    ? 'Disconnected'
    : (hasConnectedTerminal ? `Connected (${connectedTerminalCount}/${connTabs.length})` : `Disconnected (0/${connTabs.length})`);

  // 打开新连接时退出当前已生效的分屏；保留重启后尚未映射的持久化分屏偏好
  const clearActiveSplit = useCallback(() => {
    const cur = useUiStore.getState().splitLayout;
    const curSessions = useWorkspaceStore.getState().sessions;
    if (cur && cur.filter(k => curSessions.some(s => s.key === k)).length >= 2) {
      useUiStore.getState().setSplitLayout(null);
    }
  }, []);

  // 打开会话(terminal 类型可多开;ftp 同连接去重聚焦)
  const openConnection = useCallback((conn: SavedConn) => {
    let targetConn = conn;
    if (conn.type === 'serial') {
      const binding = evaluateSerialPortBinding(conn, availableComPorts);
      if (binding.status === 'drift') {
        showToast(binding.message);
        return false;
      }
      if (binding.status === 'moved' && binding.suggestedPath) {
        targetConn = { ...targetConn, serialPort: binding.suggestedPath };
        showToast(binding.message);
      }
      if (isAutoSerialBaud(targetConn.baudRate)) {
        targetConn = { ...targetConn, baudRate: serialBaud };
        showToast(`已使用显式波特率 ${serialBaud}（不再使用自动波特率）`);
      }
    }
    if (targetConn.id) {
      useUiStore.getState().markConnectionUsed(targetConn.id);
      useWorkspaceStore.getState().touchConnection(targetConn.id);
    }
    // Opening from the library/palette returns to a single pane; split-open
    // (palette ⌘↵) re-applies splitLayout right after opening.
    clearActiveSplit();
    const tabForType = SESSION_KIND_TO_TAB[targetConn.type as SessionKind] || 'ssh';
    setActiveTab(tabForType);
    if (targetConn.type === 'ftp') {
      const existing = ftpSessions.find(t => t.conn?.id === targetConn.id);
      if (existing) {
        wsActivate(existing.key);
        useUiStore.getState().setActiveView({ kind: 'session', key: existing.key });
        return true;
      }
      const connId = 'ftpsess-' + Date.now().toString(36) + Math.random().toString(36).substr(2, 6);
      const key = wsOpen({ kind: 'ftp', connId, title: targetConn.name, conn: targetConn });
      useUiStore.getState().setActiveView({ kind: 'session', key });
      return true;
    }
    const connId = `tab-${Date.now()}-${Math.random().toString(36).substr(2, 9)}`;
    const key = wsOpen({ kind: targetConn.type as SessionKind, connId, title: targetConn.name, conn: targetConn });
    useUiStore.getState().setActiveView({ kind: 'session', key });
    return true;
  }, [clearActiveSplit, ftpSessions, wsOpen, wsActivate, availableComPorts, serialBaud, showToast]);

  // Serial 页"可用串口"列表点击 → 用 Serial 页显式选择的波特率打开会话
  // (不再使用「自动」伪装;不落库,和 Android 设备列表一致)
  // M-4: 同端口已打开则聚焦;已有同端口保存连接则复用保存连接(显示已保存名);
  // 临时会话优先用设备描述命名,而不是原始设备路径。
  const openSerialPort = useCallback((portPath: string) => {
    setActiveTab('serial');
    const existing = sessions.find(s => s.kind === 'serial' && s.conn?.serialPort === portPath);
    if (existing) {
      wsActivate(existing.key);
      useUiStore.getState().setActiveView({ kind: 'session', key: existing.key });
      return;
    }
    const saved = savedConns.find(c => c.type === 'serial' && c.serialPort === portPath);
    if (saved) {
      openConnection(saved);
      return;
    }
    const portInfo = availableComPorts.find(p => p.path === portPath) || null;
    const title = resolveSerialSessionTitle({ portInfo, portPath });
    openConnection({
      id: 'serial-' + portPath, name: title, type: 'serial',
      serialPort: portPath, baudRate: serialBaud,
      ...serialBindingFieldsForPort(portInfo),
    });
  }, [sessions, savedConns, availableComPorts, wsActivate, openConnection, serialBaud]);

  // Tailnet 串口：用当前连接参数（传输/端口/波特率/重连/Agent 设备/TLS/内存 Token）
  // 为已配对节点打开网络串口会话；Token 只进 netSerialStore 内存并在 serialConnect
  // 的 token 字段发送，不写入 conn / 配置文件 / localStorage / URL。
  const openNetSerialSession = useCallback((target: { host: string; name?: string; port?: number }) => {
    const settings = useNetSerialStore.getState().settings;
    const checked = validateNetSerialConnectionInput({
      host: target.host,
      port: target.port !== undefined && target.port !== null ? String(target.port) : settings.port,
      transport: settings.transport,
      baudRate: settings.baudRate,
      device: settings.device,
      tls: settings.tls,
      reconnect: settings.reconnect,
      token: settings.token,
    });
    if (!checked.ok) {
      showToast(checked.error || '连接参数无效');
      return;
    }
    clearActiveSplit();
    setActiveTab('netserial');
    const existing = sessions.find(s => (
      s.kind === 'netserial' && s.conn
      && sameNetSerialEndpoint(s.conn, checked.host, checked.port, checked.transport)
    ));
    if (existing) {
      wsActivate(existing.key);
      useUiStore.getState().setActiveView({ kind: 'session', key: existing.key });
      return;
    }

    const connId = `netsess-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
    const conn: SavedConn = {
      id: `netserial-${checked.host}-${checked.port}`,
      name: target.name || checked.host,
      type: 'netserial',
      host: checked.host,
      port: String(checked.port),
      serialHost: checked.host,
      serialTcpPort: checked.port,
      serialTransport: checked.transport,
      serialDevice: checked.device,
      serialTls: checked.tls || undefined,
      serialReconnect: checked.reconnect,
      baudRate: String(checked.baudRate),
    };
    const store = useNetSerialStore.getState();
    store.setToken(connId, checked.transport === 'agent' ? (checked.token || '') : '');
    subscribeNetSerialStatus(connId);
    store.seedStatus(connId, makeInitialNetSerialStatus({
      connId,
      transport: checked.transport,
      host: checked.host,
      tcpPort: checked.port,
      device: checked.device || null,
      baudRate: checked.baudRate,
      state: 'idle',
    }));
    store.appendLog(
      connId,
      'info',
      `创建会话：${checked.transport === 'tcp' ? '原始 TCP' : 'Device Agent'} ${checked.host}:${checked.port} · ${checked.baudRate} 8N1${checked.device ? ' · ' + checked.device : ''}${checked.tls ? ' · TLS' : ''} · 自动重连${checked.reconnect ? '开' : '关'}`,
    );
    const key = wsOpen({
      kind: 'netserial',
      connId,
      title: target.name || `${checked.host}:${checked.port}`,
      conn,
    });
    useUiStore.getState().setActiveView({ kind: 'session', key });
  }, [sessions, wsActivate, wsOpen, showToast]);

  const disconnectNetSerialByConnId = useCallback((connId: string) => {
    void disconnectNetSerialSession(connId);
  }, []);

  // Tailnet 串口会话的状态订阅与清理：新会话注册 'serial:state:<connId>'，
  // 关闭/移除会话时注销并清理 store 中的状态/日志/内存 Token。
  const netSerialSessionKey = netSerialSessions.map(s => s.connId).join('|');
  useEffect(() => {
    for (const s of netSerialSessions) subscribeNetSerialStatus(s.connId);
    const live = new Set(netSerialSessions.map(s => s.connId));
    for (const id of getSubscribedNetSerialIds()) {
      if (!live.has(id)) {
        unsubscribeNetSerialStatus(id);
        useNetSerialStore.getState().removeSession(id);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [netSerialSessionKey]);

  // FTP 页 "+":开一个空白 FTP 标签(用页内表单填写并保存)
  const openBlankFtpTab = useCallback(() => {
    clearActiveSplit();
    setActiveTab('ftp');
    const connId = 'ftpsess-' + Date.now().toString(36) + Math.random().toString(36).substr(2, 6);
    const key = wsOpen({
      kind: 'ftp', connId, title: '新建 FTP',
      conn: { id: 'blank-' + Date.now().toString(36), name: '新建 FTP', type: 'ftp', host: '', port: '21', username: '', password: '' },
    });
    useUiStore.getState().setActiveView({ kind: 'session', key });
  }, [wsOpen]);

  // v4.3: terminal domain panel local-shell one-click (Bash / Zsh / PowerShell / CMD per platform)
  const openLocalShell = useCallback((opt: LocalShellOption) => {
    clearActiveSplit();
    const type = opt.id === 'powershell' ? 'powershell' : 'cmd';
    setActiveTab(type);
    const connId = `tab-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
    const conn: SavedConn = { id: `local-${type}`, name: opt.label, type };
    const key = wsOpen({ kind: type, connId, title: opt.label, conn });
    useUiStore.getState().setActiveView({ kind: 'session', key });
  }, [clearActiveSplit, wsOpen]);

  // Close tab(统一关闭并断开后端)
  const closeTab = useCallback((tabId: string) => {
    wsClose(tabId);
  }, [wsClose]);
  const closeFtpTab = closeTab;

  // Android 会话镜像到全局标签栏(androidStore 是权威来源)
  const wsSyncAndroid = useWorkspaceStore(s => s.syncAndroid);
  useEffect(() => {
    wsSyncAndroid(androidTabs.map(t => ({ key: 'android-' + t.id, connId: t.id, deviceId: t.deviceId || t.id })));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [androidTabs, wsSyncAndroid]);

  // ADB 状态推送（主进程轮询 adb 变化才推）：同步 Android 会话在线状态，
  // 设备集合变化时只读刷新 adb 设备列表（替代旧顶栏 ADB 胶囊的订阅）。
  useEffect(() => {
    const api = window.electronAPI as any;
    if (!api?.adbGetStatus) return;
    let mounted = true;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let lastKey: string | null = null;
    const apply = (devices: AdbDeviceStatus[]) => {
      if (!mounted) return;
      const list = Array.isArray(devices) ? devices : [];
      try { useAndroidStore.getState().syncAdbDevices(list); } catch { /* ignore */ }
      const key = list.map(d => `${d.id}/${d.state}`).join('|');
      if (lastKey === null) { lastKey = key; return; }
      if (key !== lastKey) {
        lastKey = key;
        if (timer) clearTimeout(timer);
        timer = setTimeout(() => {
          void useAndroidStore.getState().scanDevices(true).catch(() => { /* ignore */ });
        }, 150);
      }
    };
    api.adbGetStatus().then(apply).catch(() => { /* ignore */ });
    const unsub = api.onAdbStatusChanged?.(apply);
    return () => {
      mounted = false;
      if (timer) clearTimeout(timer);
      if (typeof unsub === 'function') unsub();
    };
  }, [apiReady]);

  // Android 激活会话 → 全局标签同步聚焦(新连接设备会自动聚焦)
  // 仅当当前主区仍属于 Android 域（或 Home / 经典布局）时才抢焦点；用户已经
  // 切到 SSH 等其他域时，迟到的 Android 连接结果不能再把主区切回 Android。
  useEffect(() => {
    if (!androidActiveTabId) return;
    const key = 'android-' + androidActiveTabId;
    const ws = useWorkspaceStore.getState();
    if (!ws.sessions.some(s => s.key === key)) return;
    if (isOmni) {
      const viewDomain = domainOfActiveView(useUiStore.getState().activeView, ws.sessions);
      if (viewDomain !== null && viewDomain !== 'android') return;
    }
    wsActivate(key);
    if (isOmni) useUiStore.getState().setActiveView({ kind: 'session', key });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [androidActiveTabId, wsActivate, isOmni]);

// 进入会话型导航页时,若当前激活会话不属于该页类型,自动聚焦最近一个同类会话。
  // 否则该页所有会话标签都是 display:none,看起来像"页面没了"(FTP 尤其明显)。
  useEffect(() => {
    if (!SESSION_PAGES.includes(activeTab)) return;
    const kind = activeTab as SessionKind;
    if (!['ssh', 'serial', 'netserial', 'powershell', 'cmd', 'ftp'].includes(kind)) return;
    const sameKind = sessions.filter(s => s.kind === kind);
    if (sameKind.length === 0) return;
    if (sameKind.some(s => s.key === activeKey)) return;
    wsActivate(sameKind[sameKind.length - 1].key);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTab, activeKey, sessions, wsActivate]);

  // 进入设备页时,若全局激活的是别的会话,自动聚焦最近一个设备页签
  useEffect(() => {
    if (activeTab !== 'device') return;
    if (activeKey && activeKey.startsWith('device-')) return;
    const lastDevice = sessions.filter(s => s.kind === 'device').slice(-1)[0];
    if (lastDevice) wsActivate(lastDevice.key);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTab, activeKey, sessions, wsActivate]);

  // Serial 页:进入后后台刷新可用 COM 口(插拔 USB 串口自动出现,不用重开弹窗)
  useEffect(() => {
    if (activeTab !== 'serial') return;
    let cancelled = false;
    const load = () => {
      window.electronAPI?.serialList?.().then(ports => {
        if (!cancelled) setAvailableComPorts(ports || []);
      }).catch(() => { /* ignore */ });
    };
    // Serial 页只做 COM 口枚举,不再在这里探测红外小板:
    // 探测会短暂独占端口,且误判后会把正常串口从列表里隐藏(旧版本只能重启恢复)。
    load();
    const timer = setInterval(load, 2000);
    return () => { cancelled = true; clearInterval(timer); };
  }, [activeTab]);

  // 全局标签栏:点击会话 → 切到对应页并激活
  const activateSession = useCallback((sess: { key: string; kind: SessionKind }) => {
    useUiStore.getState().clearUnread(sess.key);
    useUiStore.getState().setActiveView({ kind: 'session', key: sess.key });
    if (sess.kind === 'android') {
      setActiveTab('android');
      wsActivate(sess.key);
      useAndroidStore.getState().activateTab(sess.key.replace(/^android-/, ''));
      return;
    }
    setActiveTab(SESSION_KIND_TO_TAB[sess.kind]);
    wsActivate(sess.key);
  }, [wsActivate]);

  // 全局标签栏:关闭会话(android 走 store.disconnectTab,统一做后端断开;
  // 其余走 store.close 断开后端并移除 sessions)
  const closeGlobalSession = useCallback((sess: { key: string; kind: SessionKind }) => {
    const pruneSplit = () => {
      const cur = useUiStore.getState().splitLayout;
      if (cur && cur.includes(sess.key)) {
        const remaining = cur.filter(k => k !== sess.key);
        useUiStore.getState().setSplitLayout(remaining.length >= 2 ? remaining : null);
      }
    };
    if (sess.kind === 'android') {
      pruneSplit();
      useAndroidStore.getState().disconnectTab(sess.key.replace(/^android-/, ''));
      return; // store 移除 tab → 上面镜像 effect 自动清掉对应 session
    }
    if (sess.kind === 'device') {
      // DeviceContext 移除页签后,syncDevices 会自动把全局会话删掉
      pruneSplit();
      deviceTabBridge.close(sess.key.replace(/^device-/, ''));
      return;
    }
    pruneSplit();
    wsClose(sess.key);
  }, [wsClose]);

  // ── N0 命令面板 / 快捷键速查动作上下文 ─────────────────────────────────
  const nextDesignTheme = (() => {
    if (!availableDesignThemes.length) return null;
    const idx = availableDesignThemes.findIndex(t => t.id === designTheme?.id);
    return availableDesignThemes[(idx + 1) % availableDesignThemes.length] || null;
  })();

  // ── N1 Omni 外壳导航 / 工具 / 新建连接 ───────────────────────────────
  const goTool = useCallback((id: OmniToolId) => {
    // v4.3: presets / logs / IR library live in Settings → 工具; ADB Bridge in
    // Settings → 集成. Omni routes there; Classic keeps its legacy pages.
    if (isOmni) {
      if (id === 'presets' || id === 'logs' || id === 'ir-library') {
        setActiveTab('settings');
        setSettingsSection('tools');
        setSettingsTool(id);
        if (id === 'ir-library') setIrLibraryTab('commands');
        setActiveView({ kind: 'tool', id });
        return;
      }
      if (id === 'adb-bridge') {
        setActiveTab('settings');
        setSettingsSection('integrations');
        setActiveView({ kind: 'tool', id });
        return;
      }
      if (id === 'settings') {
        setActiveTab('settings');
        setActiveView({ kind: 'tool', id: 'settings' });
        return;
      }
    }
    if (id === 'ir-library') {
      setActiveTab('ir');
      setIrView('commands');
    } else if (id === 'settings') {
      setActiveTab('settings');
    } else if (id === 'adb-bridge') {
      setActiveTab('adb-bridge');
    } else if (id === 'presets') {
      setActiveTab('presets');
    } else if (id === 'logs') {
      setActiveTab('logs');
    } else if (id === 'ir') {
      setActiveTab('ir');
      setIrView('remote');
    } else {
      setActiveTab(id as TabType);
    }
    if (isOmni) setActiveView({ kind: 'tool', id });
  }, [isOmni, setActiveView]);

  const openConnectionForm = useCallback((target: Exclude<NewConnectionTarget, 'ir' | 'netserial' | 'android'>) => {
    let tab: TabType;
    if (target === 'shell') {
      tab = caps?.features?.powershell ? 'powershell' : 'cmd';
    } else if (target === 'ssh' || target === 'serial' || target === 'ftp' || target === 'websocket') {
      tab = target;
    } else {
      tab = (['ssh', 'serial', 'powershell', 'cmd', 'websocket', 'ftp'] as TabType[]).includes(activeTab)
        ? activeTab
        : 'ssh';
    }
    setNewConnTab(tab);
    setShowModal(true);
  }, [activeTab, caps?.features?.powershell]);

  const openProtocolPicker = useCallback(() => {
    setShowProtocolPicker(true);
  }, []);

  // 新建连接：无目标 → 协议选择面板；指定协议 → 直接打开对应表单/页面
  const openNewConnection = useCallback((target?: NewConnectionTarget) => {
    if (!target) {
      openProtocolPicker();
      return;
    }
    if (target === 'ir') {
      goTool('ir');
      setLibraryFilter('ir');
      showToast('已打开 IR 设备页');
      return;
    }
    if (target === 'netserial') {
      goTool('netserial');
      setLibraryFilter('netserial');
      showToast('已打开 Tailnet 串口页');
      return;
    }
    if (target === 'android') {
      goTool('android');
      setLibraryFilter('android');
      showToast('已打开 Android 设备页');
      return;
    }
    openConnectionForm(target);
  }, [goTool, openConnectionForm, openProtocolPicker, showToast]);

  const refreshSerialPorts = useCallback(() => {
    window.electronAPI?.serialList?.().then(ports => setAvailableComPorts(ports || [])).catch(() => { /* ignore */ });
  }, []);

  // TabType → 目标（Omni/Classic 双布局，window:switchTab 与命令面板共用）
  const applySwitchTab = useCallback((tab: TabType) => {
    // v4.3: IR 指令库 lives in Settings → 工具; palette page row routes here.
    if ((tab as string) === 'ir-library') {
      goTool('ir-library');
      return;
    }
    if (isOmni) {
      const sameKind = SESSION_PAGES.includes(tab)
        ? sessions.filter(s => SESSION_KIND_TO_TAB[s.kind] === tab)
        : [];
      const target = sameKind.length > 0 ? sameKind[sameKind.length - 1] : null;
      const plan = planSwitchTab(tab, {
        layoutPreset: 'omni',
        hasSessionOfKind: !!target,
        sessionKey: target?.key,
      });
      setLibraryFilter(plan.libraryFilter);
      const toolId = plan.activeView && typeof plan.activeView === 'object' && plan.activeView.kind === 'tool' ? plan.activeView.id : null;
      if (toolId === 'presets' || toolId === 'logs' || toolId === 'ir-library') {
        setActiveTab('settings');
        setSettingsSection('tools');
        setSettingsTool(toolId);
        if (toolId === 'ir-library') setIrLibraryTab('commands');
      } else if (toolId === 'adb-bridge') {
        setActiveTab('settings');
        setSettingsSection('integrations');
      } else {
        setActiveTab(plan.activeTab);
      }
      if (plan.sessionKey) wsActivate(plan.sessionKey);
      if (plan.activeView) setActiveView(plan.activeView);
      return;
    }
    const plan = planSwitchTab(tab, { layoutPreset: 'classic' });
    setActiveTab(plan.activeTab);
  }, [isOmni, sessions, wsActivate, setActiveView, goTool]);

  useEffect(() => {
    applySwitchTabRef.current = applySwitchTab;
  }, [applySwitchTab]);

  // 关闭当前活动会话后若 activeView 指向不存在的会话，回落到该会话所属
  // 功能域的概览视图（而不是直接跳回 Home），方便继续在域面板里操作。
  useEffect(() => {
    if (!isOmni) return;
    // Read the live store state: child effects (e.g. DeviceContext.syncDevices)
    // may register a session in the same commit before this parent effect runs.
    const current = useUiStore.getState().activeView;
    if (current === 'home' || current.kind !== 'session') return;
    if (useWorkspaceStore.getState().sessions.some(s => s.key === current.key)) {
      const sess = useWorkspaceStore.getState().sessions.find(s => s.key === current.key);
      if (sess) activeSessionKindRef.current = sess.kind;
      return;
    }
    const kind = activeSessionKindRef.current;
    const domain = kind ? domainForSessionKind(kind) : null;
    if (domain) {
      const def = getDomain(domain);
      setLibraryFilter(def.libraryFilter);
      setActiveTab(def.tab);
      useUiStore.getState().setActiveView({ kind: 'tool', id: def.toolId });
    } else {
      useUiStore.getState().setActiveView('home');
    }
  }, [isOmni, activeView, sessions, setActiveView]);

  // v4.3: domain rail selection follows the active session / domain view.
  useEffect(() => {
    if (!isOmni || activeView === 'home') return;
    if (activeView.kind === 'session') {
      const sess = sessions.find(s => s.key === activeView.key);
      if (sess) setSelectedDomain(domainForSessionKind(sess.kind));
    } else {
      const d = domainForToolId(activeView.id);
      if (d) setSelectedDomain(d);
    }
  }, [isOmni, activeView, sessions]);

  const navigateToDomain = useCallback((id: DomainId) => {
    const def = getDomain(id);
    setLibraryFilter(def.libraryFilter);
    // From Home: focus the latest open session in this domain if one exists
    // (keeps PaneHeader/split/inspector), otherwise show the domain overview/empty state.
    const domainSessions = sessions.filter(s => domainForSessionKind(s.kind) === id);
    if (domainSessions.length > 0) {
      activateSession(domainSessions[domainSessions.length - 1]);
      return;
    }
    setActiveTab(def.tab);
    if (isOmni) setActiveView({ kind: 'tool', id: def.toolId });
  }, [isOmni, setActiveView, sessions, activateSession]);

  const handleSelectDomain = useCallback((id: DomainId) => {
    if (isNarrow) {
      setSelectedDomain(id);
      // Home → domain navigation closes the drawer via the activeView effect;
      // session views keep the drawer open so the switched panel is visible.
      if (isOmni && shouldNavigateOnDomainSelect(activeView, sessions, id)) navigateToDomain(id);
      return;
    }
    // Home is the global overview: no domain is active/highlighted, so
    // clicking any domain (including the previously selected one) enters it.
    if (isOmni && activeView === 'home') {
      setSelectedDomain(id);
      if (sidebarMode === 'icons') setSidebarMode('expanded');
      navigateToDomain(id);
      return;
    }
    if (sidebarMode === 'expanded' && id === selectedDomain) {
      // Clicking the active domain again collapses the panel to the icon rail.
      setSidebarMode('icons');
      return;
    }
    setSelectedDomain(id);
    if (sidebarMode === 'icons') setSidebarMode('expanded');
    // Main area keeps the current session only when it already belongs to the
    // clicked domain; switching to another domain (e.g. SSH while an Android
    // session/view is showing) must navigate the main area too.
    if (isOmni && shouldNavigateOnDomainSelect(activeView, sessions, id)) navigateToDomain(id);
  }, [isNarrow, sidebarMode, selectedDomain, setSidebarMode, isOmni, activeView, sessions, navigateToDomain]);

  const handleLayoutSwitch = useCallback((preset: LayoutPreset) => {
    updateLayoutPreset(preset);
    if (preset === 'omni') {
      if (activeTab === 'settings') setActiveView({ kind: 'tool', id: 'settings' });
      else if (activeTab === 'presets' || activeTab === 'logs') {
        setSettingsSection('tools');
        setSettingsTool(activeTab);
        setActiveTab('settings');
        setActiveView({ kind: 'tool', id: activeTab });
      } else if (activeTab === 'adb-bridge') {
        setSettingsSection('integrations');
        setActiveTab('settings');
        setActiveView({ kind: 'tool', id: 'adb-bridge' });
      } else if (SESSION_PAGES.includes(activeTab)) {
        const activeSess = sessions.find(s => s.key === activeKey && SESSION_KIND_TO_TAB[s.kind] === activeTab);
        if (activeSess) setActiveView({ kind: 'session', key: activeSess.key });
        else setActiveView({ kind: 'tool', id: activeTab as OmniToolId });
      } else {
        setActiveView('home');
      }
    } else {
      if (activeTab === 'adb-bridge') setActiveTab('settings');
    }
  }, [activeKey, activeTab, sessions, setActiveView, updateLayoutPreset]);

  const handleProtocolSelect = useCallback((id: ProtocolOptionId) => {
    setShowProtocolPicker(false);
    if (id === 'ssh' || id === 'serial' || id === 'ftp' || id === 'websocket' || id === 'shell') {
      openConnectionForm(id);
      return;
    }
    if (id === 'netserial') {
      goTool('netserial');
      setLibraryFilter('netserial');
      void useNetSerialStore.getState().runDiscover();
      showToast('已打开 Tailnet 串口配对页');
      return;
    }
    if (id === 'android') {
      goTool('android');
      setLibraryFilter('android');
      showToast('已打开 Android 设备页');
      return;
    }
    if (id === 'ir') {
      goTool('ir');
      setLibraryFilter('ir');
      showToast('已打开 IR 设备页');
      return;
    }
    if (id === 'device') {
      goTool('device');
      setLibraryFilter('device');
      showToast('已打开局域网设备页');
      return;
    }
  }, [goTool, openConnectionForm, showToast]);

  const connectAndroidFromLibrary = useCallback((device: AndroidDevice) => {
    goTool('android');
    setLibraryFilter('android');
    void useAndroidStore.getState().connect(device);
  }, [goTool]);

  const refreshIrFromLibrary = useCallback(() => {
    window.electronAPI?.irLoad?.().then((data) => {
      if (data) setIrData(data as IRData);
    }).catch(() => { /* ignore */ });
  }, []);

  const switchThemeFromPalette = useCallback(() => {
    const next = nextDesignTheme;
    if (!next) {
      showToast('没有可切换的主题');
      return;
    }
    setDesignTheme(next);
    showToast(`已切换主题：${next.name}`);
  }, [nextDesignTheme, setDesignTheme, showToast]);

  const switchLayoutFromPalette = useCallback((preset?: LayoutPreset) => {
    const target = preset || (layoutPreset === 'classic' ? 'omni' : 'classic');
    handleLayoutSwitch(target);
    showToast(`已切换布局预设：${target === 'classic' ? '经典' : 'Omni'}`);
  }, [handleLayoutSwitch, layoutPreset, showToast]);

  const disconnectActiveSession = useCallback(() => {
    if (!activeSession) {
      showToast('没有活动的会话');
      return;
    }
    closeGlobalSession(activeSession);
    showToast(`已断开：${activeSession.title}`);
  }, [activeSession, closeGlobalSession, showToast]);

  const reconnectSession = useCallback((sess: WorkSession | null) => {
    if (!sess) {
      showToast('没有活动的会话');
      return;
    }
    if (sess.kind === 'netserial') {
      showToast('Tailnet 串口请在检查器或窗格头使用重连按钮');
      return;
    }
    const reconnectable = ['ssh', 'serial', 'powershell', 'cmd', 'websocket', 'ftp'];
    if (sess.conn && reconnectable.includes(sess.kind)) {
      const kind = sess.kind;
      const conn = sess.conn;
      const title = sess.title;
      wsClose(sess.key);
      const connId = `${kind === 'ftp' ? 'ftpsess' : 'tab'}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
      const key = wsOpen({ kind, connId, title, conn });
      useUiStore.getState().setActiveView({ kind: 'session', key });
      showToast(`正在重新连接：${title}`);
      return;
    }
    showToast('当前会话不支持重连');
  }, [wsClose, wsOpen, showToast]);

  const reconnectActiveSession = useCallback(() => {
    reconnectSession(activeSession);
  }, [activeSession, reconnectSession]);

  const copySshCommandFromPalette = useCallback(async () => {
    if (!activeSession || activeSession.kind !== 'ssh' || !activeSession.conn) {
      showToast('当前没有活动的 SSH 会话');
      return;
    }
    const conn = activeSession.conn;
    const hostPart = conn.host || '';
    const userPart = conn.username ? `${conn.username}@` : '';
    const portPart = conn.port && conn.port !== '22' ? ` -p ${conn.port}` : '';
    const cmd = `ssh ${userPart}${hostPart}${portPart}`.trim();
    try {
      await navigator.clipboard.writeText(cmd);
      showToast(`已复制 SSH 命令：${cmd}`);
    } catch {
      showToast('复制失败：无法写入剪贴板');
    }
  }, [activeSession, showToast]);

  // ── N2 分屏（⌘\）与检查器（⌘I）───────────────────────────────────────
  const toggleSplit = useCallback(() => {
    if (!isOmni) {
      showToast('分屏仅在 Omni 布局可用');
      return;
    }
    const result = toggleSplitPaneKeys({ sessions, splitLayout, activeKey });
    if (result.next && result.next.length >= 2) {
      setSplitLayout(result.next);
      const focusKey = activeKey && result.next.includes(activeKey) ? activeKey : result.next[0];
      if (focusKey !== activeKey) wsActivate(focusKey);
      setActiveView({ kind: 'session', key: focusKey });
      const titles = result.next.map(k => sessions.find(s => s.key === k)?.title || k);
      showToast(`已开启左右分屏：${titles.join(' | ')}`);
    } else if (result.reason) {
      showToast(result.reason);
    } else {
      setSplitLayout(null);
      showToast('已关闭分屏');
    }
  }, [isOmni, sessions, splitLayout, activeKey, wsActivate, setSplitLayout, setActiveView, showToast]);

  // 命令面板 ⌘↵：把连接/会话打开到右侧分屏
  const openPaletteRowInSplit = useCallback((row: PaletteRow) => {
    if (!isOmni) {
      showToast('分屏仅在 Omni 布局可用');
      return;
    }
    if (row.kind === 'session' && row.data?.sessionKey) {
      const targetKey = row.data.sessionKey;
      const target = sessions.find(s => s.key === targetKey);
      if (!target || !isTerminalSessionKind(target.kind)) {
        showToast('分屏仅支持终端类会话');
        return;
      }
      const firstKey = activeConnTabId || (activeKey && sessions.find(s => s.key === activeKey && isTerminalSessionKind(s.kind)) ? activeKey : null);
      if (firstKey && firstKey !== targetKey) {
        const pair = new Set([firstKey, targetKey]);
        const ordered = sessions.filter(s => pair.has(s.key)).map(s => s.key).slice(0, 2);
        setSplitLayout(ordered.length >= 2 ? ordered : [firstKey, targetKey]);
        activateSession(target);
        showToast(`已在分屏中打开：${target.title}`);
      } else {
        showToast('分屏需要另一个终端会话');
      }
      return;
    }
    if (row.kind === 'connection' && row.data?.connectionId) {
      const conn = savedConns.find(c => c.id === row.data?.connectionId);
      if (!conn) return;
      if (!isTerminalSessionKind(conn.type)) {
        showToast('分屏仅支持终端类连接');
        return;
      }
      const beforeKey = activeConnTabId || (activeKey && sessions.find(s => s.key === activeKey && isTerminalSessionKind(s.kind)) ? activeKey : null);
      openConnection(conn);
      const newKey = useWorkspaceStore.getState().activeKey;
      if (newKey && beforeKey && beforeKey !== newKey) {
        setSplitLayout([beforeKey, newKey]);
        setActiveView({ kind: 'session', key: newKey });
        showToast(`已在分屏中打开：${conn.name}`);
      } else {
        showToast('已打开连接；再次按 ⌘\\ 可分屏');
      }
      return;
    }
    showToast('分屏仅支持终端类会话/连接');
  }, [isOmni, sessions, activeConnTabId, activeKey, savedConns, openConnection, activateSession, setSplitLayout, setActiveView, showToast]);

  // ── N1 连接行动作面板(§5.3):编辑/克隆/复制地址/断开/重连/预设/分屏/导出日志 ──
  const formFromConn = useCallback((conn: SavedConn) => ({
    name: conn.name || '',
    host: conn.host || '',
    port: conn.port || (conn.type === 'ssh' ? '22' : conn.type === 'ftp' ? '21' : ''),
    username: conn.username || '',
    password: '',
    serialPort: conn.serialPort || '',
    baudRate: explicitSerialBaud(conn.baudRate, DEFAULT_SERIAL_BAUD),
    serialLocationId: conn.serialLocationId || '',
    serialAdapterLabel: conn.serialAdapterLabel || '',
    url: conn.url || 'ws://localhost:8080',
  }), []);

  const openEditConnection = useCallback((conn: SavedConn) => {
    setEditingConn(conn);
    setNewConnTab(conn.type as TabType);
    setForm(formFromConn(conn));
    setShowModal(true);
  }, [formFromConn]);

  const cloneConnection = useCallback(async (conn: SavedConn) => {
    const clone: SavedConn = {
      ...conn,
      id: `conn-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`,
      name: `${conn.name || '连接'} 副本`,
      favorite: false,
      hasPassword: false,
      lastUsedAt: 0,
    };
    delete clone.password;
    delete clone.passwordUnavailable;
    try {
      await window.electronAPI?.saveConnection?.(clone);
      setSavedConns(prev => (prev.some(c => c.id === clone.id) ? prev : [...prev, clone]));
      showToast(`已克隆连接：${clone.name}`);
    } catch {
      showToast('克隆失败');
    }
  }, [showToast]);

  const copyConnectionEndpoint = useCallback((conn: SavedConn) => {
    const ep = connectionEndpoint(conn) || conn.name || conn.id;
    navigator.clipboard?.writeText(ep)
      .then(() => showToast(`已复制地址：${ep}`))
      .catch(() => showToast('复制失败：无法写入剪贴板'));
  }, [showToast]);

  const disconnectConnection = useCallback((conn: SavedConn) => {
    const sess = sessions.find(s => s.conn?.id === conn.id);
    if (!sess) { showToast('该连接没有打开的会话'); return; }
    closeGlobalSession(sess);
    showToast(`已断开：${sess.title}`);
  }, [sessions, closeGlobalSession, showToast]);

  const reconnectConnection = useCallback((conn: SavedConn) => {
    const sess = sessions.find(s => s.conn?.id === conn.id);
    if (!sess) { showToast('该连接没有打开的会话'); return; }
    reconnectSession(sess);
  }, [sessions, reconnectSession, showToast]);

  const runPresetWithConnection = useCallback((conn: SavedConn) => {
    goTool('presets');
    showToast(`已打开预设，可为连接运行预设：${conn.name || conn.id}`);
  }, [goTool, showToast]);

  const openConnectionInSplit = useCallback((conn: SavedConn) => {
    if (!isOmni) { showToast('分屏仅在 Omni 布局可用'); return; }
    if (!isTerminalSessionKind(conn.type)) { showToast('分屏仅支持终端类连接'); return; }
    const beforeKey = activeConnTabId || (activeKey && sessions.find(s => s.key === activeKey && isTerminalSessionKind(s.kind)) ? activeKey : null);
    openConnection(conn);
    const newKey = useWorkspaceStore.getState().activeKey;
    if (newKey && beforeKey && beforeKey !== newKey) {
      setSplitLayout([beforeKey, newKey]);
      setActiveView({ kind: 'session', key: newKey });
      showToast(`已在分屏中打开：${conn.name}`);
    } else {
      showToast('已打开连接；再次按 ⌘\\ 可分屏');
    }
  }, [isOmni, activeConnTabId, activeKey, sessions, openConnection, setSplitLayout, setActiveView, showToast]);

  const exportConnectionLog = useCallback((conn: SavedConn) => {
    void window.electronAPI?.logOpenFolder?.(null);
    showToast(`已打开会话日志目录（${conn.name || conn.id}）`);
  }, [showToast]);

  // 重启后会话 key 重新生成：把持久化的 splitLayout 偏好映射到当前终端会话
  useEffect(() => {
    if (!isOmni) return;
    if (splitPaneKeys.length >= 2 && splitLayout && splitLayout.length >= 2) {
      const allPresent = splitPaneKeys.every(k => splitLayout.includes(k));
      if (!allPresent) setSplitLayout(splitPaneKeys);
    }
  }, [isOmni, splitPaneKeys, splitLayout, setSplitLayout]);

  const pairNetSerialFromPalette = useCallback(() => {
    goTool('netserial');
    setLibraryFilter('netserial');
    void useNetSerialStore.getState().runDiscover();
    showToast('已打开 Tailnet 串口配对页');
  }, [goTool, showToast]);

  const scanAndroidFromPalette = useCallback(() => {
    goTool('android');
    setLibraryFilter('android');
    void useAndroidStore.getState().refreshDevices();
    showToast('正在扫描 Android 设备…');
  }, [goTool, showToast]);

  const refreshAdbStatusFromPalette = useCallback(() => {
    window.electronAPI?.adbGetStatus?.().then(list => {
      showToast(`ADB 设备：${Array.isArray(list) ? list.length : 0} 台`);
    }).catch(() => showToast('无法获取 ADB 状态'));
  }, [showToast]);

  const toggleInspectorFromPalette = useCallback(() => {
    if (isOmni) {
      const view = useUiStore.getState().activeView;
      const hasSessionView = view !== 'home' && view.kind === 'session';
      if (!hasSessionView) {
        showToast('需先打开会话才能使用检查器');
        return;
      }
      const next = useUiStore.getState().toggleInspector();
      showToast(next ? '已展开检查器' : '已收起检查器');
      return;
    }
    useUiStore.getState().toggleInspector();
    showToast('经典布局不显示检查器（已保存 Omni 检查器偏好）');
  }, [isOmni, showToast]);

  const commandActionContext: CommandActionContext = {
    platform: caps?.os || window.electronAPI?.platform || '',
    hasActiveSession: !!activeSession,
    activeSessionKind: activeSession?.kind || null,
    currentThemeId: designTheme?.id || null,
    currentThemeName: designTheme?.name || '默认',
    nextThemeName: nextDesignTheme?.name,
    currentLayout: layoutPreset,
    goHome: () => {
      setActiveView('home');
      if (isNarrow) setNarrowDrawerOpen(false);
    },
    openSettings: () => goTool('settings'),
    openIrLibrary: () => goTool('ir-library'),
    openAdbBridge: () => applySwitchTab('adb-bridge'),
    openShortcuts: () => {
      useUiStore.getState().setPaletteOpen(false);
      useUiStore.getState().setShortcutsOpen(true);
    },
    switchTheme: () => switchThemeFromPalette(),
    switchLayout: (preset) => switchLayoutFromPalette(preset),
    newConnection: (target) => openNewConnection(target),
    disconnectActive: () => disconnectActiveSession(),
    reconnectActive: () => reconnectActiveSession(),
    copySshCommand: () => { void copySshCommandFromPalette(); },
    openInSplit: () => toggleSplit(),
    switchTab: (tab: PaletteTabType) => applySwitchTab(tab as TabType),
    openPresets: () => goTool('presets'),
    openLogs: () => goTool('logs'),
    pairNetSerial: () => pairNetSerialFromPalette(),
    scanAndroid: () => scanAndroidFromPalette(),
    getAdbStatus: () => refreshAdbStatusFromPalette(),
    toggleInspector: () => toggleInspectorFromPalette(),
  };

  // 命令面板打开时加载预设列表（工具分组）
  const [palettePresets, setPalettePresets] = useState<OperationPreset[]>([]);
  useEffect(() => {
    if (!paletteOpen) return;
    const api = window.electronAPI;
    if (!api?.presetsList) return;
    let cancelled = false;
    api.presetsList().then(r => {
      if (!cancelled) setPalettePresets(r?.presets || []);
    }).catch(() => { /* ignore */ });
    return () => { cancelled = true; };
  }, [paletteOpen]);

  // IR 设备 → 打开遥控器会话标签(全局标签栏,kind='ir')
  const openIrSession = useCallback((device: IRDevice) => {
    clearActiveSplit();
    setIrView('remote');
    setActiveTab('ir');
    const key = wsOpen({ key: 'ir-' + device.id, kind: 'ir', connId: device.id, title: device.name, conn: null });
    useUiStore.getState().setActiveView({ kind: 'session', key });
  }, [wsOpen]);

  // USB 红外小板 → 独立遥控器会话(kind='ir',connId 用 irboard: 前缀区分)
  const openIrBoard = useCallback((port: string) => {
    clearActiveSplit();
    setIrView('remote');
    setActiveTab('ir');
    const key = wsOpen({ key: 'ir-irboard-' + port, kind: 'ir', connId: 'irboard:' + port, title: '红外小板 ' + port, conn: null });
    useUiStore.getState().setActiveView({ kind: 'session', key });
  }, [wsOpen]);

  // ── ADB Bridge 隧道配置(左栏列表 + data.adbTunnels 持久化) ──
  const refreshTunnels = useCallback(async () => {
    const r = await window.electronAPI?.adbBridgeListTunnels?.();
    if (r && r.ok) setTunnels(r.tunnels || []);
  }, []);

  useEffect(() => { refreshTunnels(); }, [refreshTunnels]);

  const addNewTunnel = useCallback(async () => {
    const draft: AdbBridgeTunnel = { id: 'tunnel-' + Date.now(), name: '新隧道', host: '', user: '', sshPort: 22, bindPort: 5037, keyPath: '' };
    const r = await window.electronAPI?.adbBridgeSaveTunnel?.(draft);
    if (r && r.ok) { setTunnels(r.tunnels || []); setSelectedTunnelId(draft.id); }
  }, []);

  const deleteTunnel = useCallback(async (id: string) => {
    const r = await window.electronAPI?.adbBridgeDeleteTunnel?.(id);
    if (r && r.ok) { setTunnels(r.tunnels || []); setSelectedTunnelId(prev => (prev === id ? null : prev)); }
  }, []);

  const saveTunnel = useCallback(async (t: AdbBridgeTunnel) => {
    const r = await window.electronAPI?.adbBridgeSaveTunnel?.(t);
    if (r && r.ok) setTunnels(r.tunnels || []);
  }, []);

  const updateTunnel = useCallback((t: AdbBridgeTunnel) => {
    setTunnels(prev => prev.map(x => (x.id === t.id ? t : x)));
  }, []);

  const selectedTunnel = tunnels.find(t => t.id === selectedTunnelId) || null;

  // ── Settings 可配置项:Control API / MCP / 会话日志(挂载时读取,保存即生效并重启) ──
  const [controlCfg, setControlCfg] = useState<{ enabled: boolean; host: string; port: number } | null>(null);
  const [mcpCfg, setMcpCfg] = useState<McpFormState | null>(null);
  const [mcpSavedCfg, setMcpSavedCfg] = useState<McpSavedState | null>(null);
  const [logCfg, setLogCfg] = useState<{ enabled: boolean; path: string } | null>(null);
  const [wbCfgLite, setWbCfgLite] = useState<{
    enabled?: boolean; host?: string; port?: number; listening?: boolean;
    remote?: boolean; hasToken?: boolean; tokenSet?: boolean; lanIp?: string;
  } | null>(null);

  useEffect(() => {
    // 与 irData 同款处理:浏览器模式挂载时 WebSocket 可能未认证,连接就绪后重取
    const loadApiCfgs = () => {
      window.electronAPI?.controlApiGetConfig?.().then(c => { if (c) setControlCfg({ ...c }); }).catch(() => {});
      window.electronAPI?.mcpApiGetConfig?.().then(c => {
        if (c) {
          const next = mcpConfigToForm(c);
          setMcpCfg(next);
          setMcpSavedCfg(mcpFormToSaved(next));
        }
      }).catch(() => {});
      window.electronAPI?.logGetConfig?.().then(c => { if (c) setLogCfg({ enabled: !!c.enabled, path: c.path || '' }); }).catch(() => {});
      window.electronAPI?.webBridgeGetConfig?.().then((c: any) => {
        if (c) {
          setWbCfgLite({
            enabled: !!c.enabled,
            host: c.host,
            port: c.port,
            listening: c.listening,
            remote: c.remote,
            hasToken: c.hasToken,
            tokenSet: c.tokenSet,
            lanIp: c.lanIp,
          });
        }
      }).catch(() => {});
    };
    loadApiCfgs();
    window.addEventListener('seelelink:connected', loadApiCfgs);
    const poll = setInterval(() => {
      if (document.hidden) return;
      window.electronAPI?.controlApiGetConfig?.().then(c => { if (c) setControlCfg({ ...c }); }).catch(() => {});
      window.electronAPI?.mcpApiGetConfig?.().then(c => {
        if (c) {
          const next = mcpConfigToForm(c);
          setMcpCfg(next);
          setMcpSavedCfg(mcpFormToSaved(next));
        }
      }).catch(() => {});
      window.electronAPI?.webBridgeGetConfig?.().then((c: any) => {
        if (c) {
          setWbCfgLite({
            enabled: !!c.enabled, host: c.host, port: c.port, listening: c.listening,
            remote: c.remote, hasToken: c.hasToken, tokenSet: c.tokenSet, lanIp: c.lanIp,
          });
        }
      }).catch(() => {});
    }, 5000);
    return () => {
      window.removeEventListener('seelelink:connected', loadApiCfgs);
      clearInterval(poll);
    };
  }, []);

  const serviceSnapshot = useMemo(() => snapshotFromAppConfigs({
    control: controlCfg,
    mcp: mcpCfg,
    webBridge: wbCfgLite,
  }), [controlCfg, mcpCfg, wbCfgLite]);
  const serviceCards = useMemo(() => buildServiceCards(serviceSnapshot), [serviceSnapshot]);

  const saveControlCfg = async () => {
    if (!controlCfg) return;
    await window.electronAPI?.controlApiSetConfig?.({ enabled: controlCfg.enabled, host: controlCfg.host, port: Number(controlCfg.port) || 9380 });
    const c = await window.electronAPI?.controlApiGetConfig?.();
    if (c) setControlCfg({ ...c });
    showToast('Control API 已保存并重启');
  };
  const saveMcpCfg = async () => {
    if (!mcpCfg) return;
    // R2-07: MCP config mutations are local-IPC only; WebBridge denies mcpApi:setConfig.
    if (!isElectronShell) { showToast('浏览器模式仅可查看 MCP 配置；保存仅支持桌面端本地设置'); return; }
    const payload: { enabled: boolean; host: string; port: number; token?: string | null } = {
      enabled: mcpCfg.enabled,
      host: mcpCfg.host.trim(),
      // Do not substitute 9381 for 0/empty; the main process rejects invalid
      // ports so the UI cannot show a false success.
      port: Number(mcpCfg.port),
    };
    // Only send token when the field was edited. Omitting it keeps the
    // persisted token unchanged; sending null explicitly clears it.
    if (mcpCfg.tokenDirty) payload.token = (mcpCfg.token || '').trim() || null;
    const saved = await window.electronAPI?.mcpApiSetConfig?.(payload);
    if (saved && saved.ok === false) {
      if (saved.saved === true) {
        // Persisted but the server failed to listen (e.g. port in use):
        // refresh so the UI shows listening:false, not a stale success state.
        const failed = await window.electronAPI?.mcpApiGetConfig?.();
        if (failed) {
          const next = mcpConfigToForm(failed);
          setMcpCfg(next);
          setMcpSavedCfg(mcpFormToSaved(next));
        }
      }
      showToast(saved.error || 'MCP 配置无效');
      return;
    }
    const c = await window.electronAPI?.mcpApiGetConfig?.();
    if (c) {
      const next = mcpConfigToForm(c);
      setMcpCfg(next);
      setMcpSavedCfg(mcpFormToSaved(next));
    }
    showToast('MCP Server 已保存并重启');
  };
  const restartMcpCfg = async () => {
    if (!isElectronShell) { showToast('浏览器模式不支持重启 MCP 服务（仅桌面端本地设置）'); return; }
    const r = await window.electronAPI?.mcpApiRestart?.();
    // Refresh persisted/listening/token state even when the restart fails.
    const c = await window.electronAPI?.mcpApiGetConfig?.();
    if (c) {
      const next = mcpConfigToForm(c);
      setMcpCfg(next);
      setMcpSavedCfg(mcpFormToSaved(next));
    }
    if (r && r.ok === false) showToast(r.error || 'MCP 重启失败');
    else showToast('MCP Server 已重启');
  };
  const saveLogCfg = async () => {
    if (!logCfg) return;
    await window.electronAPI?.logSetConfig?.({ enabled: logCfg.enabled, path: logCfg.path || null });
    showToast('会话日志设置已保存');
  };

  const cfgInput: React.CSSProperties = { padding: '4px 6px', fontSize: 11, background: colors.surface, border: `1px solid ${colors.border}`, borderRadius: 4, color: colors.text, minWidth: 0 };
  const cfgBtn: React.CSSProperties = { padding: '4px 10px', fontSize: 11, borderRadius: 4, cursor: 'pointer', flexShrink: 0 };
  const cfgBtnPrimary: React.CSSProperties = { ...cfgBtn, background: 'var(--primary, #7FA8FF)', color: 'var(--on-primary, #0B1020)', border: 'none' };
  const cfgBtnGhost: React.CSSProperties = { ...cfgBtn, background: colors.bgTertiary, color: colors.text, border: `1px solid ${colors.border}` };

  // The Copy Config control always describes the persisted/running server, not
  // unsaved form edits. It is disabled while the form is dirty so the copied
  // JSON cannot claim a host/port/token the server is not using.
  const mcpDirty = !!(mcpCfg && mcpSavedCfg && (
    mcpCfg.enabled !== mcpSavedCfg.enabled ||
    mcpCfg.host !== mcpSavedCfg.host ||
    Number(mcpCfg.port) !== mcpSavedCfg.port ||
    mcpCfg.tokenDirty
  ));
  const mcpCopyAvailability = !isElectronShell
    ? { enabled: false as const, reason: 'Copy Config 仅支持桌面端本地设置（避免跨通道读取 token）' }
    : mcpSavedCfg
      ? getCopyConfigAvailability({
          enabled: mcpSavedCfg.enabled,
          host: mcpSavedCfg.host,
          port: mcpSavedCfg.port,
          tokenSet: mcpSavedCfg.tokenSet,
          listening: mcpSavedCfg.listening,
          dirty: mcpDirty,
        })
      : { enabled: false as const, reason: 'MCP 配置未加载' };
  const copyMcpConfig = async () => {
    if (!mcpCopyAvailability.enabled) return;
    if (!isElectronShell) { showToast('Copy Config 仅支持桌面端本地设置'); return; }
    try {
      // Dedicated IPC reads the persisted config (including a token that
      // survived a restart) and returns only the ready-to-paste JSON.
      const res = await window.electronAPI?.mcpApiGetCopyConfig?.();
      if (!res || !res.ok || !res.json) {
        showToast(res?.error || '复制失败:无法读取已保存的 MCP 配置');
        return;
      }
      await navigator.clipboard.writeText(res.json);
      showToast('已复制 MCP 配置');
    } catch {
      showToast('复制失败:无法写入剪贴板');
    }
  };

  // 全局快捷键(平台感知,完整矩阵见 docs/shortcuts.md):
  //  - macOS: ⌘W 关标签(焦点在终端内也生效);Ctrl+W 留给 shell(readline delete-word)
  //  - Windows/Linux: Ctrl+W 仅在焦点不在终端时关标签;终端内用 Ctrl+Shift+W
  //  - 所有平台: Ctrl+Tab / Ctrl+Shift+Tab 切标签(捕获阶段,焦点在终端内也生效)
  //  - Ctrl/Cmd+F 仅在焦点不在终端时聚焦搜索
  // 必须放在 closeTab 定义之后。
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const inTerminal = !!(target && target.closest && target.closest('.xterm'));
      const action = resolveShortcut({
        platform: caps?.os || window.electronAPI?.platform || '',
        key: e.key,
        ctrlKey: e.ctrlKey,
        metaKey: e.metaKey,
        shiftKey: e.shiftKey,
        altKey: e.altKey,
        inTerminal,
        hasActiveTab: !!activeConnTabId,
        hasModal: hasOpenModal(),
        // IME composition (Chinese/Japanese input) owns the keyboard: do not
        // switch tabs or close them mid-composition. keyCode 229 is the legacy
        // composition signal some IMEs still emit.
        isComposing: e.isComposing || e.keyCode === 229,
      });
      if (!action) return;
      // 捕获阶段拦截,避免 xterm 同时处理 Ctrl+Tab / Ctrl+Shift+W / ⌘W。
      e.preventDefault();
      e.stopPropagation();
      if (action === 'close-tab') {
        if (activeConnTabId) closeTab(activeConnTabId);
      } else if (action === 'next-tab') {
        switchConnTab(1);
      } else if (action === 'prev-tab') {
        switchConnTab(-1);
      } else if (action === 'focus-search') {
        // Omni: focus the sidebar domain search when visible, otherwise open
        // the command palette (settings/tool views hide the app sidebar).
        if (isOmni) {
          const el = document.querySelector<HTMLInputElement>('[data-testid="omni-domain-search"]');
          if (el && el.getBoundingClientRect().width > 0) {
            el.focus();
            el.select?.();
          } else {
            useUiStore.getState().setPaletteOpen(true);
          }
        } else {
          searchInputRef.current?.focus();
        }
      } else if (action === 'command-palette') {
        useUiStore.getState().setPaletteOpen(true);
      } else if (action === 'new-connection') {
        openNewConnection();
      } else if (action === 'open-settings') {
        setActiveTab('settings');
      } else if (action === 'shortcut-sheet') {
        useUiStore.getState().setShortcutsOpen(true);
      } else if (action === 'toggle-inspector') {
        toggleInspectorFromPalette();
      } else if (action === 'toggle-sidebar') {
        if (isOmni) handleToggleSidebar();
      } else if (action === 'toggle-split') {
        toggleSplit();
      }
    };
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  }, [activeConnTabId, connTabs, closeTab, caps?.os, openNewConnection, toggleInspectorFromPalette, toggleSplit, isOmni, handleToggleSidebar]);

  // ── 文件拖放: 拖到输入框/文本域 → 插入本地路径;拖到终端 → 粘贴路径 ──
  useEffect(() => {
    const isFileDrag = (e: DragEvent) => {
      const types = e.dataTransfer?.types;
      return !!types && Array.from(types).includes('Files');
    };

    const onDragOver = (e: DragEvent) => {
      if (!isFileDrag(e)) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
    };

    const insertIntoEditable = (el: HTMLInputElement | HTMLTextAreaElement, text: string) => {
      const start = el.selectionStart ?? el.value.length;
      const end = el.selectionEnd ?? start;
      const next = el.value.slice(0, start) + text + el.value.slice(end);
      const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
      if (setter) setter.call(el, next); else el.value = next;
      el.dispatchEvent(new Event('input', { bubbles: true }));
      const pos = start + text.length;
      try { el.setSelectionRange(pos, pos); } catch { /* ignore */ }
      el.focus();
    };

    const onDrop = (e: DragEvent) => {
      if (!isFileDrag(e)) return;
      // 阻止 Electron 把拖入的文件当页面导航打开
      e.preventDefault();
      const files = Array.from(e.dataTransfer?.files || []);
      if (!files.length) return;
      const api = window.electronAPI as any;
      const paths = files.map((f: any) => {
        const p = api?.getPathForFile?.(f);
        return p || f.path || f.name || '';
      }).filter(Boolean);
      if (!paths.length) return;

      const target = e.target as HTMLElement | null;

      // 终端: 粘贴路径(直接发后端, 不走 bracketed paste)
      const termEl = target?.closest?.('[data-terminal-tab]') as HTMLElement | null;
      if (termEl) {
        const tabId = termEl.getAttribute('data-terminal-tab');
        const map = (window as any).__seelelinkTerminals as Map<string, { pasteText?: (text: string) => void }> | undefined;
        const actions = tabId ? map?.get(tabId) : null;
        if (actions?.pasteText) {
          actions.pasteText(paths.join(' '));
          return;
        }
      }

      // 输入框 / 文本域
      const el = target?.closest?.('input, textarea') as HTMLInputElement | HTMLTextAreaElement | null;
      if (!el || el.disabled || el.readOnly) return;
      if (el.dataset && el.dataset.noFileDrop !== undefined) return;
      if (el instanceof HTMLInputElement) {
        const skipTypes = ['checkbox', 'radio', 'file', 'number', 'range', 'color', 'date', 'time', 'password'];
        if (skipTypes.includes(el.type)) return;
        if (el.inputMode === 'numeric') return;
      }
      const text = paths.join(el instanceof HTMLTextAreaElement ? '\n' : ' ');
      insertIntoEditable(el, text);
    };

    window.addEventListener('dragover', onDragOver, true);
    window.addEventListener('drop', onDrop, true);
    return () => {
      window.removeEventListener('dragover', onDragOver, true);
      window.removeEventListener('drop', onDrop, true);
    };
  }, []);

  // ── SSH 路径跟随(文件面板)───────────────────────────────────────────
  const [followEnabled, setFollowEnabled] = useState(false);
  const [sshFollow, setSshFollow] = useState<{ path: string; entries: SshFileEntry[] | null; error?: string } | null>(null);
  const activeSshTab = connTabs.find(t => t.id === activeConnTabId && t.conn.type === 'ssh') || null;

  const refreshFollowDir = useCallback(async (connId: string) => {
    const r = await window.electronAPI?.sshFollowDir?.(connId);
    if (r && r.ok) setSshFollow({ path: r.path || '/', entries: r.entries || null, error: r.error });
  }, []);

  const toggleFollowPath = useCallback(async () => {
    const next = !followEnabled;
    setFollowEnabled(next);
    const r = await window.electronAPI?.followPathSetConfig?.({ enabled: next });
    if (r) setFollowEnabled(r.enabled);
    if (next && activeSshTab) refreshFollowDir(activeSshTab.connId);
  }, [followEnabled, activeSshTab, refreshFollowDir]);

  useEffect(() => {
    let cancelled = false;
    window.electronAPI?.followPathGetConfig?.().then(c => { if (!cancelled && c) setFollowEnabled(c.enabled); }).catch(() => {});
    window.electronAPI?.onSshDirChanged?.(payload => {
      if (payload && payload.connId === activeConnTabId) {
        setSshFollow({ path: payload.path, entries: payload.entries, error: payload.error });
      }
    });
    // 切到 SSH 标签且跟随开启时,先拉一次当前目录
    if (followEnabled && activeSshTab) refreshFollowDir(activeSshTab.connId);
    return () => { cancelled = true; };
  }, [activeConnTabId, followEnabled, activeSshTab, refreshFollowDir]);

  // ── 统一工作区与路径(logs/ftp/tmp/screenshots,可跟随或独立)────────
  const [workspaceRoot, setWorkspaceRoot] = useState('');
  const [workspaceCfg, setWorkspaceCfg] = useState<WorkspaceConfig | null>(null);
  const [configPath, setConfigPath] = useState('');

  const loadWorkspace = useCallback(async () => {
    const r = await window.electronAPI?.workspaceGetConfig?.();
    if (r) { setWorkspaceRoot(r.root); setWorkspaceCfg(r); }
    const cp = await window.electronAPI?.configGetPath?.();
    if (cp) setConfigPath(cp.path);
  }, []);

  useEffect(() => { loadWorkspace(); }, [loadWorkspace]);

  const saveWorkspace = useCallback(async (root: string, items?: Partial<WorkspaceItems>) => {
    const r = await window.electronAPI?.workspaceSetConfig?.({ root, items });
    if (r) { setWorkspaceRoot(r.root); setWorkspaceCfg(r); showToast(root.trim() ? '工作区已保存' : '已恢复默认工作区'); }
  }, [showToast]);

  const setWorkspaceItem = useCallback((key: keyof WorkspaceItems, item: WorkspacePathItem) => {
    if (!workspaceCfg) return;
    const items = { ...workspaceCfg.items, [key]: { ...workspaceCfg.items[key], ...item } };
    saveWorkspace(workspaceCfg.root, items);
  }, [workspaceCfg, saveWorkspace]);

  // Delete connection
  const deleteConnection = useCallback(async (id: string) => {
    await window.electronAPI?.deleteConnection(id);
    setSavedConns(prev => prev.filter(c => c.id !== id));
  }, []);

  // Get active tab connections (filtered by search)
  const activeTabConns = savedConns
    .filter(c => c.type === activeTab)
    .filter(c => !searchQuery || c.name.toLowerCase().includes(searchQuery.toLowerCase()));

  // Close menus when clicking outside or pressing Escape
  useEffect(() => {
    const handleClick = () => {
      setFileMenuOpen(false);
      setEditMenuOpen(false);
      setViewMenuOpen(false);
      setHelpMenuOpen(false);
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setFileMenuOpen(false);
        setEditMenuOpen(false);
        setViewMenuOpen(false);
        setHelpMenuOpen(false);
      }
    };
    document.addEventListener('click', handleClick);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('click', handleClick);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, []);

  // Get the active connection tab
  const activeConnTab = connTabs.find(t => t.id === activeConnTabId);

  // Render empty state content
  const renderEmptyContent = () => (
    <div key="empty-content" style={{
      display: 'flex', 
      flexDirection: 'column', 
      alignItems: 'center', 
      justifyContent: 'center',
      height: '100%',
      color: colors.textTertiary,
    }}>
      <Activity size={48} style={{ opacity: 0.3, marginBottom: 16 }} />
      <div style={{ fontSize: 14, marginBottom: 4 }}>选择左侧连接，或新建一个</div>
      <div style={{ fontSize: 12, opacity: 0.7 }}>点击右上角「新建」</div>
    </div>
  );

  // N3 Settings two-column layout: 通用 / 外观 / 集成 / 工作区与路径 / 关于与更新
  function SettingsRow({ icon, label, description, children }: {
    icon: React.ReactNode; label: string; description: string; children: React.ReactNode;
  }) {
    return (
      <div className="settings-row">
        <div className="settings-row-main">
          <div style={{ color: 'var(--text-secondary)', marginTop: 2, flexShrink: 0 }}>{icon}</div>
          <div style={{ minWidth: 0 }}>
            <div className="settings-row-label">{label}</div>
            <div className="settings-row-desc">{description}</div>
          </div>
        </div>
        <div className="settings-row-control">{children}</div>
      </div>
    );
  }

  const settingsInputStyle: React.CSSProperties = {
    padding: '5px 8px', fontSize: 12, background: 'var(--input, #121418)',
    border: '1px solid var(--input-border, #2A2F39)', borderRadius: 'var(--radius-sm, 6px)',
    color: 'var(--text, #ECEDEF)', minWidth: 0,
  };
  const settingsBtnStyle: React.CSSProperties = {
    height: 28, padding: '0 10px', fontSize: 11, borderRadius: 'var(--radius-sm, 6px)',
    border: '1px solid var(--border, #262A33)', background: 'var(--surface, #17191E)',
    color: 'var(--text, #ECEDEF)', cursor: 'pointer', flexShrink: 0, whiteSpace: 'nowrap',
  };
  const settingsPrimaryBtnStyle: React.CSSProperties = {
    ...settingsBtnStyle, border: '1px solid transparent',
    background: 'var(--primary, #7FA8FF)', color: 'var(--on-primary, #0B1020)', fontWeight: 500,
  };
  const settingsGhostBtnStyle: React.CSSProperties = {
    ...settingsBtnStyle, background: 'var(--bg-tertiary, #17191E)', color: 'var(--text-secondary, #A6AAB3)',
  };

  const renderSettings = () => {
    const sectionMeta = getSettingsSection(settingsSection);
    const themeCards = buildThemeCards(availableDesignThemes, designTheme?.id);
    const cardOf = (id: string) => serviceCards.find(c => c.id === id);
    const dotClass = (health?: string) => health === 'running' ? 'status-dot status-dot--ok' : health === 'error' ? 'status-dot status-dot--err' : health === 'disabled' ? 'status-dot status-dot--idle' : 'status-dot status-dot--warn';

    return (
      <div key="settings-page" className="settings-page" data-testid="settings-page">
        {/* Left: 216px section navigation */}
        <nav className="settings-nav" aria-label="设置分区" data-testid="settings-nav">
          <div className="settings-nav-title">设置</div>
          {SETTINGS_SECTIONS.map(section => (
            <button
              key={section.id}
              type="button"
              className="settings-nav-item"
              data-testid={`settings-nav-${section.id}`}
              data-settings-section={section.id}
              aria-current={settingsSection === section.id ? 'page' : undefined}
              onClick={() => {
                setSettingsSection(section.id);
                if (isOmni) setActiveView({ kind: 'tool', id: 'settings' });
              }}
            >
              {section.id === 'general' && <Settings size={14} />}
              {section.id === 'appearance' && <Palette size={14} />}
              {section.id === 'integrations' && <Server size={14} />}
              {section.id === 'tools' && <Wrench size={14} />}
              {section.id === 'workspace' && <Folder size={14} />}
              {section.id === 'about' && <Info size={14} />}
              {section.label}
            </button>
          ))}
        </nav>

        {/* Right: content max 760px */}
        <div className="settings-content">
          <div className="settings-content-inner">
            <h2 data-testid="settings-title" style={{ fontSize: 20, fontWeight: 600, margin: '0 0 4px', color: 'var(--text, #ECEDEF)', display: 'flex', alignItems: 'center', gap: 8 }}>
              <Settings size={20} style={{ verticalAlign: 'middle' }} /> {sectionMeta.title}
            </h2>
            <p style={{ fontSize: 12, color: 'var(--text-secondary, #A6AAB3)', margin: '0 0 18px', lineHeight: 1.5 }}>
              {sectionMeta.description}
            </p>

            {/* ── 外观 ─────────────────────────────────────────────── */}
            {settingsSection === 'appearance' && (
              <div data-settings-panel="appearance">
                <div className="settings-group">
                  <div className="settings-group-title">界面与布局</div>
                  <SettingsRow icon={<ZoomIn size={16} />} label="界面缩放" description="选择预设或 −/+ 微调（50–200%）">
                    <div style={{ display: 'flex', alignItems: 'center', flexWrap: 'wrap', maxWidth: '100%' }}>
                      <div className="zoom-control" role="group" aria-label="界面缩放">
                        <button
                          type="button"
                          className="zoom-step"
                          data-testid="zoom-minus"
                          aria-label="缩小 10%"
                          title={zoom <= ZOOM_MIN ? `已是最小 ${ZOOM_MIN}%` : `缩小（−${ZOOM_STEP}%）`}
                          disabled={zoom <= ZOOM_MIN}
                          onClick={() => { const v = stepZoom(zoom, -ZOOM_STEP); setZoom(v); localStorage.setItem('seelelink-zoom', String(v)); }}
                        >
                          <Minus size={14} strokeWidth={2} />
                        </button>
                        {buildZoomItems(zoom).map(({ value: v, preset, active }) => (
                          preset ? (
                            <button
                              key={v}
                              type="button"
                              className="zoom-preset"
                              data-testid={`zoom-preset-${v}`}
                              data-active={active ? 'true' : 'false'}
                              aria-pressed={active ? 'true' : 'false'}
                              title={`缩放到 ${v}%`}
                              onClick={() => { setZoom(v); localStorage.setItem('seelelink-zoom', String(v)); }}
                            >
                              {v}%
                            </button>
                          ) : (
                            <button
                              key={`zoom-current-${v}`}
                              type="button"
                              className="zoom-preset"
                              data-testid="zoom-current"
                              data-active="true"
                              aria-current="true"
                              aria-label={`当前缩放 ${v}%`}
                              title="当前缩放"
                              onClick={() => { /* 当前值项仅用于展示，保持当前缩放 */ }}
                            >
                              {v}%
                            </button>
                          )
                        ))}
                        <button
                          type="button"
                          className="zoom-step"
                          data-testid="zoom-plus"
                          aria-label="放大 10%"
                          title={zoom >= ZOOM_MAX ? `已是最大 ${ZOOM_MAX}%` : `放大（+${ZOOM_STEP}%）`}
                          disabled={zoom >= ZOOM_MAX}
                          onClick={() => { const v = stepZoom(zoom, ZOOM_STEP); setZoom(v); localStorage.setItem('seelelink-zoom', String(v)); }}
                        >
                          <Plus size={14} strokeWidth={2} />
                        </button>
                      </div>
                    </div>
                  </SettingsRow>
                  <SettingsRow icon={<Globe size={16} />} label="界面语言" description="界面文案以中文为主；技术专名保留英文（Control API、MCP Server、WebBridge、Tailnet、TLS）">
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 4, maxWidth: 220 }}>
                      <select
                        data-testid="ui-language-select"
                        aria-label="界面语言"
                        aria-describedby="ui-language-note"
                        value={uiLanguage}
                        onChange={e => setUiLanguage(e.target.value)}
                        style={{ ...settingsInputStyle, width: 180 }}
                      >
                        {LANGUAGE_OPTIONS.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
                      </select>
                      <span
                        id="ui-language-note"
                        data-testid="ui-language-note"
                        style={{ fontSize: 10.5, lineHeight: 1.45, color: uiLanguage === 'zh-CN' ? 'var(--text-tertiary, #7C818C)' : 'var(--warning, #E0A458)' }}
                      >
                        {(LANGUAGE_OPTIONS.find(o => o.value === uiLanguage) || LANGUAGE_OPTIONS[0]).note}
                      </span>
                    </div>
                  </SettingsRow>
                  <SettingsRow icon={<Activity size={16} />} label="减少动效" description="禁用过渡与动画；同时尊重系统 prefers-reduced-motion">
                    <button
                      type="button"
                      data-testid="reduced-motion-toggle"
                      aria-pressed={reducedMotion ? 'true' : 'false'}
                      onClick={() => setReducedMotion(v => !v)}
                      style={{
                        ...settingsBtnStyle,
                        borderColor: reducedMotion ? 'var(--primary, #7FA8FF)' : 'var(--border, #262A33)',
                        color: reducedMotion ? 'var(--primary, #7FA8FF)' : 'var(--text, #ECEDEF)',
                        background: reducedMotion ? 'var(--primary-subtle, #7FA8FF1F)' : 'var(--surface, #17191E)',
                      }}
                    >
                      {reducedMotion ? '已开启' : '已关闭'}
                    </button>
                  </SettingsRow>
                  <SettingsRow icon={<LayoutTemplate size={16} />} label="布局预设" description={`Omni 统一连接库（默认）或经典协议标签布局；当前：${layoutPreset === 'classic' ? '经典布局' : 'Omni'}`}>
                    <select
                      data-testid="layout-preset-select"
                      aria-label="布局预设"
                      value={layoutPreset || DEFAULT_LAYOUT_PRESET}
                      onChange={e => handleLayoutSwitch(e.target.value as LayoutPreset)}
                      style={{ ...settingsInputStyle, width: 160 }}
                    >
                      <option value="omni">Omni（默认）</option>
                      <option value="classic">经典布局</option>
                    </select>
                  </SettingsRow>
                </div>

                <div className="settings-group">
                  <div className="settings-group-title">设计主题</div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '0 16px 8px', flexWrap: 'wrap' }}>
                    <span style={{ fontSize: 11.5, color: 'var(--text-secondary, #A6AAB3)', flex: 1, minWidth: 180 }}>
                      Atelier 曜石 / 月白置顶；保留原 16 套主题与上传 DESIGN.md / URL 导入。
                    </span>
                    <button type="button" data-testid="open-theme-gallery" onClick={() => setShowGallery(true)} title="主题画廊（含上传 DESIGN.md / URL 导入）" style={settingsBtnStyle}>打开主题画廊</button>
                    <button type="button" data-testid="theme-reset-default" onClick={() => setDesignTheme(null)} title="恢复默认主题（Atelier 曜石）" style={settingsBtnStyle}>恢复默认主题</button>
                  </div>
                  <div className="settings-theme-grid" data-testid="settings-theme-grid">
                    {themeCards.map(card => (
                      <button
                        key={card.id}
                        type="button"
                        className="settings-theme-card"
                        data-testid={`settings-theme-${card.id}`}
                        data-active={card.active ? 'true' : 'false'}
                        onClick={() => {
                          const t = availableDesignThemes.find(x => x.id === card.id);
                          if (t) setDesignTheme(t);
                        }}
                        title={card.description}
                      >
                        <span style={{ display: 'flex', gap: 4 }}>
                          {card.swatches.map((c, i) => (
                            <span key={i} style={{ width: 14, height: 14, borderRadius: 4, backgroundColor: c, border: '1px solid var(--border, #262A33)' }} />
                          ))}
                        </span>
                        <span style={{ fontSize: 12, fontWeight: 500, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{card.name}</span>
                        <span style={{ fontSize: 10.5, color: 'var(--text-tertiary, #7C818C)', display: 'flex', gap: 4 }}>
                          {card.atelier ? 'Atelier' : card.mode === 'light' ? '浅色' : '深色'}{card.active ? ' · 当前' : ''}
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
              </div>
            )}

            {/* ── 通用 ─────────────────────────────────────────────── */}
            {settingsSection === 'general' && (
              <div data-settings-panel="general">
                <div className="settings-group">
                  <div className="settings-group-title">会话与日志</div>
                  <SettingsRow icon={<FileText size={16} />} label="会话日志" description="终端会话日志：启用开关与保存目录（留空 = 跟随工作区 logs）；区别于工具区的「日志会话」">
                    {logCfg ? (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 8, minWidth: 340 }}>
                        <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 11, color: 'var(--text-secondary)', cursor: 'pointer' }}>
                          <input data-testid="log-enabled" type="checkbox" checked={logCfg.enabled} onChange={e => setLogCfg({ ...logCfg, enabled: e.target.checked })} style={{ margin: 0 }} /> 启用
                        </label>
                        <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
                          <input data-testid="log-path-input" value={logCfg.path} onChange={e => setLogCfg({ ...logCfg, path: e.target.value })} placeholder="默认: 工作区 logs 目录" style={{ ...settingsInputStyle, flex: 1, minWidth: 160 }} />
                          <button data-testid="log-path-choose" onClick={async () => { const d = await window.electronAPI?.dialogOpenDirectory?.(); if (d) setLogCfg({ ...logCfg, path: d }); }} style={settingsGhostBtnStyle}>选择目录</button>
                          <button data-testid="log-save" onClick={saveLogCfg} style={settingsPrimaryBtnStyle}>保存</button>
                        </div>
                      </div>
                    ) : <span style={{ fontSize: 11, color: 'var(--text-tertiary)' }}>加载中…</span>}
                  </SettingsRow>
                </div>

                <div className="settings-group">
                  <div className="settings-group-title">启动与后台</div>
                  <BackgroundModeSettings />
                </div>

                <div className="settings-group">
                  <div className="settings-group-title">系统与行为</div>
                  <SettingsRow icon={<MonitorIcon size={16} />} label="窗口截图" description="截取 SeeleLink 窗口时的后端选择（GDI 仅 Windows 可用）">
                    <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                      {([
                        { key: 'auto', label: '自动' },
                        { key: 'foreground', label: '前台窗口' },
                        ...(gdiSupported ? [{ key: 'gdi' as const, label: 'GDI' }] : []),
                      ] as const).map(({ key, label }) => (
                        <button
                          type="button"
                          key={key}
                          data-testid={`window-capture-${key}`}
                          onClick={() => handleWindowCaptureModeChange(key)}
                          data-active={windowCaptureMode === key ? 'true' : 'false'}
                          style={{
                            ...settingsBtnStyle,
                            borderColor: windowCaptureMode === key ? 'var(--primary, #7FA8FF)' : 'var(--border, #262A33)',
                            backgroundColor: windowCaptureMode === key ? 'var(--primary-subtle, #7FA8FF1F)' : 'var(--surface, #17191E)',
                            color: windowCaptureMode === key ? 'var(--primary, #7FA8FF)' : 'var(--text, #ECEDEF)',
                          }}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                  </SettingsRow>
                  <SettingsRow icon={<Folder size={16} />} label="SSH 路径跟随" description="终端里执行 cd 切换目录时，文件面板跟随显示该目录内容（需 SSH 连接已建立）">
                    <button
                      type="button"
                      data-testid="follow-path-toggle"
                      onClick={toggleFollowPath}
                      style={{
                        ...settingsBtnStyle,
                        borderColor: followEnabled ? 'var(--primary, #7FA8FF)' : 'var(--border, #262A33)',
                        backgroundColor: followEnabled ? 'var(--primary-subtle, #7FA8FF1F)' : 'var(--surface, #17191E)',
                        color: followEnabled ? 'var(--primary, #7FA8FF)' : 'var(--text, #ECEDEF)',
                      }}
                    >
                      {followEnabled ? '已开启（跟随）' : '已关闭'}
                    </button>
                  </SettingsRow>
                </div>

                <div className="settings-group">
                  <div className="settings-group-title">配置文件</div>
                  <SettingsRow icon={<FileText size={16} />} label="用户配置文件" description="所有设置与连接均保存在此独立文件，应用更新不会改动；可打开查看/备份">
                    <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap', minWidth: 0, flex: '1 1 260px', maxWidth: 420 }}>
                      <code style={{ flex: 1, minWidth: 0, fontSize: 11, color: 'var(--text-secondary)', wordBreak: 'break-all', background: 'var(--bg, #0E0F12)', border: '1px solid var(--border, #262A33)', borderRadius: 6, padding: '5px 8px' }}>{configPath || '~/.seelelink/config.yaml'}</code>
                      <button data-testid="config-open" onClick={async () => { await window.electronAPI?.configOpen?.(); }} style={settingsGhostBtnStyle}>打开</button>
                      <button data-testid="config-copy" onClick={() => { if (configPath) { navigator.clipboard.writeText(configPath); showToast('已复制配置路径'); } }} style={settingsGhostBtnStyle}>复制</button>
                    </div>
                  </SettingsRow>
                </div>
              </div>
            )}

            {/* ── 集成 ─────────────────────────────────────────────── */}
            {settingsSection === 'integrations' && (
              <div data-settings-panel="integrations">
                <details data-testid="integrations-security-note" style={{ marginBottom: 12, padding: '6px 10px', borderRadius: 'var(--radius-md, 8px)', border: '1px solid var(--border, #262A33)', backgroundColor: 'var(--surface, #17191E)', fontSize: 11, color: 'var(--text-secondary)', lineHeight: 1.55 }}>
                  <summary style={{ cursor: 'pointer', fontSize: 11, color: 'var(--text-tertiary, #7C818C)' }} title="查看集成服务的安全默认说明">安全默认说明</summary>
                  <div style={{ marginTop: 6 }}>
                    安全默认：Control API / MCP Server / WebBridge 默认仅绑定本机回环；远程访问需显式配置 allowRemote 与强 token（建议 TLS）。浏览器模式下 MCP 与部分设置只读，Token 不会回显明文。
                  </div>
                </details>

                {/* Control API */}
                <section data-testid="service-card-control-api" className="service-card">
                  <div className="service-card-head">
                    <span className={dotClass(cardOf('control-api')?.health)} />
                    <Server size={15} style={{ color: 'var(--text-secondary)' }} />
                    <span style={{ fontSize: 13, fontWeight: 600, color: 'var(--text)' }}>Control API</span>
                    <span className="mono" style={{ fontSize: 11, color: 'var(--text-secondary)' }}>{cardOf('control-api')?.address || '127.0.0.1:9380'}</span>
                    <span style={{ marginLeft: 'auto', fontSize: 11, color: 'var(--text-tertiary)' }}>{cardOf('control-api')?.healthLabel || '—'}</span>
                  </div>
                  <div style={{ fontSize: 11, color: 'var(--text-tertiary)', marginBottom: 8 }}>TCP JSON 控制端点，供脚本 / AI 调用。</div>
                  {controlCfg ? (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                      <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 11, color: 'var(--text-secondary)', cursor: 'pointer' }}>
                        <input data-testid="control-enabled" type="checkbox" checked={controlCfg.enabled} onChange={e => setControlCfg({ ...controlCfg, enabled: e.target.checked })} style={{ margin: 0 }} /> 启用
                      </label>
                      <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
                        <span style={{ fontSize: 11, color: 'var(--text-secondary)' }}>主机</span>
                        <input data-testid="control-host" aria-label="Control API 主机" value={controlCfg.host} onChange={e => setControlCfg({ ...controlCfg, host: e.target.value })} style={{ ...settingsInputStyle, width: 140 }} />
                        <span style={{ fontSize: 11, color: 'var(--text-secondary)' }}>端口</span>
                        <input data-testid="control-port" aria-label="Control API 端口" value={String(controlCfg.port || '')} onChange={e => setControlCfg({ ...controlCfg, port: Number(e.target.value.replace(/\D/g, '')) || 0 })} style={{ ...settingsInputStyle, width: 80 }} />
                        <button data-testid="control-save" onClick={saveControlCfg} style={settingsPrimaryBtnStyle}>保存</button>
                        <button data-testid="control-restart" onClick={() => window.electronAPI?.controlApiRestart?.()} style={settingsGhostBtnStyle}>重启服务</button>
                      </div>
                    </div>
                  ) : <span style={{ fontSize: 11, color: 'var(--text-tertiary)' }}>加载中…</span>}
                </section>

                {/* MCP Server */}
                <section data-testid="service-card-mcp-server" className="service-card">
                  <div className="service-card-head">
                    <span className={dotClass(cardOf('mcp-server')?.health)} />
                    <TerminalSquare size={15} style={{ color: 'var(--text-secondary)' }} />
                    <span style={{ fontSize: 13, fontWeight: 600, color: 'var(--text)' }}>MCP Server</span>
                    <span className="mono" style={{ fontSize: 11, color: 'var(--text-secondary)' }}>{cardOf('mcp-server')?.address || '127.0.0.1:9381'}</span>
                    <span style={{ marginLeft: 'auto', fontSize: 11, color: 'var(--text-tertiary)' }}>{cardOf('mcp-server')?.healthLabel || '—'}</span>
                  </div>
                  <div style={{ fontSize: 11, color: 'var(--text-tertiary)', marginBottom: 8 }}>Model Context Protocol 服务，OpenClaw / Claude 等经此集成。</div>
                  {mcpCfg ? (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                      {!isElectronShell && (
                        <div data-testid="mcp-browser-readonly-note" style={{ fontSize: 10.5, color: 'var(--text-tertiary)' }}>
                          浏览器模式仅可查看 MCP 配置；保存、重启、Token 修改与 Copy Config 仅支持桌面端本地设置。
                        </div>
                      )}
                      <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 11, color: 'var(--text-secondary)', cursor: 'pointer' }}>
                        <input data-testid="mcp-enabled" type="checkbox" disabled={!isElectronShell} checked={mcpCfg.enabled} onChange={e => setMcpCfg({ ...mcpCfg, enabled: e.target.checked })} style={{ margin: 0 }} /> 启用
                      </label>
                      <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
                        <span style={{ fontSize: 11, color: 'var(--text-secondary)' }}>主机</span>
                        <input data-testid="mcp-host" aria-label="MCP Server 主机" disabled={!isElectronShell} value={mcpCfg.host} onChange={e => setMcpCfg({ ...mcpCfg, host: e.target.value })} style={{ ...settingsInputStyle, width: 140 }} />
                        <span style={{ fontSize: 11, color: 'var(--text-secondary)' }}>端口</span>
                        <input data-testid="mcp-port" aria-label="MCP Server 端口" disabled={!isElectronShell} value={String(mcpCfg.port || '')} onChange={e => setMcpCfg({ ...mcpCfg, port: Number(e.target.value.replace(/\D/g, '')) || 0 })} style={{ ...settingsInputStyle, width: 80 }} />
                        <button data-testid="mcp-save" disabled={!isElectronShell} onClick={saveMcpCfg} style={settingsPrimaryBtnStyle}>保存</button>
                        <button data-testid="mcp-restart" disabled={!isElectronShell} onClick={restartMcpCfg} style={settingsGhostBtnStyle}>重启服务</button>
                      </div>
                      <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
                        <span style={{ fontSize: 11, color: 'var(--text-secondary)' }}>token（可选）</span>
                        <input
                          data-testid="mcp-token"
                          disabled={!isElectronShell}
                          value={mcpCfg.token || ''}
                          onChange={e => setMcpCfg({ ...mcpCfg, token: e.target.value, tokenDirty: true })}
                          placeholder={mcpCfg.tokenSet && !mcpCfg.tokenDirty ? '已配置 token（留空保持不变）' : '留空 = 不校验'}
                          style={{ ...settingsInputStyle, flex: 1, minWidth: 180 }}
                        />
                        {mcpCfg.tokenSet && (
                          <button type="button" data-testid="mcp-token-clear" disabled={!isElectronShell} onClick={() => setMcpCfg({ ...mcpCfg, token: '', tokenDirty: true })} style={settingsGhostBtnStyle}>清除</button>
                        )}
                      </div>
                      {mcpCfg.tokenSet && !mcpCfg.tokenDirty && (
                        <span style={{ fontSize: 10.5, color: 'var(--text-tertiary)' }}>已配置 token；输入新值可替换，点「清除」可移除（不回显明文）</span>
                      )}
                      <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
                        <button
                          type="button"
                          data-testid="mcp-copy-config"
                          onClick={copyMcpConfig}
                          disabled={!mcpCopyAvailability.enabled}
                          aria-disabled={!mcpCopyAvailability.enabled}
                          aria-describedby="mcp-copy-config-reason"
                          title={mcpCopyAvailability.enabled ? '复制已保存并运行中的 mcpServers / claude_desktop_config JSON' : mcpCopyAvailability.reason}
                          style={{ ...settingsGhostBtnStyle, ...(mcpCopyAvailability.enabled ? {} : { opacity: 0.5, cursor: 'not-allowed' }) }}
                        >复制配置</button>
                        <span id="mcp-copy-config-reason" style={{ fontSize: 10.5, color: 'var(--text-tertiary)' }}>
                          {mcpCopyAvailability.enabled ? '复制已保存并运行中的配置' : mcpCopyAvailability.reason}
                        </span>
                      </div>
                    </div>
                  ) : <span style={{ fontSize: 11, color: 'var(--text-tertiary)' }}>加载中…</span>}
                </section>

                {/* WebBridge */}
                <div data-testid="service-card-web-bridge">
                  <WebBridgeSettings />
                </div>

                {/* ADB Bridge */}
                <section data-testid="service-card-adb-bridge" className="service-card">
                  <div className="service-card-head">
                    <Network size={15} style={{ color: 'var(--text-secondary)' }} />
                    <span style={{ fontSize: 13, fontWeight: 600, color: 'var(--text)' }}>ADB Bridge</span>
                    <span style={{ fontSize: 11, color: 'var(--text-tertiary)' }}>SSH 反向隧道暴露本机 adb server 给远程 Linux</span>
                  </div>
                  <AdbBridgeSettings
                    tunnels={tunnels}
                    selectedTunnelId={selectedTunnelId}
                    onSelect={setSelectedTunnelId}
                    onAdd={addNewTunnel}
                    onDelete={deleteTunnel}
                    onTunnelChange={updateTunnel}
                    onTunnelSave={saveTunnel}
                  />
                </section>
              </div>
            )}

            {/* ── 工具（预设 / 日志会话 / IR 指令库）──────────────────── */}
            {settingsSection === 'tools' && (() => {
              const currentTool: SettingsToolId = settingsToolView || settingsTool;
              const toolMeta = SETTINGS_TOOLS.find(t => t.id === currentTool);
              const toolTabStyle = (active: boolean): React.CSSProperties => ({
                ...settingsBtnStyle,
                borderColor: active ? 'var(--primary, #7FA8FF)' : 'var(--border, #262A33)',
                backgroundColor: active ? 'var(--primary-subtle, #7FA8FF1F)' : 'var(--surface, #17191E)',
                color: active ? 'var(--primary, #7FA8FF)' : 'var(--text, #ECEDEF)',
              });
              return (
                <div data-settings-panel="tools">
                  <div data-testid="settings-tool-tabs" style={{ display: 'flex', gap: 6, flexWrap: 'wrap', marginBottom: 10 }}>
                    {SETTINGS_TOOLS.map(t => (
                      <button
                        key={t.id}
                        type="button"
                        data-testid={`settings-tool-tab-${t.id}`}
                        data-active={currentTool === t.id ? 'true' : 'false'}
                        onClick={() => {
                          setSettingsTool(t.id);
                          if (t.id === 'ir-library') setIrLibraryTab('commands');
                          if (isOmni) setActiveView({ kind: 'tool', id: t.id });
                        }}
                        style={toolTabStyle(currentTool === t.id)}
                      >
                        {t.label}
                      </button>
                    ))}
                  </div>
                  <div style={{ fontSize: 11, color: 'var(--text-secondary, #A6AAB3)', marginBottom: 12, lineHeight: 1.5 }}>
                    {toolMeta?.hint} · 可从 ⌘K 直达；预设也可从连接右键「用预设运行」进入。
                  </div>

                  {currentTool === 'presets' && (
                    <div
                      data-testid="settings-tool-panel-presets"
                      style={{ height: 540, display: 'flex', flexDirection: 'column', border: '1px solid var(--border, #262A33)', borderRadius: 'var(--radius-lg, 12px)', overflow: 'hidden', background: 'var(--surface, #17191E)' }}
                    >
                      <PresetPage onOpenLogs={() => {
                        setSettingsTool('logs');
                        if (isOmni) setActiveView({ kind: 'tool', id: 'logs' });
                      }} />
                    </div>
                  )}

                  {currentTool === 'logs' && (
                    <div
                      data-testid="settings-tool-panel-logs"
                      style={{ height: 540, display: 'flex', flexDirection: 'column', border: '1px solid var(--border, #262A33)', borderRadius: 'var(--radius-lg, 12px)', overflow: 'hidden', background: 'var(--surface, #17191E)' }}
                    >
                      <LogSessionsPage key="settings-logs-page" />
                    </div>
                  )}

                  {currentTool === 'ir-library' && (
                    <div
                      data-testid="settings-tool-panel-ir-library"
                      style={{ display: 'flex', flexDirection: 'column', border: '1px solid var(--border, #262A33)', borderRadius: 'var(--radius-lg, 12px)', overflow: 'hidden', background: 'var(--surface, #17191E)' }}
                    >
                      <div style={{ display: 'flex', gap: 6, padding: '10px 12px 0', flexWrap: 'wrap' }}>
                        {([
                          { id: 'commands' as const, label: '指令库' },
                          { id: 'sequences' as const, label: '序列' },
                          { id: 'types' as const, label: '类型配置' },
                        ]).map(v => (
                          <button
                            key={v.id}
                            type="button"
                            data-testid={`settings-ir-tab-${v.id}`}
                            data-active={irLibraryTab === v.id ? 'true' : 'false'}
                            onClick={() => setIrLibraryTab(v.id)}
                            style={toolTabStyle(irLibraryTab === v.id)}
                          >
                            {v.label}
                          </button>
                        ))}
                      </div>
                      <div style={{ height: 500, display: 'flex', flexDirection: 'column' }}>
                        <IRPage
                          irData={irData}
                          onIrDataChange={(data) => {
                            setIrData(data);
                            window.electronAPI?.irSave(data);
                          }}
                          view={irLibraryTab}
                        />
                      </div>
                    </div>
                  )}
                </div>
              );
            })()}

            {/* ── 工作区与路径 ─────────────────────────────────────── */}
            {settingsSection === 'workspace' && (
              <div data-settings-panel="workspace">
                <div className="settings-group">
                  <div className="settings-group-title">统一工作区</div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 10, padding: '8px 16px 16px' }}>
                    <div style={{ fontSize: 11, color: 'var(--text-secondary)', lineHeight: 1.5 }}>
                      统一工作区根目录；各子项（日志 / FTP 下载 / tmp / 截图）可跟随根目录或独立配置，所有文件按此落盘。
                    </div>
                    <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
                      <input
                        type="text"
                        data-testid="workspace-root-input"
                        value={workspaceRoot}
                        onChange={e => setWorkspaceRoot(e.target.value)}
                        placeholder="默认: ~/.seelelink/workspace（留空 = 默认）"
                        style={{ ...settingsInputStyle, flex: 1, minWidth: 220 }}
                      />
                      <button data-testid="workspace-root-choose" onClick={async () => { const dir = await window.electronAPI?.dialogOpenDirectory?.(); if (dir) saveWorkspace(dir); }} style={settingsGhostBtnStyle}>选择目录</button>
                      <button data-testid="workspace-root-apply" onClick={() => saveWorkspace(workspaceRoot)} style={settingsPrimaryBtnStyle}>应用</button>
                      <button data-testid="workspace-root-reset" onClick={() => saveWorkspace('')} style={settingsGhostBtnStyle}>恢复默认</button>
                    </div>
                    {(Object.keys(WORKSPACE_ITEM_LABELS) as (keyof WorkspaceItems)[]).map(key => {
                      const meta = WORKSPACE_ITEM_LABELS[key];
                      const item = workspaceCfg?.items?.[key];
                      const mode = item?.mode || 'workspace';
                      const resolved = workspaceCfg?.paths?.[key] || '';
                      return (
                        <div key={key} style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                          <span style={{ fontSize: 11.5, color: 'var(--text-secondary)', width: 84, flexShrink: 0 }}>{meta.label}</span>
                          <button
                            data-testid={`workspace-item-mode-${key}`}
                            onClick={() => setWorkspaceItem(key, { mode: mode === 'workspace' ? 'custom' : 'workspace', path: item?.path || '' })}
                            style={{
                              ...settingsBtnStyle, height: 28, padding: '0 8px', fontSize: 11,
                              backgroundColor: mode === 'custom' ? 'var(--primary-subtle, #7FA8FF1F)' : 'var(--bg-tertiary, #17191E)',
                              color: mode === 'custom' ? 'var(--primary, #7FA8FF)' : 'var(--text-secondary, #A6AAB3)',
                            }}
                          >
                            {mode === 'custom' ? '独立路径' : '跟随工作区'}
                          </button>
                          {mode === 'custom' ? (
                            <>
                              <input
                                type="text"
                                data-testid={`workspace-item-path-${key}`}
                                value={item?.path || ''}
                                placeholder={meta.hint}
                                onChange={e => setWorkspaceItem(key, { mode: 'custom', path: e.target.value })}
                                style={{ ...settingsInputStyle, flex: 1, minWidth: 160 }}
                              />
                              <button data-testid={`workspace-item-browse-${key}`} onClick={async () => { const d = await window.electronAPI?.dialogOpenDirectory?.(); if (d) setWorkspaceItem(key, { mode: 'custom', path: d }); }} style={settingsGhostBtnStyle}>浏览</button>
                            </>
                          ) : (
                            <span className="mono" style={{ fontSize: 10.5, color: 'var(--text-tertiary)', wordBreak: 'break-all', minWidth: 0 }} title={resolved}>{resolved}</span>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </div>
              </div>
            )}

            {/* ── 关于与更新 ───────────────────────────────────────── */}
            {settingsSection === 'about' && (
              <div data-settings-panel="about">
                <div className="settings-group">
                  <div className="settings-group-title">版本</div>
                  <SettingsRow icon={<Info size={16} />} label="SeeleLink" description={`当前版本 v${appVersion || '—'} · 统一连接工具 SSH / Serial / Tailnet / Shell / WebSocket / Android / Device / IR / FTP`}>
                    <span className="mono" style={{ fontSize: 11, color: 'var(--text-tertiary)' }}>v{appVersion || '—'}</span>
                  </SettingsRow>
                </div>
                <div className="settings-group">
                  <div className="settings-group-title">软件更新</div>
                  <UpdateSettings />
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    );
  };

  // Render Protocol page content
  const renderProtocolPage = (tabId: TabType) => {
    // 仅 websocket 空态使用该占位页(其余页面都有真实组件)
    if (tabId !== 'websocket') return null;
    return (
      <div key="websocket-protocol-page" style={{
        display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center',
        height: '100%', color: colors.textSecondary,
      }}>
        <Globe size={48} style={{ opacity: 0.3, marginBottom: 16 }} />
        <div style={{ fontSize: 14, marginBottom: 4 }}>WebSocket Connection</div>
        <div style={{ fontSize: 12, color: colors.textTertiary }}>Connect to WebSocket servers</div>
      </div>
    );
  };

  // macOS 原生红绿灯是固定物理尺寸（不随 webContents.setZoomFactor 缩放），
  // 而自绘标题栏的 28px 高 / 84px 左内边距会随页面缩放一起放大缩小：
  // 缩放 <100% 时标题栏比红绿灯还矮（70% 时 19.6px，红绿灯下沿溢出到下一行），
  // >100% 时红绿灯偏上、预留空洞变大。原生红绿灯模式下按缩放反算标题栏的
  // CSS 尺寸，让物理高度恒为 28px、左预留恒为 84px，红绿灯始终垂直居中。
  const nativeMacTitleBar = isElectronShell && windowChromeMode(caps, isMac) === 'native-traffic-lights';
  const nativeTitleBarZoom = nativeMacTitleBar ? Math.min(2, Math.max(0.5, zoom / 100)) : 1;

  // Render
  return (
    <div style={{ ...styles.container, ...(isElectronShell ? null : { zoom: `${zoom / 100}` }) }}>
      <OverlayRoot />
      {/* 导入文件输入(隐藏)+ 全局 toast */}
      <input ref={fileInputRef} type="file" accept=".json,application/json" style={{ display: 'none' }} onChange={onImportFile} />
      {toastMsg && (
        <div data-testid="app-toast" role="status" style={{ position: 'fixed', bottom: 44, left: '50%', transform: 'translateX(-50%)', zIndex: 99998, backgroundColor: colors.surface, border: `1px solid ${colors.border}`, borderRadius: 8, padding: '8px 16px', fontSize: 13, color: colors.text, boxShadow: '0 4px 16px rgba(0,0,0,0.25)', fontFamily: 'system-ui,sans-serif' }}>
          {toastMsg}
        </div>
      )}
      {/* Loading screen when API is not ready in browser mode */}
      {!apiReady && !window.electronAPI && !authError && (
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', height: '100%', gap: 16 }}>
          <Activity size={48} style={{ color: colors.primary, animation: 'pulse 1.5s infinite' }} />
          <div style={{ fontSize: 14, color: colors.textSecondary }}>Connecting to WebBridge...</div>
          <div style={{ fontSize: 11, color: colors.textTertiary }}>ws://localhost:9382</div>
        </div>
      )}

      {/* Auth screen - browser mode requires explicitly entering the token */}
      {authError && !apiReady && (
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', height: '100%', gap: 16 }}>
          <div style={{ fontSize: 48 }}>🔒</div>
          <div style={{ fontSize: 18, fontWeight: 600, color: colors.text }}>WebBridge 认证</div>
          <div style={{ fontSize: 13, color: colors.textSecondary, textAlign: 'center', maxWidth: 360, lineHeight: 1.6 }}>
            {authError}
          </div>
          <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
            <input
              type="password"
              value={authTokenInput}
              onChange={(e) => setAuthTokenInput(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') connectBrowser(authTokenInput); }}
              placeholder="WebBridge token"
              autoFocus
              style={{ width: 240, padding: '6px 8px', fontSize: 12, backgroundColor: colors.bgSecondary, color: colors.text, border: `1px solid ${colors.border}`, borderRadius: 4, outline: 'none' }}
            />
            <button
              type="button"
              onClick={() => connectBrowser(authTokenInput)}
              style={{ ...styles.button, height: 30, padding: '0 12px', fontSize: 12 }}
            >
              连接
            </button>
          </div>
          <div style={{ fontSize: 11, color: colors.textTertiary, marginTop: 4 }}>
            Token 不再放入 URL；请在设置 → WebBridge 查看/重置后手动输入。
          </div>
        </div>
      )}

      {/* Title Bar — macOS 全屏时收起（红绿灯与原生标题栏由系统接管） */}
      <div
        aria-hidden={!titleBarVisible}
        style={{
          ...styles.titleBar,
          ...(nativeMacTitleBar
            ? {
                height: ui.titleBarHeight / nativeTitleBarZoom,
                minHeight: ui.titleBarHeight / nativeTitleBarZoom,
                padding: `0 ${16 / nativeTitleBarZoom}px 0 ${ui.titleBarPaddingLeft / nativeTitleBarZoom}px`,
                borderBottomWidth: 1 / nativeTitleBarZoom,
              }
            : { padding: isMac ? `0 16px 0 ${ui.titleBarPaddingLeft}px` : '0 16px' }),
          ...(titleBarVisible ? {} : { height: 0, minHeight: 0, padding: 0, borderBottom: 'none', overflow: 'hidden' }),
        }}
      >
        {!isMac && (
        <div style={{ ...styles.logo, fontSize: isMac ? 13 : undefined }}>
          <Activity size={16} style={{ color: colors.primary }} />
          <span>SeeleLink</span>
        </div>
        )}
        
        {inWindowMenu && (
        <div style={{ ...styles.menuBar, marginLeft: 24 }} role="menubar">
          <div style={{ position: 'relative' }}>
            <button role="menuitem" aria-haspopup="true" aria-expanded={fileMenuOpen ? "true" : "false"} style={{ ...styles.menuItem, backgroundColor: fileMenuOpen ? colors.bgHover : 'transparent' }} onClick={(e) => { e.stopPropagation(); setFileMenuOpen(!fileMenuOpen); setEditMenuOpen(false); setViewMenuOpen(false); setHelpMenuOpen(false); }}>File</button>
            {fileMenuOpen && (
              <div role="menu" style={{ position: 'absolute', top: '100%', left: 0, backgroundColor: colors.surface, border: `1px solid ${colors.border}`, borderRadius: 6, padding: 4, minWidth: 200, zIndex: 1000, boxShadow: '0 4px 16px rgba(0,0,0,0.15)' }}>
                <MenuButton label="New Connection" shortcut="Ctrl+N" icon={<Plus size={14} style={{ verticalAlign: 'middle' }} />} onClick={() => { openNewConnection(); setFileMenuOpen(false); }} />
                <MenuButton label="Import Connections..." icon={<Folder size={14} style={{ verticalAlign: 'middle' }} />} onClick={() => { setFileMenuOpen(false); fileInputRef.current?.click(); }} />
                <MenuButton label="Export Connections..." icon={<FileText size={14} style={{ verticalAlign: 'middle' }} />} onClick={exportConnections} />
                <div style={{ height: 1, backgroundColor: colors.border, margin: '4px 0' }} />
                <MenuButton label="Exit" shortcut="Alt+F4" icon={<LogOut size={14} style={{ verticalAlign: 'middle' }} />} onClick={() => window.electronAPI?.appQuit?.()} />
              </div>
            )}
          </div>

          <div style={{ position: 'relative' }}>
            <button role="menuitem" aria-haspopup="true" aria-expanded={editMenuOpen ? "true" : "false"} style={{ ...styles.menuItem, backgroundColor: editMenuOpen ? colors.bgHover : 'transparent' }} onClick={(e) => { e.stopPropagation(); setEditMenuOpen(!editMenuOpen); setFileMenuOpen(false); setViewMenuOpen(false); setHelpMenuOpen(false); }}>Edit</button>
            {editMenuOpen && (
              <div role="menu" style={{ position: 'absolute', top: '100%', left: 0, backgroundColor: colors.surface, border: `1px solid ${colors.border}`, borderRadius: 6, padding: 4, minWidth: 180, zIndex: 1000, boxShadow: '0 4px 16px rgba(0,0,0,0.15)' }}>
                <MenuButton label="Copy" shortcut="Ctrl+C" onClick={() => { editCopy(); setEditMenuOpen(false); }} />
                <MenuButton label="Paste" shortcut="Ctrl+V" onClick={() => { editPaste(); setEditMenuOpen(false); }} />
                <div style={{ height: 1, backgroundColor: colors.border, margin: '4px 0' }} />
                <MenuButton label="Select All" shortcut="Ctrl+A" onClick={() => { editSelectAll(); setEditMenuOpen(false); }} />
              </div>
            )}
          </div>

          <div style={{ position: 'relative' }}>
            <button role="menuitem" aria-haspopup="true" aria-expanded={viewMenuOpen ? "true" : "false"} style={{ ...styles.menuItem, backgroundColor: viewMenuOpen ? colors.bgHover : 'transparent' }} onClick={(e) => { e.stopPropagation(); setViewMenuOpen(!viewMenuOpen); setFileMenuOpen(false); setEditMenuOpen(false); setHelpMenuOpen(false); }}>View</button>
            {viewMenuOpen && (
              <div role="menu" style={{ position: 'absolute', top: '100%', left: 0, backgroundColor: colors.surface, border: `1px solid ${colors.border}`, borderRadius: 6, padding: 4, minWidth: 180, zIndex: 1000, boxShadow: '0 4px 16px rgba(0,0,0,0.15)' }}>
                <MenuButton label="Settings" onClick={() => { setActiveTab('settings'); setViewMenuOpen(false); }} />
              </div>
            )}
          </div>

          <div style={{ position: 'relative' }}>
            <button role="menuitem" aria-haspopup="true" aria-expanded={helpMenuOpen ? "true" : "false"} style={{ ...styles.menuItem, backgroundColor: helpMenuOpen ? colors.bgHover : 'transparent' }} onClick={(e) => { e.stopPropagation(); setHelpMenuOpen(!helpMenuOpen); setFileMenuOpen(false); setEditMenuOpen(false); setViewMenuOpen(false); }}>Help</button>
            {helpMenuOpen && (
              <div role="menu" style={{ position: 'absolute', top: '100%', left: 0, backgroundColor: colors.surface, border: `1px solid ${colors.border}`, borderRadius: 6, padding: 4, minWidth: 180, zIndex: 1000, boxShadow: '0 4px 16px rgba(0,0,0,0.15)' }}>
                <MenuButton label="Documentation" onClick={() => { setHelpMenuOpen(false); showToast('文档见项目 docs/ 目录,入口 README.md'); }} />
                <MenuButton label="Report Issue" onClick={() => { setHelpMenuOpen(false); showToast('请在 Gitee 仓库提 Issue:gitee.com/OoMeioO/seelelink'); }} />
                <div style={{ height: 1, backgroundColor: colors.border, margin: '4px 0' }} />
                <MenuButton label="About SeeleLink" icon={<Info size={14} style={{ verticalAlign: 'middle' }} />} onClick={() => { setHelpMenuOpen(false); showToast(`SeeleLink v${appVersion || '—'} — 统一连接工具:SSH/Serial/PS/Bash/WS/ADB/IR`); }} />
              </div>
            )}
          </div>
        </div>
        )}
        
        <div style={{ flex: 1 }} />

        {/* Design Theme gallery trigger — macOS 移到底部状态栏，标题栏只留红绿灯；Omni 移入设置 → 外观 */}
        {!isMac && !isOmni && (
        <button
          onClick={() => setShowGallery(true)}
          title="主题画廊"
          style={{
            display: 'flex', alignItems: 'center', gap: 8, marginRight: 8,
            padding: '3px 10px 3px 8px', minHeight: 28, borderRadius: theme.radius.sm,
            background: colors.bgHover, border: `1px solid ${colors.border}`,
            color: colors.textSecondary, cursor: 'pointer', fontSize: 11,
            ...({ WebkitAppRegion: 'no-drag' } as React.CSSProperties),
          }}
        >
          <span style={{ display: 'flex', gap: 3, marginRight: 2 }}>
            {(designTheme?.swatches || ['#4A9EFF', '#4CAF50', '#F5A623']).map((c, i) => (
              <span key={i} style={{ width: 7, height: 7, borderRadius: '50%', backgroundColor: c, border: '1px solid rgba(128,128,128,0.4)', display: 'inline-block' }} />
            ))}
          </span>
          <Palette size={12} />
          <span style={{ maxWidth: 90, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {designTheme?.name || 'Default'}
          </span>
        </button>
        )}

        {!isMac && !isOmni && <AdbStatus />}

        {customWindowControls && (
        <div style={{ display: 'flex', alignItems: 'center', gap: 4, ...({ WebkitAppRegion: 'no-drag' } as React.CSSProperties) }}>
          <button className="window-control-btn" onClick={() => window.electronAPI?.windowMinimize()} title="Minimize"><Minus size={16} /></button>
          <button className="window-control-btn" onClick={() => window.electronAPI?.windowMaximize()} title="Maximize"><Square size={14} /></button>
          <button className="window-control-btn close" onClick={() => window.electronAPI?.windowClose()} title="Close"><X size={16} /></button>
        </div>
        )}
      </div>

      {/* Protocol Tab Bar — Classic layout only (Omni hides protocol tabs) */}
      {!isOmni && (
      <div role="tablist" aria-label="Connection type" style={{
        display: 'flex', alignItems: 'center', gap: ui.tabPillGap,
        flexWrap: 'wrap',
        backgroundColor: colors.bgSecondary, borderBottom: `1px solid ${colors.border}`,
        padding: ui.tabBarPadding,
      }}>
        {visibleTabs.map(tab => {
          const Icon = tab.IconComponent;
          const isActive = activeTab === tab.id;
          return (
            <button
              role="tab"
              key={tab.id}
              data-nav-tab={tab.id}
              aria-selected={isActive ? "true" : "false"}
              onClick={() => setActiveTab(tab.id)}
              style={{
                display: 'inline-flex', alignItems: 'center', justifyContent: 'center', gap: 8,
                padding: ui.tabPillPadding, fontSize: 13, borderRadius: theme.radius.md,
                color: isActive ? colors.primary : colors.textSecondary,
                backgroundColor: isActive ? colors.primary + '1F' : 'transparent',
                border: `1px solid ${isActive ? colors.primary + '55' : 'transparent'}`,
                cursor: 'pointer', height: ui.tabPillHeight, whiteSpace: 'nowrap' as const,
                boxShadow: isActive ? `inset 0 1px 0 ${colors.primary + '22'}` : 'none',
                fontWeight: isActive ? 600 : 400,
              }}
            >
              <Icon size={15} color={isActive ? colors.primary : colors.textSecondary} />
              <span style={{ lineHeight: 1 }}>{tab.label}</span>
            </button>
          );
        })}
      </div>
      )}

      {/* Main Content */}
      <DeviceProvider>
      {isOmni && (
        <GlobalBar
          viewName={currentViewName}
          onGoHome={() => setActiveView('home')}
          sidebarMode={isNarrow ? (narrowDrawerOpen ? 'expanded' : 'icons') : sidebarMode}
          onToggleSidebar={handleToggleSidebar}
          onOpenPalette={() => useUiStore.getState().setPaletteOpen(true)}
          onNewConnection={openProtocolPicker}
          showNewConnection={!omniSettingsView}
          onOpenSettings={() => goTool('settings')}
          platform={caps?.os || window.electronAPI?.platform || ''}
          compact={isNarrow}
        />
      )}
      <div style={{ ...styles.content, ...(isOmni ? { position: 'relative' as const } : null) }}>
        {/* Omni v4.3 left sidebar: 8 domain icons (SSH + 终端 separated) + domain detail panel.
            Settings views do not render the app sidebar (settings nav owns the left column). */}
        {isOmni && !omniSettingsView && (
          <>
          {isNarrow && narrowDrawerOpen && (
            <div
              data-testid="library-drawer-backdrop"
              onClick={() => setNarrowDrawerOpen(false)}
              style={{
                position: 'absolute',
                inset: 0,
                zIndex: 25,
                backgroundColor: 'var(--overlay, rgba(6, 7, 9, 0.6))',
              }}
            />
          )}
          {!effectiveSidebarCollapsed && (
          <LibrarySidebar
            mode={isNarrow ? 'expanded' : (sidebarMode === 'icons' ? 'icons' : 'expanded')}
            homeOverview={isOmni && activeView === 'home'}
            selectedDomain={selectedDomain}
            onSelectDomain={handleSelectDomain}
            connections={savedConns}
            sessions={sessions}
            activeKey={activeKey}
            onOpenConnection={openConnection}
            onActivateSession={activateSession}
            onDeleteConnection={deleteConnection}
            onEditConnection={openEditConnection}
            onCloneConnection={(conn) => { void cloneConnection(conn); }}
            onCopyEndpoint={copyConnectionEndpoint}
            onDisconnectConnection={disconnectConnection}
            onReconnectConnection={reconnectConnection}
            onRunPresetWithConnection={runPresetWithConnection}
            onOpenInSplit={openConnectionInSplit}
            onExportLog={exportConnectionLog}
            onNewConnection={openProtocolPicker}
            onNewSsh={() => openConnectionForm('ssh')}
            onNewWebsocket={() => openConnectionForm('websocket')}
            onNewFtp={() => openConnectionForm('ftp')}
            onOpenLocalShell={openLocalShell}
            serialPorts={availableComPorts}
            serialBaud={serialBaud}
            onSerialBaudChange={setSerialBaud}
            onRefreshSerial={refreshSerialPorts}
            onConnectSerial={openSerialPort}
            onConnectNetSerial={openNetSerialSession}
            onOpenNetSerialPage={() => { setLibraryFilter('netserial'); goTool('netserial'); }}
            onConnectAndroid={connectAndroidFromLibrary}
            onOpenAndroidPage={() => { setLibraryFilter('android'); goTool('android'); }}
            irData={irData}
            onRefreshIr={refreshIrFromLibrary}
            onOpenIrDevice={openIrSession}
            onOpenIrBoard={openIrBoard}
            onOpenIrPage={() => { setLibraryFilter('ir'); goTool('ir'); }}
            onOpenIrLibrary={() => goTool('ir-library')}
            onOpenDevicePage={() => { setLibraryFilter('device'); goTool('device'); }}
            onOpenFtpPage={() => {
              setLibraryFilter('ftp');
              setActiveTab('ftp');
              if (isOmni) setActiveView({ kind: 'tool', id: 'ftp' });
            }}
            overlay={isNarrow && narrowDrawerOpen}
            platform={caps?.os || window.electronAPI?.platform || ''}
            caps={caps}
            isMac={isMac}
          />
          )}
          </>
        )}

        {/* 全局左栏:会话型/资源型页面显示(SSH/FTP 连接列表、Android 设备面板、IR 设备、ADB 隧道),全屏页(settings/logs/presets)隐藏（经典布局） */}
        {!isOmni && !['settings', 'logs', 'presets'].includes(activeTab) && (
          <div style={styles.sidebar}>
            {activeTab === 'device' ? (
              <DeviceSidebar />
            ) : activeTab === 'netserial' ? (
              <NetSerialSidebar
                sessions={netSerialSessions}
                activeKey={activeKey}
                onConnect={openNetSerialSession}
                onDisconnect={disconnectNetSerialByConnId}
                onActivate={wsActivate}
              />
            ) : activeTab === 'android' ? (
              <AndroidDeviceSidebar />
            ) : activeTab === 'ir' ? (
              <IRDeviceSidebar
                irData={irData}
                onIrDataChange={(data) => { setIrData(data); window.electronAPI?.irSave(data); }}
                activeView={irView}
                onNavigate={setIrView}
                onOpenDevice={openIrSession}
                onOpenBoard={openIrBoard}
              />
            ) : (
              <>
            <div style={{ ...styles.sidebarHeader, padding: '0 16px' }}>
              <span style={styles.sidebarTitle}>{activeTab.toUpperCase()}</span>
              <button data-testid="classic-new-connection" style={styles.buttonAdd} onClick={() => setShowModal(true)} title="新建连接"><Plus size={14} /></button>
            </div>

            {/* Serial:列出全部 COM 口(不做 IR 过滤),点击自动探测波特率后打开 */}
            {activeTab === 'serial' && (
              <div style={{ borderBottom: `1px solid ${colors.border}`, padding: '4px 0 6px' }}>
                <div style={{ padding: '4px 16px', fontSize: 10, color: colors.textTertiary, letterSpacing: '0.5px', textTransform: 'uppercase', display: 'flex', alignItems: 'center', gap: 6 }}>
                  <Cable size={11} style={{ verticalAlign: 'middle' }} /> 可用串口 ({availableComPorts.length})
                  <select
                    data-testid="classic-serial-baud"
                    aria-label="串口波特率"
                    title="连接波特率（显式选择，不再自动探测）"
                    value={serialBaud}
                    onChange={e => setSerialBaud(e.target.value)}
                    style={{ marginLeft: 'auto', fontSize: 10, color: colors.textSecondary, backgroundColor: colors.bg, border: `1px solid ${colors.border}`, borderRadius: 4, padding: '1px 2px' }}
                  >
                    {serialBaudOptions(serialBaud).map(b => <option key={b} value={b}>{b}</option>)}
                  </select>
                </div>
                {availableComPorts.length === 0 ? (
                  <div style={{ padding: '2px 16px 4px', fontSize: 11, color: colors.textTertiary }}>未检测到串口设备</div>
                ) : availableComPorts.map(p => {
                  const opened = sessions.some(s => s.kind === 'serial' && s.conn?.serialPort === p.path);
                  return (
                    <div
                      key={p.path}
                      data-testid={`classic-serial-${p.path}`}
                      data-serial-location-id={p.locationId || ''}
                      onClick={() => openSerialPort(p.path)}
                      title={`${serialPortOptionLabel(p)} · ${serialBaud} 8N1`}
                      style={{ display: 'flex', alignItems: 'center', gap: 8, margin: '2px 8px', padding: '6px 10px', cursor: 'pointer', borderRadius: theme.radius.md }}
                      onMouseEnter={e => { e.currentTarget.style.backgroundColor = colors.bgHover; }}
                      onMouseLeave={e => { e.currentTarget.style.backgroundColor = 'transparent'; }}
                    >
                      <Cable size={13} style={{ color: opened ? colors.success : colors.primary, flexShrink: 0 }} />
                      <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: 12, color: colors.text }}>{p.path}</span>
                      <span style={{ fontSize: 10, color: colors.textTertiary, flexShrink: 0 }}>{p.manufacturer || (p.locationId ? '@' + p.locationId : '串口')}</span>
                    </div>
                  );
                })}
              </div>
            )}

            <div style={{ padding: '8px 12px', borderBottom: `1px solid ${colors.border}` }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, backgroundColor: colors.bg, border: `1px solid ${colors.border}`, borderRadius: 4, padding: '4px 8px' }}>
                <Search size={14} style={{ color: colors.textTertiary }} />
                <input data-testid="classic-search-input" ref={searchInputRef} type="text" placeholder="Search..." value={searchQuery} onChange={e => setSearchQuery(e.target.value)} style={{ flex: 1, border: 'none', background: 'transparent', outline: 'none', fontSize: 12, color: colors.text }} />
              </div>
            </div>
            <div style={styles.sidebarContent}>
              {activeTabConns.length === 0 ? (
                <div style={{ padding: '20px 16px', textAlign: 'center' as const }}>
                  <div style={{ fontSize: 12, color: colors.textTertiary, marginBottom: 12 }}>{searchQuery ? 'No matches found' : 'No connections'}</div>
                  <button data-testid="classic-empty-new-connection" style={{ ...styles.button, width: '100%', justifyContent: 'center', display: 'flex', alignItems: 'center', gap: 6 }} onClick={() => activeTab === 'ftp' ? openBlankFtpTab() : setShowModal(true)}><Plus size={14} style={{ verticalAlign: 'middle' }} /> 新建连接</button>
                </div>
              ) : (
                <div role="list">
                  {activeTabConns.map(conn => {
                      const isActive = sessions.some(s => s.conn?.id === conn.id && s.key === activeKey);
                      const isConnected = isActive;
                      return (
                        <div role="listitem" data-testid={`classic-conn-${conn.id}`} key={conn.id} onClick={() => openConnection(conn)}
                          className="fade-up"
                          style={{
                            display: 'flex', alignItems: 'center', gap: 10, margin: '2px 8px',
                            padding: '8px 10px', cursor: 'pointer', borderRadius: theme.radius.md,
                            backgroundColor: isActive ? colors.bgSelected : 'transparent',
                            border: `1px solid ${isActive ? colors.primary + '40' : 'transparent'}`,
                            transition: 'background-color 0.12s, border-color 0.12s',
                          }}
                          onMouseEnter={e => { if (!isActive) e.currentTarget.style.backgroundColor = colors.bgHover; }}
                          onMouseLeave={e => { if (!isActive) e.currentTarget.style.backgroundColor = 'transparent'; }}
                        >
                          <div style={{
                            width: 8, height: 8, borderRadius: '50%', flexShrink: 0,
                            backgroundColor: isConnected ? colors.success : (isActive ? colors.primary : colors.textTertiary),
                            boxShadow: isConnected ? `0 0 6px ${colors.success}aa` : 'none',
                          }} />
                          <span style={{ flex: 1, fontSize: 13, color: colors.text, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' as const }}>{conn.name}</span>
                          <button data-testid={`classic-conn-delete-${conn.id}`} aria-label="Delete connection"
                            onClick={e => { e.stopPropagation(); deleteConnection(conn.id); }}
                            style={{
                              width: 20, height: 20, border: 'none', borderRadius: theme.radius.sm,
                              backgroundColor: 'transparent', color: colors.textTertiary, cursor: 'pointer',
                              display: 'flex', alignItems: 'center', justifyContent: 'center', opacity: 0.45,
                            }}
                            onMouseEnter={e => e.currentTarget.style.opacity = '1'}
                            onMouseLeave={e => e.currentTarget.style.opacity = '0.45'}
                          ><X size={12} style={{ verticalAlign: 'middle' }} /></button>
                        </div>
                      );
                    })}
                </div>
              )}
            </div>
            </>
            )}
          </div>
        )}

        {/* Main Area */}
        <div style={{ ...styles.mainArea, ...(isOmni ? { position: 'relative' as const } : {}) }}>
          {/* Omni 跨协议会话标签栏（高 40/36；无会话时整条隐藏） */}
          {isOmni && sessions.length > 0 && (
            <SessionTabs
              sessions={sessions}
              activeKey={activeKey}
              netSerialStatuses={netSerialStatuses}
              sessionStatuses={sessionStatuses}
              unread={unreadMap}
              onActivate={activateSession}
              onClose={closeGlobalSession}
              platform={caps?.os || window.electronAPI?.platform || ''}
            />
          )}

          {/* 经典布局:统一会话标签栏(保留原 DOM/data-session-key) */}
          {!isOmni && SESSION_PAGES.includes(activeTab) && sessions.length > 0 && (
            <div style={{ ...styles.tabBar, padding: '0 12px', minHeight: 40, overflowX: 'auto' as const, overflowY: 'hidden' as const }}>
              {sessions.map(sess => {
                const isActive = activeKey === sess.key;
                const Icon = SESSION_ICON[sess.kind];
                return (
                  <div
                    key={sess.key}
                    data-session-key={sess.key}
                    onClick={() => activateSession(sess)}
                    onMouseEnter={e => { if (!isActive) e.currentTarget.style.backgroundColor = colors.bgHover; }}
                    onMouseLeave={e => { if (!isActive) e.currentTarget.style.backgroundColor = 'transparent'; }}
                    style={{
                      display: 'flex', alignItems: 'center', gap: 8,
                      padding: '8px 14px', fontSize: 12,
                      color: isActive ? colors.text : colors.textSecondary,
                      borderBottom: isActive ? `2px solid ${colors.primary}` : '2px solid transparent',
                      cursor: 'pointer', whiteSpace: 'nowrap', height: 40,
                      backgroundColor: isActive ? colors.bg : 'transparent',
                      transition: 'background-color 0.1s, color 0.1s',
                    }}
                  >
                    <Icon size={13} style={{ verticalAlign: 'middle', opacity: 0.8, flexShrink: 0 }} />
                    <span>{sess.title}</span>
                    <span
                      onClick={e => { e.stopPropagation(); closeGlobalSession(sess); }}
                      style={{ width: 14, height: 14, borderRadius: 4, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 9, flexShrink: 0 }}
                    ><X size={12} style={{ verticalAlign: 'middle' }} /></span>
                  </div>
                );
              })}
            </div>
          )}

          {/* N2 SessionArea：单/双窗格 + 窗格头。外层结构在所有布局/视图下固定，
              避免 TerminalPanel 等 keep-alive 子树在 activeView/布局切换时被重挂载
              （MED-R1：不重复 connect、保留终端历史）。 */}
          <SessionArea
            panes={sessionPanes}
            sessionsByKey={sessionMap}
            activeKey={activeKey}
            split={splitActive}
            followEnabled={followEnabled}
            inspectorOpen={inspectorVisible}
            onActivatePane={(key) => {
              const s = sessionMap.get(key);
              if (s) activateSession(s);
            }}
            onClosePane={(key) => {
              const s = sessionMap.get(key);
              if (s) closeGlobalSession(s);
            }}
            onToggleSplit={toggleSplit}
            onToggleInspector={toggleInspectorFromPalette}
            onToggleFollow={() => { void toggleFollowPath(); }}
            onOpenIrLibrary={() => goTool('ir-library')}
            style={inspectorVisible ? (isNarrow ? undefined : { marginRight: ui.inspectorWidth }) : undefined}
          >
          {/* Tailnet 串口：经典布局保留顶部状态栏；Omni 下状态/错误/重连/日志迁入窗格头 + Inspector */}
          {!isOmni && activeTab === 'netserial' && activeNetSerialSession && (
            <NetSerialStatusBar
              key="netserial-status-bar"
              session={activeNetSerialSession}
              onClose={() => closeGlobalSession(activeNetSerialSession)}
            />
          )}

          {/* TerminalPanel is ALWAYS mounted — hidden via display:none when viewing other tabs */}
          <div key="terminal-panel-host" style={{ ...styles.terminalContainer, display: ['android', 'ftp', 'ir', 'presets', 'logs', 'settings', 'device', 'adb-bridge'].includes(activeTab) || (activeTab === 'netserial' && !activeNetSerialSession) || (activeTab === 'websocket' && connTabs.length === 0) ? 'none' : undefined }}>
            <TerminalPanel
              connTabs={connTabs}
              activeConnTabId={activeConnTabId}
              visibleTabIds={splitActive ? splitPaneKeys : undefined}
              showSerialPresets={!isOmni}
              onTerminalOutput={markTerminalOutput}
              onTerminalReady={(tabId, connId, connType) => {
                // Kept for external notification; IPC routing is internal to TerminalPanel
              }}
              onRetrySession={(tabId) => {
                const sess = sessions.find(s => s.key === tabId) || null;
                reconnectSession(sess);
              }}
              onEditSession={(tabId) => {
                const sess = sessions.find(s => s.key === tabId);
                if (sess?.conn) openEditConnection(sess.conn);
              }}
            />
          </div>

          {/* SSH 路径跟随文件面板：经典布局保留；Omni 下迁入 Inspector「文件」页签 */}
          {!isOmni && followEnabled && activeSshTab && (
            <div key="ssh-follow-panel" data-testid="ssh-follow-panel" style={{ width: 272, flexShrink: 0, borderLeft: `1px solid ${colors.border}`, background: colors.bgSecondary, display: 'flex', flexDirection: 'column', minWidth: 0 }}>
              <div style={{ padding: '8px 10px', borderBottom: `1px solid ${colors.border}`, fontSize: 12, fontWeight: 600, color: colors.textSecondary, display: 'flex', alignItems: 'center', gap: 6 }}>
                <Folder size={13} style={{ verticalAlign: 'middle' }} /> 文件(跟随)
                <button title="刷新" data-testid="ssh-follow-refresh" onClick={() => refreshFollowDir(activeSshTab.connId)} style={{ marginLeft: 'auto', background: 'transparent', border: 'none', color: colors.textSecondary, cursor: 'pointer', display: 'inline-flex' }}><RefreshCw size={13} /></button>
                <button title="上层" data-testid="ssh-follow-up" onClick={() => window.electronAPI?.sshFollowCd?.(activeSshTab.connId, '..')} style={{ background: 'transparent', border: 'none', color: colors.textSecondary, cursor: 'pointer', display: 'inline-flex' }}><RotateCcw size={13} /></button>
              </div>
              <div data-testid="ssh-follow-path" style={{ padding: '4px 10px', fontSize: 11, color: colors.textTertiary, borderBottom: `1px solid ${colors.border}`, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' as const }} title={sshFollow?.path || '/'}>{sshFollow?.path || '/'}</div>
              <div style={{ flex: 1, overflow: 'auto', padding: 6 }}>
                {sshFollow?.error ? (
                  <div style={{ fontSize: 11, color: colors.error, padding: 8 }}>{sshFollow.error}</div>
                ) : !sshFollow || !sshFollow.entries ? (
                  <div style={{ fontSize: 11, color: colors.textTertiary, padding: 8 }}>在终端里 cd 切换目录会跟随显示;或点刷新立即加载当前目录</div>
                ) : sshFollow.entries.length === 0 ? (
                  <div style={{ fontSize: 11, color: colors.textTertiary, padding: 8 }}>目录为空</div>
                ) : sshFollow.entries.map(it => (
                  <div key={it.name} data-testid={`ssh-follow-item-${it.name}`} onClick={() => it.type === 'dir' && window.electronAPI?.sshFollowCd?.(activeSshTab.connId, it.name)}
                    style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '6px 8px', borderRadius: 4, cursor: it.type === 'dir' ? 'pointer' : 'default', borderBottom: `1px solid ${colors.border}`, background: 'transparent' }}
                    onMouseEnter={e => { if (it.type === 'dir') e.currentTarget.style.backgroundColor = colors.bgHover; }}
                    onMouseLeave={e => { e.currentTarget.style.backgroundColor = 'transparent'; }}>
                    {it.type === 'dir'
                      ? <Folder size={14} style={{ color: colors.primary, flexShrink: 0 }} />
                      : <FileText size={14} style={{ color: colors.textSecondary, flexShrink: 0 }} />}
                    <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: 12 }} title={it.name}>{it.name}</span>
                    {it.type === 'file' && <span style={{ fontSize: 11, color: colors.textTertiary, flexShrink: 0 }}>{it.size >= 1048576 ? (it.size / 1048576).toFixed(1) + 'M' : Math.max(1, Math.round(it.size / 1024)) + 'K'}</span>}
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Settings 按需渲染(状态都在 App 层,卸载不丢东西) */}
          {activeTab === 'settings' && renderSettings()}

          {/* 会话型页面 keep-alive:常驻挂载,只切 display,与终端面板一致。
              切页不卸载组件 → FTP 不会在切走时断开(下载继续跑、目录/历史/
              传输进度保留),Android/IR/预设/日志的页面状态也原样保留。 */}
          <div key="keep-alive-android" style={keepAliveStyle(activeTab === 'android')}>
            <AndroidPage visible={activeTab === 'android'} showQuickKeys={!isOmni} />
          </div>
          <div key="keep-alive-ftp" style={keepAliveStyle(activeTab === 'ftp')}>
            {ftpSessions.length === 0 ? (
              <div data-testid="ftp-page" style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', height: '100%', gap: 10, color: colors.textTertiary }}>
                <Folder size={40} style={{ opacity: 0.3 }} />
                <div style={{ fontSize: 13 }}>左侧选择已保存的 FTP 连接打开,或点左侧"+"新建 FTP 会话</div>
                <div style={{ fontSize: 11, opacity: 0.7 }}>可同时打开多个 FTP,标签栏切换(会话标签在顶部)</div>
              </div>
            ) : (
              <div style={{ flex: 1, minHeight: 0, position: 'relative' }}>
                {ftpSessions.map(tab => (
                  // display 用 block 而不是 flex:FtpPage 根节点是 flex 容器,若父级也是 flex,
                  // 它会变成 flex item 按 max-content 收缩,不撑满主区域(缩放后布局视口变宽时
                  // 右侧会空出一大块)。block 下根节点 width:auto = 100%,与其它页面一致。
                  <div key={tab.key} style={{ position: 'absolute', inset: 0, display: tab.key === activeFtpTabId ? 'block' : 'none' }}>
                    <FtpPage key={tab.key} connId={tab.connId} prefill={tab.conn} autoConnect />
                  </div>
                ))}
              </div>
            )}
          </div>
          <div key="keep-alive-device" style={keepAliveStyle(activeTab === 'device')}>
            <DevicePage visible={activeTab === 'device'} />
          </div>
          <div key="keep-alive-netserial" style={keepAliveStyle(activeTab === 'netserial' && !activeNetSerialSession)}>
            <NetSerialPage
              sessions={netSerialSessions}
              activeKey={activeKey}
              visible={activeTab === 'netserial' && !activeNetSerialSession}
              onConnect={openNetSerialSession}
              onDisconnect={disconnectNetSerialByConnId}
              onActivate={wsActivate}
            />
          </div>
          <div key="keep-alive-ir" style={keepAliveStyle(activeTab === 'ir')}>
            <IRPage irData={irData} onIrDataChange={(data) => {
              setIrData(data);
              window.electronAPI?.irSave(data);
            }} view={irView} />
          </div>
          {!isOmni && (
            <div key="keep-alive-presets" style={keepAliveStyle(activeTab === 'presets')}>
              <PresetPage onOpenLogs={() => setActiveTab('logs')} />
            </div>
          )}
          {!isOmni && (
            <div key="keep-alive-logs" style={keepAliveStyle(activeTab === 'logs')}>
              <LogSessionsPage key="logs-page" />
            </div>
          )}
          {activeTab === 'websocket' && connTabs.length === 0 && renderProtocolPage('websocket')}
          {!['settings', 'android', 'ftp', 'device', 'ir', 'presets', 'logs', 'netserial', 'adb-bridge'].includes(activeTab) && !(activeTab === 'websocket' && connTabs.length === 0) && connTabs.length === 0 && renderEmptyContent()}
          </SessionArea>

          {/* N2 Omni 检查器（右侧 304/288；仅活动会话时显示，可折叠） */}
          {inspectorVisible && inspectorSession && (
            <div
              data-omni-inspector-host="1"
              data-inspector-overlay={isNarrow ? 'true' : 'false'}
              style={{
                position: 'absolute',
                top: ui.sessionTabBarHeight,
                right: 0,
                bottom: 0,
                zIndex: 4,
                display: 'flex',
                ...(isNarrow ? { boxShadow: 'var(--shadow-md)' } : null),
              }}
            >
              <Inspector
                session={inspectorSession}
                meta={connectionMeta}
                groups={connectionGroups}
                netSerialStatuses={netSerialStatuses}
                netSerialConfig={netSerialConfig}
                activeTab={inspectorTab}
                onTabChange={setInspectorTab}
                onClose={() => useUiStore.getState().setInspectorOpen(false)}
                onDisconnect={() => {
                  closeGlobalSession(inspectorSession);
                  showToast(`已断开：${inspectorSession.title}`);
                }}
                onReconnect={() => reconnectSession(inspectorSession)}
                onCopyEndpoint={() => {
                  const ep = inspectorSession.conn ? connectionEndpoint(inspectorSession.conn) : inspectorSession.title;
                  navigator.clipboard?.writeText(ep).then(() => showToast('已复制端点')).catch(() => showToast('复制失败'));
                }}
                onCopySshCommand={() => { void copySshCommandFromPalette(); }}
                followEnabled={followEnabled}
                followPath={sshFollow?.path}
                followEntries={sshFollow?.entries}
                followError={sshFollow?.error}
                onToggleFollow={() => { void toggleFollowPath(); }}
                onRefreshFollow={() => { if (inspectorSession.conn) void refreshFollowDir(inspectorSession.connId); }}
                onFollowUp={() => { void window.electronAPI?.sshFollowCd?.(inspectorSession.connId, '..'); }}
                onFollowCd={(dir) => { void window.electronAPI?.sshFollowCd?.(inspectorSession.connId, dir); }}
                logEnabled={logCfg?.enabled}
                logPath={logCfg?.path}
                onToggleSessionLog={() => {
                  if (!logCfg) return;
                  const next = { ...logCfg, enabled: !logCfg.enabled };
                  setLogCfg(next);
                  void window.electronAPI?.logSetConfig?.({ enabled: next.enabled, path: next.path || null });
                  showToast(next.enabled ? '会话日志已开启' : '会话日志已关闭');
                }}
                onOpenLogFolder={() => { void window.electronAPI?.logOpenFolder?.(null); }}
                recentActivity={[{ time: '当前', text: `会话：${inspectorSession.title}` }]}
              />
            </div>
          )}

          {/* Omni 首页（activeView === 'home'）：覆盖主区内容，保持现有页面 keep-alive */}
          {isOmni && activeView === 'home' && (
            <div
              data-omni-home-overlay="1"
              style={{
                position: 'absolute',
                left: 0,
                right: 0,
                bottom: 0,
                top: sessions.length > 0 ? ui.sessionTabBarHeight : 0,
                zIndex: 5,
                display: 'flex',
                flexDirection: 'column',
                backgroundColor: colors.bg,
                overflow: 'hidden',
              }}
            >
              <HomePage
                connections={savedConns}
                sessions={sessions}
                recentConnectionIds={recentConnectionIds}
                meta={connectionMeta}
                onOpenConnection={openConnection}
                onActivateSession={activateSession}
                onNewConnection={openProtocolPicker}
              />
            </div>
          )}
        </div>
      </div>
      </DeviceProvider>

      {/* Status Bar — Omni: 左 状态+端点+协议 / 右 N 个会话 · M 个连接（+ 日志记录中）；经典布局保持原样 */}
      {isOmni ? (
        <div data-testid="omni-status-bar" style={{ ...styles.statusBar, padding: '0 16px' }}>
          <span style={{ ...styles.statusItem, display: 'inline-flex', alignItems: 'center', gap: 6 }}>
            <span className={activeStatusDotClass} />
            {splitActive
              ? `${sessionPanes.length} 个活动会话`
              : (activeStatusPane ? activeStatusPane.statusLabel : '就绪')}
          </span>
          {!splitActive && activeStatusPane && (
            <>
              {activeStatusPane.endpoint && activeStatusPane.endpoint !== activeStatusPane.kindLabel && (
                <>
                  <span>•</span>
                  <span className="mono" style={styles.statusItem}>{activeStatusPane.endpoint}</span>
                </>
              )}
              <span>•</span>
              <span style={styles.statusItem}>{activeStatusPane.kindLabel}</span>
            </>
          )}
          <div style={{ flex: 1 }} />
          <span data-testid="status-session-count" style={styles.statusItem}>
            {sessions.length} 个会话 · {savedConns.length} 个连接
          </span>
          {logCfg?.enabled && sessions.length > 0 && (
            <>
              <span>•</span>
              <span data-testid="status-log-recording" style={{ ...styles.statusItem, color: 'var(--success, #5BC98B)', display: 'inline-flex', alignItems: 'center', gap: 4 }}>
                <span className="status-dot status-dot--ok" /> 日志记录中
              </span>
            </>
          )}
        </div>
      ) : (
      <div data-testid="classic-status-bar" style={{ ...styles.statusBar, padding: '0 16px' }}>
        <span style={styles.statusItem}>{currentTime}</span>
        <span>•</span>
        <span style={styles.statusItem}>UTF-8</span>
        <span>•</span>
        <span style={styles.statusItem}>{activeTab.toUpperCase()}</span>
        <span>•</span>
        <span style={{ ...styles.statusItem, color: hasConnectedTerminal ? colors.success : colors.textTertiary }}>● {globalStatusText}</span>
        <TransferIndicator onOpen={() => setActiveTab('ftp')} />
        {isMac && <AdbStatus />}
        <div style={{ flex: 1 }} />
        {isMac ? (
          <button
            type="button"
            onClick={() => setShowGallery(true)}
            title="主题画廊"
            style={{
              ...styles.statusItem, background: 'none', border: 'none', padding: '0 6px', minHeight: 24,
              display: 'inline-flex', alignItems: 'center', color: colors.textSecondary, fontSize: 'inherit', cursor: 'pointer',
            }}
          >
            {designTheme?.name || 'Default'}
          </button>
        ) : (
          <span style={styles.statusItem}>{designTheme?.name || 'Default'}</span>
        )}
        <span>•</span>
        <span style={styles.statusItem}>{zoom}%</span>
        <span>•</span>
        <span style={styles.statusItem}>{connTabs.length} tabs</span>
        <span>•</span>
        <span style={styles.statusItem}>{savedConns.length} connections</span>
      </div>
      )}

      {/* Design Theme Gallery */}
      {showGallery && (
        <DesignThemeGallery
          currentTheme={designTheme}
          onSelect={setDesignTheme}
          onClose={() => setShowGallery(false)}
        />
      )}

      {/* Modal */}
      {showModal && (
        <NewConnectionModal
          activeTab={newConnTab ?? activeTab}
          form={form}
          editing={editingConn}
          availableComPorts={availableComPorts}
          setAvailableComPorts={setAvailableComPorts}
          onSave={async (conn) => {
            if (!window.electronAPI) return;
            if (editingConn) {
              const merged: SavedConn = {
                ...editingConn,
                ...conn,
                id: editingConn.id,
                type: editingConn.type,
              };
              if (!conn.password) delete merged.password;
              else delete merged.passwordUnavailable;
              await window.electronAPI.saveConnection(merged);
              // Never keep plaintext passwords in renderer state/export.
              const nextForUi: SavedConn = { ...merged };
              delete nextForUi.password;
              if (conn.password) {
                delete nextForUi.passwordUnavailable;
                nextForUi.hasPassword = true;
              }
              setSavedConns(prev => prev.map(c => (c.id === nextForUi.id ? nextForUi : c)));
              showToast(`已保存连接：${merged.name}`);
            } else {
              await window.electronAPI.saveConnection(conn);
              const nextForUi: SavedConn = { ...conn };
              delete nextForUi.password;
              if (conn.password) {
                delete nextForUi.passwordUnavailable;
                nextForUi.hasPassword = true;
              }
              setSavedConns(prev => [...prev, nextForUi]);
            }
            setShowModal(false);
            setNewConnTab(null);
            setEditingConn(null);
            setForm({ name: '', host: '', port: '22', username: '', password: '', serialPort: '', baudRate: '115200', serialLocationId: '', serialAdapterLabel: '', url: 'ws://localhost:8080' });
          }}
          onClose={() => { setShowModal(false); setNewConnTab(null); setEditingConn(null); }}
        />
      )}

      {/* N1 协议选择面板（+ 新建连接 / ⌘N / 命令面板） */}
      <ProtocolPicker
        open={showProtocolPicker}
        onClose={() => setShowProtocolPicker(false)}
        onSelect={handleProtocolSelect}
        recentProtocols={recentProtocolsFromConnections(savedConns, recentConnectionIds)}
      />

      {/* N0 命令面板（⌘K）与快捷键速查（⌘/） */}
      <CommandPalette
        open={paletteOpen}
        onClose={() => useUiStore.getState().setPaletteOpen(false)}
        connections={savedConns}
        sessions={sessions}
        activeKey={activeKey}
        recentConnectionIds={recentConnectionIds}
        favoriteConnectionIds={favoriteConnectionIds}
        presets={palettePresets}
        actionContext={commandActionContext}
        platform={caps?.os || window.electronAPI?.platform || ''}
        themeName={designTheme?.name}
        nextThemeName={nextDesignTheme?.name}
        layoutPreset={layoutPreset}
        onOpenConnection={(conn) => {
          if (openConnection(conn)) showToast(`已打开连接：${conn.name}`);
        }}
        onActivateSession={(sess) => {
          activateSession(sess);
          showToast(`已切换到会话：${sess.title}`);
        }}
        onRunPreset={(preset) => {
          setActiveTab('presets');
          showToast(`已打开预设：${preset.name}`);
        }}
        onOpenInSplit={(row) => {
          openPaletteRowInSplit(row);
        }}
      />
      <ShortcutsSheet
        open={shortcutsOpen}
        onClose={() => useUiStore.getState().setShortcutsOpen(false)}
        platform={caps?.os || window.electronAPI?.platform || ''}
      />
    </div>
  );
}

function WebBridgeSettings() {
  const { theme, styles } = useTheme();
  const colors = theme.colors;
  const [wbEnabled, setWbEnabled] = React.useState(true);
  const [hasToken, setHasToken] = React.useState(false);
  const [tokenInput, setTokenInput] = React.useState<string>('');
  const [connectedIps, setConnectedIps] = React.useState<string[]>([]);
  const [lanIp, setLanIp] = React.useState<string>('');
  const [wbHost, setWbHost] = React.useState<string>('127.0.0.1');
  const [wbRemote, setWbRemote] = React.useState<boolean>(false);
  const [wbBindError, setWbBindError] = React.useState<string | null>(null);
  const [listening, setListening] = React.useState(false);
  const [copied, setCopied] = React.useState<string | null>(null);
  const [saving, setSaving] = React.useState(false);
  const [saveMsg, setSaveMsg] = React.useState<string | null>(null);

  const loadConfig = React.useCallback(async () => {
    try {
      const cfg = await window.electronAPI?.webBridgeGetConfig?.();
      if (cfg) {
        setWbEnabled(cfg.enabled ?? true);
        // D-02: config query returns hasToken only (never the token value).
        setHasToken(!!(cfg.hasToken ?? cfg.tokenSet));
        setConnectedIps(cfg.connectedIps ?? []);
        setLanIp(cfg.lanIp ?? '');
        setWbHost(cfg.host ?? '127.0.0.1');
        setWbRemote(!!cfg.remote);
        setListening(!!cfg.listening);
        setWbBindError(cfg.bindError ?? cfg.tokenError ?? null);
      }
    } catch (e) { /* ignore */ }
  }, []);

  React.useEffect(() => {
    let cancelled = false;
    const tick = () => { if (!cancelled) loadConfig(); };
    // Poll only while this settings page is actually visible in the viewport —
    // skips the periodic webBridgeGetConfig IPC when user is on another tab /
    // window minimized. loadConfig is cheap but 3s×IPC adds up.
    const onVis = () => { if (!document.hidden) tick(); };
    document.addEventListener('visibilitychange', onVis);
    if (!document.hidden) tick();
    const interval = setInterval(() => {
      if (!document.hidden) tick();
    }, 3000);
    return () => {
      cancelled = true;
      clearInterval(interval);
      document.removeEventListener('visibilitychange', onVis);
    };
  }, [loadConfig]);

  const copyToClipboard = (text: string, key: string) => {
    navigator.clipboard.writeText(text).then(() => {
      setCopied(key);
      setTimeout(() => setCopied(null), 1500);
    }).catch(() => {});
  };

  const handleToggle = async (enabled: boolean) => {
    setWbEnabled(enabled);
    await window.electronAPI?.webBridgeSetEnabled?.(enabled);
    await loadConfig();
  };

  const handleSaveToken = async () => {
    const t = tokenInput.trim();
    if (!t || t.length < 8) {
      setSaveMsg('Token 长度至少 8 个字符');
      setTimeout(() => setSaveMsg(null), 3000);
      return;
    }
    setSaving(true);
    try {
      const result = await window.electronAPI?.webBridgeSetToken?.(t);
      if (result && (result as any).ok === false) {
        const raw = (result as any).error || '保存失败';
        setSaveMsg(describeIntegrationError(raw, 'webBridge')?.message || raw);
      } else {
        setHasToken(true);
        setTokenInput('');
        setSaveMsg('保存成功（已存入系统密钥库）');
      }
    } catch (e: any) {
      const raw = e?.message || '保存失败';
      setSaveMsg(describeIntegrationError(raw, 'webBridge')?.message || '保存失败');
    } finally {
      setSaving(false);
      setTimeout(() => setSaveMsg(null), 3000);
    }
  };

  const handleRegenerateToken = async () => {
    const newToken = await window.electronAPI?.webBridgeRegenerateToken?.();
    if (typeof newToken === 'string' && newToken) {
      setHasToken(true);
      // One-time reveal: show the new token once so the operator can record it.
      setTokenInput(newToken);
      setSaveMsg('已重置（新 token 仅显示一次）');
      setTimeout(() => setSaveMsg(null), 5000);
    } else if (newToken && (newToken as any).error) {
      const raw = (newToken as any).error;
      setSaveMsg(describeIntegrationError(raw, 'webBridge')?.message || raw);
      setTimeout(() => setSaveMsg(null), 3000);
    }
  };

  // D-02: never embed tokens in URLs or clipboard links.
  const localHttp = 'http://localhost:9383/';
  // Loopback-only by default (C-01). Only advertise the LAN URL when the
  // server was explicitly configured to bind a non-loopback host.
  const lanHttp = (wbRemote && lanIp) ? `http://${lanIp}:9383/` : null;
  const wbErrorDisplay = describeIntegrationError(wbBindError, 'webBridge');
  const statusOff = !wbEnabled;
  const statusError = wbEnabled && !!wbErrorDisplay;
  const statusOk = wbEnabled && !wbErrorDisplay && listening;
  const statusWarn = wbEnabled && !statusError && !statusOk;
  const healthLabel = statusOff ? '已关闭' : statusError ? '异常' : statusOk ? '运行中' : '已启用';
  const statusDotClass = statusOff ? 'status-dot status-dot--idle' : statusError ? 'status-dot status-dot--err' : statusOk ? 'status-dot status-dot--ok' : 'status-dot status-dot--warn';
  const highlightReset = wbErrorDisplay?.action === 'regenerate-token';

  const subCardStyle = (dim: boolean) => ({
    marginTop: 8,
    padding: '8px 12px',
    backgroundColor: colors.bgSecondary,
    borderRadius: 6,
    opacity: dim ? 0.5 : 1,
  });

  const rowStyle = { display: 'flex', alignItems: 'center', gap: 8, marginBottom: 6 };

  return (
    <section className="service-card" data-testid="service-card-web-bridge-inner" style={{ marginBottom: 12 }}>
      {/* Header — same dot / icon / address / health label layout as Control API & MCP Server */}
      <div className="service-card-head">
        <span className={statusDotClass} />
        <Globe size={15} style={{ color: 'var(--text-secondary)' }} />
        <span style={{ fontSize: 13, fontWeight: 600, color: 'var(--text)' }}>WebBridge</span>
        <span className="mono" style={{ fontSize: 11, color: 'var(--text-secondary)' }}>{localHttp}</span>
        <span data-testid="webbridge-health" style={{ marginLeft: 'auto', fontSize: 11, color: 'var(--text-tertiary)' }}>{healthLabel}</span>
      </div>
      <div style={{ fontSize: 11, color: 'var(--text-tertiary)', marginBottom: 8 }}>
        浏览器访问入口，供远程浏览器经 token 认证后操作本机连接。
      </div>

      {/* Unified enable control (checkbox 启用, same as Control API / MCP Server) */}
      <label style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 11, color: 'var(--text-secondary)', cursor: 'pointer', marginBottom: 8 }}>
        <input
          data-testid="webbridge-enabled"
          type="checkbox"
          checked={wbEnabled}
          onChange={e => { void handleToggle(e.target.checked); }}
          style={{ margin: 0 }}
        />
        <span data-testid="webbridge-toggle">启用</span>
      </label>

      {wbErrorDisplay && (
        <div
          data-testid="webbridge-error"
          role="alert"
          style={{
            marginBottom: 8, padding: '8px 10px', borderRadius: 6,
            border: `1px solid ${colors.error || '#E5646A'}`,
            backgroundColor: 'color-mix(in srgb, var(--error, #E5646A) 10%, transparent)',
            color: colors.error || '#E5646A', fontSize: 11, lineHeight: 1.5,
          }}
        >
          <div>{wbErrorDisplay.message}</div>
          <details style={{ marginTop: 4 }}>
            <summary style={{ cursor: 'pointer', fontSize: 10.5, color: colors.textTertiary }}>详情</summary>
            <code style={{ display: 'block', marginTop: 3, fontSize: 10, color: colors.textTertiary, wordBreak: 'break-all' }}>{wbErrorDisplay.detail}</code>
          </details>
        </div>
      )}

      {/* Connected IPs */}
      {wbEnabled && connectedIps.length > 0 && (
        <div style={{ marginBottom: 8 }}>
          <div style={{ fontSize: 10, color: colors.textTertiary, marginBottom: 4 }}>已连接 IP</div>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
            {connectedIps.map((ip, i) => (
              <span key={i} style={{
                fontSize: 11,
                padding: '2px 8px',
                borderRadius: 4,
                backgroundColor: colors.success + '22',
                color: colors.success,
                border: `1px solid ${colors.success}44`,
              }}>
                {ip}
              </span>
            ))}
          </div>
        </div>
      )}

      {/* HTTP URLs — always shown */}
      <div style={subCardStyle(statusOff)}>
        <div style={{ fontSize: 11, fontWeight: 500, color: colors.text, marginBottom: 6 }}>HTTP 访问地址（浏览器直接打开）</div>
        <div style={rowStyle}>
          <code style={{ fontSize: 11, padding: '2px 6px', backgroundColor: colors.bg, borderRadius: 3, color: colors.textSecondary, flex: 1 }}>本机: {localHttp}</code>
          <button type="button" data-testid="webbridge-copy-local" onClick={() => copyToClipboard(localHttp, 'lh')} style={{ ...styles.button, height: 28, padding: '0 8px', fontSize: 11, display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}>
            {copied === 'lh' ? '✓' : '复制'}
          </button>
        </div>
        {lanHttp && lanHttp !== localHttp && (
          <div style={rowStyle}>
            <code style={{ fontSize: 11, padding: '2px 6px', backgroundColor: colors.bg, borderRadius: 3, color: colors.primary, flex: 1 }}>局域网: {lanHttp}</code>
            <button type="button" data-testid="webbridge-copy-lan" onClick={() => copyToClipboard(lanHttp, 'lws-h')} style={{ ...styles.button, height: 28, padding: '0 8px', fontSize: 11, display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}>
              {copied === 'lws-h' ? '✓' : '复制'}
            </button>
          </div>
        )}
        {statusOff && (
          <div style={{ fontSize: 10, color: colors.textTertiary, marginTop: 4 }}>
            服务已关闭，请先勾选上方「启用」
          </div>
        )}
        {wbEnabled && (
          <div style={{ fontSize: 10, color: colors.textTertiary, marginTop: 4 }}>
            地址不含 token；浏览器打开后在认证页输入 WebBridge token（保存在系统密钥库）
          </div>
        )}
        {!wbRemote && (
          <div style={{ fontSize: 10, color: colors.textTertiary, marginTop: 4 }}>
            当前仅绑定本机回环（{wbHost}）；局域网访问需在 config.yaml 配置 webBridge.host/allowRemote 并使用强 token（建议 TLS）。
          </div>
        )}
      </div>

      {/* Token 管理 */}
      <div style={subCardStyle(false)}>
        <div style={{ fontSize: 11, fontWeight: 500, color: colors.text, marginBottom: 6 }}>Token 配置</div>
        <div style={{ display: 'flex', gap: 6, alignItems: 'center', marginBottom: 4 }}>
          <input
            type="text"
            data-testid="webbridge-token-input"
            value={tokenInput}
            onChange={e => setTokenInput(e.target.value)}
            placeholder={hasToken ? '已配置（系统密钥库）；输入新 token 可替换（≥8，非回环需 ≥24）' : '输入 token（至少 8 个字符；非回环需 ≥24）'}
            style={{
              flex: 1,
              padding: '4px 8px',
              fontSize: 11,
              backgroundColor: colors.bg,
              color: colors.text,
              border: `1px solid ${saveMsg && (saveMsg.includes('失败') || saveMsg.includes('不足') || saveMsg.includes('密钥库')) ? '#f87171' : colors.border}`,
              borderRadius: 4,
              outline: 'none',
            }}
          />
          <button
            type="button"
            data-testid="webbridge-token-save"
            onClick={handleSaveToken}
            disabled={saving}
            style={{ ...styles.button, height: 28, padding: '0 10px', fontSize: 11, display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}
          >
            {saving ? '保存中...' : '保存'}
          </button>
          <button
            type="button"
            data-testid="webbridge-token-regenerate"
            onClick={handleRegenerateToken}
            style={{
              ...styles.button,
              height: 28,
              padding: '0 10px',
              fontSize: 11,
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              color: colors.warning || '#f59e0b',
              ...(highlightReset ? {
                border: `1px solid ${colors.warning || '#f59e0b'}`,
                backgroundColor: 'color-mix(in srgb, var(--warning, #E0A458) 18%, transparent)',
                fontWeight: 600,
              } : null),
            }}
          >
            重置
          </button>
        </div>
        {saveMsg && (
          <div style={{ fontSize: 10, color: saveMsg.includes('成功') ? colors.success : '#f87171', marginBottom: 4 }}>
            {saveMsg}
          </div>
        )}
        <div style={{ fontSize: 10, color: colors.textTertiary }}>
          Token 加密保存于系统密钥库（Keychain/DPAPI/libsecret），查询接口只返回 hasToken；重置后新 token 仅显示一次。
        </div>
      </div>
    </section>
  );
}

// ============================================================
// Background Mode + Auto-launch Settings
// ============================================================
function UpdateSettings() {
  const { theme } = useTheme();
  const colors = theme.colors;
  const ui = getUiMetrics(window.electronAPI?.platform);
  const isDesktop = typeof navigator !== 'undefined' && /electron/i.test(navigator.userAgent);
  const [state, setState] = React.useState<UpdateState | null>(null);
  const [autoCheck, setAutoCheck] = React.useState(true);
  const [manifestUrl, setManifestUrl] = React.useState('');
  const [manifestMsg, setManifestMsg] = React.useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = React.useState(false);

  React.useEffect(() => {
    if (!isDesktop) return;
    let cancelled = false;
    (async () => {
      try {
        const [s, c] = await Promise.all([
          window.electronAPI?.updateGetState?.(),
          window.electronAPI?.updateGetConfig?.(),
        ]);
        if (cancelled) return;
        if (s) setState(s);
        if (c) {
          setAutoCheck(!!c.autoCheck);
          setManifestUrl(c.manifestUrl || '');
        }
      } catch (e) { /* 主进程未就绪时忽略 */ }
    })();
    const off = window.electronAPI?.onUpdateStatus?.((s) => setState(s));
    return () => { cancelled = true; off?.(); };
  }, [isDesktop]);

  const apply = async (fn?: () => Promise<UpdateState>) => {
    if (!fn) return;
    setBusy(true);
    try {
      const next = await fn();
      if (next) setState(next);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e || '更新操作失败');
      setState((prev) => prev ? { ...prev, status: 'error', error: msg } : prev);
    } finally { setBusy(false); }
  };

  const toggleAuto = async () => {
    const next = !autoCheck;
    setAutoCheck(next);
    try { await window.electronAPI?.updateSetConfig?.({ autoCheck: next }); } catch (e) { /* ignore */ }
  };

  const saveManifestUrl = async () => {
    setManifestMsg(null);
    try {
      const res = await window.electronAPI?.updateSetConfig?.({ manifestUrl: manifestUrl.trim() });
      if (res?.error) {
        setManifestMsg({ ok: false, text: res.error });
        return;
      }
      setManifestUrl(res?.manifestUrl || '');
      setManifestMsg({ ok: true, text: res?.manifestUrl ? '已保存自定义更新源' : '已恢复默认更新源' });
    } catch (e) {
      setManifestMsg({ ok: false, text: e instanceof Error ? e.message : '保存失败' });
    }
  };

  const status = state?.status || 'idle';
  const pct = state?.progress || 0;
  const canInstall = status === 'downloaded';
  const inProgress = ['checking', 'downloading', 'verifying', 'installing', 'restarting'].includes(status);
  const statusColor = status === 'error' ? colors.error : (status === 'available' || status === 'downloaded' || status === 'restarting') ? colors.success : colors.textSecondary;
  const statusText = (() => {
    switch (status) {
      case 'dev': return '开发模式不检查更新';
      case 'checking': return '正在检查更新…';
      case 'available': return `发现新版本 v${state?.latestVersion || ''}`;
      case 'not-available': return '已是最新版本';
      case 'downloading': return `正在下载 v${state?.latestVersion || ''}… ${pct}%`;
      case 'verifying': return '正在校验更新包（SHA-256 / 签名）…';
      case 'installing': return '正在解压并替换应用（失败自动回滚）…';
      case 'restarting': return `已安装 v${state?.installedVersion || state?.latestVersion || ''}，正在重启到新版本…`;
      case 'downloaded': return state?.canAutoInstall ? '下载完成，可以安装' : '安装包已下载';
      case 'error': return `更新失败：${state?.error || ''}`;
      default: return state?.checkedAt ? '尚未发现更新' : '尚未检查';
    }
  })();
  const assetSizeText = state?.asset?.size ? `${(state.asset.size / 1024 / 1024).toFixed(1)} MB` : '';
  const signing = state?.signing;
  const showVersionInfo = !!state?.latestVersion && ['available', 'not-available', 'downloaded', 'downloading', 'verifying', 'installing', 'restarting', 'error'].includes(status);

  const btn = (primary?: boolean) => ({
    height: 28, padding: '0 12px', fontSize: 11, borderRadius: 4,
    display: 'inline-flex', alignItems: 'center', justifyContent: 'center', boxSizing: 'border-box' as const,
    border: `1px solid ${primary ? colors.primary : colors.border}`,
    backgroundColor: primary ? colors.primary : colors.bg,
    color: primary ? '#fff' : colors.text,
    cursor: busy ? 'not-allowed' : 'pointer',
    opacity: busy ? 0.6 : 1,
  });

  return (
    <div style={{ padding: ui.settingsCardPadding, marginBottom: 10, background: colors.bgSecondary, border: `1px solid ${colors.border}`, borderRadius: theme.radius.md }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 }}>
        <RefreshCw size={16} style={{ color: colors.textSecondary, verticalAlign: 'middle' }} />
        <div>
          <div style={{ fontSize: 13, fontWeight: 500, color: colors.text }}>软件更新</div>
          <div style={{ fontSize: 11, color: colors.textTertiary, marginTop: 2 }}>
            {isDesktop
              ? '应用内在线升级：检查更新清单 → 下载并校验 SHA-256/签名 → 原子替换应用 → 自动重启（保留密码与钥匙串）'
              : '仅桌面客户端支持在线更新'}
          </div>
        </div>
        <span data-testid="update-current-version" style={{ marginLeft: 'auto', fontSize: 11, color: colors.textSecondary }}>
          当前 v{state?.currentVersion || '—'}
        </span>
      </div>
      <div style={{ paddingLeft: 24, display: 'flex', flexDirection: 'column', gap: 10 }}>
        {isDesktop ? (
          <>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
              <button type="button" style={btn()} disabled={busy || inProgress}
                data-testid="update-check"
                onClick={() => apply(window.electronAPI?.updateCheck)}>
                {status === 'checking' ? '检查中…' : '检查更新'}
              </button>
              {status === 'available' && (
                <button type="button" style={btn(true)} disabled={busy}
                  data-testid="update-upgrade"
                  onClick={() => apply(window.electronAPI?.updateUpgrade)}>
                  立即升级 v{state?.latestVersion}
                </button>
              )}
              {canInstall && (
                <button type="button" style={btn(true)} disabled={busy}
                  data-testid="update-install"
                  onClick={() => apply(window.electronAPI?.updateInstall)}>
                  {state?.canAutoInstall ? '安装并重启' : '打开安装包'}
                </button>
              )}
              <span data-testid="update-status" style={{ fontSize: 11, color: statusColor }}>{statusText}</span>
            </div>
            {inProgress && status !== 'checking' && (
              <div data-testid="update-progress" style={{ height: 4, borderRadius: 2, background: colors.bgTertiary, overflow: 'hidden' }}>
                <div style={{ width: `${status === 'downloading' ? pct : 100}%`, height: '100%', background: colors.primary, transition: 'width 0.2s' }} />
              </div>
            )}
            {showVersionInfo && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4, padding: '8px 10px', borderRadius: 6, background: colors.bg, border: `1px solid ${colors.border}` }}>
                <div data-testid="update-latest-version" style={{ fontSize: 11, color: colors.text, display: 'flex', gap: 10, flexWrap: 'wrap' }}>
                  <span>当前 v{state?.currentVersion || '—'}</span>
                  <span>最新 v{state?.latestVersion || '—'}</span>
                  {assetSizeText && <span>安装包 {assetSizeText}</span>}
                </div>
                {state?.notes && (
                  <div data-testid="update-notes" style={{ fontSize: 11, color: colors.textSecondary, whiteSpace: 'pre-wrap', lineHeight: 1.5 }}>
                    {state.notes}
                  </div>
                )}
                {signing && (
                  <div data-testid="update-signing-info" style={{ fontSize: 10, color: colors.textTertiary, wordBreak: 'break-all' }}>
                    签名校验：{signing.authority || signing.identityName || '固定签名身份'} · 证书 SHA-1 {signing.certificateSha1 || '—'}
                  </div>
                )}
              </div>
            )}
            <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
              <span style={{ fontSize: 11, color: colors.textSecondary, minWidth: 72 }}>更新源</span>
              <input
                type="text"
                data-testid="update-manifest-url"
                value={manifestUrl}
                onChange={(e) => { setManifestUrl(e.target.value); setManifestMsg(null); }}
                placeholder="留空使用默认更新清单（106 主源 / 177 镜像 / Gitee raw / GitHub Release）"
                style={{ flex: 1, minWidth: 180, padding: '4px 8px', fontSize: 11, borderRadius: 4, border: `1px solid ${colors.border}`, background: colors.bg, color: colors.text }}
              />
              <button type="button" data-testid="update-manifest-url-save" style={btn()} onClick={saveManifestUrl}>保存</button>
              {manifestMsg && (
                <span data-testid="update-manifest-url-msg" style={{ fontSize: 10, color: manifestMsg.ok ? colors.success : colors.error }}>{manifestMsg.text}</span>
              )}
            </div>
            <div style={{ fontSize: 10, color: colors.textTertiary }}>
              默认按顺序尝试 106（10.18.224.106:8088）、177（10.18.224.177:8088）内网只读静态服务与 Gitee 仓库 main 分支的 update-manifest.json，再回退 GitHub Release；清单内多个资产镜像/分卷会逐个尝试并校验 SHA-256 与固定代码签名身份。也可填入自定义清单地址（https，或回环/内网 http）。
            </div>
            <button type="button" data-testid="update-auto-check" onClick={toggleAuto}
              style={{ display: 'flex', alignItems: 'center', gap: 10, width: '100%', height: 28, padding: '0', background: 'none', border: 'none', cursor: 'pointer', textAlign: 'left' }}>
              <span style={{ width: 32, height: 18, borderRadius: 9, position: 'relative', flexShrink: 0, backgroundColor: autoCheck ? colors.primary : colors.bgTertiary, transition: 'all 0.15s' }}>
                <span style={{ position: 'absolute', top: 2, left: autoCheck ? 16 : 2, width: 14, height: 14, borderRadius: 7, backgroundColor: '#fff', transition: 'all 0.15s' }} />
              </span>
              <span style={{ fontSize: 12, color: colors.text }}>启动后自动检查更新（每 6 小时一次）</span>
            </button>
          </>
        ) : (
          <div style={{ fontSize: 11, color: colors.textTertiary }}>
            当前是浏览器访问（Web UI），更新请在桌面客户端里操作。
          </div>
        )}
      </div>
    </div>
  );
}

function BackgroundModeSettings() {
  const { theme, styles } = useTheme();
  const colors = theme.colors;
  const ui = getUiMetrics(window.electronAPI?.platform);
  const isMac = window.electronAPI?.platform === 'darwin';
  const [startup, setStartup] = React.useState<StartupConfig | null>(null);
  const [copied, setCopied] = React.useState<string | null>(null);
  const [lanUrl, setLanUrl] = React.useState<string>('');

  const load = React.useCallback(async () => {
    try {
      const cfg = await window.electronAPI?.startupGetConfig?.();
      if (cfg) setStartup(cfg);
      const wb = await window.electronAPI?.webBridgeGetConfig?.();
      if (wb && wb.enabled && (wb.hasToken || wb.tokenSet)) {
        const host = wb.remote ? (wb.lanIp || wb.host || '127.0.0.1') : '127.0.0.1';
        setLanUrl(`http://${host}:9383/`);
      }
    } catch (e) { /* ignore */ }
  }, []);

  React.useEffect(() => {
    load();
    const onVis = () => { if (!document.hidden) load(); };
    document.addEventListener('visibilitychange', onVis);
    return () => document.removeEventListener('visibilitychange', onVis);
  }, [load]);

  const set = async (patch: Partial<StartupConfig>) => {
    try {
      const next = await window.electronAPI?.startupSetConfig?.(patch);
      if (next) setStartup(next);
    } catch (e) { /* ignore */ }
  };

  const toggleRow = (on: boolean, label: string, desc: string, key: keyof Pick<StartupConfig, 'autoLaunch' | 'launchHidden' | 'minimizeToTray'>, color: string) => (
    <button
      type="button"
      data-testid={`startup-${key}`}
      onClick={() => set({ [key]: !on } as Partial<StartupConfig>)}
      style={{
        display: 'flex', alignItems: 'center', gap: 10, width: '100%', padding: '6px 0',
        background: 'none', border: 'none', cursor: 'pointer', textAlign: 'left',
      }}
    >
      <span style={{
        width: 32, height: 18, borderRadius: 9, position: 'relative', flexShrink: 0,
        backgroundColor: on ? color : colors.bgTertiary, transition: 'all 0.15s',
      }}>
        <span style={{
          position: 'absolute', top: 2, left: on ? 16 : 2, width: 14, height: 14, borderRadius: 7,
          backgroundColor: '#fff', transition: 'all 0.15s',
        }} />
      </span>
      <span>
        <span style={{ display: 'block', fontSize: 13, color: colors.text, fontWeight: 500 }}>{label}</span>
        <span style={{ display: 'block', fontSize: 11, color: colors.textSecondary, marginTop: 1 }}>{desc}</span>
      </span>
    </button>
  );

  return (
    <div style={{ padding: ui.settingsCardPadding, marginBottom: 10, background: colors.bgSecondary, border: `1px solid ${colors.border}`, borderRadius: theme.radius.md }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 }}>
        <Power size={16} style={{ color: colors.textSecondary, verticalAlign: 'middle' }} />
        <div>
          <div style={{ fontSize: 13, fontWeight: 500, color: colors.text }}>后台模式 & 开机自启</div>
          <div style={{ fontSize: 11, color: colors.textTertiary, marginTop: 2 }}>关闭窗口后仍保持后台运行（服务常驻），{isMac ? '菜单栏图标' : '右下角托盘图标'}可随时唤出</div>
        </div>
      </div>

      <div style={{ paddingLeft: 24 }}>
        {startup && (
          <>
            {toggleRow(
              !!startup.autoLaunch,
              '开机自启',
              `登录 ${isMac ? 'macOS' : 'Windows'} 后自动启动 SeeleLink`,
              'autoLaunch',
              colors.primary,
            )}
            {toggleRow(
              !!startup.launchHidden,
              '启动时进入后台模式',
              '开机启动后默认最小化到' + (isMac ? '菜单栏' : '托盘') + '（不弹出窗口）',
              'launchHidden',
              colors.success,
            )}
            {toggleRow(
              startup.minimizeToTray !== false,
              '关闭按钮隐藏到托盘',
              '点击关闭按钮时不退出，仅隐藏（真退出请用' + (isMac ? '菜单栏菜单' : '托盘右键菜单') + '）',
              'minimizeToTray',
              colors.warning || '#f59e0b',
            )}
          </>
        )}

        <div style={{ marginTop: 8, display: 'flex', alignItems: 'center', gap: 6 }}>
          <code style={{ fontSize: 11, padding: '3px 8px', backgroundColor: colors.bg, borderRadius: 3, color: lanUrl ? colors.primary : colors.textTertiary, flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {lanUrl || '（WebBridge 已关闭或未获取地址）'}
          </code>
          <button
            type="button"
            data-testid="startup-lan-copy"
            onClick={() => {
              if (!lanUrl) return;
              navigator.clipboard.writeText(lanUrl).then(() => { setCopied('lan'); setTimeout(() => setCopied(null), 1500); });
            }}
            disabled={!lanUrl}
            style={{ ...styles.button, height: 28, padding: '0 10px', fontSize: 11, display: 'inline-flex', alignItems: 'center' }}
          >
            {copied === 'lan' ? '✓ 已复制' : '复制局域网地址'}
          </button>
        </div>
        <div style={{ fontSize: 10, color: colors.textTertiary, marginTop: 4 }}>
          {startup?.autoLaunch ? `已注册开机自启（${isMac ? 'macOS 登录项' : 'Windows 登录项'}）` : '未开启开机自启'}
        </div>
      </div>
    </div>
  );
}

// ============================================================
// ADB Realtime Status Bar (title bar right side)
// ============================================================
function AdbStatus() {
  const { theme } = useTheme();
  const colors = theme.colors;
  const [devices, setDevices] = React.useState<AdbDeviceStatus[]>([]);

  React.useEffect(() => {
    let mounted = true;
    const apply = (d: AdbDeviceStatus[]) => {
      if (mounted) setDevices(d);
      // ADB 设备列表是全局权威来源:同步给 Android 会话(掉线立即断开、回插自动恢复)
      useAndroidStore.getState().syncAdbDevices(d || []);
    };
    // Electron: subscribe to main-process push; browser: webAPI polls internally.
    (window.electronAPI as any)?.adbGetStatus?.().then(apply).catch(() => {});
    const unsubscribe = (window.electronAPI as any)?.onAdbStatusChanged?.(apply);
    return () => { mounted = false; if (typeof unsubscribe === 'function') unsubscribe(); };
  }, []);

  const connected = devices.filter(d => d.state === 'device');
  const total = devices.length;

  if (total === 0) {
    return (
      <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 11, color: colors.textTertiary, marginRight: 8 }}>
        <Wifi size={12} /> ADB 未连接
      </span>
    );
  }

  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 11, marginRight: 8, color: colors.textSecondary }}>
      <Wifi size={12} style={{ color: colors.success }} />
      <span style={{ color: colors.success, fontWeight: 600 }}>ADB {connected.length}{total > connected.length ? `/${total}` : ''}</span>
      {connected.slice(0, 3).map(d => (
        <span key={d.id} title={`${d.id}${d.model ? ' · ' + d.model : ''}`} style={{
          padding: '1px 6px', borderRadius: 3, backgroundColor: colors.success + '22',
          color: colors.success, border: `1px solid ${colors.success}44`, fontSize: 10,
        }}>
          {d.model || d.id}
        </span>
      ))}
      {connected.length > 3 && <span style={{ fontSize: 10, color: colors.textTertiary }}>+{connected.length - 3}</span>}
    </span>
  );
}

// ============================================================
// Sub Components
// ============================================================

function MenuButton({ label, shortcut, icon, onClick }: { label: string; shortcut?: string; icon?: React.ReactNode; onClick?: () => void }) {
  const { theme } = useTheme();
  const colors = theme.colors;
  return (
    <button onClick={onClick} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', width: '100%', padding: '8px 12px', textAlign: 'left' as const, background: 'none', border: 'none', color: colors.text, fontSize: 13, borderRadius: 4, cursor: 'pointer' }}
      onMouseEnter={e => (e.currentTarget.style.backgroundColor = colors.bgHover)}
      onMouseLeave={e => (e.currentTarget.style.backgroundColor = 'transparent')}>
      <span style={{ display: 'flex', alignItems: 'center', gap: 10 }}>{icon}<span>{label}</span></span>
      {shortcut && <span style={{ color: colors.textTertiary, fontSize: 11 }}>{shortcut}</span>}
    </button>
  );
}


type ModalForm = Omit<SavedConn, 'id' | 'type'>;

function NewConnectionModal({ activeTab, form, editing, availableComPorts, setAvailableComPorts, onSave, onClose }: {
  activeTab: TabType; form: ModalForm; editing?: SavedConn | null; availableComPorts: ComPortInfo[]; setAvailableComPorts: (ports: ComPortInfo[]) => void; onSave: (conn: SavedConn) => Promise<void> | void; onClose: () => void;
}) {
  const { theme, styles } = useTheme();
  const colors = theme.colors;
  const [localForm, setLocalForm] = useState<ModalForm>(() => ({
    ...form,
    baudRate: form.baudRate && !isAutoSerialBaud(form.baudRate) ? String(form.baudRate) : DEFAULT_SERIAL_BAUD,
  }));
  const [refreshing, setRefreshing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState('');

  const refreshPorts = useCallback(() => {
    if (activeTab !== 'serial') return;
    setRefreshing(true);
    window.electronAPI?.serialList().then(ports => {
      setAvailableComPorts(ports);
    }).catch(console.error).finally(() => setRefreshing(false));
  }, [activeTab, setAvailableComPorts]);

  useEffect(() => {
    if (activeTab === 'serial') {
      refreshPorts();
    }
  }, [activeTab, refreshPorts]);

  const dirty = JSON.stringify(localForm) !== JSON.stringify(form);
  const selectedPortInfo = activeTab === 'serial'
    ? availableComPorts.find(p => p.path === localForm.serialPort) || null
    : null;
  const selectedBinding = serialBindingFieldsForPort(selectedPortInfo);
  const willBindCurrentPort = !localForm.serialLocationId && !!selectedBinding.serialLocationId;
  const willRebindCurrentPort = !!(localForm.serialLocationId && selectedBinding.serialLocationId
    && localForm.serialLocationId !== selectedBinding.serialLocationId);

  const handleSave = async () => {
    if (activeTab === 'serial' && isAutoSerialBaud(localForm.baudRate)) {
      setSaveError('请选择显式波特率（不再支持自动波特率）');
      return;
    }
    const binding = activeTab === 'serial'
      ? {
        serialLocationId: selectedPortInfo ? (serialBindingFieldsForPort(selectedPortInfo).serialLocationId || '') : (localForm.serialLocationId || ''),
        serialAdapterLabel: selectedPortInfo ? (serialBindingFieldsForPort(selectedPortInfo).serialAdapterLabel || '') : (localForm.serialAdapterLabel || ''),
      }
      : { serialLocationId: '', serialAdapterLabel: '' };
    const base: SavedConn = editing
      ? { ...editing }
      : { id: `conn-${Date.now()}`, name: '', type: activeTab as SavedConn['type'] };
    const conn: SavedConn = {
      ...base,
      id: editing ? editing.id : base.id,
      name: localForm.name || `${localForm.host || localForm.serialPort || localForm.url}`,
      type: editing ? editing.type : activeTab as SavedConn['type'],
      host: localForm.host,
      port: localForm.port,
      username: localForm.username,
      serialPort: localForm.serialPort,
      baudRate: localForm.baudRate,
      ...(binding.serialLocationId ? { serialLocationId: binding.serialLocationId } : {}),
      ...(binding.serialAdapterLabel ? { serialAdapterLabel: binding.serialAdapterLabel } : {}),
      url: localForm.url,
    };
    if (!binding.serialLocationId) delete conn.serialLocationId;
    if (!binding.serialAdapterLabel) delete conn.serialAdapterLabel;
    if (editing) {
      if (localForm.password) conn.password = localForm.password;
      else delete conn.password;
    } else {
      conn.password = localForm.password;
    }
    setSaving(true);
    setSaveError('');
    try {
      await onSave(conn);
    } catch (e: any) {
      setSaveError(e?.message || '保存失败');
    } finally {
      setSaving(false);
    }
  };

  return (
    <FormDialog
      open
      title={editing ? '编辑连接' : '新建连接'}
      size="lg"
      dirty={dirty}
      onClose={onClose}
      onSubmit={handleSave}
      submitLabel="保存"
      cancelLabel="取消"
      submitting={saving}
      error={saveError}
    >
        <SimpleInput label="名称" icon={<Activity size={11} />} value={localForm.name} onChange={v => setLocalForm({ ...localForm, name: v })} placeholder="我的服务器" />

        {(activeTab === 'ssh' || activeTab === 'websocket') && (
          <>
            <SimpleInput label="主机" icon={<Globe size={11} />} value={localForm.host} onChange={v => setLocalForm({ ...localForm, host: v })} placeholder="192.168.1.100" />
            {activeTab === 'ssh' && <>
              <SimpleInput label="端口" icon={<Hash size={11} />} value={localForm.port} onChange={v => setLocalForm({ ...localForm, port: v })} placeholder="22" />
              <SimpleInput label="用户名" icon={<Monitor size={11} />} value={localForm.username} onChange={v => setLocalForm({ ...localForm, username: v })} />
              <SimpleInput label="密码" icon={<Command size={11} />} type="password" value={localForm.password} onChange={v => setLocalForm({ ...localForm, password: v })} placeholder={editing?.passwordUnavailable ? '密码已失效，请重新输入' : (editing?.hasPassword ? '留空则保持已保存的密码' : undefined)} />
            </>}
            {activeTab === 'websocket' && <SimpleInput label="地址（URL）" icon={<Globe size={11} />} value={localForm.url} onChange={v => setLocalForm({ ...localForm, url: v })} placeholder="ws://localhost:8080" />}
          </>
        )}

        {activeTab === 'serial' && (
          <>
            <div style={{ marginBottom: 12 }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 4 }}>
                <div style={{ fontSize: 11, fontWeight: 500, color: colors.textSecondary, display: 'flex', alignItems: 'center', gap: 6 }}><Cable size={11} style={{ opacity: 0.7, verticalAlign: 'middle' }} /> 串口</div>
                <button
                  type="button"
                  data-testid="conn-serial-refresh"
                  title="刷新串口"
                  onClick={refreshPorts}
                  disabled={refreshing}
                  style={{ width: 28, height: 28, padding: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer', background: 'none', border: `1px solid ${colors.border}`, borderRadius: 4, color: refreshing ? colors.textTertiary : colors.textSecondary }}
                >
                  <RefreshCw size={13} style={refreshing ? { animation: 'spin 1s linear infinite', verticalAlign: 'middle' } : { verticalAlign: 'middle' }} />
                </button>
              </div>
              <select
                id="serial-port-select"
                data-testid="conn-serial-port"
                title="串口端口"
                value={localForm.serialPort}
                onChange={e => {
                  const portPath = e.target.value;
                  const portInfo = availableComPorts.find(p => p.path === portPath);
                  setLocalForm({
                    ...localForm,
                    serialPort: portPath,
                    serialLocationId: '',
                    serialAdapterLabel: '',
                    ...serialBindingFieldsForPort(portInfo),
                  });
                }}
                style={styles.select}
              >
                <option value="">请选择…</option>
                {availableComPorts.map(port => (
                  <option key={port.path} value={port.path}>
                    {serialPortOptionLabel(port)}
                  </option>
                ))}
              </select>
              {availableComPorts.length === 0 && (
                <div style={{ fontSize: 10, color: colors.textTertiary, marginTop: 4 }}>未检测到串口</div>
              )}
              {localForm.serialLocationId && (
                <div data-testid="conn-serial-binding" style={{ fontSize: 10, color: colors.textTertiary, marginTop: 4 }}>
                  USB 物理口绑定：{localForm.serialLocationId}{localForm.serialAdapterLabel ? ` · ${localForm.serialAdapterLabel}` : ''}
                </div>
              )}
              {willBindCurrentPort && (
                <div data-testid="conn-serial-bind-hint" style={{ fontSize: 10, color: colors.textTertiary, marginTop: 4 }}>
                  保存后将绑定当前 USB 物理口：{selectedBinding.serialLocationId}
                </div>
              )}
              {willRebindCurrentPort && (
                <div data-testid="conn-serial-rebind-hint" style={{ fontSize: 10, color: colors.warning || '#f59e0b', marginTop: 4 }}>
                  USB 物理口已变化（{localForm.serialLocationId} → {selectedBinding.serialLocationId}），保存将重新绑定到当前端口
                </div>
              )}
            </div>
            <div style={{ marginBottom: 12 }}>
              <div style={{ fontSize: 11, fontWeight: 500, color: colors.textSecondary, display: 'flex', alignItems: 'center', gap: 6, marginBottom: 4 }}>
                <Hash size={11} style={{ opacity: 0.7, verticalAlign: 'middle' }} /> 波特率（显式选择）
              </div>
              <select
                id="serial-baud-select"
                data-testid="conn-baud"
                aria-label="波特率"
                title="连接波特率（显式选择；实际生效值会显示在连接和日志中）"
                value={explicitSerialBaud(localForm.baudRate)}
                onChange={e => setLocalForm({ ...localForm, baudRate: e.target.value })}
                style={styles.select}
              >
                {serialBaudOptions(localForm.baudRate).map(b => (
                  <option key={b} value={b}>{b} 8N1</option>
                ))}
              </select>
            </div>
          </>
        )}

        {activeTab === 'ftp' && (
          <>
            <SimpleInput label="主机" icon={<Globe size={11} />} value={localForm.host} onChange={v => setLocalForm({ ...localForm, host: v })} placeholder="192.168.1.100" />
            <SimpleInput label="端口" icon={<Hash size={11} />} value={localForm.port} onChange={v => setLocalForm({ ...localForm, port: v })} placeholder="21" />
            <SimpleInput label="用户名" icon={<Monitor size={11} />} value={localForm.username} onChange={v => setLocalForm({ ...localForm, username: v })} placeholder="anonymous" />
            <SimpleInput label="密码" icon={<Command size={11} />} type="password" value={localForm.password} onChange={v => setLocalForm({ ...localForm, password: v })} placeholder={editing?.passwordUnavailable ? '密码已失效，请重新输入' : (editing?.hasPassword ? '留空则保持已保存的密码' : undefined)} />
          </>
        )}
        {editing?.passwordUnavailable && (
          <div data-testid="conn-password-unavailable-hint" style={{ fontSize: 11, color: colors.warning || '#f59e0b', lineHeight: 1.5, marginBottom: 4 }}>
            已保存的密码无法在本机解密（密钥绑定原机器/用户或应用签名已变化），请重新输入密码后保存。
          </div>
        )}
        {editing?.hasPassword && !editing?.passwordUnavailable && (
          <div data-testid="conn-password-keep-hint" style={{ fontSize: 11, color: colors.textTertiary, lineHeight: 1.5, marginBottom: 4 }}>
            已保存密码：留空并保存不会覆盖原密码；输入新密码后保存即可更新。
          </div>
        )}
    </FormDialog>
  );
}

function SimpleInput({ label, value, onChange, placeholder, type = 'text', icon }: {
  label: string; value: string; onChange: (v: string) => void; placeholder?: string; type?: string; icon?: React.ReactNode;
}) {
  const { theme, styles } = useTheme();
  const colors = theme.colors;
  const [reveal, setReveal] = useState(false);
  const isPassword = type === 'password';
  const TESTID_BY_LABEL: Record<string, string> = {
    '名称': 'conn-name',
    '主机': 'conn-host',
    '端口': 'conn-port',
    '用户名': 'conn-username',
    '密码': 'conn-password',
    '地址（URL）': 'conn-url',
    '波特率': 'conn-baud',
  };
  return (
    <div style={{ marginBottom: 12 }}>
      <div style={{ fontSize: 11, fontWeight: 500, color: colors.textSecondary, marginBottom: 4, display: 'flex', alignItems: 'center', gap: 6 }}>{icon && <span style={{ opacity: 0.7 }}>{icon}</span>}{label}</div>
      <div style={{ position: 'relative', display: 'flex' }}>
        <input
          data-testid={TESTID_BY_LABEL[label]}
          type={isPassword && reveal ? 'text' : type}
          value={value}
          onChange={e => onChange(e.target.value)}
          placeholder={placeholder}
          style={{ ...styles.input, paddingRight: isPassword ? 30 : undefined }}
        />
        {isPassword && (
          <button
            type="button"
            data-testid="conn-password-toggle"
            onClick={() => setReveal(v => !v)}
            title={reveal ? '隐藏密码' : '显示密码'}
            aria-label={reveal ? '隐藏密码' : '显示密码'}
            style={{
              position: 'absolute', right: 4, top: '50%', transform: 'translateY(-50%)',
              display: 'flex', alignItems: 'center', justifyContent: 'center',
              width: 22, height: 22, padding: 0, border: 'none', borderRadius: 3,
              background: 'transparent', color: colors.textTertiary, cursor: 'pointer',
            }}
          >
            {reveal ? <EyeOff size={13} /> : <Eye size={13} />}
          </button>
        )}
      </div>
    </div>
  );
}

function SimpleSelect({ label, value, onChange, options, icon }: {
  label: string; value: string; onChange: (v: string) => void; options: string[]; icon?: React.ReactNode;
}) {
  const { theme, styles } = useTheme();
  const colors = theme.colors;
  return (
    <div style={{ marginBottom: 12 }}>
      <div style={{ fontSize: 11, fontWeight: 500, color: colors.textSecondary, marginBottom: 4, display: 'flex', alignItems: 'center', gap: 6 }}>{icon && <span style={{ opacity: 0.7 }}>{icon}</span>}{label}</div>
      <select aria-label={label} value={value} onChange={e => onChange(e.target.value)} style={styles.select}>
        <option value="">Select...</option>
        {options.map(port => <option key={port} value={port}>{port}</option>)}
      </select>
    </div>
  );
}
