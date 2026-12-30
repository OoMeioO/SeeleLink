/**
 * webAPI.ts — WebSocket-based API client for browser environments
 *
 * This module provides the same ElectronAPI interface but uses WebSocket
 * to communicate with the WebBridge server running in the Electron main process.
 *
 * Usage:
 *   import { webAPI } from './webAPI';
 *   // Or auto-detected in App.tsx
 */

import type { SavedConn, ComPortInfo, AndroidDevice, AndroidHierarchy, AndroidPageInfo, AndroidStreamInfo, AndroidVideoEvent, AndroidControlEvent, ControlApiConfig, McpApiConfig, McpCopyConfigResult, McpSetConfigResult, LogConfig, FtpFileEntry, FtpProgressEvent, AdbBridgeStatus, AdbBridgeTunnelCfg, AdbBridgeTunnelStatus, AdbBridgeTunnel, OperationPreset, LogSessionStartParams, LogSessionInfo, StartupConfig, AdbDeviceStatus, SerialPresetButton, UpdateState, UpdateConfig, AppCapabilities, SerialConnectConfig, SerialConnectResult, SerialConnectionStatus, NetSerialConfig, TailnetDiscoverResult } from './types.js';

export type { SavedConn, ComPortInfo, AndroidDevice, AndroidHierarchy, AndroidPageInfo, AndroidStreamInfo, AndroidVideoEvent, AndroidControlEvent, ControlApiConfig, McpApiConfig, McpCopyConfigResult, McpSetConfigResult, LogConfig, FtpFileEntry, FtpProgressEvent, AdbBridgeStatus, AdbBridgeTunnelCfg, AdbBridgeTunnelStatus, OperationPreset, LogSessionStartParams, LogSessionInfo, StartupConfig, AdbDeviceStatus };

interface WebAPI {
  // --- Connection management ---
  saveConnection: (conn: SavedConn) => Promise<void>;
  loadConnections: () => Promise<SavedConn[]>;
  deleteConnection: (id: string) => Promise<void>;

  // --- PowerShell ---
  psConnect: (connId: string) => Promise<void>;
  psExecute: (connId: string, cmd: string) => Promise<void>;
  psDisconnect: (connId: string) => Promise<void>;
  psResize: (connId: string, cols: number, rows: number) => Promise<string>;
  onPsData: (connId: string, cb: (data: string) => void) => void;
  onPsError: (connId: string, cb: (data: string) => void) => void;

  // --- CMD ---
  cmdConnect: (connId: string) => Promise<void>;
  cmdExecute: (connId: string, cmd: string) => Promise<void>;
  cmdDisconnect: (connId: string) => Promise<void>;
  cmdReady: (connId: string) => Promise<void>;
  cmdResize: (connId: string, cols: number, rows: number) => Promise<string>;
  onCmdData: (connId: string, cb: (data: string) => void) => void;

  // --- SSH ---
  sshConnect: (config: { connId: string; host: string; port?: string; username: string; password: string; connectionId?: string; savedConnectionId?: string }) => Promise<void>;
  sshDisconnect: (connId: string) => Promise<void>;
  sshExecute: (connId: string, cmd: string) => Promise<void>;
  sshResize: (connId: string, cols: number, rows: number) => Promise<string>;
  onSshData: (connId: string, cb: (data: string) => void) => void;

  // --- Serial ---
  serialList: () => Promise<ComPortInfo[]>;
  serialConnect: (config: SerialConnectConfig) => Promise<SerialConnectResult | string>;
  serialDisconnect: (connId: string) => Promise<void>;
  serialExecute: (connId: string, data: string) => Promise<unknown>;
  serialStatus: (connId?: string) => Promise<{ ok: boolean; connections: SerialConnectionStatus[] }>;
  onSerialData: (connId: string, cb: (data: string) => void) => void;
  onSerialState: (connId: string, cb: (status: SerialConnectionStatus) => void) => void;
  netSerialConfigGet: () => Promise<{ ok: boolean } & NetSerialConfig>;
  netSerialPair: (params: { host: string; port?: number; name?: string } | string) => Promise<{ ok: boolean; added?: boolean; peer?: unknown; error?: string } & Partial<NetSerialConfig>>;
  netSerialUnpair: (params: { host: string } | string) => Promise<{ ok: boolean; removed?: boolean; error?: string } & Partial<NetSerialConfig>>;
  netSerialDiscover: () => Promise<TailnetDiscoverResult>;

  // --- WebSocket ---
  wsConnect: (connId: string, url: string) => Promise<void>;
  wsDisconnect: (connId: string) => Promise<void>;
  wsSend: (connId: string, data: string) => Promise<void>;
  onWsData: (connId: string, cb: (data: string) => void) => void;

  // --- Android ---
  androidDevices: () => Promise<AndroidDevice[]>;
  androidConnect: (connId: string, deviceId: string) => Promise<void>;
  androidDisconnect: (connId: string) => Promise<void>;
  androidScreenshot: (connId: string) => Promise<{ ok: boolean; screenshot?: string; error?: string }>;
  androidHierarchy: (connId: string) => Promise<AndroidHierarchy>;
  androidPageInfo: (connId: string) => Promise<AndroidPageInfo>;
  androidTap: (connId: string, x: number, y: number) => Promise<void>;
  androidSwipe: (connId: string, sx: number, sy: number, ex: number, ey: number, dur?: number) => Promise<void>;
  androidText: (connId: string, text: string) => Promise<void>;
  androidKey: (connId: string, keycode: number) => Promise<void>;
  androidGetLocalIp: () => Promise<{ name: string; ip: string; netmask: string; mac: string }[]>;
  androidScanNetwork: (options: { timeout?: number; targetIp?: string; port?: number; allowSubnetScan?: boolean }) => Promise<{ ok: boolean; devices: AndroidDevice[]; scanned?: number; openPorts?: number; mdnsServices?: number; timeouts?: number; hint?: string; error?: string }>;
  onAndroidData: (connId: string, cb: (data: string) => void) => void;

  // scrcpy 实时投屏
  androidStreamStart: (deviceId: string, options?: { maxSize?: number; maxFps?: number; videoBitRate?: number; videoCodec?: string }) => Promise<AndroidStreamInfo>;
  androidStreamStop: (deviceId: string) => Promise<{ ok: boolean; error?: string }>;
  androidStreamStatus: (deviceId: string) => Promise<{ ok: boolean; streaming: boolean; deviceName?: string; codec?: string; width?: number; height?: number; mode?: string; rawFrames?: number; lastRawFrameAt?: number; captureAlive?: boolean }>;
  androidStreamBootstrap: (deviceId: string) => Promise<{ ok: boolean; codec?: string; config?: Uint8Array | null; keyframe?: { data: Uint8Array; pts: number } | null; error?: string; width?: number; height?: number; mode?: string }>;
  androidStreamControl: (deviceId: string, event: AndroidControlEvent) => void;
  onAndroidVideo: (deviceId: string, cb: (ev: AndroidVideoEvent) => void) => () => void;

  // --- Window ---
  windowMinimize: () => void;
  windowMaximize: () => void;
  windowClose: () => void;
  windowHide: () => void;
  windowIsMaximized: () => Promise<boolean>;

  // --- Background / startup mode (tray, auto-launch) ---
  startupGetConfig: () => Promise<StartupConfig>;
  startupSetConfig: (cfg: Partial<StartupConfig>) => Promise<StartupConfig>;

  // --- ADB realtime status ---
  adbGetStatus: () => Promise<AdbDeviceStatus[]>;
  onAdbStatusChanged: (cb: (devices: AdbDeviceStatus[]) => void) => void;

  // --- Real exit ---
  appQuit: () => void;
  windowCapture: () => Promise<string>;
  windowGetBounds: () => Promise<{ x: number; y: number; width: number; height: number }>;
  windowClick: (x: number, y: number, button?: number) => void;
  windowMoveMouse: (x: number, y: number) => void;
  windowSendKeys: (keys: string[]) => void;
  windowSwitchTab: (tab: string) => void;
  onWindowSwitchTab: (cb: (tab: string) => void) => void;
  windowStartDebug: () => void;
  windowStopDebug: () => void;
  onDebugMouseClick: (cb: (data: any) => void) => void;
  onDebugMouseMove: (cb: (data: any) => void) => void;
  onDebugKeyDown: (cb: (data: any) => void) => void;

  // --- Control ---
  controlMousePosition: () => Promise<{ x: number; y: number }>;
  controlMouseMove: (x: number, y: number) => void;
  controlMouseClick: (x: number, y: number, button?: number) => void;
  controlMouseDoubleClick: (x: number, y: number) => void;
  controlMouseDrag: (fx: number, fy: number, tx: number, ty: number) => void;
  controlKeyboardType: (text: string) => void;
  controlKeyboardPress: (key: string) => void;
  controlKeyboardPressKeys: (keys: string[]) => void;
  controlKeyboardCopy: () => void;
  controlKeyboardPaste: () => void;
  controlKeyboardCut: () => void;
  controlKeyboardSelectAll: () => void;
  controlScreenList: () => Promise<{ ok: boolean; screens?: unknown[]; error?: string }>;
  controlScreenCapture: (screen?: number) => Promise<string>;
  controlScreenCaptureRegion: (x: number, y: number, w: number, h: number) => Promise<string>;
  controlScreenCaptureAndSave: (path: string, fmt?: string) => Promise<string>;
  controlScreenCaptureWindow: (bounds: { x: number; y: number; width: number; height: number }) => Promise<{ base64: string; width: number; height: number }>;
  controlScreenBringToForeground: (hwnd?: number) => Promise<void>;
  controlDebugGetLogs: (filter?: string) => Promise<{ ok: boolean; result?: unknown[] }>;
  controlDebugGetStats: () => Promise<{ ok: boolean; result?: unknown }>;
  controlDebugClear: () => void;
  controlDebugSetLevel: (level: string) => void;
  controlDebugExport: (format: string) => Promise<string>;
  controlPlatformInfo: () => Promise<{ ok: boolean; result?: { type: string; arch: string } }>;

  // --- Config ---
  controlApiGetConfig: () => Promise<ControlApiConfig | null>;
  controlApiSetConfig: (cfg: ControlApiConfig) => Promise<void>;
  controlApiFindAvailablePort: (host: string) => Promise<number>;
  mcpApiGetConfig: () => Promise<McpApiConfig | null>;
  mcpApiGetCopyConfig: () => Promise<McpCopyConfigResult | null>;
  mcpApiSetConfig: (cfg: McpApiConfig & { token?: string | null }) => Promise<McpSetConfigResult | null>;
  mcpApiRestart: () => Promise<{ ok: boolean; error?: string; listening?: boolean } | null>;
  mcpApiFindAvailablePort: (host: string) => Promise<number>;
  windowCaptureGetConfig: () => Promise<{ mode: 'auto' | 'foreground' | 'gdi' }>;
  windowCaptureSetConfig: (cfg: { mode: 'auto' | 'foreground' | 'gdi' }) => Promise<{ mode: string } | { error: string }>;
  logGetConfig: () => Promise<LogConfig | null>;
  logSetConfig: (cfg: LogConfig) => Promise<void>;
  logGetDir: () => Promise<string>;
  logOpenFolder: (logId: string | null) => Promise<void>;

  // --- ADB ---
  execAdb: (args: string[]) => Promise<string>;
  execAdbScreenshot: (deviceId: string) => Promise<string>;

  // --- ADB Bridge ---
  adbBridgeStatus: () => Promise<AdbBridgeStatus>;
  adbBridgeStartServer: () => Promise<{ ok: boolean; error?: string }>;
  adbBridgeStart: (cfg: AdbBridgeTunnelCfg) => Promise<{ ok: boolean; error?: string; pid?: number; bindPort?: number; host?: string; user?: string }>;
  adbBridgeStop: () => Promise<{ ok: boolean; stopped?: boolean }>;
  adbBridgeTunnelStatus: () => Promise<AdbBridgeTunnelStatus>;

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

  // --- Operation Presets ---
  presetsList: () => Promise<{ ok: boolean; presets: OperationPreset[]; sources: { source: string; dir: string; count: number }[] }>;
  presetsGet: (id: string) => Promise<OperationPreset | null>;

  // --- Log Sessions ---
  logSessionStart: (params: LogSessionStartParams) => Promise<LogSessionInfo>;
  logSessionStop: (connId: string) => Promise<LogSessionInfo>;
  logSessionList: () => Promise<{ ok: boolean; sessions: { device: string; session: string; sessionDir: string; sizeMb: number; mtime: string | number | Date }[]; totalMb: number; config: { logsRoot: string; maxFileMb: number; maxTotalMb: number } }>;
  logSessionCleanup: () => Promise<{ ok: boolean; removed?: { session: string; device: string; sizeMb: number }[]; totalMb?: number; over?: boolean }>;
  logSessionDelete: (device: string, session: string) => Promise<{ ok: boolean; error?: string }>;
  logSessionOpen: (device: string, session: string) => Promise<{ ok: boolean; error?: string }>;
  logSessionConfig: (cfg?: { logsRoot?: string; maxFileMb?: number; maxTotalMb?: number }) => Promise<{ ok: boolean; config: { logsRoot: string; maxFileMb: number; maxTotalMb: number } }>;

  // --- Console ---
  consoleLog: (...args: unknown[]) => void;

  // --- App Info ---
  appGetInfo: () => Promise<{ version: string; webBridgeClients: number; webBridgeEnabled: boolean }>;

  // --- Platform Capabilities (宿主能力；窗口 chrome 归浏览器) ---
  appGetCapabilities: () => Promise<AppCapabilities>;

  // --- Software Update (browser 模式不支持) ---
  updateGetState: () => Promise<UpdateState>;
  updateCheck: () => Promise<UpdateState>;
  updateDownload: () => Promise<UpdateState>;
  updateInstall: () => Promise<UpdateState>;
  updateUpgrade: () => Promise<UpdateState>;
  updateGetConfig: () => Promise<UpdateConfig>;
  updateSetConfig: (cfg: Partial<UpdateConfig>) => Promise<UpdateConfig>;
  onUpdateStatus: (callback: (state: UpdateState) => void) => () => void;

  // --- WebBridge specific ---
  connect: (url: string, token?: string) => Promise<void>;
  disconnect: () => void;
  isConnected: () => boolean;

  // --- WebBridge ---
  webBridgeGetConfig: () => Promise<{ enabled: boolean; token?: string | null; hasToken?: boolean; tokenSet?: boolean; port: number; host?: string; allowRemote?: boolean; remote?: boolean; loopbackOnly?: boolean; listening?: boolean; bindError?: string | null; tokenError?: string | null; connectedIps: string[]; lanIp: string }>;
  webBridgeSetEnabled: (enabled: boolean) => Promise<void>;
  webBridgeRegenerateToken: () => Promise<string>;
  webBridgeSetToken: (token: string) => Promise<void>;
}

type MessageHandler = (data: any) => void;
type ResponseHandler = (result: any) => void;

class WebAPIClient {
  private ws: WebSocket | null = null;
  private url: string = '';
  private token: string = '';
  private clientId: number | null = null;
  private connected: boolean = false;
  private pendingRequests: Map<string, ResponseHandler> = new Map();
  private dataHandlers: Map<string, MessageHandler[]> = new Map();
  private messageIdCounter: number = 1;
  private pendingVideoHeader: any = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private adbPollTimer: ReturnType<typeof setInterval> | null = null;
  private shouldReconnect: boolean = true;
  private authResolve: ((() => void) & { reject?: (e: Error) => void }) | null = null;

  /**
   * Register a data handler under a unique key, REPLACING any prior handler
   * for the same key. Mirrors preload's removeAllListeners+on semantics so a
   * connection that disconnects/reconnects (or is re-registered) never stacks
   * duplicate callbacks — this was an unbounded-growth leak in web mode.
   */
  private onDataKey(key: string, cb: MessageHandler): void {
    this.dataHandlers.set(key, [cb]);
  }

  connect(url: string, token: string = ''): Promise<void> {
    return new Promise((resolve, reject) => {
      this.url = url;
      this.token = token;
      this.shouldReconnect = true;
      // Store resolve so auth phase can call it
      this.authResolve = Object.assign(resolve, { reject });

      try {
        this.ws = new WebSocket(url);
        // 视频帧走二进制: 先收 JSON 头, 紧接着收二进制负载
        this.ws.binaryType = 'arraybuffer';

        this.ws.onopen = () => {
          console.log('[WebAPI] Connected to WebBridge, sending token...');
          // Send token as first message for authentication
          this.ws!.send(JSON.stringify({ type: 'auth', token: this.token }));
        };

        this.ws.onmessage = (event) => {
          if (typeof event.data !== 'string') {
            this.handleVideoBinary(event.data as ArrayBuffer);
            return;
          }
          try {
            const msg = JSON.parse(event.data);
            this.handleMessage(msg);
          } catch (e) {
            console.error('[WebAPI] Failed to parse message:', e);
          }
        };

        this.ws.onclose = () => {
          console.log('[WebAPI] Disconnected from WebBridge');
          const wasConnected = this.connected;
          this.connected = false;
          this.clientId = null;

          // 通知 UI:WebBridge 断开(token 被重置/服务重启都会触发)
          window.dispatchEvent(new CustomEvent('seelelink:disconnected', { detail: { wasConnected } }));

          // Clean up pending requests
          for (const [id, handler] of this.pendingRequests) {
            handler({ error: 'Disconnected' });
          }
          this.pendingRequests.clear();

          // Reject pending auth if we were never authenticated
          if (this.authResolve && !this.connected) {
            this.authResolve.reject?.(new Error('Authentication failed'));
            this.authResolve = null;
          }

          // Attempt reconnect if should
          if (this.shouldReconnect) {
            console.log('[WebAPI] Reconnecting in 3 seconds...');
            this.reconnectTimer = setTimeout(() => {
              this.connect(this.url, this.token).catch(() => {});
            }, 3000);
          }
        };

        this.ws.onerror = (error) => {
          console.error('[WebAPI] WebSocket error:', error);
          if (!this.connected) {
            this.authResolve?.reject?.(new Error('Failed to connect to WebBridge'));
            this.authResolve = null;
          }
        };
      } catch (e) {
        reject(e);
      }
    });
  }

  disconnect() {
    this.shouldReconnect = false;
    if (this.reconnectTimer) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    if (this.adbPollTimer) {
      clearInterval(this.adbPollTimer);
      this.adbPollTimer = null;
    }
    if (this.ws) {
      this.ws.close();
      this.ws = null;
    }
    this.connected = false;
    // Full teardown: drop all pending requests + data handlers so a reconnect
    // doesn't carry stale callbacks into the new connection.
    this.pendingRequests.clear();
    this.dataHandlers.clear();
  }

  isConnected(): boolean {
    return this.connected;
  }

  private handleMessage(msg: any) {
    // Handle connection confirmation (after auth)
    if (msg.type === 'connected') {
      this.clientId = msg.clientId;
      this.connected = true;
      console.log('[WebAPI] Authenticated, client ID:', this.clientId);
      window.dispatchEvent(new CustomEvent('seelelink:connected'));
      if (this.authResolve) { this.authResolve(); this.authResolve = null; }
      return;
    }

    // Handle responses to our requests
    if (msg.type === 'response' && msg.id) {
      const handler = this.pendingRequests.get(msg.id);
      if (handler) {
        handler(msg.result);
        this.pendingRequests.delete(msg.id);
      }
      return;
    }

    // Handle errors
    if (msg.type === 'error') {
      console.error('[WebAPI] Server error:', msg.error);
      return;
    }

    // Handle connections changed broadcast
    if (msg.type === 'connections:changed') {
      console.log('[WebAPI] Connections changed event received, dispatching seelelink:connections-changed');
      window.dispatchEvent(new CustomEvent('seelelink:connections-changed'));
      return;
    }

    // Handle window:switchTab push (Control API 驱动主导航页切换)
    if (msg.type === 'window:switchTab') {
      const handlers = this.dataHandlers.get('window:switchTab');
      if (handlers) {
        for (const h of handlers) h(msg.tab);
      }
      return;
    }

    // scrcpy 视频: data/config 帧先记头, 等紧随其后的二进制负载;
    // session/error/closed 直接分发
    if (msg.type === 'android:video') {
      if (msg.kind === 'data' || msg.kind === 'config') {
        this.pendingVideoHeader = msg;
      } else {
        const handlers = this.dataHandlers.get(`android:video:${msg.deviceId}`);
        if (handlers) {
          for (const h of handlers) {
            h({ type: msg.kind, width: msg.width, height: msg.height, error: msg.error });
          }
        }
      }
      return;
    }

    // Handle structured connection state events (serial state machine / reconnect)
    if (msg.type === 'state') {
      const connId = msg.connId || msg.sessionId || '';
      const keys = [`serial:state:${connId}`, `state:${connId}`, connId];
      for (const key of keys) {
        const handlers = this.dataHandlers.get(key);
        if (handlers) {
          for (const handler of handlers) handler(msg.data);
        }
      }
      return;
    }

    // Handle data events - try multiple key formats
    if (msg.type === 'data' || msg.type === 'session:data') {
      const connId = msg.connId || msg.sessionId || '';
      // Try different key formats that might be registered
      const keys = [
        connId,
        `cmd:${connId}`,
        `ps:${connId}`,
        `ssh:${connId}`,
        `serial:${connId}`,
        `ws:${connId}`,
        `android:${connId}`,
      ];
      for (const key of keys) {
        const handlers = this.dataHandlers.get(key);
        if (handlers) {
          for (const handler of handlers) {
            handler(msg.data);
          }
        }
      }
    }
  }

  /** 二进制帧: 与上一条 android:video 头配对 */
  private handleVideoBinary(data: ArrayBuffer): void {
    const header = this.pendingVideoHeader;
    this.pendingVideoHeader = null;
    if (!header) return;
    const handlers = this.dataHandlers.get(`android:video:${header.deviceId}`);
    if (!handlers || handlers.length === 0) return;
    const ev = header.kind === 'config'
      ? { type: 'config', data: new Uint8Array(data), codec: header.codec }
      : { type: 'data', keyframe: !!header.keyframe, pts: header.pts || 0, data: new Uint8Array(data), codec: header.codec };
    for (const h of handlers) h(ev);
  }

  private sendMessage(type: string, action: string, data: any = {}): Promise<any> {
    return new Promise((resolve, reject) => {
      // Wait for authenticated connection before sending
      const waitForConnection = () => {
        if (this.ws && this.ws.readyState === WebSocket.OPEN && this.connected) {
          this.sendMessageInternal(type, action, data, resolve, reject);
        } else if (!this.ws || this.ws.readyState === WebSocket.CLOSED || !this.connected) {
          // Try to reconnect with token
          this.connect(this.url, this.token).then(() => {
            this.sendMessageInternal(type, action, data, resolve, reject);
          }).catch(reject);
        } else {
          // CONNECTING - wait a bit and check again
          setTimeout(waitForConnection, 100);
        }
      };
      waitForConnection();
    });
  }

  private sendMessageInternal(type: string, action: string, data: any, resolve: (result: any) => void, reject: (error: any) => void): void {
    const id = `req-${this.messageIdCounter++}`;
    const message = { type, action, id, data };

    this.pendingRequests.set(id, resolve);
    console.log('[WebAPI] sendMessageInternal:', action, 'id:', id, 'wsState:', this.ws?.readyState);

    this.ws!.send(JSON.stringify(message));

    // Timeout after 30 seconds
    setTimeout(() => {
      if (this.pendingRequests.has(id)) {
        this.pendingRequests.delete(id);
        reject(new Error('Request timeout'));
      }
    }, 30000);
  }

  // --- Connection management ---
  async saveConnection(conn: SavedConn): Promise<void> {
    return this.sendMessage('invoke', 'saveConnection', { conn });
  }

  async loadConnections(): Promise<SavedConn[]> {
    console.log('[WebAPI] loadConnections called');
    return this.sendMessage('invoke', 'loadConnections', {});
  }

  async deleteConnection(id: string): Promise<void> {
    return this.sendMessage('invoke', 'deleteConnection', { id });
  }

  // --- PowerShell ---
  async psConnect(connId: string): Promise<void> {
    return this.sendMessage('invoke', 'ps:connect', { connId });
  }

  async psExecute(connId: string, cmd: string): Promise<void> {
    return this.sendMessage('invoke', 'ps:execute', { connId, cmd });
  }

  async psDisconnect(connId: string): Promise<void> {
    return this.sendMessage('invoke', 'ps:disconnect', { connId });
  }

  onPsData(connId: string, cb: (data: string) => void): void {
    this.onDataKey(`ps:${connId}`, cb);
  }

  onPsError(connId: string, cb: (data: string) => void): void {
    this.onDataKey(`ps:error:${connId}`, cb);
  }

  async psResize(connId: string, cols: number, rows: number): Promise<string> {
    return this.sendMessage('invoke', 'ps:resize', { connId, cols, rows });
  }

  // --- CMD ---
  async cmdConnect(connId: string): Promise<void> {
    return this.sendMessage('invoke', 'cmd:connect', { connId });
  }

  async cmdExecute(connId: string, cmd: string): Promise<void> {
    return this.sendMessage('invoke', 'cmd:execute', { connId, cmd });
  }

  async cmdDisconnect(connId: string): Promise<void> {
    return this.sendMessage('invoke', 'cmd:disconnect', { connId });
  }

  async cmdReady(connId: string): Promise<void> {
    return this.sendMessage('invoke', 'cmd:ready', { connId });
  }

  async cmdResize(connId: string, cols: number, rows: number): Promise<string> {
    return this.sendMessage('invoke', 'cmd:resize', { connId, cols, rows });
  }

  onCmdData(connId: string, cb: (data: string) => void): void {
    this.onDataKey(`cmd:${connId}`, cb);
  }

  // --- SSH ---
  async sshConnect(config: { connId: string; host: string; port?: string; username: string; password: string }): Promise<void> {
    return this.sendMessage('invoke', 'ssh:connect', config);
  }

  async sshDisconnect(connId: string): Promise<void> {
    return this.sendMessage('invoke', 'ssh:disconnect', { connId });
  }

  async sshExecute(connId: string, cmd: string): Promise<void> {
    return this.sendMessage('invoke', 'ssh:execute', { connId, cmd });
  }

  async sshResize(connId: string, cols: number, rows: number): Promise<string> {
    return this.sendMessage('invoke', 'ssh:resize', { connId, cols, rows });
  }

  onSshData(connId: string, cb: (data: string) => void): void {
    this.onDataKey(`ssh:${connId}`, cb);
  }

  // --- Serial ---
  async serialList(): Promise<ComPortInfo[]> {
    return this.sendMessage('invoke', 'serial:list', {});
  }

  async serialConnect(config: SerialConnectConfig): Promise<SerialConnectResult | string> {
    return this.sendMessage('invoke', 'serial:connect', config);
  }

  async serialDisconnect(connId: string): Promise<void> {
    return this.sendMessage('invoke', 'serial:disconnect', { connId });
  }

  async serialExecute(connId: string, data: string): Promise<unknown> {
    return this.sendMessage('invoke', 'serial:execute', { connId, data });
  }

  async serialStatus(connId?: string): Promise<{ ok: boolean; connections: SerialConnectionStatus[] }> {
    return this.sendMessage('invoke', 'serial:status', connId ? { connId } : {});
  }

  onSerialState(connId: string, cb: (status: SerialConnectionStatus) => void): void {
    this.onDataKey(`serial:state:${connId}`, cb);
  }

  async netSerialConfigGet(): Promise<{ ok: boolean } & NetSerialConfig> {
    return this.sendMessage('invoke', 'netSerial:list', {});
  }

  async netSerialPair(params: { host: string; port?: number; name?: string } | string): Promise<{ ok: boolean; added?: boolean; peer?: unknown; error?: string } & Partial<NetSerialConfig>> {
    return this.sendMessage('invoke', 'netSerial:pair', typeof params === 'string' ? { host: params } : params);
  }

  async netSerialUnpair(params: { host: string } | string): Promise<{ ok: boolean; removed?: boolean; error?: string } & Partial<NetSerialConfig>> {
    return this.sendMessage('invoke', 'netSerial:unpair', typeof params === 'string' ? { host: params } : params);
  }

  async netSerialDiscover(): Promise<TailnetDiscoverResult> {
    return this.sendMessage('invoke', 'netSerial:discover', {});
  }

  async serialPresetsGet(connId: string): Promise<{ ok: boolean; presets: SerialPresetButton[]; count?: number }> {
    return this.sendMessage('invoke', 'serial:presets:get', { connId });
  }
  async serialPresetsSave(connId: string, presets: SerialPresetButton[]): Promise<{ ok: boolean; presets: SerialPresetButton[]; count?: number }> {
    return this.sendMessage('invoke', 'serial:presets:save', { connId, presets });
  }

  onSerialData(connId: string, cb: (data: string) => void): void {
    this.onDataKey(`serial:${connId}`, cb);
  }

  // --- WebSocket ---
  async wsConnect(connId: string, url: string): Promise<void> {
    return this.sendMessage('invoke', 'ws:connect', { connId, url });
  }

  async wsDisconnect(connId: string): Promise<void> {
    return this.sendMessage('invoke', 'ws:disconnect', { connId });
  }

  async wsSend(connId: string, data: string): Promise<void> {
    return this.sendMessage('invoke', 'ws:send', { connId, data });
  }

  onWsData(connId: string, cb: (data: string) => void): void {
    this.onDataKey(`ws:${connId}`, cb);
  }

  // --- Android ---
  async androidDevices(): Promise<AndroidDevice[]> {
    return this.sendMessage('invoke', 'android:devices', {});
  }

  async androidConnect(connId: string, deviceId: string): Promise<void> {
    return this.sendMessage('invoke', 'android:connect', { connId, deviceId });
  }

  async androidDisconnect(connId: string): Promise<void> {
    return this.sendMessage('invoke', 'android:disconnect', { connId });
  }

  async androidScreenshot(connId: string): Promise<{ ok: boolean; screenshot?: string; error?: string }> {
    return this.sendMessage('invoke', 'android:screenshot', { connId });
  }

  async androidHierarchy(connId: string): Promise<AndroidHierarchy> {
    return this.sendMessage('invoke', 'android:hierarchy', { connId });
  }

  async androidPageInfo(connId: string): Promise<AndroidPageInfo> {
    return this.sendMessage('invoke', 'android:pageinfo', { connId });
  }

  async androidTap(connId: string, x: number, y: number): Promise<void> {
    return this.sendMessage('invoke', 'android:tap', { connId, x, y });
  }

  async androidSwipe(connId: string, sx: number, sy: number, ex: number, ey: number, dur?: number): Promise<void> {
    return this.sendMessage('invoke', 'android:swipe', { connId, sx, sy, ex, ey, dur });
  }

  async androidText(connId: string, text: string): Promise<void> {
    return this.sendMessage('invoke', 'android:text', { connId, text });
  }

  async androidKey(connId: string, keycode: number): Promise<void> {
    return this.sendMessage('invoke', 'android:key', { connId, keycode });
  }

  async androidGetLocalIp(): Promise<{ name: string; ip: string; netmask: string; mac: string }[]> {
    return this.sendMessage('invoke', 'android:getLocalIp', {});
  }

  async androidScanNetwork(options: { timeout?: number; targetIp?: string; port?: number; allowSubnetScan?: boolean }): Promise<{ ok: boolean; devices: AndroidDevice[]; scanned?: number; error?: string }> {
    return this.sendMessage('invoke', 'android:scanNetwork', options);
  }

  onAndroidData(connId: string, cb: (data: string) => void): void {
    this.onDataKey(`android:${connId}`, cb);
  }

  // --- scrcpy 实时投屏 ---
  async androidStreamStart(deviceId: string, options?: { maxSize?: number; maxFps?: number; videoBitRate?: number; videoCodec?: string }): Promise<AndroidStreamInfo> {
    return this.sendMessage('invoke', 'android:stream:start', { deviceId, options });
  }

  async androidStreamStop(deviceId: string): Promise<{ ok: boolean; error?: string }> {
    return this.sendMessage('invoke', 'android:stream:stop', { deviceId });
  }

  async androidStreamStatus(deviceId: string): Promise<{ ok: boolean; streaming: boolean; deviceName?: string; codec?: string; width?: number; height?: number }> {
    return this.sendMessage('invoke', 'android:stream:status', { deviceId });
  }

  async androidStreamBootstrap(deviceId: string): Promise<{ ok: boolean; codec?: string; config?: Uint8Array | null; keyframe?: { data: Uint8Array; pts: number } | null; error?: string }> {
    return this.sendMessage('invoke', 'android:stream:bootstrap', { deviceId });
  }

  androidStreamControl(deviceId: string, event: AndroidControlEvent): void {
    // 高频输入事件: 直接发, 不等响应
    if (!this.ws || this.ws.readyState !== WebSocket.OPEN || !this.connected) return;
    try {
      this.ws.send(JSON.stringify({
        type: 'invoke',
        action: 'android:stream:control',
        id: `req-${this.messageIdCounter++}`,
        data: { deviceId, event },
      }));
    } catch (e) { /* ignore */ }
  }

  onAndroidVideo(deviceId: string, cb: (ev: AndroidVideoEvent) => void): () => void {
    const key = `android:video:${deviceId}`;
    this.dataHandlers.set(key, [cb]);
    return () => {
      if (this.dataHandlers.get(key)?.[0] === cb) this.dataHandlers.delete(key);
    };
  }

  // --- Window ---
  windowMinimize(): void {
    this.sendMessage('invoke', 'window:minimize', {}).catch(() => {});
  }

  windowMaximize(): void {
    this.sendMessage('invoke', 'window:maximize', {}).catch(() => {});
  }

  windowClose(): void {
    this.sendMessage('invoke', 'window:close', {}).catch(() => {});
  }

  windowHide(): void {
    this.sendMessage('invoke', 'window:hide', {}).catch(() => {});
  }

  async windowIsMaximized(): Promise<boolean> {
    const result = await this.sendMessage('invoke', 'window:isMaximized', {});
    return result?.isMaximized || false;
  }

  // --- Background / startup mode ---
  async startupGetConfig(): Promise<StartupConfig> {
    const r = await this.sendMessage('invoke', 'startup:getConfig', {});
    return r && typeof r === 'object'
      ? { autoLaunch: !!r.autoLaunch, launchHidden: r.launchHidden !== false, minimizeToTray: r.minimizeToTray !== false }
      : { autoLaunch: false, launchHidden: true, minimizeToTray: true };
  }

  async startupSetConfig(cfg: Partial<StartupConfig>): Promise<StartupConfig> {
    const r = await this.sendMessage('invoke', 'startup:setConfig', cfg || {});
    return r && typeof r === 'object'
      ? { autoLaunch: !!r.autoLaunch, launchHidden: r.launchHidden !== false, minimizeToTray: r.minimizeToTray !== false }
      : { autoLaunch: false, launchHidden: true, minimizeToTray: true };
  }

  // --- ADB realtime status ---
  async adbGetStatus(): Promise<AdbDeviceStatus[]> {
    const r = await this.sendMessage('invoke', 'adb:getStatus', {});
    return Array.isArray(r) ? r : [];
  }

  // WebBridge has no push channel for the renderer's adb:status-changed IPC
  // (that is a main→renderer webContents broadcast). Simulate with polling.
  onAdbStatusChanged(cb: (devices: AdbDeviceStatus[]) => void): void {
    const poll = async () => {
      if (!this.connected) return;
      try { cb(await this.adbGetStatus()); } catch (e) { /* ignore */ }
    };
    poll();
    this.adbPollTimer = setInterval(poll, 3000);
  }

  // --- Real exit ---
  appQuit(): void {
    this.sendMessage('invoke', 'app:quit', {}).catch(() => {});
  }

  async windowCapture(): Promise<string> {
    return this.sendMessage('invoke', 'window:capture', {});
  }

  async windowGetBounds(): Promise<{ x: number; y: number; width: number; height: number }> {
    return this.sendMessage('invoke', 'window:getBounds', {});
  }

  windowClick(x: number, y: number, button?: number): void {
    this.sendMessage('invoke', 'window:click', { x, y, button }).catch(() => {});
  }

  windowMoveMouse(x: number, y: number): void {
    this.sendMessage('invoke', 'window:moveMouse', { x, y }).catch(() => {});
  }

  windowSendKeys(keys: string[]): void {
    this.sendMessage('invoke', 'window:sendKeys', { keys }).catch(() => {});
  }

  windowSwitchTab(tab: string): void {
    this.sendMessage('invoke', 'window:switchTab', { tab }).catch(() => {});
  }

  onWindowSwitchTab(cb: (tab: string) => void): void {
    // 单一消费者(App),每次订阅替换旧回调,避免重复触发
    this.dataHandlers.set('window:switchTab', [cb]);
  }

  windowStartDebug(): void {
    this.sendMessage('invoke', 'window:startDebug', {}).catch(() => {});
  }

  windowStopDebug(): void {
    this.sendMessage('invoke', 'window:stopDebug', {}).catch(() => {});
  }

  onDebugMouseClick(cb: (data: any) => void): void {
    if (!this.dataHandlers.has('debug:mouseClick')) {
      this.dataHandlers.set('debug:mouseClick', []);
    }
    this.dataHandlers.get('debug:mouseClick')!.push(cb);
  }

  onDebugMouseMove(cb: (data: any) => void): void {
    if (!this.dataHandlers.has('debug:mouseMove')) {
      this.dataHandlers.set('debug:mouseMove', []);
    }
    this.dataHandlers.get('debug:mouseMove')!.push(cb);
  }

  onDebugKeyDown(cb: (data: any) => void): void {
    if (!this.dataHandlers.has('debug:keyDown')) {
      this.dataHandlers.set('debug:keyDown', []);
    }
    this.dataHandlers.get('debug:keyDown')!.push(cb);
  }

  // --- Control ---
  async controlMousePosition(): Promise<{ x: number; y: number }> {
    return this.sendMessage('invoke', 'control:mouse:position', {});
  }

  controlMouseMove(x: number, y: number): void {
    this.sendMessage('invoke', 'control:mouse:move', { x, y }).catch(() => {});
  }

  controlMouseClick(x: number, y: number, button?: number): void {
    this.sendMessage('invoke', 'control:mouse:click', { x, y, button }).catch(() => {});
  }

  controlMouseDoubleClick(x: number, y: number): void {
    this.sendMessage('invoke', 'control:mouse:doubleClick', { x, y }).catch(() => {});
  }

  controlMouseDrag(fx: number, fy: number, tx: number, ty: number): void {
    this.sendMessage('invoke', 'control:mouse:drag', { fromX: fx, fromY: fy, toX: tx, toY: ty }).catch(() => {});
  }

  controlKeyboardType(text: string): void {
    this.sendMessage('invoke', 'control:keyboard:type', { text }).catch(() => {});
  }

  controlKeyboardPress(key: string): void {
    this.sendMessage('invoke', 'control:keyboard:press', { key }).catch(() => {});
  }

  controlKeyboardPressKeys(keys: string[]): void {
    this.sendMessage('invoke', 'control:keyboard:pressKeys', { keys }).catch(() => {});
  }

  controlKeyboardCopy(): void {
    this.sendMessage('invoke', 'control:keyboard:copy', {}).catch(() => {});
  }

  controlKeyboardPaste(): void {
    this.sendMessage('invoke', 'control:keyboard:paste', {}).catch(() => {});
  }

  controlKeyboardCut(): void {
    this.sendMessage('invoke', 'control:keyboard:cut', {}).catch(() => {});
  }

  controlKeyboardSelectAll(): void {
    this.sendMessage('invoke', 'control:keyboard:selectAll', {}).catch(() => {});
  }

  async controlScreenList(): Promise<{ ok: boolean; screens?: unknown[]; error?: string }> {
    return this.sendMessage('invoke', 'control:screen:list', {});
  }

  async controlScreenCapture(screen?: number): Promise<string> {
    return this.sendMessage('invoke', 'control:screen:capture', { screen });
  }

  async controlScreenCaptureRegion(x: number, y: number, w: number, h: number): Promise<string> {
    return this.sendMessage('invoke', 'control:screen:captureRegion', { x, y, width: w, height: h });
  }

  async controlScreenCaptureAndSave(path: string, fmt?: string): Promise<string> {
    return this.sendMessage('invoke', 'control:screen:captureAndSave', { path, format: fmt });
  }

  async controlScreenCaptureWindow(bounds: { x: number; y: number; width: number; height: number }): Promise<{ base64: string; width: number; height: number }> {
    return this.sendMessage('invoke', 'control:screen:captureWindow', { bounds });
  }

  async controlScreenBringToForeground(hwnd?: number): Promise<void> {
    return this.sendMessage('invoke', 'control:screen:bringToForeground', { hwnd });
  }

  async controlDebugGetLogs(filter?: string): Promise<{ ok: boolean; result?: unknown[] }> {
    return this.sendMessage('invoke', 'control:debug:getLogs', { filter });
  }

  async controlDebugGetStats(): Promise<{ ok: boolean; result?: unknown }> {
    return this.sendMessage('invoke', 'control:debug:getStats', {});
  }

  controlDebugClear(): void {
    this.sendMessage('invoke', 'control:debug:clear', {}).catch(() => {});
  }

  controlDebugSetLevel(level: string): void {
    this.sendMessage('invoke', 'control:debug:setLevel', { level }).catch(() => {});
  }

  async controlDebugExport(format: string): Promise<string> {
    return this.sendMessage('invoke', 'control:debug:export', { format });
  }

  async controlPlatformInfo(): Promise<{ ok: boolean; result?: { type: string; arch: string } }> {
    return this.sendMessage('invoke', 'control:platform:info', {});
  }

  // --- Config ---
  async controlApiGetConfig(): Promise<ControlApiConfig | null> {
    return this.sendMessage('invoke', 'controlApi:getConfig', {});
  }

  async controlApiSetConfig(cfg: ControlApiConfig): Promise<void> {
    return this.sendMessage('invoke', 'controlApi:setConfig', { cfg });
  }

  async controlApiFindAvailablePort(host: string): Promise<number> {
    return this.sendMessage('invoke', 'controlApi:findAvailablePort', { host });
  }

  async mcpApiGetConfig(): Promise<McpApiConfig | null> {
    const r = await this.sendMessage('invoke', 'mcpApi:getConfig', {});
    // WebBridge wraps handler results as { ok, result }; IPC returns directly.
    return r && r.result ? r.result : r;
  }

  async mcpApiGetCopyConfig(): Promise<McpCopyConfigResult | null> {
    const r = await this.sendMessage('invoke', 'mcpApi:getCopyConfig', {});
    return r && r.result ? r.result : r;
  }

  async mcpApiSetConfig(cfg: McpApiConfig & { token?: string | null }): Promise<McpSetConfigResult | null> {
    // WebBridge passes this object as args[0] to handleControlCommand.
    const r = await this.sendMessage('invoke', 'mcpApi:setConfig', cfg);
    if (r && r.ok === false) {
      // Preserve the error and any saved/listening details from the inner result.
      return { ok: false, error: r.error, ...(r.result || {}) };
    }
    return r && r.result ? r.result : r;
  }

  async mcpApiRestart(): Promise<{ ok: boolean; error?: string; listening?: boolean } | null> {
    const r = await this.sendMessage('invoke', 'mcpApi:restart', {});
    if (r && r.result) return { ok: r.ok !== false, listening: r.result.listening };
    return r;
  }

  async mcpApiFindAvailablePort(host: string): Promise<number> {
    return this.sendMessage('invoke', 'mcpApi:findAvailablePort', { host });
  }

  async windowCaptureGetConfig(): Promise<{ mode: 'auto' | 'foreground' | 'gdi' }> {
    return this.sendMessage('invoke', 'windowCapture:getConfig', {});
  }

  async windowCaptureSetConfig(cfg: { mode: 'auto' | 'foreground' | 'gdi' }): Promise<{ mode: string } | { error: string }> {
    return this.sendMessage('invoke', 'windowCapture:setConfig', { mode: cfg.mode });
  }

  async logGetConfig(): Promise<LogConfig | null> {
    return this.sendMessage('invoke', 'log:getConfig', {});
  }

  async logSetConfig(cfg: LogConfig): Promise<void> {
    return this.sendMessage('invoke', 'log:setConfig', { config: cfg });
  }

  async logGetDir(): Promise<string> {
    return this.sendMessage('invoke', 'log:getDir', {});
  }

  async logOpenFolder(logId: string | null): Promise<void> {
    return this.sendMessage('invoke', 'log:openFolder', { logId });
  }

  // --- ADB ---
  async execAdb(args: string[]): Promise<string> {
    return this.sendMessage('invoke', 'exec:adb', { args });
  }

  // --- ADB Bridge ---
  async adbBridgeStatus(): Promise<AdbBridgeStatus> {
    return this.sendMessage('invoke', 'adb-bridge:status', {});
  }
  async adbBridgeStartServer(): Promise<{ ok: boolean; error?: string }> {
    return this.sendMessage('invoke', 'adb-bridge:start-server', {});
  }
  async adbBridgeStart(cfg: AdbBridgeTunnelCfg): Promise<{ ok: boolean; error?: string; pid?: number; bindPort?: number; host?: string; user?: string }> {
    return this.sendMessage('invoke', 'adb-bridge:start', cfg);
  }
  async adbBridgeStop(): Promise<{ ok: boolean; stopped?: boolean }> {
    return this.sendMessage('invoke', 'adb-bridge:stop', {});
  }
  async adbBridgeTunnelStatus(): Promise<AdbBridgeTunnelStatus> {
    return this.sendMessage('invoke', 'adb-bridge:tunnel-status', {});
  }
  async adbBridgeListTunnels(): Promise<{ ok: boolean; tunnels: AdbBridgeTunnel[]; error?: string }> {
    return this.sendMessage('invoke', 'adb-bridge:list-tunnels', {});
  }
  async adbBridgeSaveTunnel(tunnel: AdbBridgeTunnel): Promise<{ ok: boolean; tunnels: AdbBridgeTunnel[]; error?: string }> {
    return this.sendMessage('invoke', 'adb-bridge:save-tunnel', { tunnel });
  }
  async adbBridgeDeleteTunnel(id: string): Promise<{ ok: boolean; tunnels: AdbBridgeTunnel[]; error?: string }> {
    return this.sendMessage('invoke', 'adb-bridge:delete-tunnel', { id });
  }

  // --- FTP ---
  async ftpConnect(params: { connId: string; host: string; port?: string | number; username?: string; password?: string }): Promise<{ ok: boolean; error?: string; cwd?: string }> {
    return this.sendMessage('invoke', 'ftp:connect', params);
  }
  async ftpDisconnect(connId: string): Promise<{ ok: boolean }> {
    return this.sendMessage('invoke', 'ftp:disconnect', { connId });
  }
  async ftpList(connId: string, dir?: string): Promise<{ ok: boolean; cwd?: string; items?: FtpFileEntry[]; error?: string }> {
    return this.sendMessage('invoke', 'ftp:list', { connId, dir });
  }
  async ftpPwd(connId: string): Promise<{ ok: boolean; cwd?: string; error?: string }> {
    return this.sendMessage('invoke', 'ftp:pwd', { connId });
  }
  async ftpCwd(connId: string, dir: string): Promise<{ ok: boolean; cwd?: string; error?: string }> {
    return this.sendMessage('invoke', 'ftp:cwd', { connId, dir });
  }
  async ftpMkdir(connId: string, dir: string): Promise<{ ok: boolean; error?: string }> {
    return this.sendMessage('invoke', 'ftp:mkdir', { connId, dir });
  }
  async ftpDelete(connId: string, path: string): Promise<{ ok: boolean; error?: string }> {
    return this.sendMessage('invoke', 'ftp:delete', { connId, path });
  }
  async ftpUpload(connId: string, localPath: string, remoteDir?: string): Promise<{ ok: boolean; error?: string; code?: string; file?: string; remotePath?: string }> {
    return this.sendMessage('invoke', 'ftp:upload', { connId, localPath, remoteDir });
  }
  async ftpDownload(connId: string, remotePath: string, localDir: string, expectedSize?: number, transferId?: string): Promise<{ ok: boolean; cancelled?: boolean; error?: string; file?: string; localPath?: string; received?: number }> {
    return this.sendMessage('invoke', 'ftp:download', { connId, remotePath, localDir, expectedSize, transferId });
  }
  async ftpCancel(transferId: string, connId?: string): Promise<{ ok: boolean; error?: string }> {
    return this.sendMessage('invoke', 'ftp:cancel', { transferId, connId });
  }
  onFtpProgress(_connId: string, _cb: (evt: FtpProgressEvent) => void): void {
    // WebBridge mode: progress is surfaced via list/upload/download responses
    // (invoke is request/response); keep a registered no-op for interface parity.
  }

  async execAdbScreenshot(deviceId: string): Promise<{ ok: boolean; screenshot?: string; error?: string }> {
    // main 的 exec:adb:screenshot 兼容 WebBridge 的 { deviceId } 参数形状
    return this.sendMessage('invoke', 'exec:adb:screenshot', { deviceId });
  }

  // --- IR ---
  async irLoad(): Promise<unknown> {
    return this.sendMessage('invoke', 'ir:load', {});
  }

  async irSave(data: unknown): Promise<string> {
    return this.sendMessage('invoke', 'ir:save', { data });
  }

  // USB IR board is a local device — browser/WebBridge mode cannot reach it.
  async irBoardList(): Promise<Array<{ path: string; isBoard: boolean }>> { return []; }
  async irBoardConnect(): Promise<{ ok: boolean; error?: string }> { return { ok: false, error: 'IR board 仅支持桌面端' }; }
  async irBoardSend(): Promise<{ ok: boolean; error?: string }> { return { ok: false, error: 'IR board 仅支持桌面端' }; }
  async irBoardSendRaw(): Promise<{ ok: boolean; error?: string }> { return { ok: false, error: 'IR board 仅支持桌面端' }; }
  async irBoardDisconnect(): Promise<{ ok: boolean }> { return { ok: true }; }

  // --- Dialog ---
  async dialogOpenDirectory(): Promise<string | null> {
    return this.sendMessage('invoke', 'dialog:openDirectory', {});
  }
  async showItemInFolder(targetPath: string): Promise<{ ok: boolean; error?: string }> {
    return this.sendMessage('invoke', 'shell:showItemInFolder', { targetPath });
  }

  // --- Operation Presets ---
  async presetsList(): Promise<{ ok: boolean; presets: OperationPreset[]; sources: { source: string; dir: string; count: number }[] }> {
    return this.sendMessage('invoke', 'presets:list', {});
  }
  async presetsGet(id: string): Promise<OperationPreset | null> {
    return this.sendMessage('invoke', 'presets:get', { id });
  }

  // --- Log Sessions ---
  async logSessionStart(params: LogSessionStartParams): Promise<LogSessionInfo> {
    return this.sendMessage('invoke', 'log-session:start', params);
  }
  async logSessionStop(connId: string): Promise<LogSessionInfo> {
    return this.sendMessage('invoke', 'log-session:stop', { connId });
  }
  async logSessionList(): Promise<{ ok: boolean; sessions: { device: string; session: string; sessionDir: string; sizeMb: number; mtime: string | number | Date }[]; totalMb: number; config: { logsRoot: string; maxFileMb: number; maxTotalMb: number } }> {
    return this.sendMessage('invoke', 'log-session:list', {});
  }
  async logSessionCleanup(): Promise<{ ok: boolean; removed?: { session: string; device: string; sizeMb: number }[]; totalMb?: number; over?: boolean }> {
    return this.sendMessage('invoke', 'log-session:cleanup', {});
  }
  async logSessionDelete(device: string, session: string): Promise<{ ok: boolean; error?: string }> {
    return this.sendMessage('invoke', 'log-session:delete', { device, session });
  }
  async logSessionOpen(device: string, session: string): Promise<{ ok: boolean; error?: string }> {
    return this.sendMessage('invoke', 'log-session:open', { device, session });
  }
  async logSessionConfig(cfg?: { logsRoot?: string; maxFileMb?: number; maxTotalMb?: number }): Promise<{ ok: boolean; config: { logsRoot: string; maxFileMb: number; maxTotalMb: number } }> {
    return this.sendMessage('invoke', 'log-session:config', cfg);
  }

  // --- Console ---
  consoleLog(...args: unknown[]): void {
    console.log('[WebAPI Console]', ...args);
  }

  // --- App Info ---
  async appGetInfo(): Promise<{
    version: string;
    webBridgeClients: number;
    webBridgeEnabled: boolean;
    lanIp: string;
    webUiPort: number;
    webBridgePort: number;
  }> {
    return this.sendMessage('invoke', 'app:getInfo', {});
  }

  async appGetCapabilities(): Promise<AppCapabilities> {
    const res: any = await this.sendMessage('invoke', 'app:getCapabilities', {});
    // Control API 命令统一返回 { ok, result } 信封，WebBridge 直接透传，这里需要解包
    const caps: AppCapabilities = res?.result ?? res;
    // 浏览器没有桌面窗口 chrome，但宿主的能力（终端类型/功能）继续沿用
    return { ...caps, window: { ...caps.window, chrome: 'web', menu: 'none' } };
  }

  // --- Software Update ---
  // 浏览器模式下更新必须由桌面客户端执行，这里统一返回 unsupported，
  // Settings 里的更新面板会据此显示“仅桌面客户端支持”。
  private unsupportedUpdateState(): UpdateState {
    return {
      supported: false,
      platform: 'web',
      canAutoInstall: false,
      installMode: 'installer',
      currentVersion: 'web',
      latestVersion: null,
      status: 'idle',
      progress: 0,
      releaseUrl: null,
      notes: '',
      error: null,
      checkedAt: null,
      repo: '',
    };
  }

  async updateGetState(): Promise<UpdateState> { return this.unsupportedUpdateState(); }
  async updateCheck(): Promise<UpdateState> { return this.unsupportedUpdateState(); }
  async updateDownload(): Promise<UpdateState> { return this.unsupportedUpdateState(); }
  async updateInstall(): Promise<UpdateState> { return this.unsupportedUpdateState(); }
  async updateUpgrade(): Promise<UpdateState> { return this.unsupportedUpdateState(); }
  async updateGetConfig(): Promise<UpdateConfig> { return { autoCheck: false }; }
  async updateSetConfig(_cfg: Partial<UpdateConfig>): Promise<UpdateConfig> { return { autoCheck: false }; }
  onUpdateStatus(_callback: (state: UpdateState) => void): () => void { return () => {}; }

  // --- WebBridge (IPC bypass — these go through main process IPC, not WebBridge) ---
  // Note: These are only available in Electron mode; in browser mode they fail silently.
  // The Settings component always runs in Electron renderer, so it's fine.
  async webBridgeGetConfig(): Promise<{ enabled: boolean; token?: string | null; hasToken?: boolean; tokenSet?: boolean; port: number; host?: string; allowRemote?: boolean; remote?: boolean; loopbackOnly?: boolean; listening?: boolean; bindError?: string | null; tokenError?: string | null; connectedIps: string[]; lanIp: string }> {
    return this.sendMessage('invoke', 'webBridge:getConfig', {});
  }
  async webBridgeSetEnabled(enabled: boolean): Promise<void> {
    return this.sendMessage('invoke', 'webBridge:setEnabled', enabled);
  }
  async webBridgeRegenerateToken(): Promise<string> {
    return this.sendMessage('invoke', 'webBridge:regenerateToken', {});
  }
  async webBridgeSetToken(token: string): Promise<void> {
    return this.sendMessage('invoke', 'webBridge:setToken', token);
  }
}

// Singleton instance
let webAPIInstance: WebAPIClient | null = null;

export function createWebAPI(wsUrl: string = 'ws://localhost:9382', token: string = ''): WebAPI {
  if (!webAPIInstance) {
    webAPIInstance = new WebAPIClient();
  }
  // Pure factory: callers decide when to connect (App awaits a single connect()).
  return webAPIInstance as unknown as WebAPI;
}

export function getWebAPI(): WebAPI | null {
  return webAPIInstance as unknown as WebAPI;
}

export function disconnectWebAPI(): void {
  if (webAPIInstance) {
    webAPIInstance.disconnect();
    webAPIInstance = null;
  }
}

export function reconnectWebAPI(wsUrl: string, token: string): WebAPI {
  if (webAPIInstance) {
    webAPIInstance.disconnect();
    webAPIInstance = null;
  }
  const api = createWebAPI(wsUrl, token);
  api.connect(wsUrl, token).catch(console.error);
  return api;
}
