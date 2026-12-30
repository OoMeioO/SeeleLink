/**
 * Global Type Definitions
 */
import type { SshFileEntry, WorkspacePaths, WorkspaceItems } from './electronAPI';

export interface ComPortInfo {
  path: string;
  manufacturer?: string;
  serialNumber?: string;
  pnpId?: string;
  vendorId?: string;
  productId?: string;
  /** USB physical-port locationID (hex string, e.g. 0x1141000). */
  locationId?: string;
}

/** Layout preset: Omni (default, N1+) or Classic (existing protocol-tab layout). */
export type LayoutPreset = 'omni' | 'classic';

/** Omni tool/library views (additive; `ir-library` is the IR data management view). */
export type OmniToolId =
  | 'presets' | 'logs' | 'ir-library' | 'adb-bridge' | 'settings'
  | 'ssh' | 'serial' | 'netserial' | 'powershell' | 'cmd' | 'websocket'
  | 'android' | 'ftp' | 'device' | 'ir';

/** Active view in the Omni shell (uiStore.activeView). */
export type OmniActiveView =
  | 'home'
  | { kind: 'session'; key: string }
  | { kind: 'tool'; id: OmniToolId };

/** Connection library filter (N1 LibrarySidebar). */
export type LibraryFilter =
  | 'all' | 'favorite' | 'recent'
  | 'ssh' | 'terminal' | 'serial' | 'netserial' | 'powershell' | 'cmd' | 'websocket'
  | 'android' | 'ftp' | 'device' | 'ir';

/** UI preferences persisted to config.yaml (settings.ui) with localStorage fallback. */
export interface UiConfig {
  zoom?: number | null;
  layoutPreset?: LayoutPreset | null;
}

export type SerialTransportKind = 'local' | 'tcp' | 'agent';
export type SerialConnectionState = 'idle' | 'connecting' | 'ready' | 'reconnecting' | 'closed' | 'error';

export interface SerialConnectConfig {
  connId: string;
  port?: string;
  baudRate: string | number;
  transport?: SerialTransportKind;
  /** Tailnet target host for transport tcp/agent (100.64.0.0/10 or *.ts.net). */
  host?: string;
  /** TCP port for transport tcp/agent (agent default 9400). */
  tcpPort?: number;
  /** Remote serial device path on the Device Agent host (e.g. /dev/ttyUSB0). */
  device?: string;
  /** TLS for Device Agent (default false; tailnet WireGuard already encrypts). */
  tls?: boolean | Record<string, unknown>;
  /** Auto-reconnect with exponential backoff (default true for network transports). */
  reconnect?: boolean | Record<string, unknown>;
  /** Optional session token; when omitted main resolves the OS-keychain device token. */
  token?: string;
  allowProbe?: boolean;
  /** Expected USB physical-port binding for path-drift detection. */
  serialLocationId?: string;
  serialAdapterLabel?: string;
  /** Allow connecting even when the saved USB binding drifted. */
  allowDrift?: boolean;
}

export interface SerialPortDriftInfo {
  status: 'unbound' | 'match' | 'moved' | 'drift' | 'missing' | 'unverified';
  reason?: string;
  message?: string;
  portPath?: string;
  suggestedPath?: string | null;
  effectivePort?: string;
}

export interface SerialConnectResult {
  ok?: boolean;
  connected?: boolean;
  connId?: string;
  port?: string;
  portPath?: string;
  requestedPort?: string;
  baudRate?: string | number;
  transport?: SerialTransportKind;
  locationId?: string | null;
  adapterLabel?: string;
  device?: string | null;
  message?: string;
  portDrift?: SerialPortDriftInfo | null;
  code?: string;
  error?: string;
}

export interface SerialConnectionStatus {
  connId: string;
  transport: SerialTransportKind;
  port?: string;
  endpoint?: string;
  host?: string | null;
  tcpPort?: number | null;
  device?: string | null;
  baudRate?: string | number;
  requestedBaud?: number | null;
  locationId?: string | null;
  adapterLabel?: string | null;
  state: SerialConnectionState;
  isOpen: boolean;
  shared: boolean;
  generation?: number;
  reconnectAttempt?: number;
  nextRetryMs?: number | null;
  lastError?: { code: string; message: string; retryable: boolean } | null;
}

export interface NetSerialPeer {
  ip?: string;
  dnsName?: string;
  hostname?: string;
  name?: string;
  addresses?: string[];
  /** Persisted service port for this paired peer (defaults to the transport default when absent). */
  port?: number;
}

export interface NetSerialConfig {
  requirePaired: boolean;
  allowlist: string[];
  peers: NetSerialPeer[];
}

export interface TailnetPeerCandidate {
  id: string;
  hostname: string;
  dnsName: string;
  ips: string[];
  hosts: string[];
  online: boolean;
  os: string;
  tags: string[];
}

export interface TailnetDiscoverResult {
  ok: boolean;
  source: 'tailscale-status' | 'manual-fallback' | string;
  reason?: string;
  error?: string;
  backendState?: string;
  running?: boolean;
  magicDnsSuffix?: string | null;
  self?: TailnetPeerCandidate | null;
  peers: TailnetPeerCandidate[];
}

export interface SavedConn {
  id: string;
  name: string;
  type: 'ssh' | 'serial' | 'netserial' | 'powershell' | 'cmd' | 'websocket' | 'ftp';
  host?: string;
  port?: string;
  username?: string;
  password?: string;
  /** Public API view: true when a password is stored in the OS keychain. */
  hasPassword?: boolean;
  /** Public API view: stored password exists but cannot be decrypted on this machine (keychain/machine-bound). */
  passwordUnavailable?: boolean;
  serialPort?: string;
  baudRate?: string;
  /** USB physical-port locationID bound to this saved serial connection. */
  serialLocationId?: string;
  /** Stable USB adapter label bound to this saved serial connection. */
  serialAdapterLabel?: string;
  url?: string;
  // ── N1 connection library metadata (optional, additive) ──────────────
  /** Pinned to the 收藏 section of the unified connection library. */
  favorite?: boolean;
  /** Group id in the unified library (null/undefined = 未分组). */
  groupId?: string | null;
  /** Last opened timestamp (ms since epoch) for 最近 sorting. */
  lastUsedAt?: number;
  // ── Tailnet network serial session (in-memory workspace session only) ──
  /** Network serial transport: raw TCP or SeeleLink Device Agent. */
  serialTransport?: SerialTransportKind;
  /** Tailnet target host (100.64.0.0/10 or MagicDNS *.ts.net). */
  serialHost?: string;
  /** Service port on the tailnet host (1-65535). */
  serialTcpPort?: number;
  /** Remote serial device path for Device Agent transport (e.g. /dev/ttyUSB0). */
  serialDevice?: string;
  /** Use TLS for Device Agent (default false; tailnet WireGuard already encrypts). */
  serialTls?: boolean;
  /** Auto-reconnect with exponential backoff (default true). */
  serialReconnect?: boolean;
}

// FTP types
export interface FtpFileEntry {
  name: string;
  type: 'dir' | 'file' | 'unknown';
  size: number;
  mtime: string;
}

export interface FtpProgressEvent {
  /** 下载任务 id(同一文件并发下载时用它精确匹配进度) */
  id?: string;
  op: 'upload' | 'download';
  file: string;
  sent: number;
  total: number;
  size: string;
  pct: number;
}

export interface ConnectionTab {
  id: string;
  connId: string;
  conn: SavedConn;
  isConnected: boolean;
  isInitializing?: boolean;
}

// ADB Bridge types
export interface AdbBridgeDevice {
  serial: string;
  state: string;
  model?: string;
}

export interface AdbBridgeStatus {
  ok: boolean;
  adbPath?: string;
  serverRunning: boolean;
  devices: AdbBridgeDevice[];
  winIps: { name: string; ip: string }[];
  sshAvailable: boolean;
  sshPath?: string | null;
  error?: string;
}

export interface AdbBridgeTunnelCfg {
  host: string;
  user: string;
  sshPort?: string | number;
  keyPath?: string;
  bindPort?: string | number;
}

/** 已保存的 ADB 反向隧道配置(data.adbTunnels,桌面端左栏列表用) */
export interface AdbBridgeTunnel {
  id: string;
  name: string;
  host: string;
  user: string;
  sshPort?: string | number;
  bindPort?: string | number;
  keyPath?: string;
}

export interface AdbBridgeTunnelStatus {
  ok: boolean;
  running: boolean;
  pid?: number;
  host?: string;
  user?: string;
  sshPort?: string | number;
  bindPort?: string | number;
  keyPath?: string;
  startedAt?: string;
  exitCode?: number | null;
  linuxPortInUse?: boolean;
  error?: string;
}

// Android types (P2-1)
export interface AndroidDevice {
  id: string;
  ip?: string;
  port?: number;
  type: 'usb' | 'network';
  status: string;
  model?: string;
  manufacturer?: string;
  version?: string;
  error?: string;
  deviceId?: string;
  /** adb devices -l product: field */
  product?: string;
  /** adb devices -l usb:/transport serial (USB serial) */
  serial?: string;
}

export interface ConnectionTab {
  id: string;
  connId: string;
  device: AndroidDevice;
  isConnected: boolean;
  [key: string]: unknown;
}

export interface AndroidHierarchy {
  ok: boolean;
  error?: string;
  [key: string]: any;
}

export interface AndroidPageInfo {
  ok: boolean;
  package?: string;
  activity?: string;
  error?: string;
  [key: string]: any;
}

// ── scrcpy 实时投屏 ────────────────────────────────────────────
export interface AndroidStreamInfo {
  ok: boolean;
  deviceName?: string;
  codec?: string;
  width?: number;
  height?: number;
  mode?: string;
  fallbackReason?: string;
  error?: string;
  /** 主进程累计转发的原始视频帧数(看门狗区分静态画面 vs 有帧但 UI 不更新) */
  rawFrames?: number;
  lastRawFrameAt?: number;
  /** 采集进程/视频 socket 是否存活 */
  captureAlive?: boolean;
}

export type AndroidVideoEvent =
  | { type: 'session'; width: number; height: number; clientResize?: boolean }
  | { type: 'config'; data: Uint8Array; codec?: string }
  | { type: 'data'; keyframe: boolean; pts: number; data: Uint8Array; codec?: string }
  | { type: 'error'; error: string }
  | { type: 'closed' };

export type AndroidControlEvent =
  | { type: 'touch'; action: 0 | 1 | 2; pointerId?: number; x: number; y: number; width: number; height: number; pressure?: number; actionButton?: number; buttons?: number }
  | { type: 'key'; action: 0 | 1; keycode: number; repeat?: number; metaState?: number }
  | { type: 'scroll'; x: number; y: number; width: number; height: number; scrollX?: number; scrollY?: number; buttons?: number }
  | { type: 'backOrScreenOn'; action?: 0 | 1 }
  | { type: 'power'; on: boolean }
  | { type: 'rotate' }
  | { type: 'text'; text: string };

// Config types (P2-2)
export interface ControlApiConfig {
  enabled: boolean;
  host: string;
  port: number;
}

export interface McpApiConfig {
  enabled: boolean;
  host: string;
  port: number;
  /** True when a token is persisted (the token itself is never returned here). */
  tokenSet?: boolean;
  /** True when the MCP HTTP server is currently listening. */
  listening?: boolean;
}

/** Result of the dedicated, user-triggered Copy Config IPC. */
export interface McpCopyConfigResult {
  ok: boolean;
  /** Ready-to-paste mcpServers JSON (includes Authorization only when a token is set). */
  json?: string;
  error?: string;
  enabled?: boolean;
  host?: string;
  port?: number;
  tokenSet?: boolean;
  listening?: boolean;
}

/** Result of an MCP setConfig/restart call (never contains the token). */
export interface McpSetConfigResult {
  ok: boolean;
  error?: string;
  /** True when the config was persisted even though the server failed to listen. */
  saved?: boolean;
  enabled?: boolean;
  host?: string;
  port?: number;
  tokenSet?: boolean;
  listening?: boolean;
}

export interface LogConfig {
  enabled: boolean;
  path: string | null;
  /** Explicit opt-in to record redacted payload transcripts (default false = metadata only). */
  transcript?: boolean;
  retentionDays?: number;
}

// IR Types
export interface IRCommandDef {
  id: string;
  name: string;
  category: string;
  deviceTypeId?: string;
  frequency?: number;
  pattern?: string;
  protocol?: string;
  repeat?: number;
  description?: string;
  /**
   * ADB 按键/命令(优先于 pattern 广播):`-s <device>` 之后追加的参数,
   * 例如 `['shell','input','keyevent','19']`(方向键上)。配置了此项时,
   * ADB 连接的设备直接执行该命令,不再发 com.irremote.transmit 广播。
   */
  adbArgs?: string[];
}

export interface IRDeviceType {
  id: string;
  name: string;
  category: string;
  description?: string;
}

export interface IRDevice {
  id: string;
  name: string;
  connectionType: 'usb-serial' | 'usb-adb' | 'network-adb';
  port?: string;
  adbDeviceId?: string;
  deviceTypeId: string;
  customCommands?: IRCommandDef[];
}

export interface IRSequence {
  id: string;
  name: string;
  deviceId: string;
  steps: { commandId: string; delayMs: number }[];
}

export interface IRData {
  deviceTypes: IRDeviceType[];
  commands: IRCommandDef[];
  devices: IRDevice[];
  sequences: IRSequence[];
}

// ── Serial 预设指令按钮 ─────────────────────────────────────────────────
/** Serial 预设指令按钮:点击后按 lines 逐行发送,每行末尾补回车(与手工回车一致)。
 *  例如 su ↵ logcat | grep -iE "myapp" → lines: ['su', 'logcat | grep -iE "myapp"'] */
export interface SerialPresetButton {
  id: string;
  /** 按钮显示文字(如 "su" / "logcat") */
  label: string;
  /** 指令行:逐行发送,非末行固定补 "\r";末行是否补回车由 sendEnter 控制 */
  lines: string[];
  /** 末行发送后是否补回车(默认 true;纯文本粘贴可关掉) */
  sendEnter?: boolean;
}

// ── Operation Presets ────────────────────────────────────────────────────
// A preset describes a device operation (install APK, power off, pull
// device logs, dump props…) as data — one or more VARIANT recipes that run
// the SAME operation through different transports (adb / serial / ssh).
// Builtin presets live in electron/presets/*.json; users/teams add more via
// ~/.seelelink/plugins/<plugin>/presets/*.json (later source overrides).
export interface PresetInput {
  key: string;
  label: string;
  type?: 'text' | 'password' | 'file' | 'device';
  default?: string;
  help?: string;
}

export type PresetStep =
  | { action: 'adb'; args: string[]; name?: string }
  | { action: 'adbKeyevent'; code: number; name?: string }
  | { action: 'serial'; send: string; expect?: string; name?: string }
  | { action: 'ssh'; cmd: string; name?: string }
  | { action: 'wait'; ms: number; name?: string }
  | { action: 'ftpUpload'; localPath: string; remoteDir?: string; name?: string }
  | { action: 'logSession.start'; params?: Record<string, unknown>; name?: string }
  | { action: 'logSession.stop'; connIdKey?: string; name?: string }
  | { action: 'prop'; tag?: string; key?: string; name?: string }
  | { action: 'note'; text?: string; name?: string };

export interface PresetVariant {
  id: string;
  label: string;
  transport: 'adb' | 'serial' | 'ssh';
  requires?: { device?: boolean; conn?: boolean };
  steps: PresetStep[];
}

export interface OperationPreset {
  id: string;
  name: string;
  description?: string;
  category?: string;
  icon?: string;
  inputs?: PresetInput[];
  variants: PresetVariant[];
  _source?: 'builtin' | 'plugin';
  _plugin?: string;
  _file?: string;
}

// ── Log Sessions ─────────────────────────────────────────────────────────
// Managed log capture storage: per-device session dir ~/.seelelink/logs/<dev>/
// <sessionId>/ with single-file SIZE ROLLOVER (seg-NNNN.log) and a GLOBAL
// QUOTA + LRU cleanup so a debug session can't grow unbounded.
export interface LogSessionStartParams {
  connId: string;
  device: string;
  tags?: string[];        // whitelist: keep line if it contains ANY of these
  excludeTags?: string[]; // blacklist: drop line if it contains ANY of these
  maxFileMb?: number;
  maxTotalMb?: number;
  suffix?: string;
  fileName?: string;
}

export interface LogSessionInfo {
  ok: boolean;
  error?: string;
  connId?: string;
  sessionId?: string;
  device?: string;
  sessionDir?: string;
  startedAt?: string;
  running?: boolean;
  sizeMb?: number;
  seg?: number;
  tags?: string[];
  excludeTags?: string[];
}

export interface LogSessionEntry {
  device: string;
  session: string;
  sessionDir: string;
  sizeMb: number;
  mtime: string | number | Date;
}

export interface LogSessionListResult {
  ok: boolean;
  sessions: LogSessionEntry[];
  totalMb: number;
  config: {
    logsRoot: string;
    maxFileMb: number;
    maxTotalMb: number;
  };
}

export interface LogSessionConfig {
  logsRoot?: string;
  maxFileMb?: number;
  maxTotalMb?: number;
}

/** Startup / background-mode settings (tray + auto-launch). */
export interface StartupConfig {
  autoLaunch: boolean;          // OS login item (开机自启)
  launchHidden: boolean;        // start in tray-only background mode
  minimizeToTray: boolean;      // close button hides instead of quitting
}

/** Software update state pushed from the main process. */
export interface UpdateSigningInfo {
  bundleId?: string;
  identityName?: string;
  authority?: string;
  certificateSha1?: string;
  designatedRequirement?: string;
}
export interface UpdateAssetInfo {
  name: string;
  sha256: string;
  size: number | null;
  asarSha256?: string | null;
}
export interface UpdateState {
  supported: boolean;
  platform: string;
  canAutoInstall: boolean;
  installMode: 'silent' | 'ota' | 'link' | 'installer';
  currentVersion: string;
  latestVersion: string | null;
  status: 'idle' | 'dev' | 'checking' | 'available' | 'not-available' | 'downloading' | 'verifying' | 'installing' | 'restarting' | 'downloaded' | 'error';
  stage?: string;
  progress: number;
  releaseUrl: string | null;
  notes: string;
  error: string | null;
  checkedAt: number | null;
  repo: string;
  manifestUrl?: string | null;
  manifestSource?: string;
  signing?: UpdateSigningInfo | null;
  asset?: UpdateAssetInfo | null;
  installedVersion?: string | null;
  backupPath?: string | null;
  preserved?: {
    configHashBefore?: string | null;
    configHashAfter?: string | null;
    configUnchanged: boolean;
    keychainPresentBefore: boolean;
    keychainPresentAfter: boolean;
  } | null;
}

export interface UpdateConfig {
  autoCheck: boolean;
  manifestUrl?: string;
  error?: string | null;
}

/** 平台能力描述（由后端适配器提供，前端据此做 UI 决策） */
export interface AppCapabilities {
  os: 'darwin' | 'win32' | 'linux' | string;
  window: {
    chrome: 'native-traffic-lights' | 'custom' | 'web';
    menu: 'native' | 'in-window' | 'none';
    modifiers: 'cmd' | 'ctrl';
  };
  shells: Array<{ id: string; label: string }>;
  features: {
    powershell: boolean;
    cmd: boolean;
    gdiCapture: boolean;
    adb: boolean;
    serial: boolean;
    autoLaunch: boolean;
    adbBridge: boolean;
    /** 是否实现了桌面自动化（鼠标/键盘/截图控制） */
    automation: boolean;
  };
  serial: { pattern: string };
  update: { install: 'nsis-silent' | 'installer' | 'external' };
}

/** A single ADB device visible to the local adb server. */
export interface AdbDeviceStatus {
  id: string;                   // serial (e.g. 192.0.2.162:5555)
  state: 'device' | 'offline' | 'unauthorized' | string;
  model?: string;
  product?: string;
}

export interface WindowAPI {
  /** 宿主平台（preload 注入；浏览器模式为 undefined） */
  platform?: 'darwin' | 'win32' | 'linux' | string;

  // PowerShell
  psConnect: (connId: string) => Promise<void>;
  psExecute: (connId: string, cmd: string) => Promise<void>;
  psDisconnect: (connId: string) => Promise<void>;
  psResize: (connId: string, cols: number, rows: number) => Promise<string>;
  onPsData: (connId: string, callback: (data: string) => void) => void;
  
  // SSH
  sshConnect: (config: { connId: string; host: string; port?: string; username: string; password?: string; connectionId?: string; savedConnectionId?: string }) => Promise<void>;
  sshDisconnect: (connId: string) => Promise<void>;
  sshExecute: (connId: string, cmd: string) => Promise<void>;
  sshResize: (connId: string, cols: number, rows: number) => Promise<string>;
  onSshData: (connId: string, callback: (data: string) => void) => void;
  
  // Serial
  serialConnect: (config: SerialConnectConfig) => Promise<SerialConnectResult | string>;
  serialDisconnect: (connId: string) => Promise<void>;
  serialExecute: (connId: string, data: string) => Promise<unknown>;
  serialList: () => Promise<ComPortInfo[]>;
  serialStatus?: (connId?: string) => Promise<{ ok: boolean; connections: SerialConnectionStatus[] }>;
  serialPresetsGet: (connId: string) => Promise<{ ok: boolean; presets: SerialPresetButton[]; count?: number }>;
  serialPresetsSave: (connId: string, presets: SerialPresetButton[]) => Promise<{ ok: boolean; presets: SerialPresetButton[]; count?: number }>;
  onSerialData: (connId: string, callback: (data: string) => void) => void;
  onSerialState?: (connId: string, callback: (status: SerialConnectionStatus) => void) => void;
  netSerialConfigGet?: () => Promise<{ ok: boolean } & NetSerialConfig>;
  netSerialPair?: (params: { host: string; port?: number; name?: string } | string) => Promise<{ ok: boolean; added?: boolean; peer?: NetSerialPeer; error?: string } & Partial<NetSerialConfig>>;
  netSerialUnpair?: (params: { host: string } | string) => Promise<{ ok: boolean; removed?: boolean; error?: string } & Partial<NetSerialConfig>>;
  netSerialDiscover?: () => Promise<TailnetDiscoverResult>;
  
  // WebSocket
  wsConnect: (connId: string, url: string) => Promise<void>;
  wsDisconnect: (connId: string) => Promise<void>;
  wsSend: (connId: string, data: string) => Promise<void>;
  onWsData: (connId: string, callback: (data: string) => void) => void;
  
  // CMD
  cmdConnect: (connId: string) => Promise<void>;
  cmdExecute: (connId: string, cmd: string) => Promise<void>;
  cmdDisconnect: (connId: string) => Promise<void>;
  cmdResize: (connId: string, cols: number, rows: number) => Promise<string>;
  onCmdData: (connId: string, callback: (data: string) => void) => void;
  
  // Misc
  consoleLog: (...args: unknown[]) => void;
  saveConnection: (conn: SavedConn) => Promise<void>;
  loadConnections: () => Promise<SavedConn[]>;
  deleteConnection: (id: string) => Promise<void>;
  
  // Window
  windowMinimize: () => void;
  windowMaximize: () => void;
  windowClose: () => void;
  windowHide: () => void;
  windowIsFullScreen?: () => Promise<boolean>;
  onFullScreenChange?: (cb: (value: boolean) => void) => () => void;
  /** Control API `window:switchTab` → 渲染进程切主导航页 */
  onWindowSwitchTab?: (cb: (tab: string) => void) => void;

  // Background / startup mode (tray, auto-launch)
  startupGetConfig: () => Promise<StartupConfig>;
  startupSetConfig: (cfg: Partial<StartupConfig>) => Promise<StartupConfig>;

  // Software update (desktop only)
  updateGetState: () => Promise<UpdateState>;
  updateCheck: () => Promise<UpdateState>;
  updateDownload: () => Promise<UpdateState>;
  updateInstall: () => Promise<UpdateState>;
  updateUpgrade: () => Promise<UpdateState>;
  updateGetConfig: () => Promise<UpdateConfig>;
  updateSetConfig: (cfg: Partial<UpdateConfig>) => Promise<UpdateConfig>;
  onUpdateStatus: (callback: (state: UpdateState) => void) => () => void;

  // ADB realtime status
  adbGetStatus: () => Promise<AdbDeviceStatus[]>;
  onAdbStatusChanged: (callback: (devices: AdbDeviceStatus[]) => void) => void;

  // Real exit (File → Exit), distinct from windowClose (hide to tray)
  appQuit: () => void;

  // App info (version / paths)
  appGetInfo?: () => Promise<{
    version: string;
    exePath?: string;
    mdPath?: string;
    userDataPath?: string;
    lanIp?: string;
    webBridgeClients?: number;
    webBridgeEnabled?: boolean;
    webUiPort?: number;
    webBridgePort?: number;
  }>;

  // 平台能力（窗口 chrome / 终端类型 / 功能显隐）
  appGetCapabilities?: () => Promise<AppCapabilities>;
  
  // Settings
  controlApiGetConfig: () => Promise<{ enabled: boolean; host: string; port: number } | null>;
  controlApiSetConfig: (cfg: { enabled: boolean; host: string; port: number }) => Promise<void>;
  mcpApiGetConfig: () => Promise<{ enabled: boolean; host: string; port: number; tokenSet?: boolean; listening?: boolean; token?: string | null } | null>;
  mcpApiGetCopyConfig: () => Promise<McpCopyConfigResult | null>;
  mcpApiSetConfig: (cfg: { enabled: boolean; host: string; port: number; token?: string | null }) => Promise<McpSetConfigResult | null>;
  mcpApiRestart: () => Promise<{ ok: boolean; error?: string; listening?: boolean } | null>;

  // Android
  androidConnect: (connId: string, deviceId: string) => Promise<void>;
  androidDisconnect: (connId: string) => Promise<void>;
  androidGetLocalIp: () => Promise<{ ok: boolean; ips?: { name: string; ip: string; netmask: string; mac: string }[]; error?: string }>;
  androidGetLocalIpForTarget: (targetIp: string) => Promise<{ ok: boolean; localIp?: string; interface?: string; error?: string }>;
  androidScanNetwork: (options?: { timeout?: number; targetIp?: string; port?: number; allowSubnetScan?: boolean }) => Promise<{
    ok: boolean;
    devices: {
      id: string;
      ip: string;
      port: number;
      type: 'network';
      status: string;
      model?: string;
      manufacturer?: string;
      version?: string;
      error?: string;
    }[];
    scanned?: number;
    openPorts?: number;
    mdnsServices?: number;
    timeouts?: number;
    hint?: string;
    error?: string;
  }>;

  /** 拖文件到输入框时取本地绝对路径(Electron webUtils) */
  getPathForFile?: (file: File) => string;

  // ADB
  execAdb: (args: string[]) => Promise<{ ok: boolean; stdout?: string; stderr?: string; code?: number; error?: string }>;
  execAdbScreenshot: (deviceId: string) => Promise<{ ok: boolean; screenshot?: string; error?: string }>;

  // scrcpy 实时投屏(视频 + 控制)
  androidStreamStart: (deviceId: string, options?: { maxSize?: number; maxFps?: number; videoBitRate?: number; videoCodec?: string }) => Promise<AndroidStreamInfo>;
  androidStreamStop: (deviceId: string) => Promise<{ ok: boolean; error?: string }>;
  androidStreamStatus: (deviceId: string) => Promise<{ ok: boolean; streaming: boolean; deviceName?: string; codec?: string; width?: number; height?: number; mode?: string; rawFrames?: number; lastRawFrameAt?: number; captureAlive?: boolean }>;
  androidStreamBootstrap: (deviceId: string) => Promise<{ ok: boolean; codec?: string; config?: Uint8Array | null; keyframe?: { data: Uint8Array; pts: number } | null; error?: string; width?: number; height?: number; mode?: string }>;
  androidStreamControl: (deviceId: string, event: AndroidControlEvent) => void;
  onAndroidVideo: (deviceId: string, cb: (ev: AndroidVideoEvent) => void) => () => void;

  // ADB Bridge — expose local adb server to remote Linux via SSH reverse tunnel
  adbBridgeStatus: () => Promise<AdbBridgeStatus>;
  adbBridgeStartServer: () => Promise<{ ok: boolean; error?: string }>;
  adbBridgeStart: (cfg: AdbBridgeTunnelCfg) => Promise<{ ok: boolean; error?: string; pid?: number; bindPort?: number; host?: string; user?: string }>;
  adbBridgeStop: () => Promise<{ ok: boolean; stopped?: boolean }>;
  adbBridgeTunnelStatus: () => Promise<AdbBridgeTunnelStatus>;
  adbBridgeListTunnels: () => Promise<{ ok: boolean; tunnels: AdbBridgeTunnel[]; error?: string }>;
  adbBridgeSaveTunnel: (tunnel: AdbBridgeTunnel) => Promise<{ ok: boolean; tunnels: AdbBridgeTunnel[]; error?: string }>;
  adbBridgeDeleteTunnel: (id: string) => Promise<{ ok: boolean; tunnels: AdbBridgeTunnel[]; error?: string }>;

  // FTP
  ftpConnect: (params: { connId: string; host: string; port?: string | number; username?: string; password?: string; connectionId?: string }) => Promise<{ ok: boolean; error?: string; code?: number; cwd?: string }>;
  ftpDisconnect: (connId: string) => Promise<{ ok: boolean }>;
  ftpList: (connId: string, dir?: string) => Promise<{ ok: boolean; cwd?: string; items?: FtpFileEntry[]; error?: string }>;
  ftpPwd: (connId: string) => Promise<{ ok: boolean; cwd?: string; error?: string }>;
  ftpCwd: (connId: string, dir: string) => Promise<{ ok: boolean; cwd?: string; error?: string }>;
  ftpMkdir: (connId: string, dir: string) => Promise<{ ok: boolean; error?: string }>;
  ftpDelete: (connId: string, path: string) => Promise<{ ok: boolean; error?: string }>;
  ftpUpload: (connId: string, localPath: string, remoteDir?: string) => Promise<{ ok: boolean; error?: string; code?: string; file?: string; remotePath?: string }>;
  ftpDownload: (connId: string, remotePath: string, localDir: string, expectedSize?: number, transferId?: string) => Promise<{ ok: boolean; cancelled?: boolean; error?: string; file?: string; localPath?: string; received?: number }>;
  ftpCancel: (transferId: string, connId?: string) => Promise<{ ok: boolean; error?: string }>;
  onFtpProgress: (connId: string, cb: (evt: FtpProgressEvent) => void) => void;

  // SSH 路径跟随 / 统一工作区
  sshFollowDir: (connId: string) => Promise<{ ok: boolean; path?: string; entries?: SshFileEntry[] | null; error?: string }>;
  sshFollowCd: (connId: string, dir: string) => Promise<{ ok: boolean; error?: string }>;
  onSshDirChanged: (cb: (payload: { connId: string; path: string; entries: SshFileEntry[] | null; error?: string }) => void) => void;
  followPathGetConfig: () => Promise<{ enabled: boolean }>;
  followPathSetConfig: (cfg: { enabled: boolean }) => Promise<{ enabled: boolean }>;
  workspaceGetConfig: () => Promise<{ root: string; items: WorkspaceItems; paths: WorkspacePaths }>;
  workspaceSetConfig: (cfg: { root: string; items?: Partial<WorkspaceItems> }) => Promise<{ root: string; items: WorkspaceItems; paths: WorkspacePaths }>;
  workspaceSaveScreenshot: (base64: string) => Promise<{ ok: boolean; file?: string; error?: string }>;
  configGetPath: () => Promise<{ path: string; exists: boolean }>;
  configOpen: () => Promise<{ ok: boolean; error?: string | null }>;
  uiGetConfig: () => Promise<UiConfig>;
  uiSetConfig: (cfg: UiConfig) => Promise<UiConfig>;

  // IR Storage
  irLoad: () => Promise<unknown>;
  irSave: (data: unknown) => Promise<string>;
  // --- USB IR board (PL2303/CH340 NEC blaster) ---
  irBoardList: (opts?: { force?: boolean; probe?: boolean }) => Promise<Array<{ path: string; manufacturer?: string; isBoard: boolean; reason?: string }>>;
  irBoardConnect: (connId: string, port: string) => Promise<{ ok: boolean; port?: string; error?: string }>;
  irBoardSend: (connId: string, header: number, addr: number, cmd: number) => Promise<{ ok: boolean; ack?: boolean; frame?: string; error?: string; code?: string; hint?: string }>;
  irBoardSendRaw: (connId: string, hex: string) => Promise<{ ok: boolean; bytes?: number; hex?: string; error?: string; code?: string; hint?: string }>;
  irBoardDisconnect: (connId: string) => Promise<{ ok: boolean }>;


  // Dialog
  dialogOpenDirectory: () => Promise<string | null>;
  showItemInFolder: (targetPath: string) => Promise<{ ok: boolean; error?: string }>;

  // ── Legacy Session Log API (preload log:* — distinct from log-session:*) ──
  logGetConfig: () => Promise<{ enabled: boolean; path: string | null; transcript?: boolean; retentionDays?: number } | null>;
  logSetConfig: (config: { enabled: boolean; path?: string | null; transcript?: boolean; retentionDays?: number }) => Promise<void>;
  logOpenFolder: (logId: string | null) => Promise<void>;

  // ── WebBridge management ─────────────────────────────────────────────
  webBridgeGetConfig: () => Promise<{ enabled: boolean; token?: string | null; hasToken?: boolean; tokenSet?: boolean; port: number; host?: string; allowRemote?: boolean; remote?: boolean; loopbackOnly?: boolean; listening?: boolean; bindError?: string | null; tokenError?: string | null; connectedIps: string[]; lanIp: string }>;
  webBridgeSetEnabled: (enabled: boolean) => Promise<void>;
  webBridgeRegenerateToken: () => Promise<string>;
  webBridgeSetToken: (token: string) => Promise<{ ok: boolean; error?: string }>;
  controlApiRestart?: () => Promise<void>;
  onConnectionsChanged?: (cb: () => void) => void;

  // ── Operation Presets ─────────────────────────────────────────────────
  presetsList: () => Promise<{ ok: boolean; presets: OperationPreset[]; sources: { source: string; dir: string; count: number }[] }>;
  presetsGet: (id: string) => Promise<OperationPreset | null>;

  // ── Log Sessions ──────────────────────────────────────────────────────
  logSessionStart: (params: LogSessionStartParams) => Promise<LogSessionInfo>;
  logSessionStop: (connId: string) => Promise<LogSessionInfo>;
  logSessionList: () => Promise<LogSessionListResult>;
  logSessionCleanup: () => Promise<{ ok: boolean; removed?: { session: string; device: string; sizeMb: number }[]; totalMb?: number; over?: boolean }>;
  logSessionDelete: (device: string, session: string) => Promise<{ ok: boolean; error?: string }>;
  logSessionOpen: (device: string, session: string) => Promise<{ ok: boolean; error?: string }>;
  logSessionConfig: (cfg?: LogSessionConfig) => Promise<{ ok: boolean; config: { logsRoot: string; maxFileMb: number; maxTotalMb: number } }>;

  // Window Capture Config
  windowCaptureGetConfig: () => Promise<{ mode: 'auto' | 'foreground' | 'gdi' }>;
  windowCaptureSetConfig: (mode: { mode: 'auto' | 'foreground' | 'gdi' }) => Promise<{ mode: string } | { error: string }>;
  controlScreenCaptureWindow: (bounds: { x: number; y: number; width: number; height: number }) => Promise<{ base64?: string; width?: number; height?: number; error?: string }>;
  controlScreenBringToForeground: (hwnd?: number) => Promise<{ ok: boolean; error?: string }>;
}

declare global {
  interface Window {
    electronAPI?: WindowAPI;
  }
}
