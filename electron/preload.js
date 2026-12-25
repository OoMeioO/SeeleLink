const { contextBridge, ipcRenderer, webUtils } = require('electron');

contextBridge.exposeInMainWorld('electronAPI', {
  // 渲染层按平台切换窗口 chrome（darwin: 原生红绿灯/菜单栏）
  platform: process.platform,
  // 拖文件到输入框时取本地绝对路径(Electron 30 仍可用 file.path, 但 webUtils 是官方方式)
  getPathForFile: (file) => {
    try { return webUtils.getPathForFile(file); } catch (e) { return ''; }
  },
  psConnect: (connId) => ipcRenderer.invoke('ps:connect', { connId }),
  psExecute: (connId, cmd) => ipcRenderer.invoke('ps:execute', { connId, cmd }),
  psDisconnect: (connId) => ipcRenderer.invoke('ps:disconnect', connId),
  psResize: (connId, cols, rows) => ipcRenderer.invoke('ps:resize', { connId, cols, rows }),
  onPsData: (connId, callback) => {
    const channel = 'ps:data:' + connId;
    ipcRenderer.removeAllListeners(channel);
    ipcRenderer.on(channel, (_, data) => callback(data));
  },
  onPsError: (connId, callback) => {
    const channel = 'ps:error:' + connId;
    ipcRenderer.removeAllListeners(channel);
    ipcRenderer.on(channel, (_, data) => callback(data));
  },
  
  // CMD support
  cmdConnect: (connId) => ipcRenderer.invoke('cmd:connect', { connId }),
  cmdExecute: (connId, cmd) => ipcRenderer.invoke('cmd:execute', { connId, cmd }),
  cmdDisconnect: (connId) => ipcRenderer.invoke('cmd:disconnect', connId),
  cmdReady: (connId) => ipcRenderer.invoke('cmd:ready', { connId }),
  cmdResize: (connId, cols, rows) => ipcRenderer.invoke('cmd:resize', { connId, cols, rows }),
  onCmdData: (connId, callback) => {
    const channel = 'cmd:data:' + connId;
    console.log('[Preload] onCmdData setting up for:', channel);
    ipcRenderer.removeAllListeners(channel);
    ipcRenderer.on(channel, (_, data) => {
      console.log('[Preload] onCmdData received data:', data.length);
      callback(data);
    });
  },
  
  // SSH
  sshConnect: (config) => ipcRenderer.invoke('ssh:connect', config),
  sshDisconnect: (connId) => ipcRenderer.invoke('ssh:disconnect', connId),
  sshExecute: (connId, cmd) => ipcRenderer.invoke('ssh:execute', { connId, cmd }),
  sshResize: (connId, cols, rows) => ipcRenderer.invoke('ssh:resize', { connId, cols, rows }),
  onSshData: (connId, callback) => {
    const channel = 'ssh:data:' + connId;
    ipcRenderer.removeAllListeners(channel);
    ipcRenderer.on(channel, (_, data) => callback(data));
  },

  // SSH 路径跟随(文件面板)
  sshFollowDir: (connId) => ipcRenderer.invoke('ssh:followDir', connId),
  sshFollowCd: (connId, dir) => ipcRenderer.invoke('ssh:followCd', connId, dir),
  onSshDirChanged: (callback) => {
    ipcRenderer.removeAllListeners('ssh:dir:changed');
    ipcRenderer.on('ssh:dir:changed', (_, payload) => callback(payload));
  },
  followPathGetConfig: () => ipcRenderer.invoke('followPath:getConfig'),
  followPathSetConfig: (cfg) => ipcRenderer.invoke('followPath:setConfig', cfg),

  // 统一工作区(logs/ftp/tmp/screenshots)
  workspaceGetConfig: () => ipcRenderer.invoke('workspace:getConfig'),
  workspaceSetConfig: (cfg) => ipcRenderer.invoke('workspace:setConfig', cfg),
  workspaceSaveScreenshot: (base64) => ipcRenderer.invoke('workspace:saveScreenshot', base64),

  // 配置文件(config.yaml)路径查看/打开
  configGetPath: () => ipcRenderer.invoke('config:getPath'),
  configOpen: () => ipcRenderer.invoke('config:open'),
  uiGetConfig: () => ipcRenderer.invoke('ui:getConfig'),
  uiSetConfig: (cfg) => ipcRenderer.invoke('ui:setConfig', cfg),
  
  // Serial
  serialConnect: (config) => ipcRenderer.invoke('serial:connect', config),
  serialDisconnect: (connId) => ipcRenderer.invoke('serial:disconnect', connId),
  serialExecute: (connId, data) => ipcRenderer.invoke('serial:execute', { connId, data }),
  onSerialData: (connId, callback) => {
    const channel = 'serial:data:' + connId;
    ipcRenderer.removeAllListeners(channel);
    ipcRenderer.on(channel, (_, data) => callback(data));
  },
  serialList: () => ipcRenderer.invoke('serial:list'),
  serialDetectBaud: (port, opts) => ipcRenderer.invoke('serial:detectBaud', { port, ...(opts || {}) }),
  serialStatus: (connId) => ipcRenderer.invoke('serial:status', connId),
  onSerialState: (connId, callback) => {
    const channel = 'serial:state:' + connId;
    ipcRenderer.removeAllListeners(channel);
    ipcRenderer.on(channel, (_, data) => callback(data));
  },
  // Tailnet network serial pairing/discovery (local-only trust ops)
  netSerialConfigGet: () => ipcRenderer.invoke('netSerial:config:get'),
  netSerialPair: (params) => ipcRenderer.invoke('netSerial:pair', params),
  netSerialUnpair: (params) => ipcRenderer.invoke('netSerial:unpair', params),
  netSerialDiscover: () => ipcRenderer.invoke('netSerial:discover'),
  // Serial 预设指令按钮(按连接配置,存 config.yaml data.serialPresets)
  serialPresetsGet: (connId) => ipcRenderer.invoke('serial:presets:get', connId),
  serialPresetsSave: (connId, presets) => ipcRenderer.invoke('serial:presets:save', connId, presets),

  // Android
  androidConnect: (connId, deviceId) => ipcRenderer.invoke('android:connect', { connId, deviceId }),
  androidDisconnect: (connId) => ipcRenderer.invoke('android:disconnect', connId),
  androidDevices: () => ipcRenderer.invoke('android:devices'),
  androidScreenshot: (connId) => ipcRenderer.invoke('android:screenshot', connId),
  androidHierarchy: (connId) => ipcRenderer.invoke('android:hierarchy', connId),
  androidPageInfo: (connId) => ipcRenderer.invoke('android:pageinfo', connId),
  androidTap: (connId, x, y) => ipcRenderer.invoke('android:tap', { connId, x, y }),
  androidSwipe: (connId, startX, startY, endX, endY, duration) => ipcRenderer.invoke('android:swipe', { connId, startX, startY, endX, endY, duration }),
  androidText: (connId, text) => ipcRenderer.invoke('android:text', { connId, text }),
  androidKey: (connId, keycode) => ipcRenderer.invoke('android:key', { connId, keycode }),
  onAndroidData: (connId, callback) => {
    const channel = 'android:data:' + connId;
    ipcRenderer.removeAllListeners(channel);
    ipcRenderer.on(channel, (_, data) => callback(data));
  },

  // scrcpy 实时投屏(视频帧 + 控制)
  androidStreamStart: (deviceId, options) => ipcRenderer.invoke('android:stream:start', { deviceId, options }),
  androidStreamStop: (deviceId) => ipcRenderer.invoke('android:stream:stop', { deviceId }),
  androidStreamStatus: (deviceId) => ipcRenderer.invoke('android:stream:status', { deviceId }),
  androidStreamBootstrap: (deviceId) => ipcRenderer.invoke('android:stream:bootstrap', { deviceId }),
  androidStreamControl: (deviceId, event) => ipcRenderer.send('android:stream:control', { deviceId, event }),
  onAndroidVideo: (deviceId, callback) => {
    const channel = 'android:video:' + deviceId;
    const handler = (_, data) => callback(data);
    ipcRenderer.on(channel, handler);
    return () => ipcRenderer.removeListener(channel, handler);
  },

  // WebSocket
  wsConnect: (connId, url) => ipcRenderer.invoke('ws:connect', { connId, url }),
  wsDisconnect: (connId) => ipcRenderer.invoke('ws:disconnect', connId),
  wsSend: (connId, data) => ipcRenderer.invoke('ws:send', { connId, data }),
  onWsData: (connId, callback) => {
    const channel = 'ws:data:' + connId;
    ipcRenderer.removeAllListeners(channel);
    ipcRenderer.on(channel, (_, data) => callback(data));
  },
  
  // Console log forwarding
  consoleLog: (...args) => ipcRenderer.send('log', '[Console]', ...args),
  
  saveConnection: (conn) => ipcRenderer.invoke('saveConnection', conn),
  loadConnections: () => ipcRenderer.invoke('loadConnections'),
  deleteConnection: (id) => ipcRenderer.invoke('deleteConnection', id),

  // Control API (Settings)
  controlApiGetConfig: () => ipcRenderer.invoke('controlApi:getConfig'),
  controlApiSetConfig: (cfg) => ipcRenderer.invoke('controlApi:setConfig', cfg),
  controlApiFindAvailablePort: (host) => ipcRenderer.invoke('controlApi:findAvailablePort', { host }),
  controlApiRestart: () => ipcRenderer.invoke('controlApi:restart'),

  // MCP API (Settings)
  mcpApiGetConfig: () => ipcRenderer.invoke('mcpApi:getConfig'),
  mcpApiGetCopyConfig: () => ipcRenderer.invoke('mcpApi:getCopyConfig'),
  mcpApiSetConfig: (cfg) => ipcRenderer.invoke('mcpApi:setConfig', cfg),
  mcpApiFindAvailablePort: (host) => ipcRenderer.invoke('mcpApi:findAvailablePort', { host }),
  mcpApiRestart: () => ipcRenderer.invoke('mcpApi:restart'),

  appGetInfo: () => ipcRenderer.invoke('app:getInfo'),
  appGetCapabilities: () => ipcRenderer.invoke('app:getCapabilities'),

  // Software update (desktop only)
  updateGetState: () => ipcRenderer.invoke('update:getState'),
  updateCheck: () => ipcRenderer.invoke('update:check'),
  updateDownload: () => ipcRenderer.invoke('update:download'),
  updateInstall: () => ipcRenderer.invoke('update:install'),
  updateUpgrade: () => ipcRenderer.invoke('update:upgrade'),
  updateGetConfig: () => ipcRenderer.invoke('update:getConfig'),
  updateSetConfig: (cfg) => ipcRenderer.invoke('update:setConfig', cfg),
  onUpdateStatus: (callback) => {
    const ch = 'update:status';
    const handler = (_e, state) => callback(state);
    ipcRenderer.on(ch, handler);
    return () => ipcRenderer.removeListener(ch, handler);
  },

  // Window controls (frameless mode)
  windowMinimize: () => ipcRenderer.send('window:minimize'),
  windowMaximize: () => ipcRenderer.send('window:maximize'),
  windowClose: () => ipcRenderer.send('window:close'),
  windowHide: () => ipcRenderer.send('window:hide'),
  windowIsMaximized: () => ipcRenderer.invoke('window:isMaximized'),
  windowIsFullScreen: () => ipcRenderer.invoke('window:isFullScreen'),
  onFullScreenChange: (callback) => {
    const ch = 'window:fullScreen';
    const handler = (_e, value) => callback(!!value);
    ipcRenderer.on(ch, handler);
    return () => ipcRenderer.removeListener(ch, handler);
  },

  // Startup / background-mode (tray, auto-launch)
  startupGetConfig: () => ipcRenderer.invoke('startup:getConfig'),
  startupSetConfig: (cfg) => ipcRenderer.invoke('startup:setConfig', cfg),

  // ADB realtime status (device list snapshot + push events)
  adbGetStatus: () => ipcRenderer.invoke('adb:getStatus'),
  onAdbStatusChanged: (callback) => {
    // 允许多个订阅者(标题栏 ADB 徽标 + Android 侧栏设备列表),返回取消函数。
    // 之前用 removeAllListeners,后订阅的会把先订阅的顶掉。
    const ch = 'adb:status-changed';
    const handler = (_e, devices) => callback(devices);
    ipcRenderer.on(ch, handler);
    return () => ipcRenderer.removeListener(ch, handler);
  },

  // Real exit (File → Exit); differs from windowClose which hides to tray
  appQuit: () => ipcRenderer.send('app:quit'),

  // ── Window Control & Automation API ────────────────────────────────────
  // Capture screenshot, returns base64 PNG
  windowCapture: () => ipcRenderer.invoke('window:capture'),
  // Get window position and size on screen
  windowGetBounds: () => ipcRenderer.invoke('window:getBounds'),
  // Click at window-relative coordinates (x, y)
  windowClick: (x, y, button) => ipcRenderer.send('window:click', { x, y, button: button || 'left' }),

  // ADB commands
  execAdb: (args) => ipcRenderer.invoke('exec:adb', args),
  execAdbScreenshot: (deviceId) => ipcRenderer.invoke('exec:adb:screenshot', deviceId),

  // FTP commands (browse/upload/download remote files)
  ftpConnect: (params) => ipcRenderer.invoke('ftp:connect', params),
  ftpDisconnect: (connId) => ipcRenderer.invoke('ftp:disconnect', { connId }),
  ftpList: (connId, dir) => ipcRenderer.invoke('ftp:list', { connId, dir }),
  ftpPwd: (connId) => ipcRenderer.invoke('ftp:pwd', { connId }),
  ftpCwd: (connId, dir) => ipcRenderer.invoke('ftp:cwd', { connId, dir }),
  ftpMkdir: (connId, dir) => ipcRenderer.invoke('ftp:mkdir', { connId, dir }),
  ftpDelete: (connId, path) => ipcRenderer.invoke('ftp:delete', { connId, path }),
  ftpUpload: (connId, localPath, remoteDir) => ipcRenderer.invoke('ftp:upload', { connId, localPath, remoteDir }),
  ftpDownload: (connId, remotePath, localDir, expectedSize, transferId) => ipcRenderer.invoke('ftp:download', { connId, remotePath, localDir, expectedSize, transferId }),
  ftpCancel: (transferId, connId) => ipcRenderer.invoke('ftp:cancel', { transferId, connId }),
  onFtpProgress: (connId, callback) => {
    const ch = 'ftp:progress:' + connId;
    ipcRenderer.removeAllListeners(ch);
    ipcRenderer.on(ch, (_, data) => callback(data));
  },

  // Open the OS file manager with the given file (or folder) revealed
  showItemInFolder: (targetPath) => ipcRenderer.invoke('shell:showItemInFolder', targetPath),

  // ADB Bridge — expose local adb server to a remote Linux host via SSH tunnel
  adbBridgeStatus: () => ipcRenderer.invoke('adb-bridge:status'),
  adbBridgeStartServer: () => ipcRenderer.invoke('adb-bridge:start-server'),
  adbBridgeStart: (cfg) => ipcRenderer.invoke('adb-bridge:start', cfg),
  adbBridgeStop: () => ipcRenderer.invoke('adb-bridge:stop'),
  adbBridgeTunnelStatus: () => ipcRenderer.invoke('adb-bridge:tunnel-status'),
  // 已保存隧道配置(data.adbTunnels)持久化
  adbBridgeListTunnels: () => ipcRenderer.invoke('adb-bridge:list-tunnels'),
  adbBridgeSaveTunnel: (tunnel) => ipcRenderer.invoke('adb-bridge:save-tunnel', tunnel),
  adbBridgeDeleteTunnel: (id) => ipcRenderer.invoke('adb-bridge:delete-tunnel', id),

  // ── Operation Presets ──────────────────────────────────────────────────
  // JSON-driven device operation "手法" registry (builtin + plugin presets).
  presetsList: () => ipcRenderer.invoke('presets:list'),
  presetsGet: (id) => ipcRenderer.invoke('presets:get', id),

  // ── Log Sessions ──────────────────────────────────────────────────────
  // Managed log capture storage: per-device session dirs, size rollover,
  // global quota + cleanup, tag whitelist/blacklist filtering.
  logSessionStart: (params) => ipcRenderer.invoke('log-session:start', params),
  logSessionStop: (connId) => ipcRenderer.invoke('log-session:stop', connId),
  logSessionList: () => ipcRenderer.invoke('log-session:list'),
  logSessionCleanup: () => ipcRenderer.invoke('log-session:cleanup'),
  logSessionDelete: (device, session) => ipcRenderer.invoke('log-session:delete', { device, session }),
  logSessionOpen: (device, session) => ipcRenderer.invoke('log-session:open', { device, session }),
  logSessionConfig: (cfg) => ipcRenderer.invoke('log-session:config', cfg),

  // Move mouse to window-relative coordinates
  windowMoveMouse: (x, y) => ipcRenderer.send('window:moveMouse', { x, y }),
  // Switch to a specific tab (e.g., 'settings', 'ssh', 'serial', etc.)
  windowSwitchTab: (tab) => ipcRenderer.send('window:switchTab', tab),
  // Listen for tab switch events (from main process)
  onWindowSwitchTab: (callback) => {
    const ch = 'window:switchTab';
    ipcRenderer.removeAllListeners(ch);
    console.log('[Preload] Setting up onWindowSwitchTab listener');
    ipcRenderer.on(ch, (_, tab) => {
      console.log('[Preload] Received window:switchTab event:', tab);
      callback(tab);
    });
  },
  // Send keyboard keys (array of key strings)
  windowSendKeys: (keys) => ipcRenderer.send('window:sendKeys', keys),
  // Debug mode: capture all mouse/keyboard events in the window
  windowStartDebug: () => ipcRenderer.send('window:startDebug'),
  windowStopDebug: () => ipcRenderer.send('window:stopDebug'),
  // Debug event listeners
  onDebugMouseClick: (callback) => {
    const ch = 'debug:mouseClick';
    ipcRenderer.removeAllListeners(ch);
    ipcRenderer.on(ch, (_, data) => callback(data));
  },
  onDebugMouseMove: (callback) => {
    const ch = 'debug:mouseMove';
    ipcRenderer.removeAllListeners(ch);
    ipcRenderer.on(ch, (_, data) => callback(data));
  },
  onDebugKeyDown: (callback) => {
    const ch = 'debug:keyDown';
    ipcRenderer.removeAllListeners(ch);
    ipcRenderer.on(ch, (_, data) => callback(data));
  },

  // Session Log API
  logGetConfig: () => ipcRenderer.invoke('log:getConfig'),
  logSetConfig: (config) => ipcRenderer.invoke('log:setConfig', config),
  logGetDir: () => ipcRenderer.invoke('log:getDir'),
  logOpenFolder: (logId) => ipcRenderer.invoke('log:openFolder', logId),

  // Dialog
  dialogOpenDirectory: () => ipcRenderer.invoke('dialog:openDirectory'),

  // ── New Control Service API (P1) ────────────────────────────────────────
  // Mouse Control
  controlMousePosition: () => ipcRenderer.invoke('control:mouse:position'),
  controlMouseMove: (x, y) => ipcRenderer.invoke('control:mouse:move', x, y),
  controlMouseClick: (x, y, button) => ipcRenderer.invoke('control:mouse:click', x, y, button),
  controlMouseDoubleClick: (x, y) => ipcRenderer.invoke('control:mouse:doubleClick', x, y),
  controlMouseDrag: (fromX, fromY, toX, toY) => ipcRenderer.invoke('control:mouse:drag', fromX, fromY, toX, toY),
  
  // Keyboard Control
  controlKeyboardType: (text) => ipcRenderer.invoke('control:keyboard:type', text),
  controlKeyboardPress: (key) => ipcRenderer.invoke('control:keyboard:press', key),
  controlKeyboardPressKeys: (keys) => ipcRenderer.invoke('control:keyboard:pressKeys', keys),
  controlKeyboardCopy: () => ipcRenderer.invoke('control:keyboard:copy'),
  controlKeyboardPaste: () => ipcRenderer.invoke('control:keyboard:paste'),
  controlKeyboardCut: () => ipcRenderer.invoke('control:keyboard:cut'),
  controlKeyboardSelectAll: () => ipcRenderer.invoke('control:keyboard:selectAll'),
  
  // Screen Control
  controlScreenList: () => ipcRenderer.invoke('control:screen:list'),
  controlScreenCapture: (screen) => ipcRenderer.invoke('control:screen:capture', screen),
  controlScreenCaptureRegion: (x, y, width, height) => ipcRenderer.invoke('control:screen:captureRegion', x, y, width, height),
  controlScreenCaptureAndSave: (path, format) => ipcRenderer.invoke('control:screen:captureAndSave', path, format),
  
  // Debug Control
  controlDebugGetLogs: (filter) => ipcRenderer.invoke('control:debug:getLogs', filter),
  controlDebugGetStats: () => ipcRenderer.invoke('control:debug:getStats'),
  controlDebugClear: () => ipcRenderer.invoke('control:debug:clear'),
  controlDebugSetLevel: (level) => ipcRenderer.invoke('control:debug:setLevel', level),
  controlDebugExport: (format) => ipcRenderer.invoke('control:debug:export', format),
  
  // Platform Info
  controlPlatformInfo: () => ipcRenderer.invoke('control:platform:info'),

  // ── WebBridge Management ──────────────────────────────────────────────
  webBridgeGetConfig: () => ipcRenderer.invoke('webBridge:getConfig'),
  webBridgeSetEnabled: (enabled) => ipcRenderer.invoke('webBridge:setEnabled', enabled),
  webBridgeRegenerateToken: () => ipcRenderer.invoke('webBridge:regenerateToken'),
  webBridgeSetToken: (token) => ipcRenderer.invoke('webBridge:setToken', token),

  // ── Android Network Discovery ──────────────────────────────────────────
  // Get local machine IP addresses
  androidGetLocalIp: () => ipcRenderer.invoke('android:getLocalIp'),
  // Get local IP used to reach a specific target IP
  androidGetLocalIpForTarget: (targetIp) => ipcRenderer.invoke('android:getLocalIpForTarget', targetIp),
  // Scan LAN for Android devices (port 5555 discovery)
  androidScanNetwork: (options) => ipcRenderer.invoke('android:scanNetwork', options),

  // ── IR Storage ────────────────────────────────────────────────────────
  irLoad: () => ipcRenderer.invoke('ir:load'),
  irSave: (data) => ipcRenderer.invoke('ir:save', data),

  // USB IR board (PL2303/CH340 NEC blaster)
  irBoardList: (opts) => ipcRenderer.invoke('irboard:list', opts || {}),
  irBoardConnect: (connId, port) => ipcRenderer.invoke('irboard:connect', { connId, port }),
  irBoardSend: (connId, header, addr, cmd) => ipcRenderer.invoke('irboard:send', { connId, header, addr, cmd }),
  irBoardSendRaw: (connId, hex) => ipcRenderer.invoke('irboard:sendRaw', { connId, hex }),
  irBoardDisconnect: (connId) => ipcRenderer.invoke('irboard:disconnect', { connId }),

  // Listen for connections changed from other clients (for sync)
  onConnectionsChanged: (callback) => {
    const ch = 'connections:changed';
    ipcRenderer.removeAllListeners(ch);
    ipcRenderer.on(ch, () => callback());
  },

  // Window Capture Config
  windowCaptureGetConfig: () => ipcRenderer.invoke('windowCapture:getConfig'),
  windowCaptureSetConfig: (mode) => ipcRenderer.invoke('windowCapture:setConfig', { mode }),
  controlScreenCaptureWindow: (bounds) => ipcRenderer.invoke('control:screen:captureWindow', bounds),
  controlScreenBringToForeground: (hwnd) => ipcRenderer.invoke('control:screen:bringToForeground', hwnd),

  // ── SeeleLink Device Agent (LAN) ──────────────────────────────────────
  deviceDiscoveryStart: () => ipcRenderer.invoke('device:discovery:start'),
  deviceDiscoveryStop: () => ipcRenderer.invoke('device:discovery:stop'),
  deviceList: () => ipcRenderer.invoke('device:list'),
  deviceStatus: (host, port, token) => ipcRenderer.invoke('device:status', { host, port, token }),
  deviceCommand: (host, port, token, cmd, args) => ipcRenderer.invoke('device:command', { host, port, token, cmd, args }),
  deviceSubscribe: (host, port, token) => ipcRenderer.invoke('device:subscribe', { host, port, token }),
  deviceUnsubscribe: (key) => ipcRenderer.invoke('device:unsubscribe', key),
  deviceTokenStatus: () => ipcRenderer.invoke('device:token:status'),
  deviceTokenSet: (token) => ipcRenderer.invoke('device:token:set', token),
  deviceTrustedList: () => ipcRenderer.invoke('device:trusted:list'),
  devicePair: (params) => ipcRenderer.invoke('device:pair', params),
  deviceUnpair: (params) => ipcRenderer.invoke('device:unpair', params),
  onDeviceFound: (callback) => {
    const ch = 'device:found';
    ipcRenderer.removeAllListeners(ch);
    ipcRenderer.on(ch, (_e, d) => callback(d));
  },
  onDeviceLost: (callback) => {
    const ch = 'device:lost';
    ipcRenderer.removeAllListeners(ch);
    ipcRenderer.on(ch, (_e, d) => callback(d));
  },
  onDeviceEvent: (callback) => {
    // 多个设备页签各自订阅，必须追加而不是清空；返回取消订阅函数。
    const ch = 'device:event';
    const handler = (_e, d) => callback(d);
    ipcRenderer.on(ch, handler);
    return () => ipcRenderer.removeListener(ch, handler);
  },
  onDeviceConnected: (callback) => {
    const ch = 'device:connected';
    ipcRenderer.removeAllListeners(ch);
    ipcRenderer.on(ch, (_e, d) => callback(d));
  },
  onDeviceDisconnected: (callback) => {
    const ch = 'device:disconnected';
    ipcRenderer.removeAllListeners(ch);
    ipcRenderer.on(ch, (_e, d) => callback(d));
  },
});
