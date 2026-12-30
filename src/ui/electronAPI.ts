/**
 * electronAPI.ts — Type-safe shim over window.electronAPI (preload.js contextBridge)
 *
 * All IPC communication flows through this module. Shared types (SavedConn,
 * ComPortInfo) are imported from ./types.ts to avoid duplication.
 */
import type { SavedConn, ComPortInfo, AndroidDevice, AndroidHierarchy, AndroidPageInfo, AndroidStreamInfo, AndroidVideoEvent, AndroidControlEvent, ControlApiConfig, McpApiConfig, McpCopyConfigResult, McpSetConfigResult, LogConfig, FtpFileEntry, FtpProgressEvent, StartupConfig, AdbDeviceStatus, AdbBridgeStatus, AdbBridgeTunnelCfg, AdbBridgeTunnel, AdbBridgeTunnelStatus, SerialPresetButton, UpdateState, UpdateConfig, AppCapabilities, SerialConnectConfig, SerialConnectResult, SerialConnectionStatus, NetSerialConfig, NetSerialPeer, TailnetDiscoverResult } from './types';

export type { SavedConn, ComPortInfo, AndroidDevice, AndroidHierarchy, AndroidPageInfo, AndroidStreamInfo, AndroidVideoEvent, AndroidControlEvent, ControlApiConfig, McpApiConfig, McpCopyConfigResult, McpSetConfigResult, LogConfig, FtpFileEntry, FtpProgressEvent, StartupConfig, AdbDeviceStatus, AdbBridgeStatus, AdbBridgeTunnelCfg, AdbBridgeTunnel, AdbBridgeTunnelStatus, SerialPresetButton, UpdateState, UpdateConfig, AppCapabilities, SerialConnectConfig, SerialConnectResult, SerialConnectionStatus, NetSerialConfig, NetSerialPeer, TailnetDiscoverResult };

/** SSH 路径跟随文件面板的目录项 */
export interface SshFileEntry {
  name: string;
  type: 'dir' | 'file';
  size: number;
  mtime: number;
}

/** 统一工作区的派生子目录 */
export interface WorkspacePaths {
  root: string;
  logs: string;
  ftp: string;
  tmp: string;
  screenshots: string;
}

/** 工作区单个子项的路径模式:workspace = 跟随根目录;custom = 独立路径 */
export interface WorkspacePathItem {
  mode: 'workspace' | 'custom';
  path: string;
}
export interface WorkspaceItems {
  logs: WorkspacePathItem;
  ftp: WorkspacePathItem;
  tmp: WorkspacePathItem;
  screenshots: WorkspacePathItem;
}
export interface WorkspaceConfig {
  root: string;
  items: WorkspaceItems;
  paths: WorkspacePaths;
}

export interface ElectronAPI {
  /** 宿主平台（preload 注入；浏览器模式为 undefined） */
  platform?: 'darwin' | 'win32' | 'linux' | string;

  // --- Connection management ---
  saveConnection: (conn: SavedConn) => Promise<void>;
  loadConnections: () => Promise<SavedConn[]>;
  deleteConnection: (id: string) => Promise<void>;
  onConnectionsChanged: (callback: () => void) => void;

  // --- PowerShell ---
  psConnect:      (connId: string) => Promise<void>;
  psExecute:      (connId: string, cmd: string) => Promise<void>;
  psDisconnect:   (connId: string) => Promise<void>;
  psResize:       (connId: string, cols: number, rows: number) => Promise<string>;
  onPsData:      (connId: string, cb: (data: string) => void) => void;
  onPsError:     (connId: string, cb: (data: string) => void) => void;

  // --- CMD ---
  cmdConnect:     (connId: string) => Promise<void>;
  cmdExecute:     (connId: string, cmd: string) => Promise<void>;
  cmdDisconnect:  (connId: string) => Promise<void>;
  cmdReady:       (connId: string) => Promise<void>;
  cmdResize:      (connId: string, cols: number, rows: number) => Promise<string>;
  onCmdData:      (connId: string, cb: (data: string) => void) => void;

  // --- SSH ---
  sshConnect:     (config: { connId: string; host: string; port?: string; username: string; password: string; connectionId?: string; savedConnectionId?: string }) => Promise<void>;
  sshDisconnect:  (connId: string) => Promise<void>;
  sshExecute:     (connId: string, cmd: string) => Promise<void>;
  sshResize:      (connId: string, cols: number, rows: number) => Promise<string>;
  onSshData:     (connId: string, cb: (data: string) => void) => void;

  // --- SSH 路径跟随(文件面板) ---
  sshFollowDir:  (connId: string) => Promise<{ ok: boolean; path?: string; entries?: SshFileEntry[] | null; error?: string }>;
  sshFollowCd:   (connId: string, dir: string) => Promise<{ ok: boolean; error?: string }>;
  onSshDirChanged: (cb: (payload: { connId: string; path: string; entries: SshFileEntry[] | null; error?: string }) => void) => void;
  followPathGetConfig: () => Promise<{ enabled: boolean }>;
  followPathSetConfig: (cfg: { enabled: boolean }) => Promise<{ enabled: boolean }>;

  // --- 统一工作区 ---
  workspaceGetConfig: () => Promise<WorkspaceConfig>;
  workspaceSetConfig: (cfg: { root: string; items?: Partial<WorkspaceItems> }) => Promise<WorkspaceConfig>;
  workspaceSaveScreenshot: (base64: string) => Promise<{ ok: boolean; file?: string; error?: string }>;

  // --- 配置文件 ---
  configGetPath: () => Promise<{ path: string; exists: boolean }>;
  configOpen: () => Promise<{ ok: boolean; error?: string | null }>;
  uiGetConfig: () => Promise<import('./types').UiConfig>;
  uiSetConfig: (cfg: import('./types').UiConfig) => Promise<import('./types').UiConfig>;

  // --- Serial ---
  serialList:      () => Promise<ComPortInfo[]>;
  serialDetectBaud: (port: string, opts?: { force?: boolean; allowProbe?: boolean }) => Promise<{ ok: boolean; baud?: number; reason?: string; error?: string; cached?: boolean }>;
  serialConnect:   (config: SerialConnectConfig) => Promise<SerialConnectResult | string>;
  serialDisconnect: (connId: string) => Promise<void>;
  serialExecute:   (connId: string, data: string) => Promise<unknown>;
  serialStatus:    (connId?: string) => Promise<{ ok: boolean; connections: SerialConnectionStatus[] }>;
  serialPresetsGet: (connId: string) => Promise<{ ok: boolean; presets: SerialPresetButton[]; count?: number }>;
  serialPresetsSave: (connId: string, presets: SerialPresetButton[]) => Promise<{ ok: boolean; presets: SerialPresetButton[]; count?: number }>;
  onSerialData:    (connId: string, cb: (data: string) => void) => void;
  onSerialState:   (connId: string, cb: (status: SerialConnectionStatus) => void) => void;
  netSerialConfigGet: () => Promise<{ ok: boolean } & NetSerialConfig>;
  netSerialPair:   (params: { host: string; port?: number; name?: string } | string) => Promise<{ ok: boolean; added?: boolean; peer?: NetSerialPeer; error?: string } & Partial<NetSerialConfig>>;
  netSerialUnpair: (params: { host: string } | string) => Promise<{ ok: boolean; removed?: boolean; error?: string } & Partial<NetSerialConfig>>;
  netSerialDiscover: () => Promise<TailnetDiscoverResult>;

  // --- WebSocket ---
  wsConnect:      (connId: string, url: string) => Promise<void>;
  wsDisconnect:   (connId: string) => Promise<void>;
  wsSend:        (connId: string, data: string) => Promise<void>;
  onWsData:      (connId: string, cb: (data: string) => void) => void;

  /** 拖文件到输入框时取本地绝对路径(Electron webUtils) */
  getPathForFile?: (file: File) => string;

  // --- Android ---
  androidDevices:       () => Promise<AndroidDevice[]>;
  androidConnect:        (connId: string, deviceId: string) => Promise<void>;
  androidDisconnect:     (connId: string) => Promise<void>;
  androidScreenshot:     (connId: string) => Promise<{ ok: boolean; screenshot?: string; error?: string }>;
  androidHierarchy:      (connId: string) => Promise<AndroidHierarchy>;
  androidPageInfo:       (connId: string) => Promise<AndroidPageInfo>;
  androidTap:           (connId: string, x: number, y: number) => Promise<void>;
  androidSwipe:          (connId: string, sx: number, sy: number, ex: number, ey: number, dur?: number) => Promise<void>;
  androidText:           (connId: string, text: string) => Promise<void>;
  androidKey:            (connId: string, keycode: number) => Promise<void>;
  androidGetLocalIp:     () => Promise<{ ok: boolean; ips?: { name: string; ip: string; netmask: string; mac: string }[]; error?: string }>;
  androidGetLocalIpForTarget: (targetIp: string) => Promise<{ ok: boolean; localIp?: string; interface?: string; error?: string }>;
  androidScanNetwork:    (options?: { timeout?: number; targetIp?: string; port?: number; allowSubnetScan?: boolean }) => Promise<{
    ok: boolean;
    devices: { id: string; ip: string; port: number; type: 'network'; status: string; model?: string; manufacturer?: string; version?: string; error?: string }[];
    scanned?: number;
    openPorts?: number;
    mdnsServices?: number;
    timeouts?: number;
    hint?: string;
    error?: string;
  }>;
  onAndroidData:        (connId: string, cb: (data: string) => void) => void;

  // scrcpy 实时投屏(视频 + 控制)
  androidStreamStart:   (deviceId: string, options?: { maxSize?: number; maxFps?: number; videoBitRate?: number; videoCodec?: string }) => Promise<AndroidStreamInfo>;
  androidStreamStop:    (deviceId: string) => Promise<{ ok: boolean; error?: string }>;
  androidStreamStatus:  (deviceId: string) => Promise<{ ok: boolean; streaming: boolean; deviceName?: string; codec?: string; width?: number; height?: number; mode?: string; rawFrames?: number; lastRawFrameAt?: number; captureAlive?: boolean }>;
  androidStreamBootstrap: (deviceId: string) => Promise<{ ok: boolean; codec?: string; config?: Uint8Array | null; keyframe?: { data: Uint8Array; pts: number } | null; error?: string; width?: number; height?: number; mode?: string }>;
  androidStreamControl: (deviceId: string, event: AndroidControlEvent) => void;
  onAndroidVideo:       (deviceId: string, cb: (ev: AndroidVideoEvent) => void) => () => void;

  // --- Window ---
  windowMinimize:    () => void;
  windowMaximize:     () => void;
  windowClose:       () => void;
  windowHide:        () => void;
  windowIsMaximized: () => Promise<boolean>;
  windowIsFullScreen: () => Promise<boolean>;
  onFullScreenChange: (callback: (value: boolean) => void) => () => void;

  // --- Background / startup mode (tray, auto-launch) ---
  startupGetConfig: () => Promise<StartupConfig>;
  startupSetConfig: (cfg: Partial<StartupConfig>) => Promise<StartupConfig>;

  // --- ADB realtime status ---
  adbGetStatus: () => Promise<AdbDeviceStatus[]>;
  onAdbStatusChanged: (cb: (devices: AdbDeviceStatus[]) => void) => void;

  // --- Real exit (File → Exit), distinct from windowClose ---
  appQuit: () => void;
  windowCapture:     () => Promise<string>; // base64 PNG
  windowGetBounds:   () => Promise<{ x: number; y: number; width: number; height: number }>;
  windowClick:       (x: number, y: number, button?: number) => void;
  windowMoveMouse:   (x: number, y: number) => void;
  windowSendKeys:    (keys: string[]) => void;
  windowSwitchTab:   (tab: string) => void;
  onWindowSwitchTab: (cb: (tab: string) => void) => void;
  windowStartDebug:  () => void;
  windowStopDebug:   () => void;
  onDebugMouseClick: (cb: (data: any) => void) => void;
  onDebugMouseMove:  (cb: (data: any) => void) => void;
  onDebugKeyDown:    (cb: (data: any) => void) => void;

  // --- Control ---
  controlMousePosition:          () => Promise<{ x: number; y: number }>;
  controlMouseMove:              (x: number, y: number) => void;
  controlMouseClick:             (x: number, y: number, button?: number) => void;
  controlMouseDoubleClick:       (x: number, y: number) => void;
  controlMouseDrag:              (fx: number, fy: number, tx: number, ty: number) => void;
  controlKeyboardType:           (text: string) => void;
  controlKeyboardPress:          (key: string) => void;
  controlKeyboardPressKeys:      (keys: string[]) => void;
  controlKeyboardCopy:           () => void;
  controlKeyboardPaste:          () => void;
  controlKeyboardCut:            () => void;
  controlKeyboardSelectAll:      () => void;
  controlScreenList:            () => Promise<{ ok: boolean; screens?: unknown[]; error?: string }>;
  controlScreenCapture:         (screen?: number) => Promise<string>;
  controlScreenCaptureRegion:    (x: number, y: number, w: number, h: number) => Promise<string>;
  controlScreenCaptureAndSave:  (path: string, fmt?: string) => Promise<string>;
  controlScreenCaptureWindow:    (bounds: { x: number; y: number; width: number; height: number }) => Promise<{ base64: string; width: number; height: number }>;
  controlScreenBringToForeground: (hwnd?: number) => Promise<void>;
  controlDebugGetLogs:           (filter?: string) => Promise<{ ok: boolean; result?: unknown[] }>;
  controlDebugGetStats:          () => Promise<{ ok: boolean; result?: unknown }>;
  controlDebugClear:             () => void;
  controlDebugSetLevel:          (level: string) => void;
  controlDebugExport:           (format: string) => Promise<string>;
  controlPlatformInfo:           () => Promise<{ ok: boolean; result?: { type: string; arch: string } }>;

  // --- Config ---
  controlApiGetConfig:        () => Promise<ControlApiConfig | null>;
  controlApiSetConfig:        (cfg: ControlApiConfig) => Promise<void>;
  controlApiFindAvailablePort: (host: string) => Promise<number>;
  controlApiRestart:          () => Promise<{ ok: boolean }>;
  mcpApiGetConfig:            () => Promise<McpApiConfig | null>;
  mcpApiGetCopyConfig:        () => Promise<McpCopyConfigResult | null>;
  mcpApiSetConfig:            (cfg: McpApiConfig & { token?: string | null }) => Promise<McpSetConfigResult | null>;
  mcpApiFindAvailablePort:    (host: string) => Promise<number>;
  mcpApiRestart:              () => Promise<{ ok: boolean; error?: string; listening?: boolean } | null>;
  windowCaptureGetConfig:      () => Promise<{ mode: 'auto' | 'foreground' | 'gdi' }>;
  windowCaptureSetConfig:      (cfg: { mode: 'auto' | 'foreground' | 'gdi' }) => Promise<{ mode: string } | { error: string }>;
  logGetConfig:               () => Promise<LogConfig | null>;
  logSetConfig:               (cfg: LogConfig) => Promise<void>;
  logGetDir:                  () => Promise<string>;
  logOpenFolder:              (logId: string | null) => Promise<void>;

  // --- ADB ---
  execAdb:          (args: string[]) => Promise<{ ok: boolean; stdout?: string; stderr?: string; code?: number; error?: string }>;
  execAdbScreenshot: (deviceId: string) => Promise<{ ok: boolean; screenshot?: string; error?: string }>;

  // --- ADB Bridge (本地 adb server 经 SSH 反向隧道暴露给远程 Linux) ---
  adbBridgeStatus:         () => Promise<AdbBridgeStatus>;
  adbBridgeStartServer:    () => Promise<{ ok: boolean; error?: string }>;
  adbBridgeStart:          (cfg: AdbBridgeTunnelCfg) => Promise<{ ok: boolean; error?: string; pid?: number; bindPort?: number; host?: string; user?: string }>;
  adbBridgeStop:           () => Promise<{ ok: boolean; stopped?: boolean }>;
  adbBridgeTunnelStatus:   () => Promise<AdbBridgeTunnelStatus>;
  adbBridgeListTunnels:    () => Promise<{ ok: boolean; tunnels: AdbBridgeTunnel[]; error?: string }>;
  adbBridgeSaveTunnel:     (tunnel: AdbBridgeTunnel) => Promise<{ ok: boolean; tunnels: AdbBridgeTunnel[]; error?: string }>;
  adbBridgeDeleteTunnel:   (id: string) => Promise<{ ok: boolean; tunnels: AdbBridgeTunnel[]; error?: string }>;

  // --- FTP ---
  ftpConnect:    (params: { connId: string; host: string; port?: string | number; username?: string; password?: string; connectionId?: string }) => Promise<{ ok: boolean; error?: string; code?: number; cwd?: string }>;
  ftpDisconnect: (connId: string) => Promise<{ ok: boolean }>;
  ftpList:       (connId: string, dir?: string) => Promise<{ ok: boolean; cwd?: string; items?: FtpFileEntry[]; error?: string }>;
  ftpPwd:        (connId: string) => Promise<{ ok: boolean; cwd?: string; error?: string }>;
  ftpCwd:        (connId: string, dir: string) => Promise<{ ok: boolean; cwd?: string; error?: string }>;
  ftpMkdir:      (connId: string, dir: string) => Promise<{ ok: boolean; error?: string }>;
  ftpDelete:     (connId: string, path: string) => Promise<{ ok: boolean; error?: string }>;
  ftpUpload:     (connId: string, localPath: string, remoteDir?: string) => Promise<{ ok: boolean; error?: string; code?: string; file?: string; remotePath?: string }>;
  ftpDownload:   (connId: string, remotePath: string, localDir: string, expectedSize?: number, transferId?: string) => Promise<{ ok: boolean; cancelled?: boolean; error?: string; file?: string; localPath?: string; received?: number }>;
  ftpCancel:     (transferId: string, connId?: string) => Promise<{ ok: boolean; error?: string }>;
  onFtpProgress: (connId: string, cb: (evt: FtpProgressEvent) => void) => void;

  // --- IR ---
  irLoad: () => Promise<unknown>;
  irSave: (data: unknown) => Promise<string>;
  // --- USB IR board (PL2303/CH340 NEC blaster) ---
  irBoardList: (opts?: { force?: boolean; probe?: boolean }) => Promise<Array<{ path: string; manufacturer?: string; isBoard: boolean; reason?: string }>>;
  irBoardConnect: (connId: string, port: string) => Promise<{ ok: boolean; port?: string; error?: string }>;
  irBoardSend: (connId: string, header: number, addr: number, cmd: number) => Promise<{ ok: boolean; ack?: boolean; frame?: string; error?: string; code?: string; hint?: string }>;
  irBoardSendRaw: (connId: string, hex: string) => Promise<{ ok: boolean; bytes?: number; hex?: string; error?: string; code?: string; hint?: string }>;
  irBoardDisconnect: (connId: string) => Promise<{ ok: boolean }>;


  // --- Dialog ---
  dialogOpenDirectory: () => Promise<string | null>;
  showItemInFolder: (targetPath: string) => Promise<{ ok: boolean; error?: string }>;

  // --- Console ---
  consoleLog: (...args: unknown[]) => void;

  // --- App Info ---
  appGetInfo: () => Promise<{
    exePath: string;
    mdPath: string;
    version: string;
    userDataPath: string;
    webBridgeClients: number;
    webBridgeEnabled: boolean;
    lanIp: string;
    webUiPort: number;
    webBridgePort: number;
  }>;

  // --- Platform Capabilities ---
  appGetCapabilities: () => Promise<AppCapabilities>;

  // --- Software Update ---
  updateGetState: () => Promise<UpdateState>;
  updateCheck: () => Promise<UpdateState>;
  updateDownload: () => Promise<UpdateState>;
  updateInstall: () => Promise<UpdateState>;
  updateUpgrade: () => Promise<UpdateState>;
  updateGetConfig: () => Promise<UpdateConfig>;
  updateSetConfig: (cfg: Partial<UpdateConfig>) => Promise<UpdateConfig>;
  onUpdateStatus: (callback: (state: UpdateState) => void) => () => void;

  // --- WebBridge ---
  webBridgeGetConfig: () => Promise<{ enabled: boolean; token?: string | null; hasToken?: boolean; tokenSet?: boolean; port: number; host?: string; allowRemote?: boolean; remote?: boolean; loopbackOnly?: boolean; listening?: boolean; bindError?: string | null; tokenError?: string | null; connectedIps: string[]; lanIp: string }>;
  webBridgeSetEnabled: (enabled: boolean) => Promise<void>;
  webBridgeRegenerateToken: () => Promise<string>;
  webBridgeSetToken: (token: string) => Promise<void>;
}

// The global window.electronAPI type is declared in ./types.ts (WindowAPI).
// This module re-exports ElectronAPI for explicit usage but must NOT redeclare
// the Window interface (avoid conflicting global augmentations).

export const electronAPI: ElectronAPI = new Proxy({} as ElectronAPI, {
  get(_target, prop) {
    if (!window.electronAPI) {
      console.warn(`electronAPI.${String(prop)} called before API was ready`);
      return undefined;
    }
    return (window.electronAPI as unknown as ElectronAPI)[prop as keyof ElectronAPI];
  }
});
