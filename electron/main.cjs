const _electron = require('electron');
const { app, BrowserWindow, ipcMain, Tray, Menu, clipboard, nativeImage, shell, safeStorage } = _electron;

// Check for debug flags before app is ready (must be before app.whenReady())
if (process.argv.includes('--debug-gpu')) {
  app.disableHardwareAcceleration();
  console.log('[Debug] Hardware acceleration disabled via --debug-gpu flag');
}

// Ensure single instance - kill old if new one starts
const gotTheLock = app.requestSingleInstanceLock();
if (!gotTheLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });
}
const path = require('path');
const { fork, spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const net = require('net');
const http = require('http');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');
const iconv = require('iconv-lite');
const {
  decryptPassword,
  utf8Decoders, decodeTermData, encodeSerialOutbound,
  recordOutput, readOutputTail, clearOutputBuffer,
  sanitizeDeviceId, sanitizeCoordinate, isValidSerialPort,
} = require('./utils.cjs');
const { createUpdater } = require('./updater.cjs');
const updatePolicy = require('./update-policy.cjs');
const { logMcpToolCall, redactText, formatLogArgs } = require('./log-redact.cjs');
const { ensurePrivateDir, writePrivateFile, appendPrivateFile, hardenFile, hardenTree } = require('./secure-fs.cjs');
const { createSecretStore, createElectronSafeStorageBackend } = require('./secret-store.cjs');
const { createConnectionStore, publicConnection, redactConnectionForLog, upsertConnection } = require('./connection-store.cjs');
const { formatSessionLogEntry } = require('./session-log-format.cjs');
const { resolveRemotePath, planFollowCd, parseCdTargetFromOutput } = require('./ssh-follow.cjs');

// A-03: OS keychain-backed secret store (safeStorage -> Keychain/DPAPI/libsecret).
// No plaintext fallback: encrypt/decrypt throw SecretStoreUnavailableError when
// the OS keychain is unavailable.
const secretStore = createSecretStore({
  backend: createElectronSafeStorageBackend(safeStorage),
  log: (...args) => { try { console.error(...args); } catch (e) { /* ignore */ } },
});
const connectionStore = createConnectionStore({
  secretStore,
  legacyDecrypt: decryptPassword,
});
const {
  DEFAULT_CONTROL_API_CONFIG,
  DEFAULT_MCP_CONFIG,
  DEFAULT_WEB_BRIDGE_CONFIG,
  DEFAULT_NET_SERIAL_CONFIG,
  isLoopbackAddress,
  timingSafeEqualString,
  parseBoolOption,
  validateControlApiBindConfig,
  validateWebBridgeBindConfig,
  isWebBridgeActionDenied,
  authorizeWebBridgeInvoke,
  authorizeControlAction,
  claimConnection,
  releaseClaimIfCurrent,
  WEB_BRIDGE_DENIED_ACTIONS,
} = require('./control-policy.cjs');
const {
  normalizeSerialConnectRequest,
  createLocalSerialTransport,
  createTcpSerialTransport,
  createAgentSerialTransport,
  resolveNetworkBaud,
  DEFAULT_AGENT_PORT,
} = require('./serial-transport.cjs');
const { pairNetSerialTarget, unpairNetSerialTarget, sanitizePeerRecord } = require('./net-serial-peers.cjs');
const { discoverTailnetPeers } = require('./tailnet-discovery.cjs');
const { createSerialArbiter, canonicalSerialPortKey } = require('./serial-arbiter.cjs');
const { createPortHub: createPortHubBase, detachPortHub } = require('./serial-hub.cjs');
const { validateLanAllowlistEntry } = require('./lan-policy.cjs');
const { findLocalIpForTarget, validateAndroidScanTarget } = require('./android-network.cjs');

// B-01/B-02: in-process serial arbitration shared by Serial sessions, baud
// probing and IR board probing (OS-level flock/exclusive via serialport lock).
const serialArbiter = createSerialArbiter();

// ============================================================
// Config Management — 统一用户配置文件 ~/.seelelink/config.yaml
// (设置 + 连接都在一个独立文件里,应用更新不影响;首次运行自动从
//  旧 config.json / connections.json 迁移)
// ============================================================
const yaml = require('js-yaml');
const configYamlPath = path.join(os.homedir(), '.seelelink', 'config.yaml');
const legacyConfigPath = path.join(os.homedir(), '.seelelink', 'config.json');
const legacyConnsPath = path.join(os.homedir(), '.seelelink', 'connections.json');

const WORKSPACE_ITEMS = ['logs', 'ftp', 'tmp', 'screenshots'];
const defaultWorkspaceItem = { mode: 'workspace', path: '' }; // mode: workspace|custom
const defaultConfig = {
  controlApi: { ...DEFAULT_CONTROL_API_CONFIG },
  mcpApi: { ...DEFAULT_MCP_CONFIG },
  webBridge: { ...DEFAULT_WEB_BRIDGE_CONFIG },
  netSerial: { ...DEFAULT_NET_SERIAL_CONFIG, allowlist: [], peers: [] },
  // B-02: probing opens ports and writes probe bytes; explicit opt-in only.
  serial: { autoProbe: false, irProbe: false },
  // R2-02/R2-04: legacy LAN Device Agent requires explicit opt-in + allowlist;
  // TLS client support is off by default (plain tailnet/LAN LAN agents).
  device: { allowLocalNetwork: false, lanAllowlist: [], tls: false },
  log: { enabled: true, path: null, transcript: false, retentionDays: 7 },
  deviceToken: null, // encrypted OS-keychain blob (never plaintext)
  windowCapture: { mode: 'auto' }, // "auto" | "foreground" | "gdi"
  // Background-mode / tray / auto-start behavior
  startup: { autoLaunch: false, launchHidden: true },
  followPath: { enabled: false }, // SSH 路径跟随:终端 cd 时文件面板跟随显示
  workspace: { root: '', items: { logs: { ...defaultWorkspaceItem }, ftp: { ...defaultWorkspaceItem }, tmp: { ...defaultWorkspaceItem }, screenshots: { ...defaultWorkspaceItem } } },
  ui: { zoom: null, layoutPreset: 'omni' }, // UI 偏好(缩放/布局预设),存入 yaml 随用户配置走
  update: { autoCheck: true }, // 自动检查更新(Windows 静默升级 / macOS 下载 pkg)
};

/** 读取整个用户配置(yaml);不存在则从旧 json 迁移 */
function readUserConfig() {
  try {
    if (fs.existsSync(configYamlPath)) {
      const doc = yaml.load(fs.readFileSync(configYamlPath, 'utf8')) || {};
      const settings = doc.settings && typeof doc.settings === 'object' ? doc.settings : {};
      const connections = Array.isArray(doc.connections) ? doc.connections : [];
      const data = doc.data && typeof doc.data === 'object' ? doc.data : {};
      return { settings, connections, data, migrated: false };
    }
  } catch (e) { log('Config yaml load error:', e.message); }

  // 迁移:从 config.json + connections.json 构建 yaml
  try {
    let settings = {};
    if (fs.existsSync(legacyConfigPath)) {
      try { settings = JSON.parse(fs.readFileSync(legacyConfigPath, 'utf8')) || {}; } catch (e) { log('legacy config.json parse error:', e.message); }
    }
    let connections = [];
    if (fs.existsSync(legacyConnsPath)) {
      try {
        const arr = JSON.parse(fs.readFileSync(legacyConnsPath, 'utf8'));
        if (Array.isArray(arr)) connections = arr;
      } catch (e) { log('legacy connections.json parse error:', e.message); }
    }
    writeUserConfig({ settings, connections });
    log('Migrated user config to config.yaml');
    return { settings, connections, data: {}, migrated: true };
  } catch (e) {
    log('Config migration error:', e.message);
    return { settings: {}, connections: [], data: {}, migrated: false };
  }
}

/** 把 { settings, connections, data } 写回 config.yaml(应用更新不动它) */
function writeUserConfig({ settings, connections, data }) {
  try {
    // A-03: ~/.seelelink is 0700, config.yaml is 0600.
    ensurePrivateDir(path.dirname(configYamlPath));
    writePrivateFile(
      configYamlPath,
      yaml.dump({ settings: settings || {}, connections: connections || [], data: data || {} }, { noRefs: true, lineWidth: -1 }),
      'utf8',
    );
  } catch (e) { log('Save config.yaml error:', e.message); }
}

let userConfigCache = null; // { settings, connections, data } 最近一次读取

/** 读整份用户配置(带缓存);data 为 commands/ir/plugins 等额外用户数据的命名空间 */
function yamlDoc() {
  userConfigCache = readUserConfig();
  return userConfigCache;
}

/** 读/写 yaml.data.<section>(如 commands/ir/plugins),并做旧文件一次性迁移 */
function getUserData(section, legacyFile, parse = JSON.parse) {
  const doc = yamlDoc();
  if (doc.data && doc.data[section] !== undefined) return doc.data[section];
  // 迁移:旧文件存在则读入并合并到 yaml 缓存(下次任意保存时落盘)
  try {
    if (legacyFile && fs.existsSync(legacyFile)) {
      const val = parse(fs.readFileSync(legacyFile, 'utf8'));
      doc.data = doc.data || {};
      doc.data[section] = val;
      return val;
    }
  } catch (e) { log('migrate data.' + section + ' error:', e.message); }
  return undefined;
}

function setUserData(section, value) {
  const doc = yamlDoc();
  doc.data = doc.data || {};
  doc.data[section] = value;
  writeUserConfig({ settings: doc.settings || {}, connections: doc.connections || [], data: doc.data });
  userConfigCache = doc;
}

function loadConfig() {
  const { settings } = (userConfigCache = readUserConfig());
  const s = settings || {};
  return {
    ...s, // preserve unknown/future settings keys
    controlApi: { ...defaultConfig.controlApi, ...s.controlApi },
    mcpApi: { ...defaultConfig.mcpApi, ...s.mcpApi },
    webBridge: { ...defaultConfig.webBridge, ...s.webBridge },
    netSerial: {
      ...defaultConfig.netSerial,
      ...(s.netSerial || {}),
      allowlist: Array.isArray(s.netSerial && s.netSerial.allowlist) ? s.netSerial.allowlist : [],
      peers: Array.isArray(s.netSerial && s.netSerial.peers) ? s.netSerial.peers : [],
    },
    serial: { ...defaultConfig.serial, ...(s.serial || {}) },
    device: {
      ...defaultConfig.device,
      ...(s.device || {}),
      lanAllowlist: Array.isArray(s.device && s.device.lanAllowlist) ? s.device.lanAllowlist : [],
    },
    log: { ...defaultConfig.log, ...s.log },
    windowCapture: { ...defaultConfig.windowCapture, ...s.windowCapture },
    startup: { ...defaultConfig.startup, ...s.startup },
    followPath: { ...defaultConfig.followPath, ...s.followPath },
    workspace: { ...defaultConfig.workspace, ...(s.workspace || {}), items: mergeWorkspaceItems(s.workspace && s.workspace.items) },
    ui: { ...defaultConfig.ui, ...(s.ui || {}) },
    update: { ...defaultConfig.update, ...(s.update || {}) },
  };
}

function mergeWorkspaceItems(items) {
  const out = {};
  for (const k of WORKSPACE_ITEMS) {
    const it = (items && items[k]) || {};
    out[k] = { ...defaultWorkspaceItem, ...it };
  }
  return out;
}

// P0 fix:saveConfig / saveConnections 必须把 data 命名空间一起写回,
// 否则任何设置/连接保存都会把 config.yaml 的 data(ir/adbTunnels/
// serialPresets/commands/plugins)清空。
function saveConfig(cfg) {
  const prev = (userConfigCache && typeof userConfigCache === 'object') ? userConfigCache : readUserConfig();
  const conns = Array.isArray(prev.connections) ? prev.connections : [];
  const data = (prev.data && typeof prev.data === 'object') ? prev.data : {};
  const safeCfg = sanitizeSecretsForPersist(cfg);
  writeUserConfig({ settings: safeCfg, connections: conns, data });
  userConfigCache = { settings: safeCfg, connections: conns, data };
}

// 连接存取也走 config.yaml(单一文件;密码存 OS 密钥库加密 blob,不落明文)
function loadStoredConnections() {
  const { connections } = (userConfigCache = readUserConfig());
  // Return defensive copies: callers replace entries before calling
  // saveConnections(), and prepareForSave() must still see the pre-edit
  // ciphertext in userConfigCache to preserve passwords omitted by the UI.
  return Array.isArray(connections)
    ? connections.map((c) => (c && typeof c === 'object' ? { ...c } : c))
    : [];
}

/** Public view for all APIs: strips password, exposes hasPassword only. */
function loadConnectionsPublic() {
  return loadStoredConnections().map(publicConnection);
}

function getStoredConnectionById(id) {
  if (!id) return null;
  return loadStoredConnections().find((c) => c && c.id === id) || null;
}

/**
 * Resolve a password for server-side connect. A caller-provided plaintext
 * wins; otherwise decrypt the saved connection's OS-keychain blob. Never
 * returns a plaintext password stored in config.yaml.
 */
function resolveSavedConnectionPassword(savedId, providedPassword) {
  if (providedPassword !== undefined && providedPassword !== null && String(providedPassword) !== '') {
    return { ok: true, password: String(providedPassword) };
  }
  if (!savedId) return { ok: true, password: '' };
  const conn = getStoredConnectionById(savedId);
  if (!conn) return { ok: true, password: '' };
  return connectionStore.resolvePassword(conn, `connection ${savedId} password`);
}

function saveConnections(conns) {
  const prev = (userConfigCache && typeof userConfigCache === 'object') ? userConfigCache : readUserConfig();
  const settings = (prev.settings && typeof prev.settings === 'object') ? prev.settings : (appConfig || {});
  const data = (prev.data && typeof prev.data === 'object') ? prev.data : {};
  const existingStored = Array.isArray(prev.connections) ? prev.connections : [];
  // Encrypt plaintext passwords via OS keychain; throws if keychain unavailable.
  const enc = connectionStore.prepareForSave(conns, existingStored);
  writeUserConfig({ settings, connections: enc, data });
  userConfigCache = { settings, connections: enc, data };
  return enc;
}

// Alias used by existing log call sites.
const redactConnForLog = redactConnectionForLog;

let appConfig = loadConfig();

// ── Secret helpers (A-03) ──────────────────────────────────────────────────
// All persisted tokens/passwords are `safe:v1:` blobs encrypted by the OS
// keychain. Plaintext values found in config are migrated at startup; if the
// keychain is unavailable we report an explicit error and refuse to use them.
const secretMigrationErrors = new Map(); // label -> explicit error message

function getStoredSecretResult(blob, label) {
  if (secretMigrationErrors.has(label)) {
    return { ok: false, error: secretMigrationErrors.get(label) };
  }
  if (blob === undefined || blob === null || blob === '') return { ok: true, value: '' };
  if (!secretStore.isEncrypted(blob)) {
    return { ok: false, error: `${label} is not stored in the OS keychain (plaintext refused)` };
  }
  try {
    return { ok: true, value: secretStore.decrypt(blob, label) };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

/** Never allow plaintext secrets to be written back to config.yaml. */
function sanitizeSecretsForPersist(cfg) {
  const out = { ...(cfg || {}) };
  const scrub = (section, key, label) => {
    const obj = out[section];
    if (!obj || typeof obj !== 'object') return;
    const val = obj[key];
    if (val && !secretStore.isEncrypted(val)) {
      log(`WARNING: refusing to persist ${label} in plaintext; clearing from saved config`);
      out[section] = { ...obj, [key]: null };
    }
  };
  scrub('webBridge', 'token', 'WebBridge token');
  scrub('mcpApi', 'token', 'MCP token');
  if (out.deviceToken && !secretStore.isEncrypted(out.deviceToken)) {
    log('WARNING: refusing to persist Device token in plaintext; clearing from saved config');
    out.deviceToken = null;
  }
  return out;
}

function getWebBridgeTokenResult() {
  if (appConfig.webBridge?.tokenUnavailable) {
    return { ok: false, error: 'WebBridge token unavailable: OS keychain migration failed; set a new token' };
  }
  return getStoredSecretResult(appConfig.webBridge?.token, 'WebBridge token');
}

function setWebBridgeToken(plainToken) {
  try {
    const blob = secretStore.encrypt(plainToken, 'WebBridge token');
    if (!appConfig.webBridge) appConfig.webBridge = {};
    appConfig.webBridge.token = blob;
    delete appConfig.webBridge.tokenUnavailable;
    return { ok: true, blob };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

function getMcpTokenResult(cfg = appConfig.mcpApi) {
  if (cfg?.tokenUnavailable) {
    return { ok: false, error: 'MCP token unavailable: OS keychain migration failed; set a new token' };
  }
  return getStoredSecretResult(cfg?.token, 'MCP token');
}

function setMcpToken(plainToken, cfg = appConfig.mcpApi) {
  if (!cfg) cfg = {};
  if (!plainToken) { cfg.token = null; delete cfg.tokenUnavailable; return { ok: true, blob: null }; }
  try {
    const blob = secretStore.encrypt(plainToken, 'MCP token');
    cfg.token = blob;
    delete cfg.tokenUnavailable;
    return { ok: true, blob };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

function getDeviceTokenResult() {
  if (appConfig.deviceTokenUnavailable) {
    return { ok: false, error: 'Device token unavailable: OS keychain migration failed; set a new token' };
  }
  return getStoredSecretResult(appConfig.deviceToken, 'Device token');
}

function setDeviceToken(plainToken) {
  try {
    if (!plainToken) { appConfig.deviceToken = null; delete appConfig.deviceTokenUnavailable; return { ok: true, blob: null }; }
    const blob = secretStore.encrypt(plainToken, 'Device token');
    appConfig.deviceToken = blob;
    delete appConfig.deviceTokenUnavailable;
    return { ok: true, blob };
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

/**
 * Migrate legacy plaintext/legacy-AES secrets to OS-keychain blobs and
 * tighten file permissions. Called after app is ready.
 */
function migrateSecretsAtStartup() {
  try {
    const homeDir = path.join(os.homedir(), '.seelelink');
    ensurePrivateDir(homeDir);
    hardenFile(configYamlPath);
    hardenFile(logFile);
    hardenFile(debugLogFile);
    try { hardenTree(getLogDir()); } catch (e) { /* ignore */ }
  } catch (e) { log('Permissions hardening failed:', e.message); }

  let changed = false;
  const migrateTokenField = (getter, setter, clear, label) => {
    const cur = getter();
    if (!cur) return;
    if (secretStore.isEncrypted(cur)) return;
    const r = setter(cur);
    if (r.ok) {
      changed = true;
      log(`${label} migrated to OS keychain`);
    } else {
      // Fail closed: never keep using or persisting the plaintext value.
      secretMigrationErrors.set(label, r.error);
      clear();
      changed = true;
      log(`WARNING: ${label} migration failed (keychain unavailable?):`, r.error);
    }
  };
  migrateTokenField(
    () => appConfig.webBridge?.token,
    (v) => setWebBridgeToken(v),
    () => { if (appConfig.webBridge) { appConfig.webBridge.token = null; appConfig.webBridge.tokenUnavailable = true; } },
    'WebBridge token',
  );
  migrateTokenField(
    () => appConfig.mcpApi?.token,
    (v) => setMcpToken(v),
    () => { if (appConfig.mcpApi) { appConfig.mcpApi.token = null; appConfig.mcpApi.tokenUnavailable = true; } },
    'MCP token',
  );
  migrateTokenField(
    () => appConfig.deviceToken,
    (v) => setDeviceToken(v),
    () => { appConfig.deviceToken = null; appConfig.deviceTokenUnavailable = true; },
    'Device token',
  );

  // Connection passwords: encrypt plaintext or legacy machine-AES blobs.
  let connectionsChanged = false;
  try {
    const prev = (userConfigCache && typeof userConfigCache === 'object') ? userConfigCache : readUserConfig();
    const conns = Array.isArray(prev.connections) ? prev.connections : [];
    const res = connectionStore.migrateStored(conns);
    if (res.changed) {
      const settings = (userConfigCache && userConfigCache.settings) || appConfig;
      const data = (prev.data && typeof prev.data === 'object') ? prev.data : {};
      userConfigCache = { settings, connections: res.connections, data };
      connectionsChanged = true;
      log('Connection passwords migrated to OS keychain');
    }
    for (const err of res.errors) log('WARNING: connection password migration failed:', err);
    const unavailableCount = res.connections.filter((c) => c && c.passwordUnavailable).length;
    if (unavailableCount > 0) {
      log(`WARNING: ${unavailableCount} connection password(s) unavailable on this machine (keychain/machine-bound or app signature changed); re-enter them in connection settings`);
    }
  } catch (e) {
    log('WARNING: connection password migration error:', e.message);
  }

  if (changed || connectionsChanged) saveConfig(appConfig);
}

// 更新服务实例(在 app.whenReady 中初始化)
let updater = null;

// ── Platform Adapter Layer (window / shell / adb / serial / folder / login) ──
// 必须在 ensureAdbOnPath() 之前初始化：它依赖适配器提供 adb 名称与搜索目录。
const platformLayer = require('./platform/index.cjs');
const adapter = platformLayer.getAdapter();
// 统一的桌面自动化能力门禁:Control API(TCP)、IPC 与 MCP 键盘工具共用,
// 保证 macOS(features.automation=false,by design)在所有入口返回同一可读错误。
const { AUTOMATION_UNSUPPORTED_ERROR, isAutomationSupported, automationGate } = platformLayer;
const { buildDarwinMenuTemplate } = require('./platform/menu-template.cjs');

/**
 * MCP tools/call result for an automation-gated tool on an unsupported
 * platform. Uses the same readable error as the Control API (TCP) and IPC.
 */
function automationDeniedToolResult() {
  return {
    content: [{ type: 'text', text: JSON.stringify({ ok: false, error: AUTOMATION_UNSUPPORTED_ERROR }) }],
    isError: true,
  };
}

// OS-level 鼠标/键盘自动化命令：仅声明了 features.automation 的平台才允许执行。
// Control API(TCP)、WebBridge invoke、IPC 与 MCP 键盘工具共用此集合和
// automationGate(),避免任何公共路径绕过 macOS 的能力门禁。
// 注意:window:sendKeys / window_send_keys 使用 webContents.sendInputEvent
// 只作用于 SeeleLink 自己的窗口,不调用 OS 辅助功能,不属于这里的 OS 级门禁。
const AUTOMATION_CONTROL_COMMANDS = new Set([
  'control:mouse:position', 'control:mouse:move', 'control:mouse:click',
  'control:mouse:doubleClick', 'control:mouse:drag',
  'control:keyboard:type', 'control:keyboard:press', 'control:keyboard:pressKeys',
  'control:keyboard:copy', 'control:keyboard:paste', 'control:keyboard:cut',
  'control:keyboard:selectAll',
]);

/**
 * Public (non-secret) view of the MCP config. Never includes the token.
 * Used by getConfig/setConfig over IPC, TCP and WebBridge so a config response
 * can never leak the token through a control channel.
 */
function publicMcpConfig(cfg) {
  const rawPort = cfg?.port;
  const port = (rawPort === undefined || rawPort === null || rawPort === '')
    ? 9381
    : Number(rawPort);
  return {
    ok: true,
    enabled: !!cfg?.enabled,
    host: cfg?.host || '127.0.0.1',
    // Do not silently map port 0 to 9381; an explicit 0 is invalid and must
    // surface as 0 so validation/UI can reject it.
    port: Number.isFinite(port) ? port : 9381,
    tokenSet: !!cfg?.token || !!cfg?.tokenUnavailable || secretMigrationErrors.has('MCP token'),
    tokenError: (() => {
      if (secretMigrationErrors.has('MCP token')) return secretMigrationErrors.get('MCP token');
      if (cfg?.tokenUnavailable) return 'MCP token unavailable: OS keychain migration failed; set a new token';
      if (!cfg?.token) return null;
      const r = getStoredSecretResult(cfg.token, 'MCP token');
      return r.ok ? null : r.error;
    })(),
    listening: mcpHttpServer !== null,
  };
}

// ── adb 解析:把能找到的 platform-tools 加入 PATH,覆盖所有 adb 调用 ──
// 优先级:ANDROID_HOME / ANDROID_SDK_ROOT / 标准 LOCALAPPDATA SDK;
// 最后才是开发者本机兜底路径(不阻塞通用环境,换机无此目录会自动跳过)。
function ensureAdbOnPath() {
  const adbName = adapter.adb.name;
  const candidates = adapter.adb.searchDirs(os.homedir());
  for (const dir of candidates) {
    try {
      if (dir && fs.existsSync(path.join(dir, adbName))) {
        if (!process.env.PATH || !process.env.PATH.split(path.delimiter).includes(dir)) {
          process.env.PATH = dir + path.delimiter + (process.env.PATH || '');
        }
        log('ADB resolved:', path.join(dir, adbName));
        return;
      }
    } catch (e) { /* keep searching */ }
  }
  log('ADB: 未找到 platform-tools(将以 PATH 中的 adb 为准)');
  return false;
}
// ensureAdbOnPath() 调用点已移至 Log 小节之后(它内部 log(),必须先有 logFile)

// ============================================================
// Log (logFile defined early to avoid TDZ)
// ============================================================
const logFile = path.join(os.homedir(), '.seelelink', 'electron.log');
const debugLogFile = path.join(os.homedir(), '.seelelink', 'debug.log');

function log(...args) {
  // D-01: sink-level redaction (URL userinfo/query, Authorization, tokens,
  // passwords, private keys). Never writes raw arguments to disk/stdout.
  // R4-NEW-01: redaction itself must never throw on hostile input; fail closed.
  let msg;
  try {
    msg = redactText(new Date().toISOString() + ' ' + formatLogArgs(args));
  } catch (e) {
    msg = new Date().toISOString() + ' [log redaction failed]';
  }
  try { console.log(msg); } catch (e) {}
  try {
    // 路径在调用时才解析:loadConfig() 在模块顶部先于 logFile 声明执行,
    // 直接引用 const 会命中 TDZ(Cannot access 'logFile' before initialization)。
    const dir = path.join(os.homedir(), '.seelelink');
    appendPrivateFile(path.join(dir, 'electron.log'), msg + '\n');
    appendPrivateFile(path.join(dir, 'debug.log'), msg + '\n');
  } catch (e) { console.error('log error:', redactText(e && e.message)); }
}

// 在 log 可用后首次解析 adb(结果写进 PATH,覆盖后续所有 adb 调用)
ensureAdbOnPath();

// FTP backend — zero-dependency FTP client + ftp:* IPC handlers.
// Registered before app.whenReady() so handlers are armed at window load.
const { registerFtpIpc } = require('./ftp-ipc.cjs');
const ftpOps = registerFtpIpc({
  ipcMain,
  log,
  resolveConnectionPassword: (connectionId, provided) => resolveSavedConnectionPassword(connectionId, provided),
});

// SeeleLink device agent — UDP discovery + HTTP/WS control client.
const { registerDeviceIpc } = require('./device-ipc.cjs');
const deviceOps = registerDeviceIpc({
  ipcMain,
  log,
  // A-03: device token is stored in the OS keychain; renderer may pass a
  // session token, otherwise main resolves the stored one server-side.
  // F0-06 / R2-02: Device Agent targets use the tailnet/allowlist/pairing
  // policy plus the explicit LAN opt-in allowlist.
  policyProvider: () => getDevicePolicyOptions(),
  tlsProvider: () => (appConfig && appConfig.device ? appConfig.device.tls : false),
  resolveToken: () => {
    const r = getDeviceTokenResult();
    return r.ok ? r.value : { error: r.error };
  },
  setToken: (token) => {
    const r = setDeviceToken(token);
    if (!r.ok) return { ok: false, error: r.error };
    try { saveConfig(appConfig); } catch (e) { return { ok: false, error: e.message }; }
    return { ok: true, hasToken: !!r.blob };
  },
  tokenStatus: () => {
    const r = getDeviceTokenResult();
    return { ok: r.ok, hasToken: !!(r.ok && r.value), error: r.ok ? null : r.error };
  },
});

// R2-02: explicit LAN Device Agent pairing / trust allowlist IPC (used by the
// Device sidebar manual-add / "trust this device" UI). Only private-LAN hosts
// are accepted; loopback/link-local/metadata/public remain rejected.
function getDeviceTrustedConfig() {
  const cfg = (appConfig && appConfig.device) || {};
  return {
    allowLocalNetwork: parseBoolOption(cfg.allowLocalNetwork, false),
    lanAllowlist: Array.isArray(cfg.lanAllowlist) ? cfg.lanAllowlist : [],
  };
}
ipcMain.handle('device:trusted:list', () => ({ ok: true, ...getDeviceTrustedConfig() }));
ipcMain.handle('device:pair', async (event, params) => {
  const host = typeof params === 'string' ? params : (params && params.host);
  const check = validateLanAllowlistEntry(host);
  if (!check.ok) return { ok: false, error: check.error };
  if (params && typeof params === 'object' && params.port !== undefined && params.port !== null && params.port !== '') {
    const port = Number(params.port);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      return { ok: false, error: 'port must be an integer 1-65535' };
    }
  }
  if (!appConfig.device) appConfig.device = { allowLocalNetwork: false, lanAllowlist: [], tls: false };
  const list = Array.isArray(appConfig.device.lanAllowlist) ? appConfig.device.lanAllowlist.slice() : [];
  if (!list.some((x) => String(x).trim().toLowerCase() === check.normalized)) list.push(check.host);
  appConfig.device.lanAllowlist = list;
  appConfig.device.allowLocalNetwork = true;
  saveConfig(appConfig);
  return { ok: true, allowLocalNetwork: true, lanAllowlist: list };
});
ipcMain.handle('device:unpair', async (event, params) => {
  const host = typeof params === 'string' ? params : (params && params.host);
  if (!host) return { ok: false, error: 'host required' };
  const lower = String(host).trim().toLowerCase();
  if (!appConfig.device) appConfig.device = { allowLocalNetwork: false, lanAllowlist: [], tls: false };
  const list = (Array.isArray(appConfig.device.lanAllowlist) ? appConfig.device.lanAllowlist : [])
    .filter((x) => String(x).trim().toLowerCase() !== lower);
  appConfig.device.lanAllowlist = list;
  appConfig.device.allowLocalNetwork = list.length > 0;
  saveConfig(appConfig);
  return { ok: true, allowLocalNetwork: appConfig.device.allowLocalNetwork, lanAllowlist: list };
});

// ADB device tracker — adb server host:track-devices long connection
// (push instead of polling; falls back to polling when unavailable).
const { AdbTracker, parseDeviceLines: parseAdbDeviceLines, parseServerSocket } = require('./adb-tracker.cjs');

// USB IR board (PL2303/CH340 + NEC) — detection + raw NEC frame sending.
const { registerIrBoard } = require('./ir-board.cjs');
// Serial baud auto-detection — 115200 first, then common console baud rates.
const { detectBaud: detectSerialBaud } = require('./serial-baud.cjs');
// getBusyPorts: Serial 页正在用的端口,红外探测要避开(探测会短暂独占端口)
const irBoardOps = registerIrBoard({
  ipcMain, log,
  getBusyPorts: () => Array.from(serialPortRefCount.keys()),
  // B-02: validate endpoints before opening; serialize with Serial via arbiter;
  // probing requires explicit opt-in (opts.probe or settings.serial.irProbe).
  validatePort: isValidSerialPort,
  arbiter: serialArbiter,
  allowProbe: () => !!(appConfig && appConfig.serial && appConfig.serial.irProbe === true),
  // 红外探测 close 失败/超时 → 交给串口模块的僵尸句柄表,下次连接先强关
  onLeak: (port, sp) => markSuspectSerialPort(port, sp),
  // 记录每个探测/遥控器实例,connect 前可统一强关遗留句柄
  onCreate: (port, sp) => trackSerialPort(port, sp),
});

// ADB Bridge — expose the local adb server to a remote Linux host via SSH
// reverse tunnel (adb devices / Android Studio on Linux see the Windows ADB).
const { registerAdbBridge } = require('./adb-bridge.cjs');
const adbBridgeOps = registerAdbBridge({ ipcMain, log, findAdbPath });

// Operation presets — JSON-driven device operation "手法" registry
// (builtin electron/presets/*.json + user ~/.seelelink/plugins/<p>/presets/*.json).
// Rendering/execution of preset steps happens in the renderer so transports
// (adb / serial / ssh / ftpUpload) stay on the existing electronAPI bridge.
const { registerPresetIpc } = require('./presets.cjs');
const presetOps = registerPresetIpc({ ipcMain, log });

// Log sessions — managed log capture storage: per-device session dirs,
// single-file size rollover (seg-NNNN.log), global quota + LRU cleanup,
// tag whitelist/blacklist filtering before write.
const { registerLogSessionIpc } = require('./log-session.cjs');
const logSessionOps = registerLogSessionIpc({
  ipcMain, log, findAdbPath,
  openFolder: (dir) => { try { return shell.openPath(dir); } catch (e) { return ''; } },
});

// scrcpy 投屏 — 视频流 + 控制走 adb(见 electron/scrcpy/*)
const { ScrcpyManager } = require('./scrcpy/session.cjs');

// Use node-pty for proper PTY support (required for interactive PowerShell)
// Lazy-loaded on first use to avoid startup overhead
let nodePty = null;
let nodePtyLoadError = null;

function ensureNodePty() {
  if (nodePty !== null) return nodePty;
  // If load failed before, don't retry (avoid repeated console errors)
  if (nodePtyLoadError !== null) return null;
  try {
    nodePty = require('node-pty');
    const path = require.resolve('node-pty');
    log('node-pty path:', path);
    log('node-pty loaded successfully');
    return nodePty;
  } catch (e) {
    nodePtyLoadError = e.message;
    log('node-pty load failed:', e.message);
    return null;
  }
}

// ── Platform Control Layer (Mouse/Keyboard/Screen/Debug) ───────────────────
let controlService = null;
try {
  const platform = require('./platform/index.cjs');
  if (platform.isControlSupported()) {
    controlService = platform.createControl({ log });
    log(`[ControlService] Platform control loaded: ${platform.getPlatformInfo().platform}`);
  } else {
    log('[ControlService] Platform does not support control features');
  }
} catch (e) {
  log('[ControlService] Failed to load platform control:', e.message);
}

// Register IPC handlers for control service
function initControlIPC() {
  if (!controlService) return;

  // 鼠标/键盘自动化只在实现了该能力的平台注册；macOS 当前是有限实现，
  // 统一返回可读错误，避免调用半成品 AppleScript 造成崩溃。
  // 与 Control API(TCP) / MCP 共用同一个能力门禁。
  const automation = automationGate();
  const canAutomate = automation.allowed;
  if (!canAutomate) {
    const deny = () => ({ ok: false, error: automation.error });
    for (const ch of [
      'control:mouse:position', 'control:mouse:move', 'control:mouse:click',
      'control:mouse:doubleClick', 'control:mouse:drag',
      'control:keyboard:type', 'control:keyboard:press', 'control:keyboard:pressKeys',
      'control:keyboard:copy', 'control:keyboard:paste', 'control:keyboard:cut',
      'control:keyboard:selectAll',
    ]) ipcMain.handle(ch, deny);
  }

  if (canAutomate) {
  // Mouse handlers
  ipcMain.handle('control:mouse:position', async () => {
    try {
      const pos = await controlService.mouse.getPosition();
      controlService.debug.addLog('debug', 'ControlService', 'mouse:position', pos);
      return { ok: true, result: pos };
    } catch (e) {
      controlService.debug.addLog('error', 'ControlService', 'mouse:position', { error: e.message });
      return { ok: false, error: e.message };
    }
  });

  ipcMain.handle('control:mouse:move', async (_, x, y) => {
    try {
      await controlService.mouse.setPosition(x, y);
      controlService.debug.addLog('debug', 'ControlService', 'mouse:move', { x, y });
      return { ok: true };
    } catch (e) {
      controlService.debug.addLog('error', 'ControlService', 'mouse:move', { error: e.message });
      return { ok: false, error: e.message };
    }
  });

  ipcMain.handle('control:mouse:click', async (_, x, y, button) => {
    try {
      await controlService.mouse.click(x, y, button);
      controlService.debug.addLog('info', 'ControlService', 'mouse:click', { x, y, button });
      return { ok: true };
    } catch (e) {
      controlService.debug.addLog('error', 'ControlService', 'mouse:click', { error: e.message });
      return { ok: false, error: e.message };
    }
  });

  ipcMain.handle('control:mouse:doubleClick', async (_, x, y) => {
    try {
      await controlService.mouse.doubleClick(x, y);
      controlService.debug.addLog('info', 'ControlService', 'mouse:doubleClick', { x, y });
      return { ok: true };
    } catch (e) {
      controlService.debug.addLog('error', 'ControlService', 'mouse:doubleClick', { error: e.message });
      return { ok: false, error: e.message };
    }
  });

  ipcMain.handle('control:mouse:drag', async (_, fromX, fromY, toX, toY) => {
    try {
      await controlService.mouse.drag(fromX, fromY, toX, toY);
      controlService.debug.addLog('info', 'ControlService', 'mouse:drag', { fromX, fromY, toX, toY });
      return { ok: true };
    } catch (e) {
      controlService.debug.addLog('error', 'ControlService', 'mouse:drag', { error: e.message });
      return { ok: false, error: e.message };
    }
  });

  // Keyboard handlers
  ipcMain.handle('control:keyboard:type', async (_, text) => {
    try {
      await controlService.keyboard.typeText(text);
      controlService.debug.addLog('info', 'ControlService', 'keyboard:type', { length: text.length });
      return { ok: true };
    } catch (e) {
      controlService.debug.addLog('error', 'ControlService', 'keyboard:type', { error: e.message });
      return { ok: false, error: e.message };
    }
  });

  ipcMain.handle('control:keyboard:press', async (_, key) => {
    try {
      await controlService.keyboard.pressKey(key);
      controlService.debug.addLog('debug', 'ControlService', 'keyboard:press', { key });
      return { ok: true };
    } catch (e) {
      controlService.debug.addLog('error', 'ControlService', 'keyboard:press', { error: e.message });
      return { ok: false, error: e.message };
    }
  });

  ipcMain.handle('control:keyboard:pressKeys', async (_, keys) => {
    try {
      await controlService.keyboard.pressKeys(keys);
      controlService.debug.addLog('info', 'ControlService', 'keyboard:pressKeys', { keys });
      return { ok: true };
    } catch (e) {
      controlService.debug.addLog('error', 'ControlService', 'keyboard:pressKeys', { error: e.message });
      return { ok: false, error: e.message };
    }
  });

  ipcMain.handle('control:keyboard:copy', async () => {
    try {
      await controlService.keyboard.copy();
      controlService.debug.addLog('info', 'ControlService', 'keyboard:copy', {});
      return { ok: true };
    } catch (e) {
      controlService.debug.addLog('error', 'ControlService', 'keyboard:copy', { error: e.message });
      return { ok: false, error: e.message };
    }
  });

  ipcMain.handle('control:keyboard:paste', async () => {
    try {
      await controlService.keyboard.paste();
      controlService.debug.addLog('info', 'ControlService', 'keyboard:paste', {});
      return { ok: true };
    } catch (e) {
      controlService.debug.addLog('error', 'ControlService', 'keyboard:paste', { error: e.message });
      return { ok: false, error: e.message };
    }
  });

  ipcMain.handle('control:keyboard:cut', async () => {
    try {
      await controlService.keyboard.cut();
      controlService.debug.addLog('info', 'ControlService', 'keyboard:cut', {});
      return { ok: true };
    } catch (e) {
      controlService.debug.addLog('error', 'ControlService', 'keyboard:cut', { error: e.message });
      return { ok: false, error: e.message };
    }
  });

  ipcMain.handle('control:keyboard:selectAll', async () => {
    try {
      await controlService.keyboard.selectAll();
      controlService.debug.addLog('info', 'ControlService', 'keyboard:selectAll', {});
      return { ok: true };
    } catch (e) {
      controlService.debug.addLog('error', 'ControlService', 'keyboard:selectAll', { error: e.message });
      return { ok: false, error: e.message };
    }
  });

  } // end canAutomate (mouse/keyboard)

  // Screen handlers
  ipcMain.handle('control:screen:capture', async () => {
    try {
      const result = await controlService.screen.capture();
      controlService.debug.addLog('info', 'ControlService', 'screen:capture', { width: result.width, height: result.height });
      return { ok: true, result };
    } catch (e) {
      controlService.debug.addLog('error', 'ControlService', 'screen:capture', { error: e.message });
      return { ok: false, error: e.message };
    }
  });

  ipcMain.handle('control:screen:captureRegion', async (_, x, y, width, height) => {
    try {
      const result = await controlService.screen.captureRegion(x, y, width, height);
      controlService.debug.addLog('info', 'ControlService', 'screen:captureRegion', { x, y, width, height });
      return { ok: true, result };
    } catch (e) {
      controlService.debug.addLog('error', 'ControlService', 'screen:captureRegion', { error: e.message });
      return { ok: false, error: e.message };
    }
  });

  ipcMain.handle('control:screen:captureWindow', async (_, bounds) => {
    try {
      const result = await controlService.screen.captureWindow(bounds);
      controlService.debug.addLog('info', 'ControlService', 'screen:captureWindow', { width: bounds.width, height: bounds.height });
      return { ok: true, result };
    } catch (e) {
      controlService.debug.addLog('error', 'ControlService', 'screen:captureWindow', { error: e.message });
      return { ok: false, error: e.message };
    }
  });

  ipcMain.handle('control:screen:bringToForeground', async (_, hwnd) => {
    try {
      await controlService.screen.bringToForeground(hwnd);
      controlService.debug.addLog('info', 'ControlService', 'screen:bringToForeground', { hwnd: hwnd || 'auto' });
      return { ok: true };
    } catch (e) {
      controlService.debug.addLog('error', 'ControlService', 'screen:bringToForeground', { error: e.message });
      return { ok: false, error: e.message };
    }
  });

  ipcMain.handle('control:screen:list', async () => {
    if (!controlService.screen.list) return { ok: false, error: 'not supported' };
    try {
      const result = await controlService.screen.list();
      return { ok: true, result };
    } catch (e) {
      return { ok: false, error: e.message };
    }
  });

  // Debug handlers
  ipcMain.handle('control:debug:getLogs', async (_, filter) => {
    return { ok: true, result: controlService.debug.getLogs(filter) };
  });

  ipcMain.handle('control:debug:getStats', async () => {
    return { ok: true, result: controlService.debug.getStats() };
  });

  ipcMain.handle('control:debug:clear', async () => {
    controlService.debug.clear();
    return { ok: true };
  });

  ipcMain.handle('control:debug:setLevel', async (_, level) => {
    const ok = controlService.debug.setLevel(level);
    if (ok) {
      controlService.debug.addLog('info', 'ControlService', 'debug:setLevel', { level });
    }
    return { ok, level: controlService.debug.getLevel() };
  });

  ipcMain.handle('control:debug:export', async (_, format) => {
    try {
      const data = controlService.debug.export(format);
      return { ok: true, data };
    } catch (e) {
      return { ok: false, error: e.message };
    }
  });

  // Platform handler
  ipcMain.handle('control:platform:info', async () => {
    const platform = require('./platform/index.cjs');
    const info = platform.getPlatformInfo();
    return { ok: true, result: { type: info.platform, arch: info.arch } };
  });

  log('[ControlService] IPC handlers registered');
}

initControlIPC();

// ============================================================
// Session Log Manager
// ============================================================
const sessionLogs = new Map();

function getLogDir() {
  // 优先级:workspace.items.logs 独立路径 > 旧 log.path > workspace/logs
  const items = (appConfig.workspace && appConfig.workspace.items) || {};
  const custom = items.logs && items.logs.mode === 'custom' && items.logs.path && items.logs.path.trim();
  if (custom) return custom.trim();
  const logPath = appConfig.log?.path;
  if (logPath) return logPath;
  return getWorkspacePaths().logs;
}

function sanitizeFileName(name) {
  return name.replace(/[<>:"/\\|?*]/g, '_').replace(/\s+/g, '_').substring(0, 50);
}

// Validate device ID to prevent shell injection
// Android device IDs contain only alphanumeric, hyphen, period, colon (for USB serial)
// (实现移至 electron/utils.cjs)

// Validate and sanitize a number coordinate for Android commands
// (实现移至 electron/utils.cjs)

// Escape single argument for shell command
function shellEscape(arg) {
  if (!arg || typeof arg !== 'string') return '""';
  // Escape single quotes and wrap in single quotes
  return "'" + arg.replace(/'/g, "'\\''") + "'";
}

// Validate IPC handler params object exists
function validateParams(params, requiredFields) {
  if (!params || typeof params !== 'object') return 'invalid params';
  for (const field of requiredFields) {
    if (params[field] === undefined || params[field] === null) return `missing ${field}`;
  }
  return null;
}

function formatTimestamp(date) {
  return date.toISOString().replace(/:/g, '-').replace('T', '_').split('.')[0];
}

function formatTime(date) {
  return date.toTimeString().split(' ')[0];
}

function formatDuration(ms) {
  const seconds = Math.floor(ms / 1000);
  const minutes = Math.floor(seconds / 60);
  const hours = Math.floor(minutes / 60);
  if (hours > 0) {
    return `${hours.toString().padStart(2, '0')}:${(minutes % 60).toString().padStart(2, '0')}:${(seconds % 60).toString().padStart(2, '0')}`;
  }
  return `${minutes.toString().padStart(2, '0')}:${(seconds % 60).toString().padStart(2, '0')}`;
}

function createSessionLog(type, name, info) {
  if (!appConfig.log?.enabled) return null;

  try {
    const logDir = getLogDir();
    const typeDir = path.join(logDir, type.charAt(0).toUpperCase() + type.slice(1));
    // D-01: log dirs 0700, files 0600.
    ensurePrivateDir(logDir);
    ensurePrivateDir(typeDir);

    const safeName = sanitizeFileName(redactText(String(name || '')));
    const timestamp = formatTimestamp(new Date());
    const fileName = `${safeName}_${timestamp}.log`;
    const filePath = path.join(typeDir, fileName);

    // Create log header (redacted; never persist secrets in headers/names)
    const header = [
      '=============================================================',
      'SeeleLink Session Log',
      '=============================================================',
      `Type:       ${type.toUpperCase()}`,
      `Name:       ${redactText(String(name || ''))}`,
      `Started:    ${new Date().toLocaleString()}`,
      `Session ID: log_${Date.now()}`,
      `Transcript: ${appConfig.log?.transcript === true ? 'enabled (redacted)' : 'disabled (metadata only)'}`,
    ];

    if (info) {
      for (const [key, value] of Object.entries(info)) {
        header.push(`${key}:       ${redactText(String(value))}`);
      }
    }

    header.push('=============================================================\n');
    writePrivateFile(filePath, header.join('\n') + '\n', 'utf-8');

    const logId = `log_${Date.now()}_${crypto.randomUUID().replace(/-/g, '').substring(0, 9)}`;
    const stream = fs.createWriteStream(filePath, { flags: 'a', encoding: 'utf-8', mode: 0o600 });
    hardenFile(filePath);

    sessionLogs.set(logId, {
      id: logId,
      type,
      name,
      filePath,
      startTime: new Date(),
      stream,
      buffer: [],      // Buffer for batched writes
      bufferSize: 0,   // Current buffer size in bytes
      flushTimer: null // Timer for periodic flush
    });

    log('Session log created:', logId, filePath);
    return logId;
  } catch (err) {
    log('Failed to create session log:', err.message);
    return null;
  }
}

// Parse and remove ANSI escape sequences from terminal output
// ConPTY sends: CSI sequences (ESC[<params><final byte>), OSC (ESC]...), two-char sequences
// Also handles: C1 control chars (0x80-0x9F), invalid UTF-8 surrogate pairs
function stripAnsi(str) {
  if (!str) return '';
  const result = [];
  let i = 0;
  while (i < str.length) {
    const code = str.charCodeAt(i);
    // ESC - start of escape sequence
    if (code === 0x1B) {
      // CSI: ESC [ <params bytes> <intermediate bytes> <final byte>
      // Valid params bytes: 0x30-0x3F (digits, ';', ':', '<', '=', '>', '?')
      // Valid intermediate bytes: 0x20-0x2F
      // Valid final bytes: 0x40-0x7E
      if (i + 1 < str.length && str.charCodeAt(i + 1) === 0x5B) { // '['
        i += 2;
        while (i < str.length) {
          const c = str.charCodeAt(i);
          if (c >= 0x40 && c <= 0x7E) {
            // Final byte - sequence ends here
            i++;
            break;
          } else if (c >= 0x30 && c <= 0x3F) {
            i++; // params byte
          } else if (c >= 0x20 && c <= 0x2F) {
            i++; // intermediate byte
          } else {
            // Unexpected byte - discard ESC[ but keep this char
            break;
          }
        }
      }
      // OSC: ESC ] <params> BEL/ST
      else if (i + 1 < str.length && str.charCodeAt(i + 1) === 0x5D) { // ']'
        i += 2;
        while (i < str.length) {
          const c = str.charCodeAt(i);
          if (c === 0x07 || (c === 0x1B && i + 1 < str.length && str.charCodeAt(i + 1) === 0x5C)) {
            i++; // consume BEL or ESC\
            if (c === 0x1B) i++; // consume \ after ESC
            break;
          }
          i++;
        }
      }
      // Two-char sequences: ESC + letter
      else if (i + 1 < str.length) {
        const next = str.charCodeAt(i + 1);
        // Valid two-char: ESC D(M), ESC E(N), ESC H(F), ESC M(H), ESC Z(S), ESC c(R), 7/8, =, >
        if ((next >= 0x40 && next <= 0x5A) || (next >= 0x61 && next <= 0x7A) ||
            next === 0x37 || next === 0x38 || next === 0x3D || next === 0x3E) {
          i += 2;
          continue;
        }
        // Single ESC, skip it
        i++;
      } else {
        i++;
      }
    }
    // CR/LF/TAB - keep
    else if (code === 0x09 || code === 0x0A || code === 0x0D) {
      result.push(str[i]);
      i++;
    }
    // C1 control chars (0x80-0x9F) - VT100 special chars, skip (non-printable)
    else if (code >= 0x80 && code <= 0x9F) {
      i++;
    }
    // High surrogate (0xD800-0xDBFF) without low surrogate - skip
    else if (code >= 0xD800 && code <= 0xDBFF) {
      i++;
    }
    // Low surrogate (0xDC00-0xDFFF) without high surrogate - skip
    else if (code >= 0xDC00 && code <= 0xDFFF) {
      i++;
    }
    // Other control chars - skip
    else if (code <= 0x08 || (code >= 0x0B && code <= 0x0C) || (code >= 0x0E && code <= 0x1F) || code === 0x7F) {
      i++;
    }
    // Normal printable char
    else {
      result.push(str[i]);
      i++;
    }
  }
  return result.join('');
}

async function closeSessionLog(logId) {
  const sessionLog = sessionLogs.get(logId);
  if (!sessionLog) return;

  // Clear any pending flush timer
  if (sessionLog.flushTimer) {
    clearTimeout(sessionLog.flushTimer);
    sessionLog.flushTimer = null;
  }

  // Flush remaining buffer
  if (sessionLog.buffer && sessionLog.buffer.length > 0) {
    const combined = Buffer.concat(sessionLog.buffer);
    sessionLog.buffer = [];
    sessionLog.bufferSize = 0;
    if (sessionLog.stream && sessionLog.stream.writable) {
      sessionLog.stream.write(combined);
    }
  }

  return new Promise((resolve) => {
    if (sessionLog.stream) {
      const duration = formatDuration(new Date().getTime() - sessionLog.startTime.getTime());
      const footer = `\n=============================================================\nSession ended at ${new Date().toLocaleString()}\nDuration: ${duration}\n=============================================================\n`;
      sessionLog.stream.write(footer, () => {
        sessionLog.stream.end();
        sessionLogs.delete(logId);
        log('Session log closed:', logId);
        resolve();
      });
    } else {
      sessionLogs.delete(logId);
      resolve();
    }
  });
}

function getSessionLogPath(logId) {
  const sessionLog = sessionLogs.get(logId);
  return sessionLog ? sessionLog.filePath : null;
}

// IPC handlers for session logs
function getLogConfigPublic() {
  return {
    enabled: appConfig.log?.enabled ?? true,
    path: appConfig.log?.path || null,
    transcript: appConfig.log?.transcript === true,
    retentionDays: normalizeRetentionDays(appConfig.log?.retentionDays),
  };
}

function normalizeRetentionDays(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return 7;
  return Math.min(90, Math.max(1, Math.floor(n)));
}

function applyLogConfigPatch(patch) {
  if (!appConfig.log) appConfig.log = { enabled: true, path: null, transcript: false, retentionDays: 7 };
  if (!patch || typeof patch !== 'object') return;
  if (patch.enabled !== undefined) appConfig.log.enabled = !!patch.enabled;
  if (patch.path !== undefined) appConfig.log.path = patch.path;
  if (patch.transcript !== undefined) appConfig.log.transcript = patch.transcript === true;
  if (patch.retentionDays !== undefined) appConfig.log.retentionDays = normalizeRetentionDays(patch.retentionDays);
}

ipcMain.handle('log:getConfig', async () => {
  return getLogConfigPublic();
});

ipcMain.handle('log:setConfig', async (event, config) => {
  applyLogConfigPatch(config);
  saveConfig(appConfig);
  return 'saved';
});

// Session log auto cleanup - delete logs older than maxAgeDays
const MAX_LOG_AGE_DAYS = 7; // Default: keep logs for 7 days

function cleanupOldLogs() {
  const logDir = getLogDir();
  if (!fs.existsSync(logDir)) return;
  try { hardenTree(logDir); } catch (e) { /* ignore */ }

  const maxAgeDays = normalizeRetentionDays(appConfig.log?.retentionDays ?? MAX_LOG_AGE_DAYS);
  const maxAgeMs = maxAgeDays * 24 * 60 * 60 * 1000;
  const now = Date.now();
  let deletedCount = 0;
  let totalSize = 0;

  try {
    const entries = fs.readdirSync(logDir, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const typeDir = path.join(logDir, entry.name);
      try {
        const files = fs.readdirSync(typeDir);
        for (const file of files) {
          if (!file.endsWith('.log')) continue;
          const filePath = path.join(typeDir, file);
          try {
            const stat = fs.statSync(filePath);
            const ageMs = now - stat.mtimeMs;
            if (ageMs > maxAgeMs) {
              const size = stat.size;
              fs.unlinkSync(filePath);
              deletedCount++;
              totalSize += size;
            }
          } catch (e) { /* skip unreadable files */ }
        }
      } catch (e) { /* skip unreadable dirs */ }
    }
    if (deletedCount > 0) {
      log(`[LogCleanup] Deleted ${deletedCount} old log files, freed ${(totalSize / 1024).toFixed(1)} KB`);
    }
  } catch (e) {
    log('[LogCleanup] Failed:', e.message);
  }
}

ipcMain.handle('log:getDir', async () => {
  return getLogDir();
});

ipcMain.handle('log:openFolder', async (event, logId) => {
  const { exec } = require('child_process');
  let folder;
  if (logId) {
    const logPath = getSessionLogPath(logId);
    if (logPath) {
      folder = path.dirname(logPath);
    }
  } else {
    folder = getLogDir();
  }
  if (folder && fs.existsSync(folder)) {
    adapter.openFolder(shell, folder);
  }
  return folder;
});

// Dialog: open directory picker
ipcMain.handle('dialog:openDirectory', async (event) => {
  const { dialog } = require('electron');
  const result = await dialog.showOpenDialog(mainWindow, {
    properties: ['openDirectory', 'createDirectory'],
    title: '选择日志保存目录',
  });
  if (result.canceled || result.filePaths.length === 0) return null;
  return result.filePaths[0];
});

// Reveal a file/folder in the OS file manager (downloaded FTP files etc.)
ipcMain.handle('shell:showItemInFolder', async (event, targetPath) => {
  try {
    shell.showItemInFolder(String(targetPath || ''));
    return { ok: true };
  } catch (e) {
    return { ok: false, error: e.message };
  }
});

let mainWindow;
let tray; // 托盘图标(后台模式);此前漏声明导致 createTray 每次启动抛 ReferenceError
let lastAdbStatus = []; // ADB 设备状态快照(托盘 tooltip 与轮询比较用)
let quitting = false; // 真正退出标记(File→Exit / 托盘退出);此前漏声明导致关闭/退出路径抛 ReferenceError
let psProcess;

// Max connections per type to prevent resource exhaustion
const MAX_CONNECTIONS = {
  ssh: 10,
  serial: 5,
  ps: 5,
  cmd: 5,
  ws: 10,
  android: 10,
};

// Multiple SSH connections support - map of connection id -> { client, stream }
const sshConnections = new Map();

// Serial 预设指令按钮:全局共享配置在 data.serialPresets 下使用这个键,
// 所有打开的 serial 会话都读写同一份(旧版按连接 id 存储,首次读取时迁移)。
const SERIAL_PRESETS_GLOBAL_KEY = '__global__';

// Serial connections - Map of connId -> { port, portPath, connId, baudRate, logId }
// Shared-port guard: serialPortRefCount tracks how many connIds share each port path
const serialConnections = new Map();
const serialPortRefCount = new Map();

// PowerShell connections - Map of connId -> { pty }
const psConnections = new Map();

// CMD connections - Map of connId -> { pty }
const cmdConnections = new Map();

// WebSocket connections - Map of connId -> { ws, url }
const wsConnections = new Map();

// Android connections - Map of connId -> { deviceId, client }
const androidConnections = new Map();

// ============================================================
// Plugin System
// User plugins are loaded from ~/.seelelink/plugins/
// Each plugin runs in an isolated child process for security
// ============================================================
const PLUGIN_CONFIG_DIR = path.join(os.homedir(), '.seelelink', 'plugin-config');
const PLUGIN_DATA_DIR = path.join(os.homedir(), '.seelelink', 'plugin-data');
const PLUGINS_DIR = path.join(os.homedir(), '.seelelink', 'plugins');

// Plugin registry: pluginId -> { manifest, instance, enabled, process }
const loadedPlugins = new Map();
// Plugin child processes: pluginId -> child process
const pluginProcesses = new Map();
// Enabled plugins persistence(统一走 config.yaml 的 data.plugins;旧 plugin-config/ 仅读迁移)
let enabledPlugins = new Set();

function loadPluginsData() {
  const doc = yamlDoc();
  if (doc.data && doc.data.plugins) return doc.data.plugins;
  // 一次性迁移:enabled.json + plugin-config/<id>.json → yaml
  const plugins = { enabled: [], configs: {} };
  try {
    const enabledFile = path.join(PLUGIN_CONFIG_DIR, 'enabled.json');
    if (fs.existsSync(enabledFile)) {
      const arr = JSON.parse(fs.readFileSync(enabledFile, 'utf-8'));
      if (Array.isArray(arr)) plugins.enabled = arr;
    }
    if (fs.existsSync(PLUGIN_CONFIG_DIR)) {
      for (const f of fs.readdirSync(PLUGIN_CONFIG_DIR)) {
        if (f === 'enabled.json' || !f.endsWith('.json')) continue;
        try { plugins.configs[f.slice(0, -5)] = JSON.parse(fs.readFileSync(path.join(PLUGIN_CONFIG_DIR, f), 'utf-8')); } catch (e) { /* skip */ }
      }
    }
  } catch (e) { log('migrate plugins data error:', e.message); }
  doc.data = doc.data || {};
  doc.data.plugins = plugins;
  return plugins;
}

function persistPluginsData(plugins) {
  const doc = yamlDoc();
  doc.data = doc.data || {};
  doc.data.plugins = plugins || { enabled: [], configs: {} };
  writeUserConfig({ settings: doc.settings || {}, connections: doc.connections || [], data: doc.data });
  userConfigCache = doc;
}

function loadEnabledPlugins() {
  try {
    enabledPlugins = new Set(loadPluginsData().enabled || []);
  } catch (e) {
    log('Failed to load enabled plugins:', e.message);
  }
}

async function persistEnabledPlugins() {
  try {
    const p = loadPluginsData();
    p.enabled = Array.from(enabledPlugins);
    persistPluginsData(p);
  } catch (e) {
    log('Failed to persist enabled plugins:', e.message);
  }
}

async function discoverPlugins() {
  if (!fs.existsSync(PLUGINS_DIR)) {
    fs.mkdirSync(PLUGINS_DIR, { recursive: true });
    return [];
  }
  const manifests = [];
  const entries = fs.readdirSync(PLUGINS_DIR, { withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const pluginDir = path.join(PLUGINS_DIR, entry.name);
    const manifestPath = path.join(pluginDir, 'plugin.json');
    if (fs.existsSync(manifestPath)) {
      try {
        const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf-8'));
        if (manifest.id && manifest.name && manifest.version && manifest.type && manifest.entry) {
          manifests.push({ manifest, dir: pluginDir });
        }
      } catch (e) {
        log('Failed to load plugin manifest:', entry.name, e.message);
      }
    }
  }
  return manifests;
}

function createPluginContext(pluginId) {
  return {
    id: pluginId,
    logger: {
      info: (msg, ...args) => log(`[Plugin:${pluginId}]`, msg, ...args),
      warn: (msg, ...args) => console.warn(`[Plugin:${pluginId}]`, msg, ...args),
      error: (msg, ...args) => console.error(`[Plugin:${pluginId}]`, msg, ...args),
      debug: (msg, ...args) => console.debug(`[Plugin:${pluginId}]`, msg, ...args),
    },
    connections: {
      // Plugins handle their own connections internally
      // This is a stub for compatibility
      create: async (connId, type, config) => {
        log(`[Plugin:${pluginId}] connection create (stub):`, type, connId);
        return { error: 'Not implemented - plugins handle connections internally' };
      },
      destroy: async (connId) => {
        log(`[Plugin:${pluginId}] connection destroy (stub):`, connId);
      },
      send: (connId, data) => {
        log(`[Plugin:${pluginId}] connection send (stub):`, connId, data.length);
      },
    },
    events: {
      emit: (topic, ...data) => {
        // Broadcast event to all other plugins
        for (const [pid, proc] of pluginProcesses) {
          if (pid !== pluginId && proc && proc.connected) {
            proc.send({ type: 'event', channel: 'events', data: { topic, args: data } });
          }
        }
      },
    },
  };
}

async function loadPlugin(pluginInfo) {
  const { manifest, dir } = pluginInfo;
  if (loadedPlugins.has(manifest.id)) {
    log('Plugin already loaded:', manifest.id);
    return;
  }
  const entryPath = path.join(dir, manifest.entry);
  if (!fs.existsSync(entryPath)) {
    log('Plugin entry not found:', entryPath);
    return;
  }
  try {
    const mod = await import(`file://${entryPath}`);
    const instance = mod.default || mod;
    loadedPlugins.set(manifest.id, { manifest, instance, dir, enabled: false });
    log('Plugin loaded:', manifest.id, manifest.version);
    if (instance.onLoad) {
      try {
        await instance.onLoad(createPluginContext(manifest.id));
      } catch (e) {
        log('Plugin', manifest.id, 'onLoad failed:', e.message);
      }
    }
  } catch (e) {
    log('Failed to load plugin:', manifest.id, e.message);
  }
}

async function enablePlugin(pluginId) {
  const plugin = loadedPlugins.get(pluginId);
  if (!plugin) {
    log('Plugin not found:', pluginId);
    return;
  }
  if (plugin.enabled) {
    log('Plugin already enabled:', pluginId);
    return;
  }
  // Spawn plugin child process with minimal environment.
  // Packaged apps do not ship a standalone `node` binary; re-use the Electron
  // executable in Node mode (works on Windows/macOS/Linux).
  const entryPath = path.join(plugin.dir, plugin.manifest.entry);
  // Only pass essential env vars, not the full process.env which may contain sensitive credentials
  let child;
  try {
    child = spawn(process.execPath, [entryPath], {
      stdio: ['pipe', 'pipe', 'pipe', 'ipc'],
      env: {
        ELECTRON_RUN_AS_NODE: '1',
        NODE_ENV: process.env.NODE_ENV,
        SEELINK_PLUGIN_ID: pluginId,
        SEELINK_PLUGIN_DIR: plugin.dir,
        // Pass only non-sensitive path information
        PATH: process.env.PATH,
      },
    });
  } catch (e) {
    log('Plugin spawn error:', pluginId, e.message);
    // plugin.enabled and enabledPlugins remain false — no cleanup needed
    return;
  }
  pluginProcesses.set(pluginId, child);

  // Mark as enabled BEFORE waiting for ready — needed for exit handler to distinguish
  // intentional vs. accidental exit. On failure, exit handler cleans up enabled state.
  plugin.enabled = true;
  enabledPlugins.add(pluginId);

  // Handle messages from plugin
  child.on('message', (msg) => {
    if (msg.type === 'ready') {
      log('Plugin ready:', pluginId);
    } else if (msg.type === 'log') {
      // Plugin log forwarding
      log(`[Plugin:${pluginId}]`, msg.level || 'info', msg.message);
    } else if (msg.type === 'event') {
      // Forward events to renderer or other plugins
      if (mainWindow) {
        mainWindow.webContents.send('plugin:event', pluginId, msg.channel, msg.data);
      }
    }
  });

  // Handle plugin process events
  child.on('error', (err) => log('Plugin process error:', pluginId, err.message));
  child.on('exit', (code) => {
    log('Plugin process exited:', pluginId, code);
    pluginProcesses.delete(pluginId);
    // Only reset enabled state if this was not a manual disable
    if (plugin.enabled) {
      plugin.enabled = false;
      enabledPlugins.delete(pluginId);
      persistEnabledPlugins().catch(e => log('Failed to persist plugin state:', e.message));
    }
  });
  child.stderr?.on('data', (data) => console.error(`[Plugin:${pluginId}]`, data.toString()));

  await persistEnabledPlugins();
  log('Plugin enabled:', pluginId);

  if (plugin.instance.onActivate) {
    try {
      await plugin.instance.onActivate(createPluginContext(pluginId));
    } catch (e) {
      log('Plugin', pluginId, 'onActivate failed:', e.message);
    }
  }
}

async function disablePlugin(pluginId) {
  const plugin = loadedPlugins.get(pluginId);
  if (!plugin || !plugin.enabled) {
    log('Plugin not enabled:', pluginId);
    return;
  }
  if (plugin.instance.onDeactivate) {
    try {
      await plugin.instance.onDeactivate();
    } catch (e) {
      log('Plugin', pluginId, 'onDeactivate failed:', e.message);
    }
  }
  const child = pluginProcesses.get(pluginId);
  if (child) {
    child.kill();
    // Wait for process to actually exit before continuing
    await new Promise(resolve => {
      child.on('exit', resolve);
      setTimeout(resolve, 2000); // Timeout after 2s
    });
    pluginProcesses.delete(pluginId);
  }
  plugin.enabled = false;
  enabledPlugins.delete(pluginId);
  await persistEnabledPlugins();
  log('Plugin disabled:', pluginId);
}

async function initializePlugins() {
  loadEnabledPlugins();
  log('Discovering plugins...');
  const plugins = await discoverPlugins();
  log(`Found ${plugins.length} plugins`);
  for (const pluginInfo of plugins) {
    await loadPlugin(pluginInfo);
  }
  // Enable previously enabled plugins
  for (const pluginId of enabledPlugins) {
    if (loadedPlugins.has(pluginId)) {
      try {
        await enablePlugin(pluginId);
      } catch (e) {
        log('Failed to enable plugin:', pluginId, e.message);
      }
    }
  }
}

async function shutdownPlugins() {
  for (const pluginId of enabledPlugins) {
    try {
      await disablePlugin(pluginId);
    } catch (e) {
      log('Failed to disable plugin:', pluginId, e.message);
    }
  }
  log('Plugin manager shut down');
}

// ============================================================
// Connection Manager - Unified connection helpers
// Used by both handleControlCommand and IPC handlers
// ============================================================
// Session log buffer for performance optimization
const LOG_BUFFER_INTERVAL = 100; // ms
const LOG_BUFFER_MAX_SIZE = 4096; // bytes

function writeSessionLog(logId, direction, data) {
  const sessionLog = sessionLogs.get(logId);
  if (!sessionLog || !sessionLog.stream) return;

  // D-01: metadata only by default; explicit log.transcript opt-in records
  // redacted content. Never write raw payloads/secrets.
  const time = formatTime(new Date());
  const capturePayload = appConfig.log?.transcript === true;
  const text = formatSessionLogEntry({
    direction,
    data,
    time,
    capturePayload,
    stripAnsi,
  });
  if (!text) return;
  const formatted = Buffer.from(text, 'utf8');

  // Accumulate in buffer
  sessionLog.buffer.push(formatted);
  sessionLog.bufferSize += formatted.length;

  // Flush if buffer is full
  if (sessionLog.bufferSize >= LOG_BUFFER_MAX_SIZE) {
    flushSessionLogBuffer(logId);
  }

  // Schedule periodic flush if not already scheduled
  if (!sessionLog.flushTimer) {
    sessionLog.flushTimer = setTimeout(() => {
      flushSessionLogBuffer(logId);
      sessionLog.flushTimer = null;
    }, LOG_BUFFER_INTERVAL);
  }
}

function flushSessionLogBuffer(logId) {
  const sessionLog = sessionLogs.get(logId);
  if (!sessionLog || !sessionLog.stream || sessionLog.buffer.length === 0) return;

  // Clear timer if exists
  if (sessionLog.flushTimer) {
    clearTimeout(sessionLog.flushTimer);
    sessionLog.flushTimer = null;
  }

  // Concatenate and write all buffered data at once
  const combined = Buffer.concat(sessionLog.buffer);
  sessionLog.buffer = [];
  sessionLog.bufferSize = 0;

  if (sessionLog.stream.writable) {
    sessionLog.stream.write(combined);
  }
}

// ============================================================
// SSH 路径跟随(cd 检测 → SFTP 列目录 → 广播给 UI 文件面板)
// ============================================================
function getSftp(conn) {
  if (!conn || !conn.client) return Promise.reject(new Error('not connected'));
  if (conn.sftpP) return conn.sftpP;
  conn.sftpP = new Promise((resolve, reject) => {
    conn.client.sftp((err, sftp) => {
      if (err) { delete conn.sftpP; reject(err); return; }
      resolve(sftp);
    });
  });
  return conn.sftpP;
}

async function broadcastSshDir(connId, path) {
  const conn = sshConnections.get(connId);
  if (!conn || !conn.client) return;
  try {
    const sftp = await getSftp(conn);
    const list = await new Promise((resolve, reject) => {
      sftp.readdir(path, (err, items) => err ? reject(err) : resolve(items || []));
    });
    const entries = list.map(it => ({
      name: it.filename,
      type: it.attrs && it.attrs.isDirectory ? 'dir' : 'file',
      size: it.attrs ? it.attrs.size || 0 : 0,
      mtime: it.attrs && it.attrs.mtime ? it.attrs.mtime * 1000 : 0,
    })).sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name) : (a.type === 'dir' ? -1 : 1)));
    if (mainWindow) mainWindow.webContents.send('ssh:dir:changed', { connId, path, entries });
  } catch (e) {
    if (mainWindow) mainWindow.webContents.send('ssh:dir:changed', { connId, path, entries: null, error: e.message });
  }
}

// 在终端回显中检测 `cd <path>`(跟随开关开启时),解析新目录并刷新文件面板
function maybeFollowSshCwd(connId, text, stream) {
  if (!(appConfig.followPath && appConfig.followPath.enabled)) return;
  const conn = sshConnections.get(connId);
  if (!conn || !stream) return;
  const target = parseCdTargetFromOutput(text);
  if (!target) return;
  const cwd0 = conn.followCwd || '/';
  const next = resolveRemotePath(cwd0, target, conn.username || '');
  if (next === conn.followCwd) return;
  conn.followCwd = next;
  broadcastSshDir(connId, next);
}

ipcMain.handle('ssh:followDir', async (e, connId) => {
  const conn = sshConnections.get(connId);
  if (!conn) return { ok: false, error: 'not connected' };
  const path = conn.followCwd || '/';
  conn.followCwd = path;
  const list = await new Promise((resolve) => {
    getSftp(conn).then(sftp => {
      sftp.readdir(path, (err, items) => err ? resolve(null) : resolve(items || []));
    }).catch(() => resolve(null));
  });
  const entries = list ? list.map(it => ({
    name: it.filename,
    type: it.attrs && it.attrs.isDirectory ? 'dir' : 'file',
    size: it.attrs ? it.attrs.size || 0 : 0,
    mtime: it.attrs && it.attrs.mtime ? it.attrs.mtime * 1000 : 0,
  })).sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name) : (a.type === 'dir' ? -1 : 1))) : null;
  return { ok: true, path, entries };
});

ipcMain.handle('ssh:followCd', async (e, connId, dir) => {
  const conn = sshConnections.get(connId);
  if (!conn || !conn.stream) return { ok: false, error: 'not connected' };
  try {
    // 渲染层只传被点击目录名 / '..'；在 main 侧基于当前跟随目录统一解析为绝对路径，
    // 避免相对路径在远端 shell cwd 与面板路径不一致时 cd 失败（经典右栏 + Omni Inspector 共用）。
    const plan = planFollowCd(conn.followCwd || '/', dir, conn.username || '');
    conn.stream.write(plan.line);
    if (conn.logId) writeSessionLog(conn.logId, 'send', plan.line);
    conn.followCwd = plan.path;
    broadcastSshDir(connId, plan.path);
    return { ok: true, path: plan.path };
  } catch (err) { return { ok: false, error: err.message }; }
});

ipcMain.handle('followPath:getConfig', () => ({ enabled: !!(appConfig.followPath && appConfig.followPath.enabled) }));
ipcMain.handle('followPath:setConfig', (e, next) => {
  appConfig.followPath = { enabled: !!(next && next.enabled) };
  saveConfig(appConfig);
  return appConfig.followPath;
});

// ============================================================
// Workspace:统一工作区(logs / ftp / tmp / screenshots 子目录)
// ============================================================
function getWorkspacePaths() {
  const cfgRoot = (appConfig.workspace && appConfig.workspace.root) || '';
  const root = (cfgRoot && cfgRoot.trim()) ? cfgRoot.trim() : path.join(os.homedir(), '.seelelink', 'workspace');
  const items = (appConfig.workspace && appConfig.workspace.items) || {};
  const resolved = {};
  for (const k of WORKSPACE_ITEMS) {
    const it = items[k] || defaultWorkspaceItem;
    // 每项支持两种模式:custom = 独立路径;workspace = 跟随根目录
    resolved[k] = (it && it.mode === 'custom' && it.path && it.path.trim())
      ? it.path.trim()
      : path.join(root, k);
  }
  return { root, logs: resolved.logs, ftp: resolved.ftp, tmp: resolved.tmp, screenshots: resolved.screenshots };
}

function ensureWorkspaceDirs() {
  try {
    const p = getWorkspacePaths();
    for (const d of [p.root, p.logs, p.ftp, p.tmp, p.screenshots]) fs.mkdirSync(d, { recursive: true });
    log('Workspace root:', p.root);
  } catch (e) { log('workspace dirs error:', e.message); }
}

ipcMain.handle('workspace:getConfig', () => ({
  root: (appConfig.workspace && appConfig.workspace.root) || '',
  items: (appConfig.workspace && appConfig.workspace.items) || {},
  paths: getWorkspacePaths(),
}));
ipcMain.handle('workspace:setConfig', (e, next) => {
  const root = (next && typeof next.root === 'string' && next.root.trim()) ? next.root.trim() : '';
  const items = mergeWorkspaceItems(next && next.items);
  appConfig.workspace = { root, items };
  saveConfig(appConfig);
  ensureWorkspaceDirs();
  // 日志路径解析出来后同步给会话日志组件
  try { logSessionOps.getSetConfig({ logsRoot: getWorkspacePaths().logs }); } catch (err) { log('workspace log sync error:', err.message); }
  return { root, items: appConfig.workspace.items, paths: getWorkspacePaths() };
});
// 保存 base64 图片(png)到 workspace/screenshots
ipcMain.handle('workspace:saveScreenshot', async (e, base64) => {
  try {
    if (!base64 || typeof base64 !== 'string') return { ok: false, error: 'empty screenshot' };
    const clean = base64.replace(/^data:image\/png;base64,/, '').replace(/^data:image\/\w+;base64,/, '');
    const p = getWorkspacePaths();
    ensureWorkspaceDirs();
    const name = 'seelelink-' + new Date().toISOString().replace(/[:.]/g, '-') + '.png';
    const file = path.join(p.screenshots, name);
    fs.writeFileSync(file, Buffer.from(clean, 'base64'));
    return { ok: true, file };
  } catch (err) { return { ok: false, error: err.message }; }
});

// 配置文件路径/打开(设置页显示并可打开查看)
ipcMain.handle('config:getPath', () => ({ path: configYamlPath, exists: fs.existsSync(configYamlPath) }));
ipcMain.handle('ui:getConfig', () => appConfig.ui || {});
ipcMain.handle('ui:setConfig', (e, next) => {
  const patch = { ...(next || {}) };
  // Layout preset: only 'omni' | 'classic' | null (null → default omni on read).
  if ('layoutPreset' in patch && patch.layoutPreset !== null
      && patch.layoutPreset !== 'omni' && patch.layoutPreset !== 'classic') {
    delete patch.layoutPreset;
  }
  appConfig.ui = { ...(appConfig.ui || {}), ...patch };
  saveConfig(appConfig);
  // UI 缩放即时生效(Electron 原生页面缩放;Web UI 端仍用 CSS zoom 兜底)
  if (typeof appConfig.ui.zoom === 'number') applyUiZoom(e.sender);
  return appConfig.ui;
});
ipcMain.handle('config:open', async () => {
  try {
    if (!fs.existsSync(configYamlPath)) {
      // 用 readUserConfig() 的原始(migrate 后)文档重建 yaml,连接密码保持加密,不明文落盘
      const doc = readUserConfig();
      writeUserConfig({ settings: doc.settings || appConfig || {}, connections: doc.connections || [] });
    }
    const err = await shell.openPath(configYamlPath);
    return { ok: !err, error: err || null };
  } catch (e) { return { ok: false, error: e.message }; }
});

// ============================================================

function connectSSH(connId, host, port, username, password, existingLogId) {
  const resolvedPort = parseInt(port, 10) || 22;
  if (sshConnections.has(connId)) return Promise.resolve('already connected');
  if (sshConnections.size >= MAX_CONNECTIONS.ssh) return Promise.reject(new Error('max SSH connections reached'));

  // Use existing logId if provided (e.g., on reconnect), otherwise create new
  const logId = existingLogId || createSessionLog('ssh', `${username}@${host}`, {
    Host: host, Port: String(resolvedPort), User: username
  });

  return new Promise((resolve, reject) => {
    try {
      const { Client } = require('ssh2');
      const client = new Client();

      // Store connection info for auto-reconnect
      const connInfo = { connId, host, port: resolvedPort, username, password, client, logId, reconnectAttempts: 0, maxReconnectAttempts: 3 };

      client.on('ready', () => {
        log('SSH ready for', connId);
        client.shell((err, stream) => {
          if (err) { reject(err); return; }
          stream.on('data', (data) => {
            const str = decodeTermData(connId, data);
            if (mainWindow) mainWindow.webContents.send('ssh:data:' + connId, str);
            if (logId) writeSessionLog(logId, 'receive', str);
            recordOutput(connId, str);
            maybeFollowSshCwd(connId, str, stream);
          });
          stream.stderr.on('data', (data) => {
            const str = decodeTermData(connId, data);
            if (mainWindow) mainWindow.webContents.send('ssh:data:' + connId, str);
            if (logId) writeSessionLog(logId, 'receive', str);
            recordOutput(connId, str);
          });
          stream.on('close', () => {
            // Attempt auto-reconnect
            if (connInfo.reconnectAttempts < connInfo.maxReconnectAttempts) {
              connInfo.reconnectAttempts++;
              log('SSH disconnected, attempting reconnect', connInfo.reconnectAttempts, '/', connInfo.maxReconnectAttempts);
              if (mainWindow) mainWindow.webContents.send('ssh:data:' + connId, `\r\n[Connection lost, reconnecting... attempt ${connInfo.reconnectAttempts}]\r\n`);
              // Remove this (old) entry from map before reconnecting so the old
              // stream's close handler won't delete the new connection entry.
              sshConnections.delete(connId);
              setTimeout(() => {
                // Pass existing logId to continue the same session log
                connectSSH(connId, host, connInfo.port, username, password, connInfo.logId).catch((e) => {
                  log('SSH reconnect failed:', e.message);
                  if (mainWindow) mainWindow.webContents.send('ssh:data:' + connId, `\r\n[Reconnect failed: ${e.message}]\r\n`);
                  sshConnections.delete(connId);
                  releaseWebBridgeOwnership(connId);
                  if (connInfo.logId) closeSessionLog(connInfo.logId);
                });
              }, 2000);
            } else {
              sshConnections.delete(connId);
              utf8Decoders.delete(connId);
              clearOutputBuffer(connId);
              if (mainWindow) mainWindow.webContents.send('ssh:data:' + connId, '[Connection closed]\r\n');
              if (logId) closeSessionLog(logId);
              releaseWebBridgeOwnership(connId);
            }
          });
          sshConnections.set(connId, { client, stream, logId, connInfo, username });
          if (mainWindow) mainWindow.webContents.send('ssh:data:' + connId, '[Connected to ' + host + ']\r\n');
          resolve('connected');
        });
      });
      client.on('error', (err) => {
        log('SSH error for', connId, ':', err.message);
        sshConnections.delete(connId);
        releaseWebBridgeOwnership(connId);
        if (logId) closeSessionLog(logId);
        reject(err);
      });
      client.on('close', () => {
        log('SSH closed for', connId);
        // Only delete from map if this entry is still for this attempt.
        // During reconnect, the close handler of the OLD stream fires after
        // we've already deleted from the map, so this is a no-op.
        const entry = sshConnections.get(connId);
        if (entry && entry.connInfo === connInfo) {
          sshConnections.delete(connId);
        }
        if (logId) closeSessionLog(logId);
      });
      client.connect({ host, port: resolvedPort, username, password, readyTimeout: 20000 });
    } catch (e) {
      if (logId) closeSessionLog(logId);
      reject(e);
    }
  });
}

function disconnectSSH(connId) {
  const conn = sshConnections.get(connId);
  if (conn) {
    // Prevent auto-reconnect on manual disconnect
    if (conn.connInfo) conn.connInfo.maxReconnectAttempts = 0;
    try { conn.client.end(); } catch (e) {}
    if (conn.logId) closeSessionLog(conn.logId);
    sshConnections.delete(connId);
    utf8Decoders.delete(connId);
    clearOutputBuffer(connId);
  }
  releaseWebBridgeOwnership(connId);
  return 'disconnected';
}

function connectPowerShell(connId, opts = {}) {
  if (typeof opts.guard === 'function' && !opts.guard()) {
    return Promise.reject(new Error('connection ownership lost: ' + connId));
  }
  if (!adapter.capabilities().features.powershell) {
    return Promise.reject(new Error('PowerShell 仅在 Windows 上可用'));
  }
  if (psConnections.has(connId)) return Promise.resolve('already connected');
  if (psConnections.size >= MAX_CONNECTIONS.ps) return Promise.reject(new Error('max PowerShell connections reached'));
  const ptyLib = ensureNodePty();
  if (!ptyLib) return Promise.reject(new Error('node-pty not available'));

  const logId = createSessionLog('powershell', `PowerShell_${connId}`);

  // 参数/环境由平台适配器提供（移除 PSReadLine 以避免双回显，使用 ConPTY）
  const shell = adapter.resolveShell('powershell');
  const pty = ptyLib.spawn(shell.file, shell.args, {
    name: 'xterm-256color', cols: 120, rows: 30, cwd: os.homedir(),
    env: { ...process.env, ...shell.env }, conpty: shell.conpty,
  });
  const entry = { pty, connId, logId };

  // VSCode-style: node-pty's outSocket.setEncoding('utf8') handles decoding
  pty.onData((data) => {
    if (psConnections.get(connId) !== entry) return;
    if (mainWindow) mainWindow.webContents.send('ps:data:' + connId, data);
    if (logId) writeSessionLog(logId, 'receive', data);
    recordOutput(connId, data);
    // Forward to WebBridge client if this connection is owned by one
    const wbClientId = webBridgeOwnedConnections.get(connId);
    if (wbClientId) sendToWebBridgeByConnId(connId, 'data', data);
  });

  pty.onExit(() => {
    if (psConnections.get(connId) === entry) {
      psConnections.delete(connId);
      clearOutputBuffer(connId);
      releaseWebBridgeOwnership(connId);
    }
    if (mainWindow) mainWindow.webContents.send('ps:data:' + connId, '\r\n[PowerShell exited]\r\n');
    if (logId) closeSessionLog(logId);
    // Notify WebBridge client
    if (psConnections.get(connId) === undefined) sendToWebBridgeByConnId(connId, 'data', '\r\n[PowerShell exited]\r\n');
  });
  psConnections.set(connId, entry);
  if (typeof opts.onEntry === 'function') opts.onEntry(entry);
  return Promise.resolve('connected');
}

function disconnectPowerShell(connId) {
  const expectedEntry = arguments.length > 1 ? arguments[1] : undefined;
  const clientId = arguments.length > 2 ? arguments[2] : undefined;
  const conn = psConnections.get(connId);
  if (expectedEntry !== undefined && conn !== expectedEntry) {
    if (clientId !== undefined) releaseWebBridgeOwnership(connId, clientId);
    return 'stale';
  }
  if (conn) {
    try { conn.pty.kill(); } catch (e) {}
    if (conn.logId) closeSessionLog(conn.logId);
    psConnections.delete(connId);
  }
  if (clientId !== undefined) releaseWebBridgeOwnership(connId, clientId);
  else releaseWebBridgeOwnership(connId);
  return 'disconnected';
}

function connectCMD(connId, opts = {}) {
  if (typeof opts.guard === 'function' && !opts.guard()) {
    return Promise.reject(new Error('connection ownership lost: ' + connId));
  }
  if (cmdConnections.has(connId)) return Promise.resolve('already connected');
  if (cmdConnections.size >= MAX_CONNECTIONS.cmd) return Promise.reject(new Error('max CMD connections reached'));
  const ptyLib = ensureNodePty();
  if (!ptyLib) return Promise.reject(new Error('node-pty not available'));

  const logId = createSessionLog('bash', `Bash_${connId}`);

  // 平台适配器决定本地 shell：Windows→Git Bash，macOS→zsh/bash，Linux→bash
  const shell = adapter.resolveShell('bash');
  log('Using shell at:', shell.file);

  const pty = ptyLib.spawn(shell.file, shell.args, {
    name: 'xterm-256color',
    cols: 120, rows: 30,
    cwd: os.homedir(),
    env: { ...process.env, ...shell.env },
    conpty: shell.conpty,
  });
  const entry = { pty, connId, logId };

  // node-pty's outSocket.setEncoding('utf8') handles decoding
  pty.onData((data) => {
    if (cmdConnections.get(connId) !== entry) return;
    if (mainWindow) mainWindow.webContents.send('cmd:data:' + connId, data);
    if (logId) writeSessionLog(logId, 'receive', data);
    recordOutput(connId, data);
    // Forward to WebBridge client if this connection is owned by one
    const wbClientId = webBridgeOwnedConnections.get(connId);
    if (wbClientId) sendToWebBridgeByConnId(connId, 'data', data);
  });

  pty.onExit(() => {
    if (cmdConnections.get(connId) === entry) {
      cmdConnections.delete(connId);
      clearOutputBuffer(connId);
      releaseWebBridgeOwnership(connId);
    }
    if (mainWindow) mainWindow.webContents.send('cmd:data:' + connId, '\r\n[Bash exited]\r\n');
    if (logId) closeSessionLog(logId);
    // Notify WebBridge client
    if (cmdConnections.get(connId) === undefined) sendToWebBridgeByConnId(connId, 'data', '\r\n[Bash exited]\r\n');
  });
  cmdConnections.set(connId, entry);
  if (typeof opts.onEntry === 'function') opts.onEntry(entry);
  return Promise.resolve('connected');
}

function disconnectCMD(connId) {
  const expectedEntry = arguments.length > 1 ? arguments[1] : undefined;
  const clientId = arguments.length > 2 ? arguments[2] : undefined;
  const conn = cmdConnections.get(connId);
  if (expectedEntry !== undefined && conn !== expectedEntry) {
    if (clientId !== undefined) releaseWebBridgeOwnership(connId, clientId);
    return 'stale';
  }
  if (conn) {
    try { conn.pty.kill(); } catch (e) {}
    if (conn.logId) closeSessionLog(conn.logId);
    cmdConnections.delete(connId);
  }
  if (clientId !== undefined) releaseWebBridgeOwnership(connId, clientId);
  else releaseWebBridgeOwnership(connId);
  return 'disconnected';
}

// Validate serial port path - only allow safe paths
// (实现移至 electron/utils.cjs)

/** 把常见的串口打开错误翻译成可操作的提示(给用户看,而不是裸的 Windows 错误码) */
function friendlySerialError(port, err) {
  const msg = (err && err.message) ? err.message : String(err || 'unknown');
  const m = msg.match(/code\s+(\d+)/i);
  if (m) {
    const code = Number(m[1]);
    switch (code) {
      // Win11 常见:PL2303 等旧驱动被系统封锁(COM4/COM6 都遇到过 433)
      case 433:
        return `打开 ${port} 失败 (错误 433):串口被系统/驱动拦截。Win11 常因 PL2303 旧驱动被封锁导致——请重新插拔设备、安装设备官方 WHQL 驱动,或换用 CH340/FTDI 适配器。`;
      case 5:
        return `打开 ${port} 失败 (Access denied):端口已被其它程序占用,或当前无权限。请关闭占用该串口的程序(如其它串口工具/调试器)后重试。`;
      case 2:
        return `打开 ${port} 失败:设备不存在或已拔出。请确认 USB 串口已连接。`;
      case 16:
      case 32:
        return `打开 ${port} 失败:端口正被其它程序占用(错误 ${code})。`;
      default:
        return `打开 ${port} 失败 (错误 ${code}):${(err && err.message) || ''}`;
    }
  }
  // macOS/Linux POSIX errors
  if (/Resource busy|EBUSY/i.test(msg)) {
    return `打开 ${port} 失败:端口正被其它程序占用。请关闭占用该串口的程序后重试。`;
  }
  if (/No such file or directory|ENOENT/i.test(msg)) {
    return `打开 ${port} 失败:设备不存在或已拔出。请确认 USB 串口已连接。`;
  }
  if (/Permission denied|EACCES|EPERM/i.test(msg)) {
    return `打开 ${port} 失败:无权限访问该串口。请检查设备权限(如 /dev/cu.* 的属主/权限)或重新插拔。`;
  }
  return msg;
}

// close 时报错、OS 句柄可能仍被占用的串口对象(portKey -> SerialPort)。
// serialport 的 close 出错时不会真正释放句柄;若这时丢掉引用,就只能重启进程才能解开
// (2026-11-12 COM10 的 SetCommTimeouts error 22 就是这样把端口永久锁死的)。
const suspectSerialPorts = new Map();
// 每个路径最近一次创建的串口对象,供手动/自动回收僵尸句柄时使用
const lastSerialPortByPath = new Map();
// 所有创建过的串口对象(portKey -> Set<SerialPort>)。
// 只保留"最近一个"是不够的:探测/重连会反复 new SerialPort,某个旧实例 close 没真正
// 释放时,丢掉引用就再也没法强关 → 端口永久 Access denied(只能重启进程)。
const serialPortInstances = new Map();

// B-01: one hub (one set of listeners) per open port; active connIds are fanned
// out from the hub. Generation identity guards against late close/error events
// from an older handle cleaning up a newer session.
const serialPortHubs = new Map(); // portKey -> hub
const serialPortLocks = new Map(); // portKey -> Promise tail (serialize connect)
let serialGenerationCounter = 0;
function nextSerialGeneration() { return ++serialGenerationCounter; }
function serialKey(portPath) { return canonicalSerialPortKey(portPath); }
function markSuspectSerialPort(portPath, sp) {
  suspectSerialPorts.set(serialKey(portPath), sp);
}

/** Serialize connection attempts for the same physical port. */
function withSerialPortLock(portKey, fn) {
  const prev = serialPortLocks.get(portKey) || Promise.resolve();
  const run = prev.catch(() => {}).then(fn);
  const tail = run.catch(() => {});
  serialPortLocks.set(portKey, tail);
  tail.finally(() => { if (serialPortLocks.get(portKey) === tail) serialPortLocks.delete(portKey); });
  return run;
}

/** 记录一个串口对象,供后续强关僵尸句柄使用 */
function trackSerialPort(portPath, sp) {
  if (!sp) return;
  const key = serialKey(portPath);
  let set = serialPortInstances.get(key);
  if (!set) { set = new Set(); serialPortInstances.set(key, set); }
  set.add(sp);
}

/** 当前仍被活跃会话(Serial 页 / IR 遥控器)占用的对象,强关时必须跳过 */
function activeSerialPortObjects(portPath) {
  const key = serialKey(portPath);
  const active = new Set();
  for (const info of serialConnections.values()) {
    if ((info.portKey || serialKey(info.portPath)) === key && info.port) active.add(info.port.raw || info.port);
  }
  for (const s of irBoardOps.sessions.values()) {
    if (serialKey(s.port) === key && s.sp) active.add(s.sp);
  }
  return active;
}

/**
 * 强关某个端口上所有不再被活跃会话使用的历史实例。
 * resolve(true) 表示该端口没有遗留的打开实例(或全部关闭成功)。
 */
function releaseSerialPortInstances(portPath, opts = {}) {
  const key = serialKey(portPath);
  const set = serialPortInstances.get(key);
  if (!set || set.size === 0) return Promise.resolve(true);
  const skip = opts.skipActive === false ? new Set() : activeSerialPortObjects(portPath);
  const targets = Array.from(set).filter((sp) => !skip.has(sp));
  if (targets.length === 0) return Promise.resolve(true);

  const tasks = targets.map((sp) => new Promise((resolve) => {
    let settled = false;
    const done = (err) => {
      if (settled) return;
      settled = true;
      const msg = (err && err.message) || '';
      if (!err || /not open/i.test(msg)) {
        // JS 层已关闭,句柄通常已释放;从表里移除
        set.delete(sp);
        resolve(true);
      } else {
        // close 报错说明句柄可能还在:保留引用,交给 suspect 表下次强关
        suspectSerialPorts.set(key, sp);
        log('Force close failed for', portPath, ':', msg);
        resolve(false);
      }
    };
    try { sp.close(done); } catch (e) { done(e); }
    setTimeout(() => done(new Error('close timeout')), 1200);
  }));
  return Promise.all(tasks).then((results) => {
    if (set.size === 0) serialPortInstances.delete(key);
    return results.every(Boolean);
  });
}

/** 尝试把端口彻底关闭;resolve(true) 表示已关闭/无需关闭 */
function tryForceCloseSerialPort(sp, portPath) {
  const key = serialKey(portPath);
  return new Promise((resolve) => {
    if (!sp) return resolve(true);
    let settled = false;
    const done = (ok) => {
      if (settled) return;
      settled = true;
      if (ok) suspectSerialPorts.delete(key);
      else suspectSerialPorts.set(key, sp);
      resolve(ok);
    };
    const isNotOpen = (e) => /not open/i.test((e && e.message) || '');
    try {
      sp.close((err) => {
        // "Port is not open":对象层面已关闭,句柄是否释放无从得知,按已释放处理
        if (!err || isNotOpen(err)) return done(true);
        log('Force close failed for', portPath, ':', err.message);
        done(false);
      });
    } catch (e) {
      if (isNotOpen(e)) return done(true);
      log('Force close threw for', portPath, ':', e.message);
      done(false);
    }
    // close 卡住时不能无限等
    setTimeout(() => done(false), 1500);
  });
}

// ── Port hub (B-01): exactly one listener set per open port ───────────────
function createPortHub(portKey, portPath, transport, raw, baudRate, transportKind) {
  const hub = createPortHubBase({
    portKey,
    portPath,
    transport,
    raw,
    baudRate,
    transportKind: transportKind || 'local',
    generation: nextSerialGeneration(),
    isCurrent: (h) => serialPortHubs.get(portKey) === h,
    getSessions: () => serialConnections,
    onData: (cid, data, info) => {
      const text = decodeTermData(cid, data);
      if (mainWindow) mainWindow.webContents.send('serial:data:' + cid, text);
      sendToWebBridgeByConnId(cid, 'data', text);
      if (info.logId) writeSessionLog(info.logId, 'receive', text);
      recordOutput(cid, text);
    },
    onError: (cid, e) => {
      log('Serial error on', portPath, ':', e.message);
      const msg = e.disconnected
        ? '[Device disconnected (hot unplug)]\r\n'
        : '[Error] ' + e.message + '\r\n';
      if (mainWindow) mainWindow.webContents.send('serial:data:' + cid, msg);
      sendToWebBridgeByConnId(cid, 'data', msg);
    },
    onState: (cid, status, info) => {
      const entry = { connId: cid, ...serialTransportStatusFields(status) };
      info.state = entry.state;
      info.lastError = entry.lastError;
      info.reconnectAttempt = entry.reconnectAttempt;
      info.nextRetryMs = entry.nextRetryMs;
      const prevState = info.lastState;
      info.lastState = entry.state;
      if (mainWindow) mainWindow.webContents.send('serial:state:' + cid, entry);
      sendToWebBridgeByConnId(cid, 'state', entry);
      const notify = (text) => {
        if (mainWindow) mainWindow.webContents.send('serial:data:' + cid, text);
        sendToWebBridgeByConnId(cid, 'data', text);
      };
      if (entry.state === 'reconnecting' && prevState !== 'reconnecting') {
        const delay = entry.nextRetryMs != null ? ` in ${entry.nextRetryMs}ms` : '';
        notify(`[Connection lost; reconnecting${delay} (attempt ${entry.reconnectAttempt || 1})...]\r\n`);
      } else if (entry.state === 'ready' && prevState === 'reconnecting') {
        notify('[Reconnected]\r\n');
      }
    },
    onClose: (h, hadError) => {
      log('Serial close event for', portPath, 'hadError:', hadError);
      if (hadError) {
        if (raw) suspectSerialPorts.set(portKey, raw);
        log('Serial close reported error; keeping handle for release:', portPath);
      } else if (h.transportKind === 'local') {
        suspectSerialPorts.delete(portKey);
      }
      for (const [cid, info] of serialConnections) {
        if (info.hub !== h || info.generation !== h.generation) continue;
        if (mainWindow) {
          const msg = hadError ? '[Disconnected due to error]\r\n' : '[Device disconnected]\r\n';
          mainWindow.webContents.send('serial:data:' + cid, msg);
          sendToWebBridgeByConnId(cid, 'data', msg);
        }
        if (info.logId) closeSessionLog(info.logId);
        serialConnections.delete(cid);
        utf8Decoders.delete(cid);
        clearOutputBuffer(cid);
        releaseWebBridgeOwnership(cid);
        serialArbiter.release(info.portKey || info.portPath, cid);
      }
      serialPortHubs.delete(portKey);
      if (![...serialConnections.values()].some((i) => (i.portKey || serialKey(i.portPath)) === portKey)) {
        serialPortRefCount.delete(portKey);
      }
    },
  });
  return hub;
}

function addHubSession(hub, info) {
  hub.sessions.set(info.connId, info);
  serialConnections.set(info.connId, info);
  serialPortRefCount.set(hub.key, hub.sessions.size);
}

function removeHubSession(hub, connId) {
  if (hub && hub.sessions) hub.sessions.delete(connId);
  if (hub && hub.key) {
    if (hub.sessions && hub.sessions.size > 0) serialPortRefCount.set(hub.key, hub.sessions.size);
  }
}

function getNetSerialPolicyOptions() {
  const cfg = (appConfig && appConfig.netSerial) || {};
  return {
    allowlist: Array.isArray(cfg.allowlist) ? cfg.allowlist : [],
    // R2-06: strict bool parsing; missing/invalid defaults to true (fail closed).
    requirePaired: parseBoolOption(cfg.requirePaired, true),
    peers: Array.isArray(cfg.peers) ? cfg.peers : [],
  };
}

/** Public-safe tailnet serial pairing config (no secrets exist in this section). */
function getNetSerialConfigPublic() {
  const cfg = (appConfig && appConfig.netSerial) || {};
  return {
    requirePaired: parseBoolOption(cfg.requirePaired, true),
    allowlist: Array.isArray(cfg.allowlist) ? cfg.allowlist.filter((x) => typeof x === 'string').slice(0, 64) : [],
    peers: Array.isArray(cfg.peers) ? cfg.peers.map(sanitizePeerRecord).filter(Boolean) : [],
  };
}

/** Explicit local pairing of a tailnet serial target (MagicDNS or 100.64/10 IP). */
async function pairNetSerialPeer(params) {
  const p = typeof params === 'string'
    ? { host: params }
    : (Array.isArray(params) ? (typeof params[0] === 'object' && params[0] ? params[0] : { host: params[0], port: params[1] }) : (params || {}));
  const host = p.host !== undefined ? p.host : p.endpoint;
  const port = p.port !== undefined ? p.port : (p.tcpPort !== undefined ? p.tcpPort : DEFAULT_AGENT_PORT);
  const cfg = getNetSerialConfigPublic();
  let result;
  try {
    result = await pairNetSerialTarget({
      host,
      port,
      name: p.name,
      peers: cfg.peers,
      allowlist: cfg.allowlist,
    });
  } catch (e) {
    return { ok: false, error: (e && e.message) || 'pair failed' };
  }
  if (!result.ok) return result;
  if (!appConfig.netSerial) appConfig.netSerial = { ...defaultConfig.netSerial };
  appConfig.netSerial.peers = result.peers;
  appConfig.netSerial.allowlist = result.allowlist;
  saveConfig(appConfig);
  log('Net serial peer paired:', result.peer && (result.peer.dnsName || result.peer.ip || 'peer'), 'added:', result.added);
  return { ok: true, added: result.added, peer: result.peer, ...getNetSerialConfigPublic() };
}

function unpairNetSerialPeer(params) {
  const p = typeof params === 'string' ? { host: params } : (Array.isArray(params) ? (params[0] && typeof params[0] === 'object' ? params[0] : { host: params[0] }) : (params || {}));
  const host = p.host !== undefined ? p.host : p.peer;
  const cfg = getNetSerialConfigPublic();
  const result = unpairNetSerialTarget({ host, peers: cfg.peers, allowlist: cfg.allowlist });
  if (!result.ok) return result;
  if (!appConfig.netSerial) appConfig.netSerial = { ...defaultConfig.netSerial };
  appConfig.netSerial.peers = result.peers;
  appConfig.netSerial.allowlist = result.allowlist;
  saveConfig(appConfig);
  log('Net serial peer unpaired:', typeof host === 'string' ? host : '', 'removed:', result.removed);
  return { ok: true, removed: result.removed, ...getNetSerialConfigPublic() };
}

/** Read-only local tailscale peer discovery; falls back to manual input on failure. */
async function discoverNetSerialPeers() {
  const r = await discoverTailnetPeers();
  if (!r || !r.ok) {
    return {
      ok: false,
      source: 'manual-fallback',
      reason: (r && r.reason) || 'tailscale-unavailable',
      error: (r && r.error) || 'tailscale status unavailable',
      peers: [],
    };
  }
  return {
    ok: true,
    source: 'tailscale-status',
    backendState: r.backendState,
    running: r.running,
    magicDnsSuffix: r.magicDnsSuffix,
    self: r.self,
    peers: Array.isArray(r.peers) ? r.peers : [],
  };
}

/** Status fields shared by serial:state / serial:status / state events. */
function serialTransportStatusFields(status) {
  const t = status && typeof status === 'object' ? status : {};
  const last = t.lastError && typeof t.lastError === 'object'
    ? { code: String(t.lastError.code || 'ERROR'), message: redactText(String(t.lastError.message || '')), retryable: !!t.lastError.retryable }
    : null;
  return {
    transport: t.transport || null,
    endpoint: t.endpoint || null,
    host: t.host || null,
    tcpPort: t.port != null ? t.port : null,
    device: t.device || null,
    requestedDevice: t.requestedDevice || null,
    baudRate: t.baudRate != null ? t.baudRate : null,
    state: t.state || 'idle',
    isOpen: !!t.isOpen,
    reconnectAttempt: t.attempt != null ? t.attempt : 0,
    nextRetryMs: t.nextRetryMs != null ? t.nextRetryMs : null,
    lastError: last,
  };
}

function serialConnectionStatus(info) {
  const transportStatus = info && info.port && typeof info.port.getStatus === 'function'
    ? info.port.getStatus()
    : null;
  const fields = transportStatus
    ? serialTransportStatusFields(transportStatus)
    : serialTransportStatusFields({
      transport: info && info.transport,
      endpoint: info && info.portPath,
      host: info && info.host,
      port: info && info.tcpPort,
      device: info && info.device,
      requestedDevice: info && info.requestedDevice,
      baudRate: info && info.baudRate,
      state: info && info.port && info.port.isOpen ? 'ready' : (info && info.state) || 'idle',
      isOpen: !!(info && info.port && info.port.isOpen),
      attempt: info && info.reconnectAttempt,
      nextRetryMs: info && info.nextRetryMs,
      lastError: info && info.lastError,
    });
  return {
    connId: info.connId,
    transport: (info && info.transport) || fields.transport || 'local',
    port: info.portPath,
    endpoint: fields.endpoint || info.portPath,
    host: fields.host || info.host || null,
    tcpPort: fields.tcpPort != null ? fields.tcpPort : (info.tcpPort || null),
    device: fields.device || info.device || null,
    requestedDevice: fields.requestedDevice || info.requestedDevice || null,
    baudRate: info.baudRate,
    state: fields.state,
    isOpen: !!(info.port && info.port.isOpen),
    shared: !!info.shared,
    generation: info.generation,
    reconnectAttempt: fields.reconnectAttempt,
    nextRetryMs: fields.nextRetryMs,
    lastError: fields.lastError,
  };
}

/**
 * Write to a serial connection (sync local path, awaitable network path).
 * P2-MED-04: network transports use writeAsync so Agent rejection / socket
 * write errors are reflected in the IPC/Control/WebBridge/MCP response.
 */
async function writeSerialData(connId, data) {
  const info = serialConnections.get(connId);
  if (!info || !info.port) return { ok: false, error: 'not connected', code: 'NOT_CONNECTED' };
  if (!info.port.isOpen) return { ok: false, error: 'not connected', code: 'NOT_CONNECTED' };
  const payload = encodeSerialOutbound(connId, data);
  try {
    if (typeof info.port.writeAsync === 'function') {
      await info.port.writeAsync(payload);
    } else {
      info.port.write(payload);
    }
    if (info.logId) writeSessionLog(info.logId, 'send', data);
    return { ok: true };
  } catch (e) {
    return {
      ok: false,
      error: (e && e.message) || String(e),
      code: (e && e.code) || 'WRITE_FAILED',
    };
  }
}

/** R2-02: Device Agent policy = tailnet policy + explicit LAN opt-in allowlist. */
function getDevicePolicyOptions() {
  const cfg = (appConfig && appConfig.device) || {};
  return {
    ...getNetSerialPolicyOptions(),
    allowLocalNetwork: parseBoolOption(cfg.allowLocalNetwork, false),
    lanAllowlist: Array.isArray(cfg.lanAllowlist) ? cfg.lanAllowlist : [],
  };
}

/** Normalize a serial:connect payload from any entry point (legacy local default). */
function normalizeSerialRequest(params) {
  return normalizeSerialConnectRequest(params, { policy: getNetSerialPolicyOptions() });
}

/**
 * Connect using a normalized request. Local transports keep the existing
 * SerialPort path/baud-detection; network transports skip local baud probing
 * and go through the tailnet-policy-enforcing TCP adapter.
 */
async function connectSerialFromRequest(connId, request, opts = {}) {
  if (!request || request.ok !== true) {
    throw new Error((request && request.error) || 'invalid serial request');
  }
  if (request.transport === 'local') {
    const resolvedBaud = await resolveSerialBaud(request.port, request.baudRate, opts.notify || null, {
      allowProbe: request.allowProbe === true,
    });
    const message = await connectSerial(connId, request.port, resolvedBaud, opts);
    return { port: request.port, portPath: request.port, baudRate: resolvedBaud, transport: 'local', message };
  }
  if (request.transport === 'tcp' || request.transport === 'agent') {
    const baud = resolveNetworkBaud(request.baudRate);
    const message = await connectNetSerial(connId, { ...request, baudRate: baud }, opts);
    return { port: request.displayPort, portPath: request.displayPort, baudRate: baud, transport: request.transport, message };
  }
  throw new Error('unsupported serial transport: ' + request.transport);
}

/**
 * Network serial connection over the unified transport interface. Target
 * validation (tailnet-only) happens in normalizeSerialRequest and again in
 * createTcpSerialTransport before any socket is created.
 */
function resolveNetSerialAgentToken(request) {
  if (request && typeof request.token === 'string' && request.token) {
    return { ok: true, token: request.token };
  }
  const r = getDeviceTokenResult();
  if (!r.ok) return { ok: false, error: r.error };
  return { ok: true, token: r.value || '' };
}

/**
 * Network serial connection over the unified transport interface (raw TCP or
 * Device Agent HTTP/WS). Target validation (tailnet-only) happens in
 * normalizeSerialRequest and again inside the transport before any socket.
 */
function connectNetSerial(connId, request, opts = {}) {
  if (typeof opts.guard === 'function' && !opts.guard()) {
    return Promise.reject(new Error('connection ownership lost: ' + connId));
  }
  if (!request || (request.transport !== 'tcp' && request.transport !== 'agent')) {
    return Promise.reject(new Error('invalid network serial request'));
  }
  if (serialConnections.size >= MAX_CONNECTIONS.serial) return Promise.reject(new Error('max serial connections reached'));
  if (serialConnections.has(connId)) return Promise.reject(new Error('serial connection already exists: ' + connId));
  const transportKind = request.transport;
  const portPath = request.displayPort || `${request.host}:${request.tcpPort}`;
  const portKey = `${transportKind}:${portPath}`;
  if (serialPortHubs.has(portKey)) {
    return Promise.reject(new Error('serial endpoint already connected: ' + portPath));
  }

  let transport;
  try {
    if (transportKind === 'tcp') {
      transport = createTcpSerialTransport({
        host: request.host,
        port: request.tcpPort,
        policy: getNetSerialPolicyOptions(),
        timeoutMs: 10000,
        reconnect: request.reconnect,
      });
    } else {
      const auth = resolveNetSerialAgentToken(request);
      if (!auth.ok) return Promise.reject(new Error(auth.error || 'agent token unavailable'));
      transport = createAgentSerialTransport({
        host: request.host,
        port: request.tcpPort,
        device: request.device || undefined,
        baudRate: request.baudRate,
        token: auth.token,
        tls: request.tls,
        policy: getNetSerialPolicyOptions(),
        reconnect: request.reconnect,
      });
    }
  } catch (e) {
    return Promise.reject(e);
  }

  const logMeta = {
    Transport: transportKind,
    Host: request.host,
    TcpPort: String(request.tcpPort),
    BaudRate: String(request.baudRate),
  };
  if (request.device) logMeta.Device = request.device;
  const logId = createSessionLog('serial', `${portPath}_${request.baudRate}`, logMeta);
  if (typeof opts.guard === 'function' && !opts.guard()) {
    try { transport.close(() => {}); } catch (err) { /* ignore */ }
    if (logId) closeSessionLog(logId);
    return Promise.reject(new Error('connection ownership lost: ' + connId));
  }
  const hub = createPortHub(portKey, portPath, transport, null, request.baudRate, transportKind);
  serialPortHubs.set(portKey, hub);
  const info = {
    port: transport, portPath, portKey, connId, baudRate: request.baudRate, logId,
    transport: transportKind, shared: false, hub, generation: hub.generation,
    host: request.host, tcpPort: request.tcpPort, device: request.device || null,
    requestedDevice: request.device || null,
    state: 'connecting', lastState: 'connecting', lastError: null,
  };
  addHubSession(hub, info);
  if (typeof opts.onEntry === 'function') opts.onEntry(info);

  return transport.open().then(() => {
    if (typeof opts.guard === 'function' && !opts.guard()) {
      throw new Error('connection ownership lost: ' + connId);
    }
    if (mainWindow) mainWindow.webContents.send('serial:data:' + connId, '[Connected to ' + portPath + ' at ' + request.baudRate + ']\r\n');
    return 'connected';
  }).catch((e) => {
    if (hub.sessions && hub.sessions.get(connId) === info) hub.sessions.delete(connId);
    if (serialConnections.get(connId) === info) serialConnections.delete(connId);
    hub.closed = true;
    detachPortHub(hub);
    if (serialPortHubs.get(portKey) === hub) {
      serialPortHubs.delete(portKey);
      if (serialPortRefCount.get(portKey) === 1 || !hub.sessions || hub.sessions.size === 0) serialPortRefCount.delete(portKey);
    }
    if (logId) closeSessionLog(logId);
    if (serialConnections.get(connId) === undefined) {
      utf8Decoders.delete(connId);
      clearOutputBuffer(connId);
    }
    try { transport.close(() => {}); } catch (err) { /* ignore */ }
    throw e;
  });
}

function connectSerial(connId, port, baudRate = 115200, opts = {}) {
  if (typeof opts.guard === 'function' && !opts.guard()) {
    return Promise.reject(new Error('connection ownership lost: ' + connId));
  }
  if (!isValidSerialPort(port)) return Promise.reject(new Error('invalid serial port'));
  if (serialConnections.size >= MAX_CONNECTIONS.serial) return Promise.reject(new Error('max serial connections reached'));
  if (serialConnections.has(connId)) return Promise.reject(new Error('serial connection already exists: ' + connId));
  const portKey = serialKey(port);
  const requestedBaud = parseInt(baudRate, 10) || 115200;

  return withSerialPortLock(portKey, async () => {
    if (typeof opts.guard === 'function' && !opts.guard()) throw new Error('connection ownership lost: ' + connId);
    if (serialConnections.has(connId)) throw new Error('serial connection already exists: ' + connId);
    if (serialConnections.size >= MAX_CONNECTIONS.serial) throw new Error('max serial connections reached');

    // Shared handle: same physical port (including aliases COM3/com3 or
    // /dev/cu.X / /dev/tty.X). Different baud is explicitly rejected.
    const existingHub = serialPortHubs.get(portKey);
    if (existingHub && !existingHub.closed && existingHub.transport && existingHub.transport.isOpen) {
      const hubBaud = parseInt(existingHub.baudRate, 10) || 0;
      if (hubBaud && requestedBaud && hubBaud !== requestedBaud) {
        throw new Error(`serial port ${port} is already open at ${hubBaud} baud (requested ${requestedBaud})`);
      }
      if (typeof opts.guard === 'function' && !opts.guard()) throw new Error('connection ownership lost: ' + connId);
      const acq = serialArbiter.acquire(port, {
        owner: connId, kind: 'serial', baudRate: hubBaud || requestedBaud, share: true,
      });
      if (!acq.ok) throw new Error(acq.error);
      const sharedBaud = hubBaud || requestedBaud;
      const logId = createSessionLog('serial', `${port}_${sharedBaud}`, {
        Port: port, BaudRate: String(sharedBaud), Shared: 'yes',
      });
      const info = {
        port: existingHub.transport, portPath: port, portKey, connId, baudRate: sharedBaud,
        logId, shared: true, transport: 'local', hub: existingHub, generation: existingHub.generation,
      };
      addHubSession(existingHub, info);
      if (typeof opts.onEntry === 'function') opts.onEntry(info);
      if (mainWindow) mainWindow.webContents.send('serial:data:' + connId, `[Connected to ${port} at ${sharedBaud} (shared)]\r\n`);
      return 'connected';
    }
    if (existingHub) {
      // Stale/closed hub left in the map: detach and release before reopening.
      existingHub.closed = true;
      detachPortHub(existingHub);
      if (serialPortHubs.get(portKey) === existingHub) serialPortHubs.delete(portKey);
      serialArbiter.releaseAll(port);
      try { existingHub.transport?.close?.(() => {}); } catch (e) { /* ignore */ }
    }

    const acq = serialArbiter.acquire(port, {
      owner: connId, kind: 'serial', baudRate: requestedBaud, share: true,
    });
    if (!acq.ok) throw new Error(acq.error);

    const logId = createSessionLog('serial', `${port}_${requestedBaud}`, {
      Port: port, BaudRate: String(requestedBaud),
    });
    let leaseHeld = true;
    let lastInfo = null;
    const releaseLease = () => {
      if (!leaseHeld) return;
      leaseHeld = false;
      const cur = serialConnections.get(connId);
      // R5: if a newer owner on the same connId/port already took over, do
      // not release its arbiter lease by owner string.
      if (cur && cur.portKey === portKey && cur !== lastInfo) return;
      serialArbiter.release(port, connId);
    };

    try {
      // 上一次 close 报错可能留下僵尸句柄:先强关再开,否则必然 Access denied
      const stale = suspectSerialPorts.get(portKey);
      if (stale) {
        const released = await tryForceCloseSerialPort(stale, port);
        if (!released) {
          throw new Error('serial port ' + port + ' is in a broken state (previous close failed); replug the USB adapter or restart SeeleLink');
        }
      }

      let attempt = 0;
      for (;;) {
        // 该端口上可能有探测/旧连接遗留的实例(close 报错后被丢掉的僵尸句柄),
        // 先全部强关再打开,否则必然 Access denied。
        await releaseSerialPortInstances(port);

        let transport;
        try {
          // Unified transport interface; OS-level lock via serialport `lock:true`.
          transport = createLocalSerialTransport({
            path: port, baudRate: requestedBaud, autoOpen: true, lock: true,
          });
        } catch (e) {
          throw e;
        }
        const rawSp = transport.raw || transport;
        trackSerialPort(port, rawSp);
        lastSerialPortByPath.set(portKey, rawSp);

        if (typeof opts.guard === 'function' && !opts.guard()) {
          try { transport.close(() => {}); } catch (err) { /* ignore */ }
          throw new Error('connection ownership lost: ' + connId);
        }
        const hub = createPortHub(portKey, port, transport, rawSp, requestedBaud, 'local');
        serialPortHubs.set(portKey, hub);
        const info = {
          port: transport, portPath: port, portKey, connId, baudRate: requestedBaud,
          logId, shared: false, transport: 'local', hub, generation: hub.generation,
        };
        lastInfo = info;
        addHubSession(hub, info);
        if (typeof opts.onEntry === 'function') opts.onEntry(info);

        try {
          await new Promise((resolve, reject) => {
            let settled = false;
            let timer = null;
            const finish = (err) => {
              if (settled) return;
              settled = true;
              if (timer) clearTimeout(timer);
              try { transport.off?.('open', onOpen); } catch (e) { /* ignore */ }
              try { transport.off?.('error', onErr); } catch (e) { /* ignore */ }
              if (err) reject(err); else resolve();
            };
            const onOpen = () => finish(null);
            const onErr = (e) => finish(new Error(e.message || String(e)));
            transport.once('open', onOpen);
            transport.once('error', onErr);
            if (transport.isOpen) finish(null);
            timer = setTimeout(() => finish(new Error('serial open timeout')), 5000);
          });
          break;
        } catch (e) {
          // Roll back this attempt before retrying/failing (entry-aware: never
          // remove a newer owner's session/hub for the same connId).
          if (hub.sessions && hub.sessions.get(connId) === info) hub.sessions.delete(connId);
          if (serialConnections.get(connId) === info) serialConnections.delete(connId);
          hub.closed = true;
          detachPortHub(hub);
          if (serialPortHubs.get(portKey) === hub) {
            serialPortHubs.delete(portKey);
            if (serialPortRefCount.get(portKey) === 1) serialPortRefCount.delete(portKey);
          }
          if (serialConnections.get(connId) === undefined) {
            utf8Decoders.delete(connId);
            clearOutputBuffer(connId);
          }
          try { transport.close(() => {}); } catch (err) { /* ignore */ }

          const busy = /access denied|busy|in use|占用|cannot lock|lock port|error 5\b|error 16\b|error 32\b/i.test(e.message || '');
          if (attempt === 0 && busy) {
            attempt++;
            log('Serial open failed (busy); force-releasing stale handles and retrying:', port, e.message);
            const released = await releaseSerialPortInstances(port);
            if (released) {
              await new Promise((r) => setTimeout(r, 150));
              continue;
            }
          }
          throw e;
        }
      }

      if (typeof opts.guard === 'function' && !opts.guard()) throw new Error('connection ownership lost: ' + connId);
      if (mainWindow) mainWindow.webContents.send('serial:data:' + connId, '[Connected to ' + port + ' at ' + requestedBaud + ']\r\n');
      return 'connected';
    } catch (e) {
      const cur = serialConnections.get(connId);
      if (cur && cur === lastInfo && cur.hub) {
        if (cur.hub.sessions && cur.hub.sessions.get(connId) === cur) cur.hub.sessions.delete(connId);
        serialConnections.delete(connId);
        cur.hub.closed = true;
        detachPortHub(cur.hub);
        if (serialPortHubs.get(portKey) === cur.hub) serialPortHubs.delete(portKey);
        try { cur.port?.close?.(() => {}); } catch (err) { /* ignore */ }
      }
      if (serialPortHubs.get(portKey) === undefined && serialPortRefCount.get(portKey) === 1) serialPortRefCount.delete(portKey);
      if (logId) closeSessionLog(logId);
      if (serialConnections.get(connId) === undefined) {
        utf8Decoders.delete(connId);
        clearOutputBuffer(connId);
      }
      releaseLease();
      throw e;
    }
  });
}

/**
 * 解析串口波特率:显式数字直接使用;'auto' 时先探测。
 * 探测顺序 115200 → 921600/460800/... → 9600,全不通兜底 115200。
 * notify 用于把探测进度写进终端(IPC 路径),WebBridge/Control API 可不传。
 */
async function resolveSerialBaud(port, baudRate, notify, opts = {}) {
  // B-02: validate the endpoint before any probe/open.
  if (!isValidSerialPort(port)) throw new Error('invalid serial port');
  const raw = typeof baudRate === 'string' ? baudRate.trim() : baudRate;
  const auto = raw === undefined || raw === null || raw === ''
    || /^auto$/i.test(String(raw)) || String(raw) === '自动';
  if (!auto) {
    const n = parseInt(raw, 10);
    if (Number.isFinite(n) && n > 0) return n;
  }

  // 同一端口已有会话(共享句柄)时沿用现有波特率,避免重新探测打断数据流
  const portKey = serialKey(port);
  const existingHub = serialPortHubs.get(portKey);
  if (existingHub && existingHub.baudRate) {
    const n = parseInt(existingHub.baudRate, 10);
    if (Number.isFinite(n) && n > 0) return n;
  }
  const existing = [...serialConnections.values()].find(e => (e.portKey || serialKey(e.portPath)) === portKey && e.baudRate);
  if (existing) {
    const n = parseInt(existing.baudRate, 10);
    if (Number.isFinite(n) && n > 0) return n;
  }

  // B-02: auto baud probing is explicit opt-in (per-request allowProbe or
  // settings.serial.autoProbe). Default falls back to 115200 without writing.
  const allowProbe = opts.allowProbe === true
    || !!(appConfig && appConfig.serial && appConfig.serial.autoProbe === true);
  if (!allowProbe) {
    if (notify) notify('[Auto-detect disabled; using 115200]\r\n');
    return 115200;
  }

  // Never probe a port currently leased by Serial/IR/probe.
  if (serialArbiter.isBusy(port)) {
    if (notify) notify('[Port is busy; using 115200]\r\n');
    return 115200;
  }

  // 上一次探测/连接 close 失败可能留下僵尸句柄:先强关,否则探测必然 Access denied
  const stale = suspectSerialPorts.get(portKey);
  if (stale) {
    const released = await tryForceCloseSerialPort(stale, port);
    if (!released) {
      if (notify) notify('[Port handle is stuck; trying 115200]\r\n');
      return 115200;
    }
  }

  if (notify) notify('[Auto-detecting baud rate...]\r\n');
  const r = await detectSerialBaud(port, {
    log,
    validatePort: isValidSerialPort,
    arbiter: serialArbiter,
    owner: `baud-probe:${port}`,
    // 探测 close 失败时把句柄交给已有的僵尸句柄表,下次连接会先强关
    onLeak: (p, sp) => markSuspectSerialPort(p, sp),
    // 记录探测创建的实例,连接前统一强关,避免 open 超时竞态留下僵尸句柄
    onCreate: (p, sp) => trackSerialPort(p, sp),
  });
  if (notify) {
    if (r.reason === 'detected') notify(`[Baud rate ${r.baud} detected]\r\n`);
    else if (r.reason === 'busy') notify('[Port is busy; falling back to 115200]\r\n');
    else if (r.reason === 'open-failed') notify('[Port open failed; falling back to 115200]\r\n');
    else notify('[No response at common baud rates; using 115200]\r\n');
  }
  log('Serial baud detect:', port, '->', r.baud, r.reason);
  // 探测刚 close 过端口,给驱动一点时间释放句柄再正式打开
  await new Promise((resolve) => setTimeout(resolve, 80));
  return r.baud;
}

// SerialPort.list() 在个别驱动/坏设备上会卡住;加超时并回退到上次成功的结果,
// 避免 Serial 页每 2s 的刷新被一个坏端口拖死(旧版本表现为"串口列表刷不出来,只能重启")。
let lastGoodSerialList = [];
async function listSerialPortsSafe() {
  return new Promise((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      log('Serial list timeout; returning last known ports');
      resolve(lastGoodSerialList);
    }, 2500);
    try {
      const { SerialPort } = require('serialport');
      SerialPort.list().then((ports) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        const mapped = ports.map(p => ({
          path: p.path,
          manufacturer: p.manufacturer || '',
          serialNumber: p.serialNumber || '',
          pnpId: p.pnpId || '',
          vendorId: p.vendorId || '',
          productId: p.productId || '',
        })).filter(p => p.path && adapter.serialAccept(p.path));
        lastGoodSerialList = mapped;
        resolve(mapped);
      }).catch((e) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        log('Serial list error:', e.message);
        resolve(lastGoodSerialList);
      });
    } catch (e) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      log('Serial list error:', e.message);
      resolve(lastGoodSerialList);
    }
  });
}

/** Publish the terminal 'closed' state for a session disconnected by request. */
function emitSerialStateClosed(connId, info) {
  const transportStatus = info && info.port && typeof info.port.getStatus === 'function'
    ? info.port.getStatus()
    : null;
  const fields = serialTransportStatusFields({
    ...(transportStatus && typeof transportStatus === 'object' ? transportStatus : {}),
    transport: (info && info.transport) || (transportStatus && transportStatus.transport) || 'local',
    endpoint: (info && info.portPath) || (transportStatus && transportStatus.endpoint) || null,
    host: (info && info.host) || (transportStatus && transportStatus.host) || null,
    port: info && info.tcpPort != null ? info.tcpPort : (transportStatus && transportStatus.port),
    device: (info && info.device) || (transportStatus && transportStatus.device) || null,
    baudRate: (info && info.baudRate) != null ? info.baudRate : (transportStatus && transportStatus.baudRate),
    state: 'closed',
    isOpen: false,
    attempt: 0,
    nextRetryMs: null,
    lastError: null,
  });
  const entry = { connId, ...fields };
  if (mainWindow) mainWindow.webContents.send('serial:state:' + connId, entry);
  sendToWebBridgeByConnId(connId, 'state', entry);
}

function disconnectSerialByConnId(connId) {
  const expectedEntry = arguments.length > 1 ? arguments[1] : undefined;
  const clientId = arguments.length > 2 ? arguments[2] : undefined;
  const info = serialConnections.get(connId);
  if (expectedEntry !== undefined && info !== expectedEntry) {
    if (clientId !== undefined) releaseWebBridgeOwnership(connId, clientId);
    return 'stale';
  }
  if (!info) {
    if (clientId !== undefined) releaseWebBridgeOwnership(connId, clientId);
    else releaseWebBridgeOwnership(connId);
    return 'not found';
  }
  // Notify before releasing WebBridge ownership so the owning client receives
  // the terminal state event (the hub listeners are detached on close).
  emitSerialStateClosed(connId, info);
  if (clientId !== undefined) releaseWebBridgeOwnership(connId, clientId);
  else releaseWebBridgeOwnership(connId);
  const portPath = info.portPath;
  const portKey = info.portKey || serialKey(portPath);
  const hub = info.hub;
  if (info.logId) closeSessionLog(info.logId);
  serialConnections.delete(connId);
  utf8Decoders.delete(connId);
  clearOutputBuffer(connId);
  if (hub && hub.sessions) hub.sessions.delete(connId);
  serialArbiter.release(portKey, connId);

  // Only close the physical port when the last connId disconnects. Shared
  // tabs keep the single hub listener set alive for the remaining sessions.
  const remaining = hub && hub.sessions ? hub.sessions.size : Math.max(0, (serialPortRefCount.get(portKey) || 1) - 1);
  if (remaining <= 0) {
    serialPortRefCount.delete(portKey);
    if (hub) {
      hub.closed = true;
      detachPortHub(hub);
      if (serialPortHubs.get(portKey) === hub) serialPortHubs.delete(portKey);
      // Detach hub listeners first so a late close event cannot touch a new
      // generation/connId; then close the underlying handle.
      try {
        if (info.port) {
          info.port.close((err) => {
            if (err) {
              log('Serial close failed for', portPath, ':', err.message);
              if (info.transport === 'local' && hub.raw) suspectSerialPorts.set(portKey, hub.raw);
            }
          });
        }
      } catch (e) {
        log('Serial close threw for', portPath, ':', e.message);
        if (info.transport === 'local' && hub.raw) suspectSerialPorts.set(portKey, hub.raw);
      }
    } else {
      // Fallback for legacy entries without a hub.
      try {
        if (info.port) info.port.close((err) => {
          if (err) {
            log('Serial close failed for', portPath, ':', err.message);
            if (info.transport === 'local') suspectSerialPorts.set(portKey, info.port.raw || info.port);
          }
        });
      } catch (e) {
        log('Serial close threw for', portPath, ':', e.message);
        if (info.transport === 'local') suspectSerialPorts.set(portKey, info.port.raw || info.port);
      }
    }
  } else {
    serialPortRefCount.set(portKey, remaining);
  }
  return 'disconnected';
}

// Validate WebSocket URL - only allow ws:// and wss:// protocols
function isValidWebSocketUrl(url) {
  if (!url || typeof url !== 'string') return false;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'ws:' || parsed.protocol === 'wss:';
  } catch {
    return false;
  }
}

function connectWebSocket(connId, url, existingLogId, opts = {}) {
  if (typeof opts.guard === 'function' && !opts.guard()) {
    return Promise.reject(new Error('connection ownership lost: ' + connId));
  }
  if (wsConnections.has(connId)) return Promise.resolve('already connected');
  if (!isValidWebSocketUrl(url)) return Promise.reject(new Error('invalid WebSocket URL'));
  if (wsConnections.size >= MAX_CONNECTIONS.ws) return Promise.reject(new Error('max WebSocket connections reached'));

  // Use existing logId if provided (e.g., on reconnect), otherwise create new
  const logId = existingLogId || createSessionLog('websocket', url.replace(/[^a-zA-Z0-9]/g, '_'), { URL: url });

  // Store connection info for auto-reconnect
  const connInfo = { connId, url, logId, reconnectAttempts: 0, maxReconnectAttempts: 3, manualDisconnect: false };

  return new Promise((resolve, reject) => {
    try {
      const WebSocket = require('ws');
      const ws = new WebSocket(url);
      const entry = { ws, url, logId, connInfo };
      let opened = false;
      let timeoutId = null;

      // Set connection timeout
      timeoutId = setTimeout(() => {
        ws.terminate();
        reject(new Error('connection timeout'));
      }, 10000);

      ws.on('open', () => {
        clearTimeout(timeoutId);
        timeoutId = null;
        // R5: check ownership BEFORE writing the map entry so a stale attempt
        // cannot overwrite a newer owner's WebSocket entry.
        if (typeof opts.guard === 'function' && !opts.guard()) {
          connInfo.manualDisconnect = true;
          try { ws.close(); } catch (e) { /* ignore */ }
          if (logId) closeSessionLog(logId);
          reject(new Error('connection ownership lost: ' + connId));
          return;
        }
        opened = true;
        connInfo.reconnectAttempts = 0; // Reset on successful connect
        wsConnections.set(connId, entry);
        if (typeof opts.onEntry === 'function') opts.onEntry(entry);
        if (mainWindow) mainWindow.webContents.send('ws:data:' + connId, '[Connected to ' + url + ']\n');
        sendToWebBridgeByConnId(connId, 'data', '[Connected to ' + url + ']\n');
        resolve('connected');
      });
      ws.on('message', (data) => {
        const msg = data.toString();
        if (mainWindow) mainWindow.webContents.send('ws:data:' + connId, '< ' + msg + '\n');
        sendToWebBridgeByConnId(connId, 'data', '< ' + msg + '\n');
        if (logId) writeSessionLog(logId, 'receive', '< ' + msg);
        recordOutput(connId, '< ' + msg + '\n');
      });
      ws.on('error', (e) => {
        if (timeoutId) { clearTimeout(timeoutId); timeoutId = null; }
        reject(new Error(e.message));
      });
      ws.on('close', () => {
        if (timeoutId) { clearTimeout(timeoutId); timeoutId = null; }
        // R4/R2-05: a connection that never opened must not auto-reconnect or
        // touch another connection's map/ownership after a failed claim.
        if (opened && !connInfo.manualDisconnect && connInfo.reconnectAttempts < connInfo.maxReconnectAttempts) {
          connInfo.reconnectAttempts++;
          log('WS disconnected, attempting reconnect', connInfo.reconnectAttempts, '/', connInfo.maxReconnectAttempts);
          if (mainWindow) mainWindow.webContents.send('ws:data:' + connId, `\r\n[Connection lost, reconnecting... attempt ${connInfo.reconnectAttempts}]\r\n`);
          sendToWebBridgeByConnId(connId, 'data', `\r\n[Connection lost, reconnecting... attempt ${connInfo.reconnectAttempts}]\r\n`);
          setTimeout(() => {
            // Pass existing logId to continue the same session log
            connectWebSocket(connId, url, connInfo.logId).catch((e) => { log('WS reconnect error:', e.message); });
          }, 2000);
        } else {
          const ownsEntry = wsConnections.get(connId) === entry;
          if (ownsEntry) {
            wsConnections.delete(connId);
            clearOutputBuffer(connId);
            if (logId) closeSessionLog(logId);
            releaseWebBridgeOwnership(connId);
          } else if (logId) {
            closeSessionLog(logId);
          }
          if (ownsEntry) {
            if (mainWindow) mainWindow.webContents.send('ws:data:' + connId, '[Connection closed]\n');
            sendToWebBridgeByConnId(connId, 'data', '[Connection closed]\n');
          }
        }
      });
    } catch (e) { reject(e); }
  });
}

function disconnectWebSocket(connId) {
  const expectedEntry = arguments.length > 1 ? arguments[1] : undefined;
  const clientId = arguments.length > 2 ? arguments[2] : undefined;
  const conn = wsConnections.get(connId);
  if (expectedEntry !== undefined && conn !== expectedEntry) {
    // Stale rollback must not close/delete a newer owner's connection.
    if (clientId !== undefined) releaseWebBridgeOwnership(connId, clientId);
    return 'stale';
  }
  if (conn) {
    // Mark as manual disconnect to prevent auto-reconnect
    if (conn.connInfo) conn.connInfo.manualDisconnect = true;
    try { conn.ws.close(); } catch (e) {}
    if (conn.logId) closeSessionLog(conn.logId);
    wsConnections.delete(connId);
    clearOutputBuffer(connId);
  }
  if (clientId !== undefined) releaseWebBridgeOwnership(connId, clientId);
  else releaseWebBridgeOwnership(connId);
  return 'disconnected';
}

let executeCount = 0;
let streamWriteCount = 0;

// ============================================================
// System Tray + Background Mode
// ============================================================
/** Build a nativeImage tray icon from the bundled icon assets. */
function createTrayIcon() {
  const isMac = process.platform === 'darwin';
  const png16 = path.join(__dirname, '../assets/tray-icon.png');
  const png32 = path.join(__dirname, '../assets/tray-icon@2x.png');
  const png64 = path.join(__dirname, '../assets/tray-icon@4x.png');
  const template = path.join(__dirname, '../assets/trayTemplate.png');
  const fallback = path.join(__dirname, '../assets/app-icon.png');

  // macOS: prefer the template image (auto-adapts to light/dark menu bar).
  if (isMac && fs.existsSync(template)) {
    const img = nativeImage.createFromPath(template);
    if (!img.isEmpty()) {
      img.setTemplateImage(true);
      return img;
    }
  }
  // Windows/Linux: use a 64px source (covers 200–300% DPI); the OS downscales
  // for 100%/150%. A 16px source gets upscaled and looks blurry.
  for (const file of [png64, png32, png16]) {
    if (!fs.existsSync(file)) continue;
    const img = nativeImage.createFromPath(file);
    if (!img.isEmpty()) return img;
  }
  if (fs.existsSync(fallback)) {
    const img = nativeImage.createFromPath(fallback);
    if (!img.isEmpty()) return isMac ? img : img.resize({ width: 32, height: 32 });
  }
  // Last-resort: 16x16 colored square so the tray still works.
  const b64 = 'data:image/png;base64,' +
    'iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAAXNSR0IArs4c6QAAAARnQU1BAACx' +
    'jwv8YQUAAAAJcEhZcwAADsMAAA7DAcdvqGQAAADdSURBVDhPY2T4z8BQDxjwIKz/8BN2wN8/X4g' +
    'zABl8/fAGzAI2BTHA//8wh9m+LsLmMIYzYGoY0r2ezRohA37//1tfYjSkqKahr5tXHh5Zm1K7B8' +
    'mI6SO1MSNIG84B/36ws7geHl1flEIGkGH4GIFM+LbjU0U/bNQYPhqjDEQ2ENc6mAF3ofn8y1tE' +
    'DFBFA0s9jAGm8f0SCzsLDAGjAdEApQ2mhJoWUJbCk4CGcCvqCkwDmRYYDsPtY6Agp6uL7TjHhowd' +
    'QWCSTUxwMDR2UAHOABrQwMDA+MgUYbgP0AGAF8MKGJxH1BwAAAAASUVORK5CYII=';
  try {
    const img = nativeImage.createFromDataURL(b64);
    return img.isEmpty() ? null : img;
  } catch (e) { return null; }
}

/** Refresh the tray icon + tooltip (ADB device count / status). */
function updateTray() {
  if (!tray) return;
  const n = lastAdbStatus.filter(d => d.state === 'device').length;
  tray.setToolTip(`SeeleLink — ADB 已连接 ${n} 台设备`);
}

/** Build + show the tray menu. */
function createTray() {
  if (tray) return;
  const icon = createTrayIcon();
  if (!icon) { log('Tray: icon unavailable'); return; }
  tray = new Tray(icon);
  tray.setToolTip('SeeleLink');

  const showWindow = () => {
    if (!mainWindow) { createWindow(); return; }
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  };

  const rebuildMenu = () => {
    const hidden = appConfig.startup?.launchHidden ?? true;
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: '显示 SeeleLink', click: showWindow },
      { type: 'separator' },
      {
        label: '退出时最小化到托盘（关闭按钮不退出）',
        type: 'checkbox',
        checked: !(appConfig.startup?.minimizeToTray === false),
        click: (item) => {
          appConfig.startup = { ...appConfig.startup, minimizeToTray: item.checked };
          saveConfig(appConfig);
        },
      },
      { type: 'separator' },
      {
        label: '后台模式（启动时不显示窗口）',
        type: 'checkbox',
        checked: !!hidden,
        click: (item) => {
          appConfig.startup = { ...appConfig.startup, launchHidden: item.checked };
          saveConfig(appConfig);
        },
      },
      {
        label: '开机自启',
        type: 'checkbox',
        checked: appConfig.startup?.autoLaunch === true,
        click: (item) => { setAutoLaunch(item.checked); },
      },
      { type: 'separator' },
      { label: '检查更新', click: () => { showWindow(); updater?.check().catch((e) => log('update check failed:', e.message)); } },
      { label: '复制局域网 HTTP 地址', click: copyLanHttp },
      { label: '退出', click: () => { quitting = true; app.quit(); } },
    ]));
  };

  // Left-click toggles foreground (single click shows window).
  tray.on('click', showWindow);
  rebuildMenu();
  updateTray();
}

/** Copy the LAN HTTP URL (without any token; D-02: no secrets in URLs/clipboard). */
function copyLanHttp() {
  let lanIp = '127.0.0.1';
  try {
    const objs = os.networkInterfaces();
    for (const name of Object.keys(objs)) {
      for (const addr of objs[name] || []) {
        if (addr.family === 'IPv4' && !addr.internal) { lanIp = addr.address; break; }
      }
      if (lanIp !== '127.0.0.1') break;
    }
  } catch (e) {}
  const url = `http://${lanIp}:9383/`;
  clipboard.writeText(url);
  log('Tray: LAN URL copied:', url);
}

/**
 * Apply the OS-level auto-launch setting.
 *   Windows: login item with `--hidden` argument.
 *   macOS:   login item + openAsHidden (args are not supported by macOS login items).
 */
function applyAutoLaunch() {
  if (!adapter.capabilities().features.autoLaunch) return;
  const { autoLaunch = false, launchHidden = true } = appConfig.startup || {};
  try {
    if (process.platform === 'darwin') {
      app.setLoginItemSettings({
        openAtLogin: !!autoLaunch,
        openAsHidden: !!launchHidden,
      });
    } else {
      app.setLoginItemSettings({
        openAtLogin: !!autoLaunch,
        args: launchHidden ? ['--hidden'] : [],
      });
    }
    log('Auto-launch:', autoLaunch ? 'enabled' : 'disabled', 'hidden:', launchHidden);
  } catch (e) {
    log('Auto-launch error:', e.message);
  }
}

function setAutoLaunch(enabled) {
  appConfig.startup = { ...appConfig.startup, autoLaunch: !!enabled };
  saveConfig(appConfig);
  applyAutoLaunch();
  log('Auto-launch set to', appConfig.startup.autoLaunch);
}

// ── ADB status polling (realtime device list broadcast to UI) ──────
/** Snapshot ADB devices (reuse parsing from control commands). */
let cachedAdbPath = null;
let adbPathCheckedAt = 0;
let adbStatusTimer = null; // 兜底轮询定时器(tracker 不可用时)
let adbTracker = null;     // adb server host:track-devices 长连接
let adbTrackerStarted = false;
/** findAdbPath() result cached for 30s — it runs a sync `where adb` + a
 *  log line; calling it every second from the poller would block the event
 *  loop and flood the log. */
function cachedFindAdbPath() {
  const now = Date.now();
  if (!cachedAdbPath || now - adbPathCheckedAt > 30000) {
    cachedAdbPath = findAdbPath();
    adbPathCheckedAt = now;
  }
  return cachedAdbPath;
}

/** Run adb with an argument array (no shell interpolation). */
function runAdbArgs(args, timeoutMs = 10000) {
  return new Promise((resolve) => {
    let proc;
    try {
      proc = spawn(cachedFindAdbPath(), args, { windowsHide: true });
    } catch (e) {
      resolve({ code: -1, stdout: '', stderr: e.message });
      return;
    }
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      try { proc.kill(); } catch (e) { /* ignore */ }
      resolve({ code: -1, stdout, stderr: stderr + (stderr ? '\n' : '') + 'timeout' });
    }, timeoutMs);
    proc.stdout.on('data', (d) => { stdout += d.toString(); });
    proc.stderr.on('data', (d) => { stderr += d.toString(); });
    proc.on('error', (e) => { clearTimeout(timer); resolve({ code: -1, stdout, stderr: e.message }); });
    proc.on('close', (code) => { clearTimeout(timer); resolve({ code, stdout, stderr }); });
  });
}

/** Like runAdbArgs but keeps stdout as a Buffer (screenshots / binary payloads). */
function runAdbBuffer(args, timeoutMs = 10000) {
  return new Promise((resolve) => {
    let proc;
    try {
      proc = spawn(cachedFindAdbPath(), args, { windowsHide: true });
    } catch (e) {
      resolve({ code: -1, stdout: Buffer.alloc(0), stderr: e.message });
      return;
    }
    const chunks = [];
    let stderr = '';
    const timer = setTimeout(() => {
      try { proc.kill(); } catch (e) { /* ignore */ }
      resolve({ code: -1, stdout: Buffer.concat(chunks), stderr: stderr + (stderr ? '\n' : '') + 'timeout' });
    }, timeoutMs);
    proc.stdout.on('data', (d) => { chunks.push(d); });
    proc.stderr.on('data', (d) => { stderr += d.toString(); });
    proc.on('error', (e) => { clearTimeout(timer); resolve({ code: -1, stdout: Buffer.concat(chunks), stderr: e.message }); });
    proc.on('close', (code) => { clearTimeout(timer); resolve({ code, stdout: Buffer.concat(chunks), stderr }); });
  });
}

/** 把一份设备列表落到 lastAdbStatus;集合/状态变化时才向渲染层推送。 */
let adbStatusSeq = 0; // tracker/快照每次写入自增,用于丢弃过期的快照结果
function applyAdbDevices(devices) {
  adbStatusSeq += 1;
  const prevKey = JSON.stringify(lastAdbStatus.map(d => d.id + '/' + d.state));
  const newKey = JSON.stringify(devices.map(d => d.id + '/' + d.state));
  const changed = newKey !== prevKey;
  lastAdbStatus = devices;
  if (changed) {
    updateTray();
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('adb:status-changed', devices);
    }
  }
  return devices;
}

/** 轮询快照(兜底 + adb:getStatus 用)。
 *  force=true: 即使 tracker 长连接在线也真跑一次 adb devices -l。
 *  Android 页会 3s 调一次,用来兜底 tracker 长连接僵死/漏推的情况。 */
async function pollAdbStatus(force = false) {
  // tracker 长连接在线时以它为准:避免 UI 挂载时的一次快照轮询
  // 用更旧/不同来源的结果覆盖刚推来的设备列表。
  if (adbTracker && adbTracker.connected && !force) return lastAdbStatus;
  try {
    const { execFile } = require('child_process');
    const adbPath = cachedFindAdbPath();
    const seqAtStart = adbStatusSeq;
    const devices = await new Promise((resolve) => {
      execFile(adbPath, ['devices', '-l'], { timeout: 8000 }, (err, stdout) => {
        // 查询失败时不要当成"设备全没了":保留上一次列表,避免 adb 短暂
        // 卡顿/重启时把 UI 清空、把已开会话误标成断开。
        if (err) return resolve(null);
        resolve(parseAdbDeviceLines(stdout));
      });
    });
    if (!devices) return lastAdbStatus;
    // 轮询期间 tracker 已推来更新 → 丢弃本次快照,以推送结果为准
    if (adbTracker && adbTracker.connected && adbStatusSeq !== seqAtStart) return lastAdbStatus;
    return applyAdbDevices(devices);
  } catch (e) { return []; }
}

/** 兜底轮询:仅在 tracker 连不上 / 断开期间启用。 */
function startAdbPolling() {
  if (adbStatusTimer) return;
  pollAdbStatus(); // immediate first snapshot
  // 1s 一轮:adb devices -l 很轻(实测 ~120ms),设备数也少;只在设备集合/
  // 状态变化时才向渲染层推送,所以提高频率不会带来 UI 抖动。
  adbStatusTimer = setInterval(() => pollAdbStatus(), 1000);
}

function stopAdbPolling() {
  if (adbStatusTimer) { clearInterval(adbStatusTimer); adbStatusTimer = null; }
}

/**
 * 启动 adb 设备状态监听:
 *   1) 优先 host:track-devices-l 长连接(adb server 主动推送,插拔即时可见);
 *   2) 连不上 / 中途断开 → 自动 1s 轮询兜底;
 *   3) tracker 重连成功 → 自动停轮询;
 *   4) 两种 track 命令都被拒(老 server)→ 永久轮询。
 * 支持 ADB_SERVER_SOCKET=tcp:host:port(与 adb 官方环境变量一致)。
 */
function startAdbTracker() {
  if (adbTrackerStarted) return;
  adbTrackerStarted = true;
  const addr = parseServerSocket(process.env.ADB_SERVER_SOCKET) || { host: '127.0.0.1', port: 5037 };
  adbTracker = new AdbTracker({
    host: addr.host,
    port: addr.port,
    log,
    onConnect: () => {
      log('[ADB] track-devices connected ' + addr.host + ':' + addr.port);
      stopAdbPolling(); // 长连接已恢复,停掉兜底轮询
    },
    onDevices: (devices) => {
      stopAdbPolling();
      applyAdbDevices(devices);
    },
    onError: (e) => {
      log('[ADB] tracker: ' + ((e && e.message) || e));
      startAdbPolling(); // 断开/连不上期间用轮询兜底
    },
    onFatal: (e) => {
      log('[ADB] tracker unsupported, fallback to polling: ' + ((e && e.message) || e));
      try { if (adbTracker) adbTracker.stop(); } catch (err) { /* ignore */ }
      adbTracker = null;
      adbTrackerStarted = false; // 不再重试 tracker
      startAdbPolling();
    },
  });
  adbTracker.start();
}

function stopAdbTracker() {
  adbTrackerStarted = false;
  if (adbTracker) { try { adbTracker.stop(); } catch (e) { /* ignore */ } adbTracker = null; }
  stopAdbPolling();
}

// ── UI 缩放:Electron 原生页面缩放 ───────────────────────────────────
// 之前是渲染层给根容器加 CSS `zoom`,但 vh/百分比不随缩放补偿:缩放 80% 时
// 容器只画到窗口的 80%(底部留空、内容看着"跑到中间"),120% 时底部被裁掉。
// 改成 webContents.setZoomFactor():布局视口按比例缩小/放大,100vh 永远等于
// 可见高度,fixed 弹层也跟着缩放,行为与浏览器 Ctrl+± 一致。
function uiZoomFactor() {
  const pct = appConfig.ui && typeof appConfig.ui.zoom === 'number' ? appConfig.ui.zoom : 100;
  return Math.min(2, Math.max(0.5, pct / 100));
}

function applyUiZoom(webContents) {
  try {
    if (webContents && !webContents.isDestroyed()) webContents.setZoomFactor(uiZoomFactor());
  } catch (e) { log('applyUiZoom error:', e.message); }
}

function createWindow() {
  // Clear debug log on startup
  try { writePrivateFile(debugLogFile, '', 'utf8'); } catch (e) {}

  log('Creating window');
  // 平台差异（mac 原生红绿灯 / Windows 无边框）由适配器提供
  const platformWindowOptions = adapter.windowOptions();

  mainWindow = new BrowserWindow({
    width: 1200, height: 800, minWidth: 900, minHeight: 600,
    ...platformWindowOptions,
    backgroundColor: '#1e1e1e',
    icon: path.join(__dirname, '../assets/app-icon.png'),
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true },
  });

  // 恢复上次的 UI 缩放(原生页面缩放);load 完成后再设一次,防止被导航重置
  applyUiZoom(mainWindow.webContents);
  mainWindow.webContents.on('did-finish-load', () => applyUiZoom(mainWindow.webContents));

  // 全屏状态同步到渲染层：macOS 全屏时标题栏/红绿灯由系统隐藏，
  // 自绘标题栏需要收起（否则顶部会留下 34px 横条和 84px 空洞）。
  const sendFullScreenState = (value) => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    try { mainWindow.webContents.send('window:fullScreen', !!value); } catch (e) { /* ignore */ }
  };
  mainWindow.on('enter-full-screen', () => sendFullScreenState(true));
  mainWindow.on('leave-full-screen', () => sendFullScreenState(false));

  // Background mode: launched with --hidden (auto-launch) → start without
  // showing the window; the tray keeps the app alive and clickable.
  // macOS login items do not pass args, so also honor wasOpenedAtLogin + launchHidden.
  let openedAtLogin = false;
  try { openedAtLogin = app.getLoginItemSettings().wasOpenedAtLogin === true; } catch (e) { /* ignore */ }
  const startHidden = process.argv.includes('--hidden')
    || (process.platform === 'darwin' && openedAtLogin && appConfig.startup?.launchHidden !== false);
  mainWindow.once('ready-to-show', () => {
    if (!startHidden) {
      mainWindow.show();
      mainWindow.focus();
    } else {
      log('Background mode: window kept hidden (--hidden)');
    }
  });

  // Close → hide to tray instead of quitting (background service keeps
  // WebBridge / Control API / MCP alive). Only a real app.quit() (tray Exit,
  // File→Exit) actually terminates the process. `startup.minimizeToTray:false`
  // opts out and lets the close button quit the app.
  mainWindow.on('close', (e) => {
    const minimizeToTray = !appConfig.startup || appConfig.startup.minimizeToTray !== false;
    log(`Window close requested (quitting=${quitting}, minimizeToTray=${minimizeToTray})`);
    if (quitting) return;
    if (!minimizeToTray) {
      quitting = true;
      app.quit();
      return;
    }
    e.preventDefault();
    // 全屏时先退出全屏再隐藏，否则下次唤起会停留在全屏 Space（GitHub Desktop 同款处理）
    if (mainWindow.isFullScreen()) {
      mainWindow.once('leave-full-screen', () => {
        if (mainWindow && !quitting) mainWindow.hide();
        log('Window hidden to tray (left fullscreen)');
      });
      mainWindow.setFullScreen(false);
    } else {
      mainWindow.hide();
      log('Window hidden to tray');
    }
  });

  log('NODE_ENV:', process.env.NODE_ENV);
  log('Loading from:', path.join(__dirname, '../dist-electron/index.html'));
  if (process.env.NODE_ENV === 'development') {
    mainWindow.loadURL('http://localhost:5173');
    mainWindow.webContents.openDevTools();
  } else {
    mainWindow.loadFile(path.join(__dirname, '../dist-electron/index.html'));
  }

  mainWindow.webContents.on('crashed', () => { log('Renderer crashed'); });
  mainWindow.webContents.on('render-process-gone', (_, details) => { log('Renderer process gone:', details.reason, details.exitCode); });
  mainWindow.webContents.on('console-message', (_, level, msg) => { log('[Renderer console]', level, msg); });
  mainWindow.on('closed', () => { log('Window closed'); mainWindow = null; });
  log('Window created');
}

// ============================================================
// Native macOS application menu
// ============================================================
/** 唤出窗口并切到 Settings(供 ⌘, 与 Dock 菜单使用) */
function showSettingsTab() {
  if (!mainWindow) createWindow();
  if (!mainWindow) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
  mainWindow.webContents.send('window:switchTab', 'settings');
}

/**
 * macOS 使用系统菜单栏；Windows/Linux 继续用窗口内的自绘菜单，
 * 因此这里在非 darwin 平台直接移除默认菜单（避免重复的快捷键）。
 */
function buildApplicationMenu() {
  // 只有声明了原生菜单的平台（macOS）才安装；其他平台继续用窗口内菜单
  if (adapter.capabilities().window.menu !== 'native') {
    Menu.setApplicationMenu(null);
    return;
  }

  const template = buildDarwinMenuTemplate({
    appName: 'SeeleLink',
    onOpenSettings: showSettingsTab,
    onOpenExternal: (url) => shell.openExternal(url),
    showDevTools: process.env.NODE_ENV === 'development',
  });

  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}


// ============================================================
// Control API Server (TCP, dynamic start/stop)
// ============================================================
let controlServer = null;

// Rate limiting: track requests per socket connection
const rateLimitWindow = 60 * 1000; // 1 minute window
const rateLimitMax = 500; // max requests per window per socket
const rateLimitPerSocket = new WeakMap(); // socket -> { count, resetTime }

// Also track per IP as fallback for non-localhost scenarios
const rateLimitPerIP = new Map(); // IP -> { count, resetTime }

function checkRateLimit(socket, ip) {
  const now = Date.now();

  // Per-socket rate limiting (works for localhost)
  let socketEntry = rateLimitPerSocket.get(socket);
  if (!socketEntry || now > socketEntry.resetTime) {
    socketEntry = { count: 0, resetTime: now + rateLimitWindow };
    rateLimitPerSocket.set(socket, socketEntry);
  }
  socketEntry.count++;
  if (socketEntry.count > rateLimitMax) return false;

  // Per-IP rate limiting (backup for non-localhost)
  if (ip !== '127.0.0.1' && ip !== '::1') {
    let ipEntry = rateLimitPerIP.get(ip);
    if (!ipEntry || now > ipEntry.resetTime) {
      ipEntry = { count: 0, resetTime: now + rateLimitWindow };
      rateLimitPerIP.set(ip, ipEntry);
    }
    ipEntry.count++;
    if (ipEntry.count > rateLimitMax * 10) return false;
  }

  return true;
}

// Cleanup expired rate limit entries every minute
setInterval(() => {
  const now = Date.now();
  for (const [ip, entry] of rateLimitPerIP) {
    if (now > entry.resetTime) {
      rateLimitPerIP.delete(ip);
    }
  }
}, 60000);

function startControlServer(cfg) {
  if (controlServer) {
    try { controlServer.close(); } catch (e) {}
    controlServer = null;
  }
  if (!cfg || !cfg.enabled) { log('Control API: disabled'); return; }

  // The Control API has no authentication. Binding it to a non-loopback
  // address gives every LAN host full control (adb, files, automation), so
  // require an explicit opt-in for that dangerous configuration.
  const bind = validateControlApiBindConfig(cfg, process.env);
  if (!bind.allowed) {
    log('Control API: refusing to bind:', bind.error);
    return;
  }
  const controlHost = bind.host;
  const controlPort = bind.port;

  const server = net.createServer(async (socket) => {
    const remoteAddr = socket.remoteAddress;
    const remote = !isLoopbackAddress(remoteAddr);
    log('Control API: client connected from', remoteAddr, remote ? '(remote, unauthenticated)' : '(loopback)');
    let buffer = '';
    const MAX_BUFFER = 100 * 1024 * 1024; // 100MB max (needed for screenshot capture responses)
    socket.on('data', async (data) => {
      // Rate limit check per socket (works for localhost)
      if (!checkRateLimit(socket, remoteAddr)) {
        try { socket.write(JSON.stringify({ ok: false, error: 'rate limit exceeded' }) + '\n'); } catch (e) {}
        return;
      }

      buffer += data.toString();
      if (buffer.length > MAX_BUFFER) {
        buffer = '';
        socket.write(JSON.stringify({ ok: false, error: 'request too large' }) + '\n');
        return;
      }
      const lines = buffer.split('\n');
      buffer = lines.pop();
      for (const line of lines) {
        if (!line.trim()) continue;
        try {
          const req = JSON.parse(line);
          const result = await handleControlCommand(req, { channel: 'tcp', remote });
          // 归一化"双 ok":内层命令返回 {ok:false,error} 时,外层必须也是 ok:false,
          // 否则 AI 只看外层会误判成功。
          if (result && typeof result === 'object' && result.ok === false) {
            try { socket.write(JSON.stringify({ ok: false, error: result.error || 'command failed' }) + '\n'); } catch (e) {}
          } else {
            try { socket.write(JSON.stringify({ ok: true, result }) + '\n'); } catch (e) {}
          }
        } catch (e) {
          try { socket.write(JSON.stringify({ ok: false, error: e.message }) + '\n'); } catch (e2) {}
        }
      }
    });
    socket.on('error', (e) => { log('Control API: socket error:', e.message); });
    socket.on('close', () => { log('Control API: client disconnected'); rateLimitPerSocket.delete(socket); });
  });

  server.on('error', (e) => { log('Control API server error:', e.message); });
  server.listen(controlPort, controlHost, () => {
    log('Control API server listening on ' + controlHost + ':' + controlPort + (bind.remote ? ' (REMOTE: unauthenticated)' : ' (loopback, unauthenticated)'));
  });
  controlServer = server;
}

function stopControlServer() {
  if (controlServer) {
    try { controlServer.close(); } catch (e) {}
    controlServer = null;
    log('Control API server stopped');
  }
}

// ============================================================
// WebBridge Server (WebSocket relay for browser clients)
// ============================================================
let webBridgeServer = null;

// Track active WebSocket connections and their sessions
const webBridgeClients = new Map(); // clientId -> { ws, ip, sessions: Set, connections: Set }
let webBridgeClientIdCounter = 1;

// Session tracking for multi-user support
const webBridgeSessions = new Map(); // sessionId -> { ownerId, type, connId, viewers: Set }

// Track which WebBridge client owns which connection: connId -> clientId
const webBridgeOwnedConnections = new Map(); // connId -> clientId

// R5/R2-05: in-flight WebBridge connect attempts. Each connect gets a unique
// token so stale async completions/rollbacks can prove they still own the
// attempt before touching connection maps or ownership.
let webBridgeConnectTokenSeq = 0;
const webBridgeConnectAttempts = new Map(); // connId -> { token, clientId, connId, cancelled, cancel }

// Send data to a specific WebBridge client
function sendToWebBridgeClient(clientId, type, data) {
  const client = webBridgeClients.get(clientId);
  if (client && client.ws.readyState === 1) {
    client.ws.send(JSON.stringify({ type, ...data }));
  }
}

// Send data to all relevant WebBridge clients for a given connId
function sendToWebBridgeByConnId(connId, dataType, payload) {
  const clientId = webBridgeOwnedConnections.get(connId);
  if (clientId) {
    sendToWebBridgeClient(clientId, dataType, { connId, data: payload });
  }
}

/** Remember which WebBridge client owns a connection (for data routing + cleanup).
 *  R2-05: never overwrite ownership already held by another client. */
function trackWebBridgeConnection(clientId, connId) {
  if (!clientId || !connId) return false;
  const existingOwner = webBridgeOwnedConnections.get(connId);
  if (existingOwner !== undefined && existingOwner !== clientId) return false;
  webBridgeOwnedConnections.set(connId, clientId);
  const client = webBridgeClients.get(clientId);
  if (client) client.connections.add(connId);
  return true;
}

/** F0-10: release ownership from every disconnect/close/error path.
 *  R2-05/R4: when clientId is given, only release if that client still owns
 *  the reservation (rollback-safe against stale close/error paths). */
function releaseWebBridgeOwnership(connId) {
  const clientId = arguments.length > 1 ? arguments[1] : undefined;
  if (!connId) return;
  const ownerId = webBridgeOwnedConnections.get(connId);
  if (ownerId === undefined) return;
  if (clientId !== undefined && ownerId !== clientId) return;
  webBridgeOwnedConnections.delete(connId);
  const client = webBridgeClients.get(ownerId);
  if (client && client.connections) client.connections.delete(connId);
}

/** R2-05/R4: atomic claim — checks conflicts and writes the owner in the same
 *  synchronous step, so concurrent async connects cannot both pass. Callers
 *  must release the reservation on connect failure/timeout. */
function checkWebBridgeConnectionAvailable(connId, clientId) {
  const active = new Set();
  for (const map of [cmdConnections, psConnections, sshConnections, serialConnections, wsConnections, androidConnections]) {
    for (const k of map.keys()) active.add(k);
  }
  if (ftpOps && ftpOps.sessions) {
    for (const k of ftpOps.sessions.keys()) active.add(k);
  }
  const claim = claimConnection({
    connId,
    clientId,
    ownedByClient: webBridgeOwnedConnections,
    activeConnections: active,
  });
  if (!claim.allowed) return claim;
  const client = webBridgeClients.get(clientId);
  if (client && client.connections) client.connections.add(connId);
  const attempt = {
    token: ++webBridgeConnectTokenSeq,
    clientId,
    connId,
    cancelled: false,
    cancel: null,
  };
  webBridgeConnectAttempts.set(connId, attempt);
  return { allowed: true, error: null, token: attempt.token, attempt };
}

/** R5: true only while this exact connect attempt still owns the reservation. */
function isWebBridgeConnectCurrent(clientId, connId, token) {
  if (token === undefined) return webBridgeOwnedConnections.get(connId) === clientId;
  const attempt = webBridgeConnectAttempts.get(connId);
  return !!attempt
    && attempt.token === token
    && attempt.clientId === clientId
    && !attempt.cancelled
    && webBridgeOwnedConnections.get(connId) === clientId;
}

/** R2-05/R4/R5: after an async connect completes, confirm this attempt (token,
 *  not just connId) still owns the reservation; cleanup may have cancelled it
 *  or another client may have claimed the connId. */
function finalizeWebBridgeConnection(clientId, connId, token) {
  if (!isWebBridgeConnectCurrent(clientId, connId, token)) return false;
  const attempt = webBridgeConnectAttempts.get(connId);
  // R6: retain the finalized token generation until disconnect/cleanup/release
  // so an older attempt's late rollback/close cannot release a newer
  // same-client reconnect's ownership (token mismatch).
  if (attempt && attempt.token === token) attempt.finalized = true;
  return webBridgeOwnedConnections.get(connId) === clientId;
}

/** R5: rollback only if this token still owns the attempt/ownership; a stale
 *  attempt must never release a newer client's reservation or connection. */
function releaseWebBridgeConnect(clientId, connId, token) {
  const result = releaseClaimIfCurrent({
    connId,
    clientId,
    token,
    ownedByClient: webBridgeOwnedConnections,
    attempts: webBridgeConnectAttempts,
  });
  if (result.released) {
    const client = webBridgeClients.get(clientId);
    if (client && client.connections) client.connections.delete(connId);
  }
}

/** R5: cancel an in-flight connect attempt for a disconnecting client. */
function cancelWebBridgeConnectAttempt(clientId, connId) {
  const attempt = webBridgeConnectAttempts.get(connId);
  if (!attempt || attempt.clientId !== clientId) return;
  attempt.cancelled = true;
  if (typeof attempt.cancel === 'function') {
    try { attempt.cancel(); } catch (e) { /* ignore */ }
  }
  if (webBridgeConnectAttempts.get(connId) === attempt) {
    webBridgeConnectAttempts.delete(connId);
  }
}

/** R2-05: reject a deviceId that another client already owns or that is bound
 *  to an active Android connection (duplicate device connect would otherwise
 *  let a second client hijack android:stream:* ownership). */
function checkWebBridgeDeviceAvailable(deviceId, clientId) {
  if (!deviceId) return { allowed: false, error: 'deviceId required' };
  const owner = webBridgeOwnedConnections.get(deviceId);
  if (owner !== undefined && owner !== clientId) {
    return { allowed: false, error: 'device already owned by another client: ' + deviceId };
  }
  for (const [existingConnId, info] of androidConnections) {
    if (info && info.deviceId === deviceId) {
      return { allowed: false, error: 'device already connected: ' + deviceId + ' (connId ' + existingConnId + ')' };
    }
  }
  return { allowed: true, error: null };
}

// Tear down all connections owned by a WebBridge client (called on abrupt
// disconnect so pty processes / sockets / connection slots don't leak)
function cleanupWebBridgeClientConnections(clientId) {
  const client = webBridgeClients.get(clientId);
  if (!client || !client.connections || client.connections.size === 0) return;
  const count = client.connections.size;
  for (const connId of Array.from(client.connections)) {
    try {
      // R5: mark/cancel in-flight async connects first so their late
      // completions/rollbacks cannot touch a newer client's connection.
      cancelWebBridgeConnectAttempt(clientId, connId);
      const owner = webBridgeOwnedConnections.get(connId);
      // Only tear down active maps that are still owned by this client; a
      // stale client.connections entry must not delete a newer owner's map.
      if (owner === clientId) {
        if (cmdConnections.has(connId)) {
          const conn = cmdConnections.get(connId);
          try { conn.pty.kill(); } catch (e) {}
          if (conn.logId) closeSessionLog(conn.logId);
          cmdConnections.delete(connId);
        }
        if (psConnections.has(connId)) {
          const conn = psConnections.get(connId);
          try { conn.pty.kill(); } catch (e) {}
          if (conn.logId) closeSessionLog(conn.logId);
          psConnections.delete(connId);
        }
        if (sshConnections.has(connId)) {
          const sshConn = sshConnections.get(connId);
          try { sshConn.client.end(); } catch (e) {}
          sshConnections.delete(connId);
        }
        if (serialConnections.has(connId)) disconnectSerialByConnId(connId, undefined, clientId);
        if (wsConnections.has(connId)) disconnectWebSocket(connId, undefined, clientId);
        if (androidConnections.has(connId)) androidConnections.delete(connId);
        if (ftpOps && ftpOps.sessions && ftpOps.sessions.has(connId)) {
          try { ftpOps.disconnect(connId); } catch (e) { /* ignore */ }
        }
      }
      releaseWebBridgeOwnership(connId, clientId);
    } catch (e) {
      log('WebBridge: cleanup error for', connId, ':', e.message);
    }
  }
  client.connections.clear();
  log('WebBridge: cleaned up', count, 'owned connections for client', clientId);
}

// Broadcast connection changes to all WebBridge clients and Electron renderer
function broadcastConnectionsChanged() {
  const conns = loadConnectionsPublic();
  log('[Broadcast] connections:changed to', webBridgeClients.size, 'clients, mainWindow:', !!mainWindow, '- total conns:', conns.length);
  // Notify all WebBridge clients
  for (const [clientId, client] of webBridgeClients) {
    if (client.ws.readyState === 1) {
      client.ws.send(JSON.stringify({ type: 'connections:changed' }));
    }
  }
  // Notify Electron renderer (if any)
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('connections:changed');
  }
}

/** 主导航页切换推送:Electron 渲染进程 + 所有 WebBridge 客户端 */
function broadcastSwitchTab(tab) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('window:switchTab', tab);
  }
  for (const [, client] of webBridgeClients) {
    if (client.ws.readyState === 1) {
      client.ws.send(JSON.stringify({ type: 'window:switchTab', tab }));
    }
  }
}

let webBridgeHttpServer = null;

function startWebBridgeServer(cfg) {
  if (webBridgeServer) {
    try { webBridgeServer.close(); } catch (e) {}
    webBridgeServer = null;
  }
  if (webBridgeHttpServer) {
    try { webBridgeHttpServer.close(); } catch (e) {}
    webBridgeHttpServer = null;
  }
  if (!cfg || !cfg.enabled) { log('WebBridge: disabled'); return Promise.resolve(false); }

  // C-01: loopback by default. Non-loopback requires explicit opt-in AND a
  // strong token (and should use TLS via webBridge.tls {cert,key} or a tunnel).
  // A-03: the token must be available from the OS keychain (no plaintext fallback).
  const runtimePolicy = getWebBridgeRuntimePolicy(cfg);
  if (runtimePolicy.tokenError) {
    log('WebBridge: refusing to start:', runtimePolicy.tokenError);
    return Promise.resolve(false);
  }
  if (!runtimePolicy.token) {
    log('WebBridge: refusing to start: token not configured');
    return Promise.resolve(false);
  }
  const bind = runtimePolicy.bind;
  if (!bind.allowed) {
    log('WebBridge: refusing to start:', bind.error);
    return Promise.resolve(false);
  }
  const host = bind.host;
  const port = bind.port;

  return new Promise((resolve) => {
    let settled = false;
    const settle = (ok) => { if (!settled) { settled = true; resolve(ok); } };

    const attachConnectionHandler = (wss) => {
      wss.on('connection', (ws, req) => {
        const clientId = webBridgeClientIdCounter++;
        const ip = req.socket.remoteAddress || 'unknown';
        log('WebBridge: client connected from', ip, 'id:', clientId);

        webBridgeClients.set(clientId, { ws, ip, sessions: new Set(), connections: new Set(), authenticated: false });

        ws.on('message', async (data) => {
          try {
            const msg = JSON.parse(data.toString());
            await handleWebBridgeMessage(clientId, msg, ws);
          } catch (e) {
            log('WebBridge: message error:', e.message);
            ws.send(JSON.stringify({ type: 'error', error: e.message }));
          }
        });

        ws.on('close', () => {
          log('WebBridge: client disconnected', clientId);
          // Release connections owned by this client (pty slots, ssh, serial...)
          cleanupWebBridgeClientConnections(clientId);
          // Clean up client sessions
          const client = webBridgeClients.get(clientId);
          if (client) {
            for (const sessionId of client.sessions) {
              const session = webBridgeSessions.get(sessionId);
              if (session) {
                session.viewers.delete(clientId);
                if (session.ownerId === clientId) {
                  // Owner left, notify viewers or close session
                  for (const viewerId of session.viewers) {
                    const viewer = webBridgeClients.get(viewerId);
                    if (viewer && viewer.ws.readyState === 1) {
                      viewer.ws.send(JSON.stringify({
                        type: 'session:owner_left',
                        sessionId,
                        connId: session.connId,
                      }));
                    }
                  }
                  webBridgeSessions.delete(sessionId);
                }
              }
            }
            webBridgeClients.delete(clientId);
          }
        });

        ws.on('error', (e) => {
          log('WebBridge: socket error:', e.message);
        });
      });
    };

    const onListenError = (e) => {
      log('WebBridge server error:', e.message);
      if (webBridgeServer) {
        try { webBridgeServer.close(); } catch (err) { /* ignore */ }
        webBridgeServer = null;
      }
      if (webBridgeHttpServer) {
        try { webBridgeHttpServer.close(); } catch (err) { /* ignore */ }
        webBridgeHttpServer = null;
      }
      settle(false);
    };

    if (bind.tls) {
      try {
        const https = require('https');
        const key = fs.readFileSync(cfg.tls.key);
        const cert = fs.readFileSync(cfg.tls.cert);
        webBridgeHttpServer = https.createServer({ key, cert });
      } catch (e) {
        log('WebBridge TLS config error:', e.message);
        settle(false);
        return;
      }
      webBridgeServer = new WebSocketServer({ server: webBridgeHttpServer });
      attachConnectionHandler(webBridgeServer);
      webBridgeServer.on('error', onListenError);
      webBridgeHttpServer.once('error', onListenError);
      webBridgeHttpServer.listen(port, host, () => {
        log('WebBridge server listening on wss://' + host + ':' + port);
        settle(true);
      });
    } else {
      webBridgeServer = new WebSocketServer({ host, port });
      attachConnectionHandler(webBridgeServer);
      webBridgeServer.on('error', onListenError);
      webBridgeServer.on('listening', () => {
        log('WebBridge server listening on ws://' + host + ':' + port + (bind.remote ? ' (REMOTE: explicit opt-in)' : ' (loopback)'));
        settle(true);
      });
    }
  });
}

function stopWebBridgeServer() {
  if (webBridgeServer) {
    try { webBridgeServer.close(); } catch (e) {}
    webBridgeServer = null;
    log('WebBridge server stopped');
  }
  if (webBridgeHttpServer) {
    try { webBridgeHttpServer.close(); } catch (e) {}
    webBridgeHttpServer = null;
  }
}

function generateToken() {
  return crypto.randomBytes(32).toString('hex');
}

/**
 * Resolve the WebBridge token from the OS keychain and evaluate bind policy
 * using the plaintext token (never the encrypted blob). Returns { bind, token }.
 */
function getWebBridgeRuntimePolicy(cfg = appConfig.webBridge || {}) {
  const tokenRes = cfg.tokenUnavailable
    ? { ok: false, error: 'WebBridge token unavailable: OS keychain migration failed; set a new token' }
    : getStoredSecretResult(cfg.token, 'WebBridge token');
  const token = tokenRes.ok ? tokenRes.value : '';
  const bind = validateWebBridgeBindConfig({ ...cfg, token }, process.env);
  return { bind, token, tokenError: tokenRes.ok ? null : tokenRes.error };
}

/** Public WebBridge config snapshot shared by IPC and WebBridge invoke. */
function getWebBridgePublicConfig() {
  const cfg = appConfig.webBridge || {};
  const { bind, tokenError } = getWebBridgeRuntimePolicy(cfg);
  const connectedIps = [];
  for (const [, client] of webBridgeClients) {
    if (client.authenticated) connectedIps.push(client.ip);
  }
  const nets = os.networkInterfaces();
  let lanIp = '127.0.0.1';
  for (const name of Object.keys(nets)) {
    for (const net of nets[name]) {
      if (net.family === 'IPv4' && !net.internal) {
        lanIp = net.address;
        break;
      }
    }
    if (lanIp !== '127.0.0.1') break;
  }
  return {
    enabled: cfg.enabled ?? true,
    // D-02: never return the token through config queries; hasToken only.
    hasToken: !!(cfg.token || cfg.tokenUnavailable),
    tokenSet: !!(cfg.token || cfg.tokenUnavailable),
    port: cfg.port || 9382,
    host: bind.host || cfg.host || DEFAULT_WEB_BRIDGE_CONFIG.host,
    allowRemote: cfg.allowRemote === true,
    remote: !!(bind.allowed && bind.remote),
    loopbackOnly: !(bind.allowed && bind.remote),
    listening: !!webBridgeServer,
    bindError: bind.allowed ? null : bind.error,
    tokenError: tokenError || null,
    connectedIps,
    lanIp,
  };
}

// ── Web UI HTTP Server (for browser access) ──────────────────────────────────
let webUIServer = null;

function startWebUIServer(port = 9383, host = '127.0.0.1') {
  if (webUIServer) {
    try { webUIServer.close(); } catch (e) {}
  }

  const distPath = path.join(__dirname, '..', 'dist-electron');

  webUIServer = http.createServer((req, res) => {
    let urlPath = req.url.split('?')[0];

    // Default to index.html
    if (urlPath === '/' || urlPath === '') {
      urlPath = '/index.html';
    }

    const filePath = path.join(distPath, urlPath);

    // Security: prevent directory traversal
    if (!filePath.startsWith(distPath)) {
      res.writeHead(403);
      res.end('Forbidden');
      return;
    }

    try {
      if (fs.existsSync(filePath)) {
        const ext = path.extname(filePath).toLowerCase();
        const mimeTypes = {
          '.html': 'text/html',
          '.js': 'application/javascript',
          '.css': 'text/css',
          '.json': 'application/json',
          '.png': 'image/png',
          '.jpg': 'image/jpeg',
          '.ico': 'image/x-icon',
          '.svg': 'image/svg+xml',
          '.woff': 'font/woff',
          '.woff2': 'font/woff2',
        };
        const contentType = mimeTypes[ext] || 'application/octet-stream';
        const content = fs.readFileSync(filePath);
        res.writeHead(200, { 'Content-Type': contentType });
        res.end(content);
      } else {
        // Fallback to index.html (SPA routing)
        const indexPath = path.join(distPath, 'index.html');
        if (fs.existsSync(indexPath)) {
          const content = fs.readFileSync(indexPath);
          res.writeHead(200, { 'Content-Type': 'text/html' });
          res.end(content);
        } else {
          res.writeHead(404);
          res.end('Web UI not found. Run: npm run build');
        }
      }
    } catch (e) {
      res.writeHead(500);
      res.end('Server error: ' + e.message);
    }
  });

  webUIServer.on('error', (e) => {
    log('Web UI server error:', e.message);
  });

  webUIServer.listen(port, host, () => {
    log(`Web UI server listening on http://${host}:${port}`);
    log(`Open http://localhost:${port} in your browser to access SeeleLink`);
  });
}

function stopWebUIServer() {
  if (webUIServer) {
    try { webUIServer.close(); } catch (e) {}
    webUIServer = null;
    log('Web UI server stopped');
  }
}

// WebBridge 危险命令黑名单由 control-policy.cjs 统一维护（含 serial:release
// 等高危/仅本地命令）；这里保留常量引用以兼容既有日志与检查。
const WEB_BRIDGE_DENIED_CONTROL = WEB_BRIDGE_DENIED_ACTIONS;

// Handle WebBridge invoke commands - route to appropriate connection handlers
async function handleWebBridgeInvoke(clientId, action, data, ws) {
  const { connId, cmd, ...rest } = data || {};

  // Deny high-risk/local-only commands and enforce per-connection ownership
  // before any explicit case (so explicit `app:quit` / `serial:disconnect`
  // cannot bypass the policy).
  const authz = authorizeWebBridgeInvoke({
    action,
    cmd,
    data: data || (connId ? { connId } : null),
    clientId,
    ownedByClient: webBridgeOwnedConnections,
  });
  if (!authz.allowed) {
    log('WebBridge: denied action via invoke:', action, '-', authz.error);
    return { ok: false, error: authz.error };
  }

  // WebBridge is a public control path: apply the same OS-level automation
  // gate as TCP/IPC/MCP so macOS cannot be bypassed from a browser client.
  // (handleControlCommand also gates, but this makes the public path explicit
  // and keeps the behavior stable if the delegation changes.)
  if (AUTOMATION_CONTROL_COMMANDS.has(action) && !automationGate().allowed) {
    return { ok: false, error: AUTOMATION_UNSUPPORTED_ERROR };
  }

  try {
    switch (action) {
      // CMD/Bash
      case 'cmd:connect': {
        const claim = checkWebBridgeConnectionAvailable(connId, clientId);
        if (!claim.allowed) return { ok: false, error: claim.error };
        let cmdEntry = null;
        try {
          const result = await connectCMD(connId, {
            guard: () => isWebBridgeConnectCurrent(clientId, connId, claim.token),
            onEntry: (e) => { cmdEntry = e; },
          });
          if (result === 'connected') {
            if (!finalizeWebBridgeConnection(clientId, connId, claim.token) || !trackWebBridgeConnection(clientId, connId)) {
              if (cmdEntry && cmdConnections.get(connId) === cmdEntry) {
                try { disconnectCMD(connId, cmdEntry, clientId); } catch (e) {}
              }
              releaseWebBridgeConnect(clientId, connId, claim.token);
              return { ok: false, error: 'connection ownership lost: ' + connId };
            }
            return result;
          }
          releaseWebBridgeConnect(clientId, connId, claim.token);
          return result;
        } catch (e) {
          if (cmdEntry && cmdConnections.get(connId) === cmdEntry) {
            try { disconnectCMD(connId, cmdEntry, clientId); } catch (e2) {}
          }
          releaseWebBridgeConnect(clientId, connId, claim.token);
          return { ok: false, error: (e && e.message) || String(e) };
        }
      }
      case 'cmd:disconnect':
        cancelWebBridgeConnectAttempt(clientId, connId);
        if (cmdConnections.has(connId)) {
          try { cmdConnections.get(connId).pty.kill(); } catch (e) {}
          cmdConnections.delete(connId);
        }
        releaseWebBridgeOwnership(connId);
        return 'disconnected';
      case 'cmd:ready':
        return 'ready';
      case 'cmd:execute':
        const cmdConn = cmdConnections.get(connId);
        if (cmdConn && cmdConn.pty) {
          cmdConn.pty.write(cmd);
          return 'executed';
        }
        return 'not connected';
      case 'cmd:resize': {
        const cConn = cmdConnections.get(connId);
        if (cConn && cConn.pty && typeof cConn.pty.resize === 'function') {
          try { cConn.pty.resize(rest.cols, rest.rows); return 'resized'; } catch (e) { return { error: e.message }; }
        }
        return 'not connected';
      }

      // PowerShell
      case 'ps:connect': {
        const claim = checkWebBridgeConnectionAvailable(connId, clientId);
        if (!claim.allowed) return { ok: false, error: claim.error };
        let psEntry = null;
        try {
          const result = await connectPowerShell(connId, {
            guard: () => isWebBridgeConnectCurrent(clientId, connId, claim.token),
            onEntry: (e) => { psEntry = e; },
          });
          if (result === 'connected') {
            if (!finalizeWebBridgeConnection(clientId, connId, claim.token) || !trackWebBridgeConnection(clientId, connId)) {
              if (psEntry && psConnections.get(connId) === psEntry) {
                try { disconnectPowerShell(connId, psEntry, clientId); } catch (e) {}
              }
              releaseWebBridgeConnect(clientId, connId, claim.token);
              return { ok: false, error: 'connection ownership lost: ' + connId };
            }
            return result;
          }
          releaseWebBridgeConnect(clientId, connId, claim.token);
          return result;
        } catch (e) {
          if (psEntry && psConnections.get(connId) === psEntry) {
            try { disconnectPowerShell(connId, psEntry, clientId); } catch (e2) {}
          }
          releaseWebBridgeConnect(clientId, connId, claim.token);
          return { ok: false, error: (e && e.message) || String(e) };
        }
      }
      case 'ps:disconnect': {
        cancelWebBridgeConnectAttempt(clientId, connId);
        const result = disconnectPowerShell(connId);
        releaseWebBridgeOwnership(connId);
        return result;
      }
      case 'ps:execute':
        const psConn = psConnections.get(connId);
        if (psConn && psConn.pty) {
          psConn.pty.write(cmd);  // No \r: client already sends \n with the command
          return 'executed';
        }
        return 'not connected';
      case 'ps:resize': {
        const pc = psConnections.get(connId);
        if (pc && pc.pty && typeof pc.pty.resize === 'function') {
          try { pc.pty.resize(rest.cols, rest.rows); return 'resized'; } catch (e) { return { error: e.message }; }
        }
        return 'not connected';
      }

      // SSH
      case 'ssh:connect': {
        const claim = checkWebBridgeConnectionAvailable(connId, clientId);
        if (!claim.allowed) return { ok: false, error: claim.error };
        try {
          return await new Promise((resolve) => {
            const pw = resolveSavedConnectionPassword(rest.connectionId || rest.savedConnectionId, rest.password);
            if (!pw.ok) { releaseWebBridgeConnect(clientId, connId, claim.token); resolve({ error: pw.error }); return; }
            const { Client } = require('ssh2');
            const client = new Client();
            let entry = null;
            const fail = (message) => {
              if (entry && sshConnections.get(connId) === entry) sshConnections.delete(connId);
              releaseWebBridgeConnect(clientId, connId, claim.token);
              resolve({ error: message });
            };
            client.on('ready', () => {
              client.shell((err, stream) => {
                if (err) { fail(err.message); return; }
                if (!finalizeWebBridgeConnection(clientId, connId, claim.token)) {
                  try { if (typeof stream.close === 'function') stream.close(); } catch (e) {}
                  try { client.end(); } catch (e) {}
                  releaseWebBridgeConnect(clientId, connId, claim.token);
                  resolve({ error: 'connection ownership lost: ' + connId });
                  return;
                }
                stream.on('data', (data) => {
                  if (webBridgeOwnedConnections.get(connId) !== clientId) return;
                  sendToWebBridgeByConnId(connId, 'data', data.toString());
                });
                stream.stderr.on('data', (data) => {
                  if (webBridgeOwnedConnections.get(connId) !== clientId) return;
                  sendToWebBridgeByConnId(connId, 'data', data.toString());
                });
                stream.on('close', () => {
                  if (entry && sshConnections.get(connId) === entry) sshConnections.delete(connId);
                  releaseWebBridgeConnect(clientId, connId, claim.token);
                });
                entry = { client, stream };
                sshConnections.set(connId, entry);
                if (!trackWebBridgeConnection(clientId, connId)) {
                  try { if (typeof stream.close === 'function') stream.close(); } catch (e) {}
                  try { client.end(); } catch (e) {}
                  fail('connection ownership lost: ' + connId);
                  return;
                }
                resolve('connected');
              });
            });
            client.on('error', (err) => { fail(err.message); });
            try {
              client.connect({ host: rest.host, port: rest.port || 22, username: rest.username, password: pw.password, readyTimeout: 20000 });
            } catch (e) { fail((e && e.message) || String(e)); }
          });
        } catch (e) {
          releaseWebBridgeConnect(clientId, connId, claim.token);
          return { ok: false, error: (e && e.message) || String(e) };
        }
      }
      case 'ssh:disconnect':
        cancelWebBridgeConnectAttempt(clientId, connId);
        const sshConn = sshConnections.get(connId);
        if (sshConn) { try { sshConn.client.end(); } catch (e) {} sshConnections.delete(connId); }
        releaseWebBridgeOwnership(connId);
        return 'disconnected';
      case 'ssh:execute':
        const sshStream = sshConnections.get(connId);
        if (sshStream && sshStream.stream) {
          sshStream.stream.write(cmd);  // No \r: client already sends \n with the command
          return 'executed';
        }
        return 'not connected';
      case 'ssh:resize': {
        const sc = sshConnections.get(connId);
        if (sc && sc.stream && typeof sc.stream.setWindow === 'function') {
          try { sc.stream.setWindow(Number(rest.rows) || 24, Number(rest.cols) || 80, 0, 0); return 'resized'; } catch (e) { return { error: e.message }; }
        }
        return 'not connected';
      }

      // Serial
      case 'serial:list':
        // 复用 handleControlCommand 的实现;此前直接调用不存在的 listSerialPorts 导致
        // 浏览器模式拉串口列表必抛 ReferenceError
        return handleControlCommand({ cmd: 'serial:list', args: [] });
      case 'serial:connect': {
        const request = normalizeSerialRequest({ ...rest, connId });
        if (!request.ok) {
          return {
            ok: false,
            code: request.code || 'INVALID_REQUEST',
            error: request.error,
            ...(request.reason ? { reason: request.reason } : {}),
          };
        }
        const claim = checkWebBridgeConnectionAvailable(connId, clientId);
        if (!claim.allowed) return { ok: false, error: claim.error };
        let serialEntry = null;
        const rollbackSerial = () => {
          if (serialEntry && serialConnections.get(connId) === serialEntry) {
            try { disconnectSerialByConnId(connId, serialEntry, clientId); } catch (e) {}
          }
          releaseWebBridgeConnect(clientId, connId, claim.token);
        };
        try {
          const result = await connectSerialFromRequest(connId, request, {
            guard: () => isWebBridgeConnectCurrent(clientId, connId, claim.token),
            onEntry: (e) => { serialEntry = e; },
          });
          if (result.message === 'connected') {
            if (!finalizeWebBridgeConnection(clientId, connId, claim.token) || !trackWebBridgeConnection(clientId, connId)) {
              rollbackSerial();
              return { ok: false, error: 'connection ownership lost: ' + connId };
            }
            return result.message;
          }
          releaseWebBridgeConnect(clientId, connId, claim.token);
          return result.message;
        } catch (e) {
          rollbackSerial();
          return { ok: false, error: (e && e.message) || String(e) };
        }
      }
      case 'serial:disconnect': {
        cancelWebBridgeConnectAttempt(clientId, connId);
        const r = disconnectSerialByConnId(connId);
        releaseWebBridgeOwnership(connId);
        return r;
      }
      case 'serial:execute': {
        const res = await writeSerialData(connId, rest.data);
        if (!res.ok) {
          if (res.code === 'NOT_CONNECTED') return 'not connected';
          return { ok: false, error: res.error, code: res.code };
        }
        return 'executed';
      }

      // WebSocket
      case 'ws:connect': {
        const claim = checkWebBridgeConnectionAvailable(connId, clientId);
        if (!claim.allowed) return { ok: false, error: claim.error };
        let wsEntry = null;
        const rollbackWs = () => {
          if (wsEntry && wsConnections.get(connId) === wsEntry) {
            try { disconnectWebSocket(connId, wsEntry, clientId); } catch (e) {}
          }
          releaseWebBridgeConnect(clientId, connId, claim.token);
        };
        try {
          const r = await connectWebSocket(connId, rest.url, undefined, {
            guard: () => isWebBridgeConnectCurrent(clientId, connId, claim.token),
            onEntry: (e) => { wsEntry = e; },
          });
          if (r === 'connected') {
            if (!finalizeWebBridgeConnection(clientId, connId, claim.token) || !trackWebBridgeConnection(clientId, connId)) {
              rollbackWs();
              return { ok: false, error: 'connection ownership lost: ' + connId };
            }
            return r;
          }
          releaseWebBridgeConnect(clientId, connId, claim.token);
          return r;
        } catch (e) {
          rollbackWs();
          return { ok: false, error: (e && e.message) || String(e) };
        }
      }
      case 'ws:disconnect': {
        cancelWebBridgeConnectAttempt(clientId, connId);
        const r = disconnectWebSocket(connId);
        releaseWebBridgeOwnership(connId);
        return r;
      }
      case 'ws:send':
        const wsConn = wsConnections.get(connId);
        if (wsConn && wsConn.ws && wsConn.ws.readyState === 1) {
          wsConn.ws.send(rest.data);
          return 'sent';
        }
        return 'not connected';

      // Android
      case 'android:devices':
        // Reuse the Control-API implementation (devices enumeration + state).
        return await handleControlCommand({ cmd: 'android:devices', args: [] });
      case 'android:connect': {
        const requestedDeviceId = sanitizeDeviceId(rest.deviceId);
        if (!requestedDeviceId) return { ok: false, error: 'device ID required' };
        const deviceClaim = checkWebBridgeDeviceAvailable(requestedDeviceId, clientId);
        if (!deviceClaim.allowed) return { ok: false, error: deviceClaim.error };
        const claim = checkWebBridgeConnectionAvailable(connId, clientId);
        if (!claim.allowed) return { ok: false, error: claim.error };
        let androidEntry = null;
        const rollbackAndroid = () => {
          if (androidEntry && androidConnections.get(connId) === androidEntry) androidConnections.delete(connId);
          releaseWebBridgeConnect(clientId, connId, claim.token);
        };
        try {
          // Reuse the Control-API implementation (sanitizes deviceId, verifies
          // get-state, records the connection in androidConnections).
          const r = await handleControlCommand(
            { cmd: 'android:connect', args: [{ connId, deviceId: requestedDeviceId }] },
            { onAndroidEntry: (entry) => { androidEntry = entry; } },
          );
          if (!r || !r.ok) {
            rollbackAndroid();
            return r || { ok: false, error: 'android connect failed' };
          }
          const boundDeviceId = r.deviceId || requestedDeviceId;
          if (!finalizeWebBridgeConnection(clientId, connId, claim.token)) {
            rollbackAndroid();
            return { ok: false, error: 'connection ownership lost: ' + connId };
          }
          // Stream actions are addressed by deviceId; bind it to this client too.
          // trackWebBridgeConnection refuses to steal another client's owner.
          if (!trackWebBridgeConnection(clientId, boundDeviceId)) {
            rollbackAndroid();
            return { ok: false, error: 'device already owned by another client: ' + boundDeviceId };
          }
          if (!trackWebBridgeConnection(clientId, connId)) {
            releaseWebBridgeOwnership(boundDeviceId, clientId);
            rollbackAndroid();
            return { ok: false, error: 'connection already owned by another client: ' + connId };
          }
          return r;
        } catch (e) {
          rollbackAndroid();
          return { ok: false, error: (e && e.message) || String(e) };
        }
      }
      case 'android:disconnect': {
        cancelWebBridgeConnectAttempt(clientId, connId);
        const androidConn = androidConnections.get(connId);
        const boundDeviceId = androidConn && androidConn.deviceId;
        const r = await handleControlCommand({ cmd: 'android:disconnect', args: [{ connId }] });
        releaseWebBridgeOwnership(connId);
        if (boundDeviceId) releaseWebBridgeOwnership(boundDeviceId);
        return r;
      }
      case 'android:scanNetwork': {
        // WebBridge sends either { options: {...} } or the options object directly.
        const options = (data && typeof data === 'object' && data.options && typeof data.options === 'object')
          ? data.options
          : (data && typeof data === 'object' ? data : {});
        // F0-07: implicit /24 scanning is disabled; targetIp or explicit
        // allowSubnetScan:true is required inside scanAndroidNetwork.
        return scanAndroidNetwork(options);
      }
      case 'android:stream:start':
      case 'android:stream:stop':
      case 'android:stream:status':
      case 'android:stream:bootstrap':
        return await handleControlCommand({ cmd: action, args: [data || {}] });
      case 'android:stream:control':
        // 高频输入事件: 立即返回, 不阻塞 invoke 响应
        handleControlCommand({ cmd: action, args: [data || {}] }).catch(() => {});
        return { ok: true };

      // App info
      case 'app:getInfo': {
        const nets = os.networkInterfaces();
        let lanIp = '127.0.0.1';
        for (const name of Object.keys(nets)) {
          for (const net of nets[name]) {
            if (net.family === 'IPv4' && !net.internal) {
              lanIp = net.address;
              break;
            }
          }
          if (lanIp !== '127.0.0.1') break;
        }
        return {
          version: app.getVersion(),
          webBridgeClients: webBridgeClients.size,
          webBridgeEnabled: true,
          lanIp: lanIp,
          webUiPort: 9383,
          webBridgePort: 9382,
        };
      }

      // ADB Bridge — delegate to adbBridgeOps (registered from ./adb-bridge.cjs)
      case 'adb-bridge:status':
        return await adbBridgeOps.status();
      case 'adb-bridge:start-server':
        return await adbBridgeOps.startServer();
      case 'adb-bridge:start':
        return await adbBridgeOps.startTunnel(rest);
      case 'adb-bridge:stop':
        return adbBridgeOps.stopTunnel();
      case 'adb-bridge:tunnel-status':
        return await adbBridgeOps.tunnelStatus();

      // FTP — delegate to ftpOps (registered from ./ftp-ipc.cjs)
      case 'ftp:connect': {
        // R2-05: connId was destructured out of `rest`; use the local connId.
        const claim = checkWebBridgeConnectionAvailable(connId, clientId);
        if (!claim.allowed) return { ok: false, error: claim.error };
        if (claim.attempt) {
          // R5: allow a newer owner to connect after this client disconnects
          // while the old FTP login is still in flight.
          claim.attempt.cancel = () => {
            try { ftpOps.cancelPendingConnect(connId, claim.token); } catch (e) { /* ignore */ }
          };
        }
        const ftpData = { ...(data || {}), connId };
        if ((ftpData.password === undefined || ftpData.password === '') && ftpData.connectionId) {
          const pw = resolveSavedConnectionPassword(ftpData.connectionId, ftpData.password);
          if (!pw.ok) {
            releaseWebBridgeConnect(clientId, connId, claim.token);
            return { ok: false, error: pw.error };
          }
          ftpData.password = pw.password;
        }
        let ftpEntry = null;
        const rollbackFtp = () => {
          if (ftpEntry && ftpOps.sessions && ftpOps.sessions.get(connId) === ftpEntry) {
            try { ftpOps.disconnect(connId, ftpEntry); } catch (e) {}
          }
          releaseWebBridgeConnect(clientId, connId, claim.token);
        };
        try {
          const r = await ftpOps.connect(connId, ftpData, {
            token: claim.token,
            guard: () => isWebBridgeConnectCurrent(clientId, connId, claim.token),
            onEntry: (e) => { ftpEntry = e; },
          });
          if (r && r.ok) {
            if (!finalizeWebBridgeConnection(clientId, connId, claim.token) || !trackWebBridgeConnection(clientId, connId)) {
              rollbackFtp();
              return { ok: false, error: 'connection ownership lost: ' + connId };
            }
            return r;
          }
          releaseWebBridgeConnect(clientId, connId, claim.token);
          return r || { ok: false, error: 'ftp connect failed' };
        } catch (e) {
          rollbackFtp();
          return { ok: false, error: (e && e.message) || String(e) };
        }
      }
      case 'ftp:list':
        return await ftpOps.list(connId, rest.dir);
      case 'ftp:pwd':
        return await ftpOps.pwd(connId);
      case 'ftp:cwd':
        return await ftpOps.cwd(connId, rest.dir);
      case 'ftp:mkdir':
        return await ftpOps.mkdir(connId, rest.dir);
      case 'ftp:delete':
        return await ftpOps.del(connId, rest.path);
      case 'ftp:upload':
        return await ftpOps.upload(connId, rest.localPath, rest.remoteDir);
      case 'ftp:download':
        return await ftpOps.download(connId, rest.remotePath, rest.localDir, rest.expectedSize, rest.transferId);
      case 'ftp:cancel': {
        // R2-05: ftp:cancel is connection-scoped (authorizeWebBridgeInvoke
        // checked connId ownership) and the transfer must belong to that same
        // owned connection; a transferId alone is never enough.
        const transfer = ftpOps.activeTransfers && ftpOps.activeTransfers.get(rest.transferId);
        if (!transfer) return { ok: false, error: 'transfer not found' };
        if (transfer.connId !== connId) {
          return { ok: false, error: 'transfer not owned by this connection' };
        }
        return ftpOps.cancel(rest.transferId, connId);
      }
      case 'ftp:disconnect': {
        cancelWebBridgeConnectAttempt(clientId, connId);
        const r = ftpOps.disconnect(connId);
        releaseWebBridgeOwnership(connId);
        return r;
      }
      case 'shell:showItemInFolder':
        try {
          shell.showItemInFolder(String(rest.targetPath || ''));
          return { ok: true };
        } catch (e) { return { ok: false, error: e.message }; }

      // Operation presets — delegate to presetOps (registered from ./presets.cjs)
      case 'presets:list':
        return await presetOps.list();
      case 'presets:get':
        return await presetOps.get(rest && rest.id);

      // Log sessions — delegate to logSessionOps (registered from ./log-session.cjs)
      case 'log-session:start':
        return await logSessionOps.startLogcat(data && data.connId, data);
      case 'log-session:stop':
        return logSessionOps.stopLogcat(data && data.connId);
      case 'log-session:list':
        return logSessionOps.list();
      case 'log-session:cleanup':
        return logSessionOps.cleanup();
      case 'log-session:delete':
        return logSessionOps.delSession(rest && rest.device, rest && rest.session);
      case 'log-session:open':
        return logSessionOps.openSession(rest && rest.device, rest && rest.session);
      case 'log-session:config':
        return logSessionOps.getSetConfig(data);

      // Startup / background-mode config (remote agent can toggle auto-launch)
      case 'startup:getConfig': {
        const cfg = appConfig.startup || {};
        return {
          autoLaunch: readAutoLaunchState(),
          launchHidden: cfg.launchHidden !== false,
          minimizeToTray: cfg.minimizeToTray !== false,
        };
      }
      case 'startup:setConfig': {
        const next = (data && typeof data === 'object') ? data : {};
        const cfg = { ...appConfig.startup, ...next };
        appConfig.startup = cfg;
        saveConfig(appConfig);
        if (adapter.capabilities().features.autoLaunch
            && (typeof next.autoLaunch === 'boolean' || next.launchHidden !== undefined)) {
          const wantAutoLaunch = typeof next.autoLaunch === 'boolean' ? next.autoLaunch : (appConfig.startup.autoLaunch === true);
          try {
            if (process.platform === 'darwin') {
              app.setLoginItemSettings({ openAtLogin: wantAutoLaunch, openAsHidden: cfg.launchHidden !== false });
            } else {
              app.setLoginItemSettings({ openAtLogin: wantAutoLaunch, args: cfg.launchHidden !== false ? ['--hidden'] : [] });
            }
          } catch (e) { log('startup:setConfig auto-launch error:', e.message); }
        }
        return {
          autoLaunch: readAutoLaunchState(),
          launchHidden: cfg.launchHidden !== false,
          minimizeToTray: cfg.minimizeToTray !== false,
        };
      }

      // ADB status snapshot (realtime device list)
      case 'adb:getStatus':
        return await pollAdbStatus(true);

      // Real exit (remote agent can stop the background service)
      case 'app:quit':
        quitting = true;
        app.quit();
        return 'quitting';

      // Connection management
      case 'loadConnections':
        log('[WebBridge] loadConnections called');
        return loadConnectionsPublic();
      case 'saveConnection':
        log('[WebBridge] saveConnection called with:', JSON.stringify(redactConnForLog(data && data.conn)));
        if (data && data.conn) {
          const conns = upsertConnection(loadStoredConnections(), data.conn);
          try {
            saveConnections(conns);
          } catch (e) {
            return { ok: false, error: e.message };
          }
          broadcastConnectionsChanged();  // Notify all clients
          return 'saved';
        }
        return 'invalid data';
      case 'deleteConnection':
        if (data && data.id) {
          const conns = loadStoredConnections().filter(c => c.id !== data.id);
          try {
            saveConnections(conns);
          } catch (e) {
            return { ok: false, error: e.message };
          }
          broadcastConnectionsChanged();  // Notify all clients
          return 'deleted';
        }
        return 'invalid id';

      // WebBridge config
      case 'webBridge:getConfig':
        return getWebBridgePublicConfig();
      case 'webBridge:setEnabled': {
        // IPC: data is the boolean directly; WebBridge: data is wrapped in object
        const enabled = (typeof data === 'boolean') ? data : (data && typeof data.enabled === 'boolean' ? data.enabled : null);
        if (enabled === null) return { ok: false, error: 'enabled boolean required' };
        if (!appConfig.webBridge) appConfig.webBridge = {};
        appConfig.webBridge.enabled = enabled;
        saveConfig(appConfig);
        if (enabled) {
          const started = await startWebBridgeServer(appConfig.webBridge);
          return started ? { ok: true } : { ok: false, error: getWebBridgeRuntimePolicy(appConfig.webBridge).bind.error || 'WebBridge failed to start' };
        }
        stopWebBridgeServer();
        return { ok: true };
      }
      case 'webBridge:regenerateToken': {
        const newToken = generateToken();
        const setRes = setWebBridgeToken(newToken);
        if (!setRes.ok) return { ok: false, error: setRes.error };
        saveConfig(appConfig);
        // Explicit one-time reveal: the new token is returned to the caller.
        return newToken;
      }
      case 'webBridge:setToken': {
        const t = (typeof data === 'string') ? data : (data && typeof data.token === 'string' ? data.token : null);
        if (!t || t.length < 8) return { ok: false, error: 'Token must be at least 8 characters' };
        if (!appConfig.webBridge) appConfig.webBridge = {};
        const tokenBind = validateWebBridgeBindConfig({ ...appConfig.webBridge, token: t }, process.env);
        if (!tokenBind.allowed && tokenBind.remote) {
          return { ok: false, error: tokenBind.error };
        }
        const setRes = setWebBridgeToken(t);
        if (!setRes.ok) return { ok: false, error: setRes.error };
        saveConfig(appConfig);
        return { ok: true };
      }

      // Control commands - delegate to handleControlCommand
      default:
        if (isWebBridgeActionDenied(action)) {
          log('WebBridge: denied control command via invoke:', action);
          return { ok: false, error: 'command denied over WebBridge: ' + action };
        }
        return handleControlCommand({ cmd: action, args: [data] }, {
          channel: 'webbridge',
          clientId,
          ownedByClient: webBridgeOwnedConnections,
        });
    }
  } catch (e) {
    log('WebBridge invoke error:', e.message);
    return { error: e.message };
  }
}

async function handleWebBridgeMessage(clientId, msg, ws) {
  const { type, action, sessionId, data } = msg;
  const client = webBridgeClients.get(clientId);

  // Rate limit (复用 Control API 的限流器;局域网客户端同样受限)
  if (!checkRateLimit(ws, client ? client.ip : null)) {
    try { ws.send(JSON.stringify({ type: 'error', error: 'rate limit exceeded' })); } catch (e) {}
    return;
  }

  // Auth gate: require valid token on first message
  if (!client.authenticated) {
    const tokenRes = getWebBridgeTokenResult();
    const token = tokenRes.ok ? tokenRes.value : '';
    if (!tokenRes.ok) log('WebBridge: token unavailable:', tokenRes.error);
    if (type === 'auth' && token && timingSafeEqualString(msg.token, token)) {
      client.authenticated = true;
      log('WebBridge: client authenticated, id:', clientId);
      ws.send(JSON.stringify({ type: 'connected', clientId }));
    } else {
      log('WebBridge: auth failed from client', clientId);
      ws.send(JSON.stringify({ type: 'error', error: 'Invalid token' }));
      ws.close();
    }
    return;
  }

  switch (type) {
    case 'invoke': {
      // Route invoke messages to appropriate handlers
      const result = await handleWebBridgeInvoke(clientId, action, data, ws);
      ws.send(JSON.stringify({ type: 'response', id: msg.id, result }));
      break;
    }

    case 'session:join': {
      // Join an existing session (viewer mode)
      const session = webBridgeSessions.get(sessionId);
      if (!session) {
        ws.send(JSON.stringify({ type: 'error', error: 'Session not found' }));
        return;
      }
      session.viewers.add(clientId);
      client.sessions.add(sessionId);
      ws.send(JSON.stringify({
        type: 'session:joined',
        sessionId,
        connId: session.connId,
        mode: 'viewer',
      }));
      // Notify owner
      const owner = webBridgeClients.get(session.ownerId);
      if (owner && owner.ws.readyState === 1) {
        owner.ws.send(JSON.stringify({
          type: 'session:viewer_joined',
          sessionId,
          viewerId: clientId,
        }));
      }
      break;
    }

    case 'session:leave': {
      const session = webBridgeSessions.get(sessionId);
      if (session) {
        session.viewers.delete(clientId);
        client.sessions.delete(sessionId);
        // Notify owner
        const owner = webBridgeClients.get(session.ownerId);
        if (owner && owner.ws.readyState === 1) {
          owner.ws.send(JSON.stringify({
            type: 'session:viewer_left',
            sessionId,
            viewerId: clientId,
          }));
        }
      }
      break;
    }

    case 'session:create': {
      // Create a new session (owner mode)
      // First, we need to execute the actual connection through IPC
      // For now, just create the session tracking
      const newSessionId = sessionId || `session-${Date.now()}`;
      webBridgeSessions.set(newSessionId, {
        ownerId: clientId,
        type: data?.type || 'unknown',
        connId: data?.connId,
        viewers: new Set(),
      });
      client.sessions.add(newSessionId);
      ws.send(JSON.stringify({
        type: 'session:created',
        sessionId: newSessionId,
        connId: data?.connId,
        mode: 'owner',
      }));
      break;
    }

    case 'data': {
      // Forward data to session (for sessions this client owns)
      for (const sid of client.sessions) {
        const session = webBridgeSessions.get(sid);
        if (session && session.ownerId === clientId) {
          // Broadcast to all viewers
          for (const viewerId of session.viewers) {
            const viewer = webBridgeClients.get(viewerId);
            if (viewer && viewer.ws.readyState === 1) {
              viewer.ws.send(JSON.stringify({
                type: 'data',
                sessionId: sid,
                data,
              }));
            }
          }
        }
      }
      break;
    }

    default:
      ws.send(JSON.stringify({ type: 'error', error: 'Unknown message type' }));
  }
}

// Helper to broadcast data to all viewers of a session
function broadcastToSession(sessionId, data) {
  const session = webBridgeSessions.get(sessionId);
  if (!session) return;

  // Send to owner
  const owner = webBridgeClients.get(session.ownerId);
  if (owner && owner.ws.readyState === 1) {
    owner.ws.send(JSON.stringify({ type: 'data', sessionId, data }));
  }

  // Send to viewers
  for (const viewerId of session.viewers) {
    const viewer = webBridgeClients.get(viewerId);
    if (viewer && viewer.ws.readyState === 1) {
      viewer.ws.send(JSON.stringify({ type: 'data', sessionId, data }));
    }
  }
}

function findAvailablePort(host, startPort, callback) {
  if (startPort > 65535) { callback(null); return; }
  const server = net.createServer();
  server.listen(startPort, host, () => {
    const port = server.address().port;
    server.close(() => callback(port));
  });
  server.on('error', () => {
    findAvailablePort(host, startPort + 1, callback);
  });
}

// ============================================================
// ============================================================
// MCP Server (HTTP + SSE, native implementation)
// ============================================================
let mcpHttpServer = null;
let mcpServer = null;
let mcpSseClients = new Map(); // sessionId -> response
const mcpRequestIdCounter = { value: 1 };

function sendSseEvent(res, event) {
  if (!res || res.writableEnded) return;
  try {
    res.write('event: message\n');
    res.write('data: ' + JSON.stringify(event) + '\n\n');
  } catch (e) {}
}

function buildMcpTools() {
  return [
    {
      name: 'list_connections',
      description: 'List all active SeeleLink connections',
      inputSchema: { type: 'object', properties: {} },
    },
    {
      name: 'ps_connect',
      description: 'Connect to PowerShell',
      inputSchema: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Connection ID' },
        },
        required: ['id'],
      },
    },
    {
      name: 'ps_execute',
      description: 'Execute a PowerShell command',
      inputSchema: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Connection ID' },
          command: { type: 'string', description: 'PowerShell command' },
        },
        required: ['id', 'command'],
      },
    },
    {
      name: 'ps_disconnect',
      description: 'Disconnect PowerShell session',
      inputSchema: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Connection ID' },
        },
        required: ['id'],
      },
    },
    {
      name: 'cmd_connect',
      description: 'Connect to the local shell (Git Bash on Windows, zsh/bash on macOS/Linux)',
      inputSchema: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Connection ID' },
        },
        required: ['id'],
      },
    },
    {
      name: 'cmd_execute',
      description: 'Execute a CMD command',
      inputSchema: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Connection ID' },
          command: { type: 'string', description: 'CMD command' },
        },
        required: ['id', 'command'],
      },
    },
    {
      name: 'cmd_disconnect',
      description: 'Disconnect CMD session',
      inputSchema: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Connection ID' },
        },
        required: ['id'],
      },
    },
    {
      name: 'ssh_connect',
      description: 'Connect to SSH server',
      inputSchema: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Connection ID' },
          host: { type: 'string', description: 'SSH host' },
          port: { type: 'number', description: 'SSH port', default: 22 },
          username: { type: 'string', description: 'Username' },
          password: { type: 'string', description: 'Password (optional when connectionId refers to a saved connection in the OS keychain)' },
          connectionId: { type: 'string', description: 'Saved connection id; main resolves the stored password from the OS keychain' },
        },
        required: ['id', 'host', 'username'],
      },
    },
    {
      name: 'ssh_execute',
      description: 'Execute a SSH command',
      inputSchema: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Connection ID' },
          command: { type: 'string', description: 'Command to execute' },
        },
        required: ['id', 'command'],
      },
    },
    {
      name: 'ssh_disconnect',
      description: 'Disconnect SSH session',
      inputSchema: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Connection ID' },
        },
        required: ['id'],
      },
    },
    {
      name: 'serial_list',
      description: 'List available serial ports',
      inputSchema: { type: 'object', properties: {} },
    },
    {
      name: 'serial_connect',
      description: 'Connect to a local serial port (default transport=local), a tailnet raw TCP serial bridge (transport=tcp), or a SeeleLink Device Agent on the tailnet (transport=agent, HTTP/WS port default 9400). Only 100.64.0.0/10 or MagicDNS *.ts.net targets are allowed; tokens come from the OS keychain (Authorization header only).',
      inputSchema: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Connection ID' },
          transport: { type: 'string', enum: ['local', 'tcp', 'agent'], description: 'Transport (default: local)' },
          port: { type: 'string', description: 'Local serial port path (e.g. COM3, /dev/cu.usbserial-1); legacy field, optional for network transports when host+tcpPort are given' },
          host: { type: 'string', description: 'Tailnet peer host for transport=tcp/agent (100.64.0.0/10 or *.ts.net)' },
          tcpPort: { type: 'number', description: 'TCP port for transport=tcp/agent (1-65535; default 9400 for agent)' },
          device: { type: 'string', description: 'Remote serial device path on the agent host (transport=agent, e.g. /dev/ttyUSB0); defaults to the first allowlisted port reported by the agent' },
          baudRate: { type: 'number', description: 'Baud rate', default: 115200 },
          tls: { type: 'boolean', description: 'Use TLS (https/wss) for transport=agent (default false; WireGuard already encrypts tailnet traffic)' },
          reconnect: { type: 'boolean', description: 'Auto-reconnect with exponential backoff for network transports (default true)' },
          allowProbe: { type: 'boolean', description: 'Explicit opt-in to write auto-baud probe bytes when baudRate=auto (default false; also settings.serial.autoProbe)' },
        },
        required: ['id'],
      },
    },
    {
      name: 'serial_status',
      description: 'Get structured serial connection status (state machine idle/connecting/ready/reconnecting/closed/error, transport, endpoint, device, reconnect/lastError; never includes tokens)',
      inputSchema: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Optional connection ID filter' },
        },
      },
    },
    {
      name: 'serial_send',
      description: 'Send data to serial port',
      inputSchema: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Connection ID' },
          data: { type: 'string', description: 'Data to send' },
          newline: { type: 'boolean', description: 'Append newline', default: false },
        },
        required: ['id', 'data'],
      },
    },
    {
      name: 'serial_disconnect',
      description: 'Disconnect serial port',
      inputSchema: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Connection ID' },
        },
        required: ['id'],
      },
    },
    // ── Window Automation ──────────────────────────────────────────────
    {
      name: 'window_capture',
      description: 'Capture a screenshot of the SeeleLink window. Returns a base64-encoded PNG image.',
      inputSchema: { type: 'object', properties: {} },
    },
    {
      name: 'window_get_bounds',
      description: 'Get the SeeleLink window position and size on screen.',
      inputSchema: { type: 'object', properties: {} },
    },
    {
      name: 'window_click',
      description: 'Simulate a mouse click at window-relative coordinates (0,0 = top-left of title bar).',
      inputSchema: {
        type: 'object',
        properties: {
          x: { type: 'number', description: 'X coordinate (window-relative)' },
          y: { type: 'number', description: 'Y coordinate (window-relative)' },
          button: { type: 'string', enum: ['left', 'right'], description: 'Mouse button (default: left)' },
        },
        required: ['x', 'y'],
      },
    },
    {
      name: 'window_move_mouse',
      description: 'Move the mouse cursor to window-relative coordinates without clicking.',
      inputSchema: {
        type: 'object',
        properties: {
          x: { type: 'number', description: 'X coordinate (window-relative)' },
          y: { type: 'number', description: 'Y coordinate (window-relative)' },
        },
        required: ['x', 'y'],
      },
    },
    {
      name: 'window_send_keys',
      description: 'Send keyboard input. Supports keys: A-Z, 0-9, Enter, Tab, Escape, ArrowUp/Down/Left/Right, Backspace, Delete, F1-F12, and Ctrl+/Shift+/Alt+ modifier combinations.',
      inputSchema: {
        type: 'object',
        properties: {
          keys: {
            type: 'array',
            items: { type: 'string' },
            description: 'Array of key names, e.g. ["Enter"] or ["Ctrl","a"]',
          },
        },
        required: ['keys'],
      },
    },
    // ── Window Capture Config ──────────────────────────────────────────
    {
      name: 'window_capture_get_config',
      description: 'Get current window capture mode (auto/foreground/gdi)',
      inputSchema: { type: 'object', properties: {} },
    },
    {
      name: 'window_capture_set_config',
      description: 'Set window capture mode: auto (page capture with GDI fallback), foreground (bring to front first), gdi (full-screen crop)',
      inputSchema: {
        type: 'object',
        properties: {
          mode: { type: 'string', enum: ['auto', 'foreground', 'gdi'], description: 'Capture mode' },
        },
        required: ['mode'],
      },
    },
    // ── WebSocket ───────────────────────────────────────────────────────
    {
      name: 'ws_connect',
      description: 'Connect to a WebSocket server',
      inputSchema: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Connection ID' },
          url: { type: 'string', description: 'WebSocket server URL (e.g. ws://host:port)' },
        },
        required: ['id', 'url'],
      },
    },
    {
      name: 'ws_send',
      description: 'Send a message over a WebSocket connection',
      inputSchema: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Connection ID' },
          data: { type: 'string', description: 'Message data to send' },
        },
        required: ['id', 'data'],
      },
    },
    {
      name: 'ws_disconnect',
      description: 'Disconnect a WebSocket connection',
      inputSchema: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Connection ID' },
        },
        required: ['id'],
      },
    },
    // ── 读输出(read-back):执行命令后取回终端最近输出 ─────────────────────
    {
      name: 'ps_read_output',
      description: 'Read the most recent output of a PowerShell connection (AI 执行命令后取回结果;不含已消失的历史,环形缓冲上限 64KB)',
      inputSchema: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Connection ID' },
          maxChars: { type: 'integer', minimum: 1, maximum: 65536, description: 'Only return the last maxChars characters' },
        },
        required: ['id'],
      },
    },
    {
      name: 'cmd_read_output',
      description: 'Read the most recent output of a CMD/Bash connection',
      inputSchema: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Connection ID' },
          maxChars: { type: 'integer', minimum: 1, maximum: 65536, description: 'Only return the last maxChars characters' },
        },
        required: ['id'],
      },
    },
    {
      name: 'ssh_read_output',
      description: 'Read the most recent output of an SSH connection',
      inputSchema: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Connection ID' },
          maxChars: { type: 'integer', minimum: 1, maximum: 65536, description: 'Only return the last maxChars characters' },
        },
        required: ['id'],
      },
    },
    {
      name: 'serial_read_output',
      description: 'Read the most recent data received from a serial connection',
      inputSchema: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Connection ID' },
          maxChars: { type: 'integer', minimum: 1, maximum: 65536, description: 'Only return the last maxChars characters' },
        },
        required: ['id'],
      },
    },
    {
      name: 'ws_read_output',
      description: 'Read the most recent messages received on a WebSocket connection',
      inputSchema: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Connection ID' },
          maxChars: { type: 'integer', minimum: 1, maximum: 65536, description: 'Only return the last maxChars characters' },
        },
        required: ['id'],
      },
    },
    // ── Android ─────────────────────────────────────────────────────────
    {
      name: 'android_devices',
      description: 'List connected Android devices via ADB',
      inputSchema: { type: 'object', properties: {} },
    },
    {
      name: 'android_connect',
      description: 'Connect to an Android device for control',
      inputSchema: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Connection ID' },
          deviceId: { type: 'string', description: 'ADB device serial (e.g. 192.0.2.100:5555)' },
        },
        required: ['id', 'deviceId'],
      },
    },
    {
      name: 'android_screenshot',
      description: 'Take a screenshot of the Android device',
      inputSchema: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Connection ID' },
        },
        required: ['id'],
      },
    },
    {
      name: 'android_hierarchy',
      description: 'Dump the Android UI hierarchy (XML)',
      inputSchema: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Connection ID' },
        },
        required: ['id'],
      },
    },
    {
      name: 'android_pageinfo',
      description: 'Get full page info: screenshot + UI hierarchy + device properties',
      inputSchema: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Connection ID' },
        },
        required: ['id'],
      },
    },
    {
      name: 'android_tap',
      description: 'Tap at screen coordinates on Android device',
      inputSchema: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Connection ID' },
          x: { type: 'number', description: 'X coordinate' },
          y: { type: 'number', description: 'Y coordinate' },
        },
        required: ['id', 'x', 'y'],
      },
    },
    {
      name: 'android_swipe',
      description: 'Swipe gesture on Android device',
      inputSchema: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Connection ID' },
          startX: { type: 'number', description: 'Start X' },
          startY: { type: 'number', description: 'Start Y' },
          endX: { type: 'number', description: 'End X' },
          endY: { type: 'number', description: 'End Y' },
          duration: { type: 'number', description: 'Duration in ms (default 300)' },
        },
        required: ['id', 'startX', 'startY', 'endX', 'endY'],
      },
    },
    {
      name: 'android_text',
      description: 'Input text into the focused field on Android',
      inputSchema: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Connection ID' },
          text: { type: 'string', description: 'Text to input' },
        },
        required: ['id', 'text'],
      },
    },
    {
      name: 'android_key',
      description: 'Send a keyevent to Android device',
      inputSchema: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Connection ID' },
          keycode: { type: 'string', description: 'Android keycode (e.g. 4=back, 3=home, 82=menu)' },
        },
        required: ['id', 'keycode'],
      },
    },
    {
      name: 'android_disconnect',
      description: 'Disconnect from Android device',
      inputSchema: {
        type: 'object',
        properties: {
          id: { type: 'string', description: 'Connection ID' },
        },
        required: ['id'],
      },
    },
    // ── Control Service (Mouse / Keyboard / Screen) ─────────────────────
    {
      name: 'control_mouse_position',
      description: 'Get current mouse cursor position on screen',
      inputSchema: { type: 'object', properties: {} },
    },
    {
      name: 'control_mouse_move',
      description: 'Move mouse cursor to absolute screen coordinates',
      inputSchema: {
        type: 'object',
        properties: {
          x: { type: 'number', description: 'X coordinate' },
          y: { type: 'number', description: 'Y coordinate' },
        },
        required: ['x', 'y'],
      },
    },
    {
      name: 'control_mouse_click',
      description: 'Click at absolute screen coordinates',
      inputSchema: {
        type: 'object',
        properties: {
          x: { type: 'number', description: 'X coordinate' },
          y: { type: 'number', description: 'Y coordinate' },
          button: { type: 'string', enum: ['left', 'right', 'middle'], description: 'Mouse button (default: left)' },
        },
        required: ['x', 'y'],
      },
    },
    {
      name: 'control_mouse_drag',
      description: 'Drag from one position to another (hold and move)',
      inputSchema: {
        type: 'object',
        properties: {
          fromX: { type: 'number', description: 'Start X coordinate' },
          fromY: { type: 'number', description: 'Start Y coordinate' },
          toX: { type: 'number', description: 'End X coordinate' },
          toY: { type: 'number', description: 'End Y coordinate' },
        },
        required: ['fromX', 'fromY', 'toX', 'toY'],
      },
    },
    {
      name: 'control_keyboard_type',
      description: 'Type a string using system keyboard input',
      inputSchema: {
        type: 'object',
        properties: {
          text: { type: 'string', description: 'Text string to type' },
        },
        required: ['text'],
      },
    },
    {
      name: 'control_keyboard_press',
      description: 'Press a single special key',
      inputSchema: {
        type: 'object',
        properties: {
          key: { type: 'string', description: 'Key name: Enter, Escape, Tab, Backspace, Delete, ArrowUp/Down/Left/Right, Home, End, PageUp, PageDown' },
        },
        required: ['key'],
      },
    },
    {
      name: 'control_keyboard_press_keys',
      description: 'Press multiple keys simultaneously (modifier + key)',
      inputSchema: {
        type: 'object',
        properties: {
          keys: { type: 'array', items: { type: 'string' }, description: 'Array of keys e.g. ["Ctrl","a"] or ["Shift","x"]' },
        },
        required: ['keys'],
      },
    },
    {
      name: 'control_screen_capture',
      description: 'Capture full primary screen as PNG',
      inputSchema: { type: 'object', properties: {} },
    },
    {
      name: 'control_screen_capture_region',
      description: 'Capture a screen region as PNG',
      inputSchema: {
        type: 'object',
        properties: {
          x: { type: 'number', description: 'X coordinate' },
          y: { type: 'number', description: 'Y coordinate' },
          width: { type: 'number', description: 'Region width' },
          height: { type: 'number', description: 'Region height' },
        },
        required: ['x', 'y', 'width', 'height'],
      },
    },
    // ── ADB ────────────────────────────────────────────────────────────
    {
      name: 'exec_adb',
      description: 'Execute an arbitrary ADB command',
      inputSchema: {
        type: 'object',
        properties: {
          args: { type: 'array', items: { type: 'string' }, description: 'ADB command arguments e.g. ["devices"] or ["-s","deviceId","shell","ls"]' },
        },
        required: ['args'],
      },
    },
    // ── App Debug ───────────────────────────────────────────────────────
    {
      name: 'app_get_state',
      description: 'Get the current state of the app tab system',
      inputSchema: { type: 'object', properties: {} },
    },
    {
      name: 'app_send_text',
      description: 'Send text to the focused element character by character',
      inputSchema: {
        type: 'object',
        properties: {
          text: { type: 'string', description: 'Text to send' },
        },
        required: ['text'],
      },
    },
    {
      name: 'app_get_connections',
      description: 'Get all saved connections',
      inputSchema: { type: 'object', properties: {} },
    },
    // ── Window Control ─────────────────────────────────────────────
    {
      name: 'window_bounds',
      description: 'Get window position, size, and content area bounds',
      inputSchema: { type: 'object', properties: {} },
    },
    {
      name: 'window_minimize',
      description: 'Minimize the SeeleLink window',
      inputSchema: { type: 'object', properties: {} },
    },
    {
      name: 'window_maximize',
      description: 'Maximize or restore the SeeleLink window',
      inputSchema: { type: 'object', properties: {} },
    },
    {
      name: 'window_close',
      description: 'Close the SeeleLink window (quit app)',
      inputSchema: { type: 'object', properties: {} },
    },
    {
      name: 'window_switch_tab',
      description: 'Switch the SeeleLink UI to a specific tab',
      inputSchema: {
        type: 'object',
        properties: {
          tab: { type: 'string', description: 'Tab name: ssh, serial, powershell, cmd, websocket, android, ftp, device, adb-bridge, ir, presets, logs, settings' },
        },
        required: ['tab'],
      },
    },
    // ── Screen Control ─────────────────────────────────────────────
    {
      name: 'control_screen_capture_window',
      description: 'Capture the SeeleLink window using GDI crop',
      inputSchema: {
        type: 'object',
        properties: {
          x: { type: 'number', description: 'X coordinate of window on screen' },
          y: { type: 'number', description: 'Y coordinate of window on screen' },
          width: { type: 'number', description: 'Window width' },
          height: { type: 'number', description: 'Window height' },
        },
        required: ['x', 'y', 'width', 'height'],
      },
    },
    {
      name: 'control_screen_bring_to_foreground',
      description: 'Bring SeeleLink window to foreground',
      inputSchema: { type: 'object', properties: {} },
    },
    {
      name: 'control_screen_list',
      description: 'List available displays/screens',
      inputSchema: { type: 'object', properties: {} },
    },
    // ── IR ─────────────────────────────────────────────────────────
    {
      name: 'ir_load',
      description: 'Load saved IR command data',
      inputSchema: { type: 'object', properties: {} },
    },
    {
      name: 'ir_save',
      description: 'Save IR command data',
      inputSchema: {
        type: 'object',
        properties: {
          data: { type: 'string', description: 'IR data to save' },
        },
        required: ['data'],
      },
    },
    // ── Session Log ────────────────────────────────────────────────
    {
      name: 'log_get_config',
      description: 'Get current session log configuration',
      inputSchema: { type: 'object', properties: {} },
    },
    {
      name: 'log_set_config',
      description: 'Update session log configuration',
      inputSchema: {
        type: 'object',
        properties: {
          enabled: { type: 'boolean', description: 'Enable/disable logging' },
          path: { type: 'string', description: 'Log directory path (null for default)' },
        },
      },
    },
    {
      name: 'log_get_dir',
      description: 'Get the session log directory path',
      inputSchema: { type: 'object', properties: {} },
    },
    {
      name: 'log_open_folder',
      description: 'Open the session log folder in file explorer',
      inputSchema: {
        type: 'object',
        properties: {
          logId: { type: 'string', description: 'Optional log ID to open specific folder' },
        },
      },
    },
    // ── Settings ──────────────────────────────────────────────────
    {
      name: 'control_api_get_config',
      description: 'Get Control API server configuration',
      inputSchema: { type: 'object', properties: {} },
    },
    {
      name: 'control_api_set_config',
      description: 'Update Control API server configuration',
      inputSchema: {
        type: 'object',
        properties: {
          enabled: { type: 'boolean', description: 'Enable/disable server' },
          host: { type: 'string', description: 'Host address' },
          port: { type: 'number', description: 'Port number' },
        },
      },
    },
    {
      name: 'mcp_api_get_config',
      description: 'Get MCP server configuration',
      inputSchema: { type: 'object', properties: {} },
    },
    {
      name: 'mcp_api_set_config',
      description: 'Update MCP server configuration',
      inputSchema: {
        type: 'object',
        properties: {
          enabled: { type: 'boolean', description: 'Enable/disable server' },
          host: { type: 'string', description: 'Host address' },
          port: { type: 'number', description: 'Port number' },
        },
      },
    },
    // ── App Debug ─────────────────────────────────────────────────
    {
      name: 'app_focus_tab',
      description: 'Focus/activate a specific tab by ID',
      inputSchema: {
        type: 'object',
        properties: {
          tabId: { type: 'string', description: 'Tab ID to focus' },
        },
        required: ['tabId'],
      },
    },
    {
      name: 'app_get_focus',
      description: 'Get the currently focused DOM element',
      inputSchema: { type: 'object', properties: {} },
    },
    {
      name: 'app_open_and_connect',
      description: 'Create a new connection tab and connect',
      inputSchema: {
        type: 'object',
        properties: {
          type: { type: 'string', description: 'Connection type: ssh, serial, ps, cmd, ws' },
          id: { type: 'string', description: 'Connection ID' },
          host: { type: 'string', description: 'Host/address' },
          username: { type: 'string', description: 'Username' },
          password: { type: 'string', description: 'Password' },
        },
        required: ['type', 'id'],
      },
    },
    {
      name: 'app_debug_iframes',
      description: 'Inspect iframes in the renderer (for terminal access debugging)',
      inputSchema: { type: 'object', properties: {} },
    },
    // ── Keyboard (copy/paste/cut/selectAll) ─────────────────────────────────
    {
      name: 'control_keyboard_copy',
      description: 'Copy selection (Ctrl+C)',
      inputSchema: { type: 'object', properties: {} },
    },
    {
      name: 'control_keyboard_paste',
      description: 'Paste clipboard content (Ctrl+V)',
      inputSchema: { type: 'object', properties: {} },
    },
    {
      name: 'control_keyboard_cut',
      description: 'Cut selection (Ctrl+X)',
      inputSchema: { type: 'object', properties: {} },
    },
    {
      name: 'control_keyboard_select_all',
      description: 'Select all (Ctrl+A)',
      inputSchema: { type: 'object', properties: {} },
    },
    // ── Debug ────────────────────────────────────────────────────────────────
    {
      name: 'control_debug_set_level',
      description: 'Set debug log level',
      inputSchema: {
        type: 'object',
        properties: { level: { type: 'string', description: 'Level: error, warn, info, debug, trace' } },
        required: ['level'],
      },
    },
    {
      name: 'control_debug_export',
      description: 'Export debug logs as JSON or text',
      inputSchema: {
        type: 'object',
        properties: { format: { type: 'string', description: 'Format: json or text' } },
      },
    },
    // ── Window State ───────────────────────────────────────────────────────
    {
      name: 'window_is_maximized',
      description: 'Query whether the SeeleLink window is maximized',
      inputSchema: { type: 'object', properties: {} },
    },
    {
      name: 'window_start_debug',
      description: 'Start debug mode — captures mouse clicks and key presses for coordinate discovery',
      inputSchema: { type: 'object', properties: {} },
    },
    {
      name: 'window_stop_debug',
      description: 'Stop debug mode',
      inputSchema: { type: 'object', properties: {} },
    },
    // ── Android ─────────────────────────────────────────────────────────────
    {
      name: 'android_get_local_ip',
      description: 'Get all local IPv4 addresses of the machine',
      inputSchema: { type: 'object', properties: {} },
    },
    {
      name: 'android_scan_network',
      description: 'Scan LAN for Android ADB devices (port 5555). Implicit /24 scanning is disabled: provide targetIp or explicit allowSubnetScan:true',
      inputSchema: {
        type: 'object',
        properties: {
          timeout: { type: 'number', description: 'Timeout per IP in ms (default 3000)' },
          targetIp: { type: 'string', description: 'Single IP to check (required unless allowSubnetScan:true)' },
          port: { type: 'number', description: 'Port to check (default 5555)' },
          allowSubnetScan: { type: 'boolean', description: 'Explicit opt-in to scan local /24 subnets (default false)' },
        },
      },
    },
    // ── Config ───────────────────────────────────────────────────────────────
    {
      name: 'control_api_find_available_port',
      description: 'Find an available port on the given host',
      inputSchema: {
        type: 'object',
        properties: { host: { type: 'string', description: 'Host to check (default 127.0.0.1)' } },
      },
    },
    {
      name: 'mcp_api_find_available_port',
      description: 'Find an available port on the given host',
      inputSchema: {
        type: 'object',
        properties: { host: { type: 'string', description: 'Host to check (default 127.0.0.1)' } },
      },
    },
    // ── Plugins ─────────────────────────────────────────────────────────────
    {
      name: 'plugin_list',
      description: 'List all discovered plugins',
      inputSchema: { type: 'object', properties: {} },
    },
    {
      name: 'plugin_get',
      description: 'Get details of a specific plugin',
      inputSchema: {
        type: 'object',
        properties: { pluginId: { type: 'string', description: 'Plugin ID' } },
        required: ['pluginId'],
      },
    },
    {
      name: 'plugin_enable',
      description: 'Enable a plugin',
      inputSchema: {
        type: 'object',
        properties: { pluginId: { type: 'string', description: 'Plugin ID' } },
        required: ['pluginId'],
      },
    },
    {
      name: 'plugin_disable',
      description: 'Disable a plugin',
      inputSchema: {
        type: 'object',
        properties: { pluginId: { type: 'string', description: 'Plugin ID' } },
        required: ['pluginId'],
      },
    },
    {
      name: 'plugin_uninstall',
      description: 'Uninstall a plugin (disables and removes files)',
      inputSchema: {
        type: 'object',
        properties: { pluginId: { type: 'string', description: 'Plugin ID' } },
        required: ['pluginId'],
      },
    },
    // ── Dialog ─────────────────────────────────────────────────────────────
    {
      name: 'dialog_open_directory',
      description: 'Open a directory picker dialog and return the selected path',
      inputSchema: { type: 'object', properties: {} },
    },
    // ── App Info ───────────────────────────────────────────────────────────
    {
      name: 'app_get_info',
      description: 'Get application version and platform information',
      inputSchema: { type: 'object', properties: {} },
    },
    // ── Device Agent (LAN) ─────────────────────────────────────────────
    {
      name: 'device_list',
      description: 'List SeeleLink agent devices discovered on the LAN (UDP 9399) with host, port and capabilities.',
      inputSchema: { type: 'object', properties: {} },
    },
    {
      name: 'device_status',
      description: 'Get status and capabilities of a LAN device agent (display/usb/serial/ftp).',
      inputSchema: {
        type: 'object',
        properties: {
          host: { type: 'string', description: 'Device IP address' },
          port: { type: 'number', description: 'Agent HTTP port (default 9400)' },
          token: { type: 'string', description: 'Agent access token' },
        },
        required: ['host', 'port'],
      },
    },
    {
      name: 'device_command',
      description: 'Send a raw command to a device agent. Examples: device:display:image {format,data,fit}; device:display:plug {on}; device:display:blank {on}; device:usb:udisk:mount {backing}; device:usb:udisk:eject; device:serial:list; device:serial:open {device,baud}; device:serial:write {data:base64}; device:serial:close; device:ftp:list {path}.',
      inputSchema: {
        type: 'object',
        properties: {
          host: { type: 'string', description: 'Device IP address' },
          port: { type: 'number', description: 'Agent HTTP port' },
          token: { type: 'string', description: 'Agent access token' },
          cmd: { type: 'string', description: 'Agent command name' },
          args: { type: 'object', description: 'Command arguments' },
        },
        required: ['host', 'port', 'cmd'],
      },
    },
    {
      name: 'device_display_image',
      description: 'Push a PNG image (local file path or base64) to the device HDMI output.',
      inputSchema: {
        type: 'object',
        properties: {
          host: { type: 'string', description: 'Device IP address' },
          port: { type: 'number', description: 'Agent HTTP port' },
          token: { type: 'string', description: 'Agent access token' },
          path: { type: 'string', description: 'Local PNG file path (preferred)' },
          data: { type: 'string', description: 'Base64 PNG data (used when path is absent)' },
          fit: { type: 'string', enum: ['contain', 'cover', 'stretch'], description: 'Scaling mode (default contain)' },
        },
        required: ['host', 'port'],
      },
    },
    {
      name: 'device_display_plug',
      description: 'Simulate HDMI cable plug/unplug on the device (TV shows no signal when unplugged).',
      inputSchema: {
        type: 'object',
        properties: {
          host: { type: 'string', description: 'Device IP address' },
          port: { type: 'number', description: 'Agent HTTP port' },
          token: { type: 'string', description: 'Agent access token' },
          on: { type: 'boolean', description: 'true = plugged, false = unplugged' },
        },
        required: ['host', 'port', 'on'],
      },
    },
    {
      name: 'device_udisk_mount',
      description: 'Expose a partition/image on the device as a USB mass-storage disk to the host.',
      inputSchema: {
        type: 'object',
        properties: {
          host: { type: 'string', description: 'Device IP address' },
          port: { type: 'number', description: 'Agent HTTP port' },
          token: { type: 'string', description: 'Agent access token' },
          backing: { type: 'string', description: 'Backing block device or image file (optional)' },
        },
        required: ['host', 'port'],
      },
    },
    {
      name: 'device_udisk_eject',
      description: 'Eject the simulated USB mass-storage disk from the host.',
      inputSchema: {
        type: 'object',
        properties: {
          host: { type: 'string', description: 'Device IP address' },
          port: { type: 'number', description: 'Agent HTTP port' },
          token: { type: 'string', description: 'Agent access token' },
        },
        required: ['host', 'port'],
      },
    },
    {
      name: 'device_serial_list',
      description: 'List serial ports available on the device agent.',
      inputSchema: {
        type: 'object',
        properties: {
          host: { type: 'string' }, port: { type: 'number' }, token: { type: 'string' },
        },
        required: ['host', 'port'],
      },
    },
    {
      name: 'device_serial_open',
      description: 'Open a serial port on the device agent (bridged over its WebSocket).',
      inputSchema: {
        type: 'object',
        properties: {
          host: { type: 'string' }, port: { type: 'number' }, token: { type: 'string' },
          device: { type: 'string', description: 'Serial device path, e.g. /dev/ttyUSB0' },
          baud: { type: 'number', description: 'Baud rate (default 115200)' },
        },
        required: ['host', 'port', 'device'],
      },
    },
    {
      name: 'device_serial_write',
      description: 'Write text to the open serial port on the device agent.',
      inputSchema: {
        type: 'object',
        properties: {
          host: { type: 'string' }, port: { type: 'number' }, token: { type: 'string' },
          data: { type: 'string', description: 'Text to send' },
          newline: { type: 'boolean', description: 'Append CRLF (default true)' },
        },
        required: ['host', 'port', 'data'],
      },
    },
    {
      name: 'device_serial_close',
      description: 'Close the serial port opened on the device agent.',
      inputSchema: {
        type: 'object',
        properties: {
          host: { type: 'string' }, port: { type: 'number' }, token: { type: 'string' },
        },
        required: ['host', 'port'],
      },
    },
    {
      name: 'device_ftp_list',
      description: 'List a directory on the device agent built-in FTP server.',
      inputSchema: {
        type: 'object',
        properties: {
          host: { type: 'string' }, port: { type: 'number' }, token: { type: 'string' },
          path: { type: 'string', description: 'Remote path (default /)' },
        },
        required: ['host', 'port'],
      },
    },
    // ── FTP ────────────────────────────────────────────────────────────
    {
      name: 'ftp_connect',
      description: 'Connect to an FTP server and keep the session under connId.',
      inputSchema: {
        type: 'object',
        properties: {
          connId: { type: 'string', description: 'Session id used by later ftp_* calls' },
          host: { type: 'string' }, port: { type: 'number', description: 'Default 21' },
          username: { type: 'string' }, password: { type: 'string' },
          connectionId: { type: 'string', description: 'Saved connection id; main resolves the stored password from the OS keychain' },
        },
        required: ['connId', 'host'],
      },
    },
    {
      name: 'ftp_list',
      description: 'List a remote FTP directory.',
      inputSchema: {
        type: 'object',
        properties: { connId: { type: 'string' }, dir: { type: 'string', description: 'Default current directory' } },
        required: ['connId'],
      },
    },
    {
      name: 'ftp_pwd',
      description: 'Get the current remote FTP directory.',
      inputSchema: { type: 'object', properties: { connId: { type: 'string' } }, required: ['connId'] },
    },
    {
      name: 'ftp_cwd',
      description: 'Change the current remote FTP directory.',
      inputSchema: { type: 'object', properties: { connId: { type: 'string' }, dir: { type: 'string' } }, required: ['connId', 'dir'] },
    },
    {
      name: 'ftp_mkdir',
      description: 'Create a remote FTP directory.',
      inputSchema: { type: 'object', properties: { connId: { type: 'string' }, dir: { type: 'string' } }, required: ['connId', 'dir'] },
    },
    {
      name: 'ftp_delete',
      description: 'Delete a remote FTP file or directory.',
      inputSchema: { type: 'object', properties: { connId: { type: 'string' }, path: { type: 'string' } }, required: ['connId', 'path'] },
    },
    {
      name: 'ftp_upload',
      description: 'Upload a local file to the remote FTP server (refuses to overwrite an existing file).',
      inputSchema: {
        type: 'object',
        properties: {
          connId: { type: 'string' }, localPath: { type: 'string' }, remoteDir: { type: 'string', description: 'Default current directory' },
        },
        required: ['connId', 'localPath'],
      },
    },
    {
      name: 'ftp_download',
      description: 'Download a remote FTP file to a local directory.',
      inputSchema: {
        type: 'object',
        properties: {
          connId: { type: 'string' }, remotePath: { type: 'string' },
          localDir: { type: 'string', description: 'Local target directory' },
          expectedSize: { type: 'number' }, transferId: { type: 'string' },
        },
        required: ['connId', 'remotePath'],
      },
    },
    {
      name: 'ftp_cancel',
      description: 'Cancel an in-flight FTP transfer.',
      inputSchema: { type: 'object', properties: { transferId: { type: 'string' } }, required: ['transferId'] },
    },
    {
      name: 'ftp_disconnect',
      description: 'Close an FTP session.',
      inputSchema: { type: 'object', properties: { connId: { type: 'string' } }, required: ['connId'] },
    },
    // ── Android screen mirroring (scrcpy) ──────────────────────────────
    {
      name: 'android_stream_start',
      description: 'Start scrcpy screen mirroring for an Android device.',
      inputSchema: {
        type: 'object',
        properties: {
          deviceId: { type: 'string', description: 'ADB device serial' },
          options: { type: 'object', description: 'scrcpy options (maxSize, bitRate, ...)' },
        },
        required: ['deviceId'],
      },
    },
    {
      name: 'android_stream_stop',
      description: 'Stop scrcpy screen mirroring.',
      inputSchema: { type: 'object', properties: { deviceId: { type: 'string' } }, required: ['deviceId'] },
    },
    {
      name: 'android_stream_status',
      description: 'Get scrcpy mirroring status for a device.',
      inputSchema: { type: 'object', properties: { deviceId: { type: 'string' } }, required: ['deviceId'] },
    },
    {
      name: 'android_stream_control',
      description: 'Send a touch/key control event to a mirrored Android device.',
      inputSchema: {
        type: 'object',
        properties: { deviceId: { type: 'string' }, event: { type: 'object', description: 'Control event (type/x/y/...)' } },
        required: ['deviceId', 'event'],
      },
    },
    // ── IR board (USB NEC transmitter) ─────────────────────────────────
    {
      name: 'irboard_list',
      description: 'Scan USB serial ports for the IR transmitter board.',
      inputSchema: {
        type: 'object',
        properties: {
          force: { type: 'boolean', description: 'Re-probe known ports' },
          probe: { type: 'boolean', description: 'Explicit opt-in to probe USB serial ports (writes a 5-byte probe frame)' },
        },
      },
    },
    {
      name: 'irboard_connect',
      description: 'Open the IR transmitter board on a serial port.',
      inputSchema: {
        type: 'object',
        properties: { connId: { type: 'string' }, port: { type: 'string', description: 'e.g. COM5 or /dev/ttyUSB0' } },
        required: ['connId', 'port'],
      },
    },
    {
      name: 'irboard_send',
      description: 'Send a NEC IR frame (address + command). Requires an active session opened by irboard_connect (or the UI IR remote) using the same connId.',
      inputSchema: {
        type: 'object',
        properties: {
          connId: { type: 'string', description: 'Session id from irboard_connect, e.g. irboard:/dev/tty.usbserial-11440' },
          addr: { type: 'string', description: 'Hex address, e.g. 00BF (number also accepted)' },
          cmd: { type: 'string', description: 'Hex command, e.g. 16 (number also accepted)' },
          header: { type: 'string', description: 'Hex first byte: A1 (default) or FA (number also accepted)' },
        },
        required: ['connId', 'addr', 'cmd'],
      },
    },
    {
      name: 'irboard_send_raw',
      description: 'Send arbitrary hex bytes to the IR board.',
      inputSchema: {
        type: 'object',
        properties: { connId: { type: 'string', description: 'Session id from irboard_connect' }, hex: { type: 'string', description: 'e.g. "A1 F1 00 BF 16"' } },
        required: ['connId', 'hex'],
      },
    },
    {
      name: 'irboard_disconnect',
      description: 'Close the IR transmitter board session.',
      inputSchema: { type: 'object', properties: { connId: { type: 'string' } }, required: ['connId'] },
    },
    // ── ADB Bridge ─────────────────────────────────────────────────────
    {
      name: 'adb_bridge_status',
      description: 'Get ADB bridge status.',
      inputSchema: { type: 'object', properties: {} },
    },
    {
      name: 'adb_bridge_start_server',
      description: 'Start the bundled ADB server.',
      inputSchema: { type: 'object', properties: {} },
    },
    {
      name: 'adb_bridge_start',
      description: 'Start the SSH reverse tunnel that exposes the local ADB server (127.0.0.1:5037) on a remote host.',
      inputSchema: {
        type: 'object',
        properties: {
          host: { type: 'string', description: 'Remote SSH host' },
          user: { type: 'string', description: 'SSH username' },
          sshPort: { type: 'number', description: 'SSH port (default 22)' },
          bindPort: { type: 'number', description: 'Remote port for the ADB tunnel (default 5037)' },
          keyPath: { type: 'string', description: 'SSH private key path (optional)' },
        },
        required: ['host', 'user'],
      },
    },
    {
      name: 'adb_bridge_stop',
      description: 'Stop the ADB bridge tunnel.',
      inputSchema: { type: 'object', properties: {} },
    },
    {
      name: 'adb_bridge_tunnel_status',
      description: 'Get ADB tunnel status.',
      inputSchema: { type: 'object', properties: {} },
    },
    // ── WebBridge ──────────────────────────────────────────────────────
    {
      name: 'web_bridge_get_config',
      description: 'Get WebBridge (browser control) configuration and connected clients.',
      inputSchema: { type: 'object', properties: {} },
    },
    {
      name: 'web_bridge_set_enabled',
      description: 'Enable or disable the WebBridge server.',
      inputSchema: { type: 'object', properties: { enabled: { type: 'boolean' } }, required: ['enabled'] },
    },
    {
      name: 'web_bridge_regenerate_token',
      description: 'Generate a new WebBridge access token.',
      inputSchema: { type: 'object', properties: {} },
    },
    {
      name: 'web_bridge_set_token',
      description: 'Set the WebBridge access token (min 8 chars).',
      inputSchema: { type: 'object', properties: { token: { type: 'string' } }, required: ['token'] },
    },
    // ── Log sessions ───────────────────────────────────────────────────
    {
      name: 'log_session_start',
      description: 'Start a managed logcat capture session for an Android connection.',
      inputSchema: {
        type: 'object',
        properties: { connId: { type: 'string' }, options: { type: 'object' } },
        required: ['connId'],
      },
    },
    {
      name: 'log_session_stop',
      description: 'Stop a managed logcat capture session.',
      inputSchema: { type: 'object', properties: { connId: { type: 'string' } }, required: ['connId'] },
    },
    {
      name: 'log_session_list',
      description: 'List captured log sessions.',
      inputSchema: { type: 'object', properties: {} },
    },
    {
      name: 'log_session_cleanup',
      description: 'Delete old log sessions according to retention settings.',
      inputSchema: { type: 'object', properties: {} },
    },
    {
      name: 'log_session_delete',
      description: 'Delete one captured log session.',
      inputSchema: {
        type: 'object',
        properties: { device: { type: 'string' }, session: { type: 'string' } },
        required: ['device', 'session'],
      },
    },
    {
      name: 'log_session_open',
      description: 'Open a captured log session folder in the file explorer.',
      inputSchema: {
        type: 'object',
        properties: { device: { type: 'string' }, session: { type: 'string' } },
        required: ['device', 'session'],
      },
    },
    {
      name: 'log_session_config',
      description: 'Get or update log-session storage configuration.',
      inputSchema: { type: 'object', properties: { patch: { type: 'object' } } },
    },
    // ── Presets ────────────────────────────────────────────────────────
    {
      name: 'presets_list',
      description: 'List operation presets (JSON device operation recipes).',
      inputSchema: { type: 'object', properties: {} },
    },
    {
      name: 'presets_get',
      description: 'Get one operation preset by id.',
      inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
    },
    // ── Startup ────────────────────────────────────────────────────────
    {
      name: 'startup_get_config',
      description: 'Get auto-launch / background-mode settings.',
      inputSchema: { type: 'object', properties: {} },
    },
    {
      name: 'startup_set_config',
      description: 'Update auto-launch / background-mode settings.',
      inputSchema: {
        type: 'object',
        properties: {
          autoLaunch: { type: 'boolean' }, launchHidden: { type: 'boolean' }, minimizeToTray: { type: 'boolean' },
        },
      },
    },
    // ── Update ─────────────────────────────────────────────────────────
    {
      name: 'update_get_state',
      description: 'Get the auto-update state.',
      inputSchema: { type: 'object', properties: {} },
    },
    {
      name: 'update_check',
      description: 'Check GitHub for a newer SeeleLink release.',
      inputSchema: { type: 'object', properties: {} },
    },
    {
      name: 'update_download',
      description: 'Download the available update package.',
      inputSchema: { type: 'object', properties: {} },
    },
    {
      name: 'update_install',
      description: 'Install the downloaded update package.',
      inputSchema: { type: 'object', properties: {} },
    },
    // ── Misc / recently added ──────────────────────────────────────────
    {
      name: 'adb_get_status',
      description: 'Get a realtime ADB device list snapshot.',
      inputSchema: { type: 'object', properties: {} },
    },
    {
      name: 'app_get_capabilities',
      description: 'Get platform capabilities (features, window chrome, shell types).',
      inputSchema: { type: 'object', properties: {} },
    },
    {
      name: 'app_save_connection',
      description: 'Save or update a connection profile.',
      inputSchema: { type: 'object', properties: { connection: { type: 'object' } }, required: ['connection'] },
    },
    {
      name: 'app_delete_connection',
      description: 'Delete a saved connection profile by id.',
      inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
    },
    {
      name: 'shell_show_item_in_folder',
      description: 'Reveal a local file or folder in the system file explorer.',
      inputSchema: { type: 'object', properties: { targetPath: { type: 'string' } }, required: ['targetPath'] },
    },
    {
      name: 'window_is_fullscreen',
      description: 'Query whether the SeeleLink window is fullscreen.',
      inputSchema: { type: 'object', properties: {} },
    },
    {
      name: 'window_hide',
      description: 'Hide the SeeleLink window (keep running in tray).',
      inputSchema: { type: 'object', properties: {} },
    },
    {
      name: 'control_mouse_double_click',
      description: 'Double-click at absolute screen coordinates.',
      inputSchema: {
        type: 'object',
        properties: { x: { type: 'number' }, y: { type: 'number' } },
        required: ['x', 'y'],
      },
    },
    {
      name: 'control_debug_get_logs',
      description: 'Read Control Service debug logs.',
      inputSchema: { type: 'object', properties: { filter: { type: 'object' } } },
    },
    {
      name: 'control_debug_get_stats',
      description: 'Get Control Service debug statistics.',
      inputSchema: { type: 'object', properties: {} },
    },
    {
      name: 'control_debug_clear',
      description: 'Clear Control Service debug logs.',
      inputSchema: { type: 'object', properties: {} },
    },
    {
      name: 'control_platform_info',
      description: 'Get the control platform type and architecture.',
      inputSchema: { type: 'object', properties: {} },
    },
    {
      name: 'android_get_local_ip_for_target',
      description: 'Get the local IP used to reach a target host.',
      inputSchema: { type: 'object', properties: { target: { type: 'string' } }, required: ['target'] },
    },
  ];
}

// ── MCP copy-config helpers (shared validation + snippet) ──────────────────
// The persisted config is the source of truth for Copy Config. The token is
// only returned by the dedicated `mcpApi:getCopyConfig` channel on explicit
// user action; it is never logged and never included in `mcpApi:getConfig`.
// Validation/snippet logic lives in a standalone, unit-testable CJS module.
const { isLoopbackMcpHost, validateMcpServerConfig, isMcpOriginAllowed, buildMcpCopyConfig } = require('./mcp-config.cjs');
const MAX_MCP_BODY_BYTES = 1024 * 1024; // R2-08: 1 MiB request body cap

async function startMcpServer(cfg) {
  // Always stop the previous HTTP server first so `listening` reflects the
  // current config and a restart does not leave the old port bound.
  await stopMcpServer();
  if (!cfg || !cfg.enabled) { log('MCP server: disabled'); return; }
  // A-03: decrypt the token from the OS keychain. Plaintext is refused.
  const tokenRes = getMcpTokenResult(cfg);
  if (!tokenRes.ok) {
    log('MCP server: refusing to start: token unavailable:', tokenRes.error);
    return;
  }
  const runtimeToken = tokenRes.value || '';
  if (!isLoopbackMcpHost(cfg.host) && !runtimeToken) {
    log('MCP server: refusing to bind non-loopback host without a token');
    return;
  }

  try {
    const http = require('http');
    // Load MCP SDK via ESM dynamic import (SDK is ESM-only)
    const { Server: McpServer } = await import('@modelcontextprotocol/sdk/server');
    const { StreamableHTTPServerTransport } = await import('@modelcontextprotocol/sdk/server/streamableHttp.js');
    const { ListToolsRequestSchema, CallToolRequestSchema } = await import('@modelcontextprotocol/sdk/types.js');

    // Factory: fresh McpServer per HTTP request (SDK requires separate Protocol per connection)
    function createMcpServer() {
      const srv = new McpServer(
        { name: 'SeeleLink', version: app.getVersion() },
        { capabilities: { tools: {} } }
      );
    srv.setRequestHandler(ListToolsRequestSchema, async () => ({
      tools: buildMcpTools(),
    }));


    srv.setRequestHandler(CallToolRequestSchema, async (req) => {
      try {
        const { name, arguments: args = {} } = req.params || {};
        // Redact token/password-like fields so mcp_api_set_config and similar
        // tools never write their secrets to electron.log/debug.log/stdout.
        logMcpToolCall(log, name, args);

        // Small helpers for the newer tool cases below.
        const ok = (value) => ({
          content: [{ type: 'text', text: typeof value === 'string' ? value : JSON.stringify(value) }],
        });
        const fail = (message) => ({
          content: [{ type: 'text', text: String(message) }],
          isError: true,
        });

        switch (name) {
          case 'list_connections': {
            const results = [];
            for (const [id] of sshConnections) results.push({ type: 'ssh', id });
            for (const [id] of psConnections) results.push({ type: 'ps', id });
            for (const [id] of cmdConnections) results.push({ type: 'cmd', id });
            for (const [port, info] of serialConnections) results.push({ type: 'serial', id: port, connId: info.connId });
            return { content: [{ type: 'text', text: JSON.stringify(results) }] };
          }

          case 'ps_connect': {
            if (!args.id) return { content: [{ type: 'text', text: 'id required' }], isError: true };
            if (!adapter.capabilities().features.powershell) {
              return { content: [{ type: 'text', text: 'PowerShell is only available on Windows' }], isError: true };
            }
            const ptyLib = ensureNodePty();
            if (!ptyLib) return { content: [{ type: 'text', text: 'node-pty not available' }], isError: true };
            if (psConnections.has(args.id)) return { content: [{ type: 'text', text: 'already connected' }] };
            const psShell = adapter.resolveShell('powershell');
            const pty = ptyLib.spawn(psShell.file, psShell.args, {
              name: 'xterm-256color', cols: 120, rows: 30, cwd: os.homedir(),
              env: { ...process.env, ...psShell.env }, conpty: psShell.conpty,
            });
            pty.onData((data) => { if (mainWindow) mainWindow.webContents.send('ps:data:' + args.id, data); });
            pty.onExit(() => {
              psConnections.delete(args.id);
              if (mainWindow) mainWindow.webContents.send('ps:data:' + args.id, '\r\n[PowerShell exited]\r\n');
            });
            psConnections.set(args.id, { pty });
            return { content: [{ type: 'text', text: 'PowerShell connected [' + args.id + ']' }] };
          }

          case 'ps_execute': {
            if (!args.id) return { content: [{ type: 'text', text: 'id required' }], isError: true };
            const conn = psConnections.get(args.id);
            if (!conn) return { content: [{ type: 'text', text: 'not connected' }], isError: true };
            const cmdText = args.command + '\r';
            conn.pty.write(cmdText);
            return { content: [{ type: 'text', text: 'executed' }] };
          }

          case 'ps_disconnect': {
            if (!args.id) return { content: [{ type: 'text', text: 'id required' }], isError: true };
            const conn = psConnections.get(args.id);
            if (conn) { try { conn.pty.kill(); } catch (e) {} psConnections.delete(args.id); }
            return { content: [{ type: 'text', text: 'disconnected' }] };
          }

          case 'cmd_connect': {
            if (!args.id) return { content: [{ type: 'text', text: 'id required' }], isError: true };
            const ptyLib = ensureNodePty();
            if (!ptyLib) return { content: [{ type: 'text', text: 'node-pty not available' }], isError: true };
            if (cmdConnections.has(args.id)) return { content: [{ type: 'text', text: 'already connected' }] };
            const localShell = adapter.resolveShell('bash');
            const pty = ptyLib.spawn(localShell.file, localShell.args, {
              name: 'xterm-256color', cols: 120, rows: 30, cwd: os.homedir(),
              env: { ...process.env, ...localShell.env }, conpty: localShell.conpty,
            });
            pty.onData((data) => { if (mainWindow) mainWindow.webContents.send('cmd:data:' + args.id, data); });
            pty.onExit(() => {
              cmdConnections.delete(args.id);
              if (mainWindow) mainWindow.webContents.send('cmd:data:' + args.id, '\r\n[Shell exited]\r\n');
            });
            cmdConnections.set(args.id, { pty });
            return { content: [{ type: 'text', text: 'Shell connected [' + args.id + ']' }] };
          }

          case 'cmd_execute': {
            if (!args.id) return { content: [{ type: 'text', text: 'id required' }], isError: true };
            const conn = cmdConnections.get(args.id);
            if (!conn) return { content: [{ type: 'text', text: 'not connected' }], isError: true };
            conn.pty.write(args.command + '\r');
            return { content: [{ type: 'text', text: 'executed' }] };
          }

          case 'cmd_disconnect': {
            if (!args.id) return { content: [{ type: 'text', text: 'id required' }], isError: true };
            const conn = cmdConnections.get(args.id);
            if (conn) { try { conn.pty.kill(); } catch (e) {} cmdConnections.delete(args.id); }
            return { content: [{ type: 'text', text: 'disconnected' }] };
          }

          case 'ssh_connect': {
            if (sshConnections.has(args.id)) return { content: [{ type: 'text', text: 'already connected' }] };
            const pw = resolveSavedConnectionPassword(args.connectionId || args.savedConnectionId, args.password);
            if (!pw.ok) return { content: [{ type: 'text', text: pw.error }], isError: true };
            return new Promise((resolve) => {
              const { Client } = require('ssh2');
              const client = new Client();
              client.on('ready', () => {
                client.shell((err, stream) => {
                  if (err) { resolve({ content: [{ type: 'text', text: 'Shell error: ' + err.message }], isError: true }); return; }
                  stream.on('data', (data) => { if (mainWindow) mainWindow.webContents.send('ssh:data:' + args.id, decodeTermData(args.id, data)); });
                  stream.stderr.on('data', (data) => { if (mainWindow) mainWindow.webContents.send('ssh:data:' + args.id, decodeTermData(args.id, data)); });
                  stream.on('close', () => { sshConnections.delete(args.id); utf8Decoders.delete(args.id); clearOutputBuffer(args.id); if (mainWindow) mainWindow.webContents.send('ssh:data:' + args.id, '[Connection closed]\n'); });
                  sshConnections.set(args.id, { client, stream });
                });
                if (mainWindow) mainWindow.webContents.send('ssh:data:' + args.id, '[Connected to ' + args.host + ']\n');
                resolve({ content: [{ type: 'text', text: 'SSH connected to ' + args.host + ' [' + args.id + ']' }] });
              });
              client.on('error', (err) => { sshConnections.delete(args.id); resolve({ content: [{ type: 'text', text: err.message }], isError: true }); });
              client.on('close', () => sshConnections.delete(args.id));
              client.connect({ host: args.host, port: args.port || 22, username: args.username, password: pw.password, readyTimeout: 20000 });
            });
          }

          case 'ssh_execute': {
            const conn = sshConnections.get(args.id);
            if (!conn) return { content: [{ type: 'text', text: 'not connected' }], isError: true };
            conn.stream.write(args.command + '\r');
            return { content: [{ type: 'text', text: 'executed' }] };
          }

          case 'ssh_disconnect': {
            const conn = sshConnections.get(args.id);
            if (conn) { try { conn.client.end(); } catch (e) {} sshConnections.delete(args.id); }
            return { content: [{ type: 'text', text: 'disconnected' }] };
          }

          case 'serial_list': {
            try {
              const comPorts = await listSerialPortsSafe();
              return { content: [{ type: 'text', text: JSON.stringify(comPorts) }] };
            } catch (e) {
              return { content: [{ type: 'text', text: 'Error: ' + e.message }], isError: true };
            }
          }

          case 'serial_connect': {
            if (!args.id) return { content: [{ type: 'text', text: 'id required' }], isError: true };
            if (serialConnections.has(args.id)) return { content: [{ type: 'text', text: 'connection exists' }], isError: true };
            const request = normalizeSerialRequest({
              connId: args.id,
              transport: args.transport,
              port: args.port,
              host: args.host,
              tcpPort: args.tcpPort,
              device: args.device,
              baudRate: args.baudRate,
              tls: args.tls,
              reconnect: args.reconnect,
              allowProbe: args.allowProbe,
            });
            if (!request.ok) return { content: [{ type: 'text', text: request.error }], isError: true };
            try {
              const result = await connectSerialFromRequest(args.id, request, {});
              return { content: [{ type: 'text', text: 'Serial ' + result.port + ' connected [' + args.id + '] at ' + result.baudRate }] };
            } catch (e) {
              return { content: [{ type: 'text', text: e.message }], isError: true };
            }
          }

          case 'serial_status': {
            const list = Array.from(serialConnections.values())
              .filter((i) => !args.id || i.connId === args.id)
              .map(serialConnectionStatus);
            return { content: [{ type: 'text', text: JSON.stringify({ ok: true, connections: list }) }] };
          }

          case 'serial_send': {
            const data = args.newline ? args.data + '\r\n' : args.data;
            const res = await writeSerialData(args.id, data);
            if (!res.ok) {
              return { content: [{ type: 'text', text: res.code === 'NOT_CONNECTED' ? 'not connected' : res.error }], isError: true };
            }
            return { content: [{ type: 'text', text: 'sent' }] };
          }

          case 'serial_disconnect': {
            const result = disconnectSerialByConnId(args.id);
            return { content: [{ type: 'text', text: result }] };
          }

          // ── Window Automation ──────────────────────────────────────────────
          case 'window_capture': {
            try {
              const result = await doWindowCapture();
              if (result.error) return { content: [{ type: 'text', text: result.error }], isError: true };
              return { content: [{ type: 'image', data: result.png, mimeType: 'image/png' }] };
            } catch (e) { return { content: [{ type: 'text', text: e.message }], isError: true }; }
          }

          case 'window_get_bounds': {
            if (!mainWindow) return { content: [{ type: 'text', text: 'no window' }], isError: true };
            const b = mainWindow.getBounds();
            const c = mainWindow.getContentBounds();
            return { content: [{ type: 'text', text: JSON.stringify({ window: b, content: c, titleBarOffset: b.height - c.height }) }] };
          }

          case 'window_click': {
            if (!isAutomationSupported()) {
              return { content: [{ type: 'text', text: '当前平台未实现桌面自动化（鼠标）' }], isError: true };
            }
            if (!mainWindow) return { content: [{ type: 'text', text: 'no window' }], isError: true };
            const { x, y, button = 'left' } = args;
            const bounds = mainWindow.getBounds();
            const absX = Math.round(bounds.x + sanitizeCoordinate(x, 0));
            const absY = Math.round(bounds.y + sanitizeCoordinate(y, 0));
            if (isNaN(absX) || isNaN(absY)) return { content: [{ type: 'text', text: 'Invalid coordinates' }], isError: true };
            // Whitelist button values to prevent shell injection
            const btn = button === 'right' ? 'Right' : button === 'middle' ? 'Middle' : 'Left';
            const { exec } = require('child_process');
            exec(`powershell -Command "Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.Cursor]::Position = [System.Drawing.Point]::new(${absX},${absY}); [System.Windows.Forms.MouseEvent]::MouseDown([System.Windows.Forms.MouseButtons]::${btn}); [System.Windows.Forms.MouseEvent]::MouseUp([System.Windows.Forms.MouseButtons]::${btn});"`, (e) => { if (e) log('Mouse click exec error:', e.message); });
            return { content: [{ type: 'text', text: JSON.stringify({ ok: true, absX, absY }) }] };
          }

          case 'window_move_mouse': {
            if (!isAutomationSupported()) {
              return { content: [{ type: 'text', text: '当前平台未实现桌面自动化（鼠标）' }], isError: true };
            }
            if (!mainWindow) return { content: [{ type: 'text', text: 'no window' }], isError: true };
            const { x, y } = args;
            const bounds = mainWindow.getBounds();
            const absX = Math.round(bounds.x + sanitizeCoordinate(x, 0));
            const absY = Math.round(bounds.y + sanitizeCoordinate(y, 0));
            if (isNaN(absX) || isNaN(absY)) return { content: [{ type: 'text', text: 'Invalid coordinates' }], isError: true };
            const { exec } = require('child_process');
            exec(`powershell -Command "Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.Cursor]::Position = [System.Drawing.Point]::new(${absX},${absY})"`, (e) => { if (e) log('Mouse move exec error:', e.message); });
            return { content: [{ type: 'text', text: JSON.stringify({ ok: true, absX, absY }) }] };
          }

          case 'window_send_keys': {
            if (!mainWindow) return { content: [{ type: 'text', text: 'no window' }], isError: true };
            const { keys } = args;
            if (!Array.isArray(keys)) return { content: [{ type: 'text', text: 'keys must be an array' }], isError: true };
            try {
              for (const key of keys) {
                const kc = keyToKeyCode(key);
                if (!kc) continue;
                mainWindow.webContents.sendInputEvent({ type: 'keyDown', keyCode: kc.vk, modifiers: kc.modifiers || [] });
                mainWindow.webContents.sendInputEvent({ type: 'keyUp', keyCode: kc.vk, modifiers: kc.modifiers || [] });
              }
              return { content: [{ type: 'text', text: JSON.stringify({ ok: true, sent: keys }) }] };
            } catch (e) { return { content: [{ type: 'text', text: e.message }], isError: true }; }
          }

          // ── Window Capture Config ───────────────────────────────────────
          case 'window_capture_get_config': {
            return { content: [{ type: 'text', text: JSON.stringify(appConfig.windowCapture || { mode: 'auto' }) }] };
          }

          case 'window_capture_set_config': {
            const { mode } = args;
            if (!['auto', 'foreground', 'gdi'].includes(mode)) {
              return { content: [{ type: 'text', text: 'Invalid mode. Use: auto, foreground, gdi' }], isError: true };
            }
            const cfg = loadConfig();
            cfg.windowCapture = { mode };
            saveConfig(cfg);
            appConfig = cfg;
            log('MCP: windowCapture mode set to', mode);
            return { content: [{ type: 'text', text: JSON.stringify({ mode }) }] };
          }

          // ── WebSocket ───────────────────────────────────────────────────────
          case 'ws_connect': {
            const { id, url } = args;
            if (wsConnections.has(id)) return { content: [{ type: 'text', text: 'already connected' }] };
            try {
              const WebSocket = require('ws');
              const ws = new WebSocket(url);
              wsConnections.set(id, { ws, url });
              return new Promise((resolve) => {
                ws.on('open', () => {
                  ws.on('message', (data) => {
                    const msg = data.toString();
                    if (mainWindow) mainWindow.webContents.send('ws:data:' + id, msg);
                    recordOutput(id, msg);
                  });
                  ws.on('close', () => {
                    wsConnections.delete(id);
                    if (mainWindow) mainWindow.webContents.send('ws:data:' + id, '[Disconnected]\n');
                  });
                  if (mainWindow) mainWindow.webContents.send('ws:data:' + id, '[Connected to ' + url + ']\n');
                  resolve({ content: [{ type: 'text', text: 'WebSocket connected [' + id + '] to ' + url }] });
                });
                ws.on('error', (e) => {
                  wsConnections.delete(id);
                  resolve({ content: [{ type: 'text', text: 'WebSocket error: ' + e.message }], isError: true });
                });
                // Timeout after 10s
                setTimeout(() => {
                  if (ws.readyState !== WebSocket.OPEN) {
                    ws.terminate();
                    wsConnections.delete(id);
                    resolve({ content: [{ type: 'text', text: 'timeout connecting to ' + url }], isError: true });
                  }
                }, 10000);
              });
            } catch (e) {
              return { content: [{ type: 'text', text: e.message }], isError: true };
            }
          }

          case 'ws_send': {
            const { id, data } = args;
            const conn = wsConnections.get(id);
            if (!conn) return { content: [{ type: 'text', text: 'not connected' }], isError: true };
            if (conn.ws.readyState !== 1) return { content: [{ type: 'text', text: 'not open (state: ' + conn.ws.readyState + ')' }], isError: true };
            try {
              conn.ws.send(data);
              return { content: [{ type: 'text', text: 'sent' }] };
            } catch (e) {
              return { content: [{ type: 'text', text: 'error: ' + e.message }], isError: true };
            }
          }

          case 'ws_disconnect': {
            const { id } = args;
            const conn = wsConnections.get(id);
            if (conn) { conn.ws.close(); wsConnections.delete(id); }
            return { content: [{ type: 'text', text: 'disconnected' }] };
          }

          // ── 读输出(read-back)───────────────────────────────────────────────
          case 'ps_read_output':
          case 'cmd_read_output':
          case 'ssh_read_output':
          case 'serial_read_output':
          case 'ws_read_output': {
            const { id, maxChars } = args || {};
            if (!id) return { content: [{ type: 'text', text: 'connection id required' }], isError: true };
            const maps = { ps_read_output: psConnections, cmd_read_output: cmdConnections, ssh_read_output: sshConnections, serial_read_output: serialConnections, ws_read_output: wsConnections };
            if (!maps[cmd]) return { content: [{ type: 'text', text: 'unknown type' }], isError: true };
            if (!maps[cmd].has(id)) return { content: [{ type: 'text', text: 'not connected' }], isError: true };
            const out = readOutputTail(id, maxChars && maxChars > 0 ? maxChars : undefined);
            return { content: [{ type: 'text', text: out.length ? out : '(no output yet)' }] };
          }

          // ── Android ─────────────────────────────────────────────────────────
          case 'android_devices': {
            try {
              const r = await runAdbArgs(['devices', '-l'], 10000);
              if (r.code !== 0) throw new Error(r.stderr.trim() || 'adb devices failed');
              const lines = r.stdout.trim().split('\n').slice(1);
              const devices = [];
              for (const line of lines) {
                const parts = line.trim().split(/\s+/);
                if (parts.length >= 2) {
                  const id = parts[0];
                  const state = parts[1];
                  const model = parts.find(p => p.startsWith('model:'))?.replace('model:', '') || null;
                  const product = parts.find(p => p.startsWith('product:'))?.replace('product:', '') || null;
                  devices.push({ id, state, model, product });
                }
              }
              return { content: [{ type: 'text', text: JSON.stringify(devices) }] };
            } catch (e) {
              return { content: [{ type: 'text', text: 'Error: ' + e.message }], isError: true };
            }
          }

          case 'android_connect': {
            const { id, deviceId } = args;
            if (!deviceId) return { content: [{ type: 'text', text: 'device ID required' }], isError: true };
            const safeDeviceId = sanitizeDeviceId(deviceId);
            if (!safeDeviceId) return { content: [{ type: 'text', text: 'Invalid device ID' }], isError: true };
            if (androidConnections.has(id)) return { content: [{ type: 'text', text: 'Connection already exists: ' + id }], isError: true };
            const dupDevice = Array.from(androidConnections.entries()).find(([, info]) => info && info.deviceId === safeDeviceId);
            if (dupDevice) return { content: [{ type: 'text', text: 'Device already connected: ' + safeDeviceId }], isError: true };
            try {
              const r = await runAdbArgs(['-s', safeDeviceId, 'get-state'], 5000);
              if (r.code !== 0) throw new Error(r.stderr.trim() || 'device not found or offline');
              if (androidConnections.has(id)) return { content: [{ type: 'text', text: 'Connection already exists: ' + id }], isError: true };
              const racedDevice = Array.from(androidConnections.entries()).find(([, info]) => info && info.deviceId === safeDeviceId);
              if (racedDevice) return { content: [{ type: 'text', text: 'Device already connected: ' + safeDeviceId }], isError: true };
              androidConnections.set(id, { deviceId: safeDeviceId, client: null });
              if (mainWindow) mainWindow.webContents.send('android:data:' + id, '[Android device connected: ' + safeDeviceId + ']\r\n');
              return { content: [{ type: 'text', text: 'Android device connected [' + id + ']: ' + safeDeviceId }] };
            } catch (e) {
              return { content: [{ type: 'text', text: 'Device not found or offline: ' + e.message }], isError: true };
            }
          }

          case 'android_screenshot': {
            const { id } = args;
            const conn = androidConnections.get(id);
            if (!conn) return { content: [{ type: 'text', text: 'not connected' }], isError: true };
            try {
              const r = await runAdbBuffer(['-s', conn.deviceId, 'exec-out', 'screencap', '-p'], 10000);
              if (r.code !== 0 || !r.stdout.length) throw new Error(r.stderr.trim() || 'screencap failed');
              const base64 = r.stdout.toString('base64');
              return { content: [{ type: 'image', data: base64, mimeType: 'image/png' }] };
            } catch (e) {
              return { content: [{ type: 'text', text: 'Screenshot failed: ' + e.message }], isError: true };
            }
          }

          case 'android_hierarchy': {
            const { id } = args;
            const conn = androidConnections.get(id);
            if (!conn) return { content: [{ type: 'text', text: 'not connected' }], isError: true };
            try {
              let xml = '';
              const dump = await runAdbArgs(['-s', conn.deviceId, 'shell', 'uiautomator2', 'dump', '/sdcard/dump.xml'], 5000);
              if (dump.code === 0) {
                const cat = await runAdbArgs(['-s', conn.deviceId, 'shell', 'cat', '/sdcard/dump.xml'], 5000);
                if (cat.code === 0) xml = cat.stdout;
              }
              if (!xml) {
                const fallback = await runAdbArgs(['-s', conn.deviceId, 'shell', 'dumpsys', 'uifault', 'uihierarchy'], 5000);
                if (fallback.code === 0) xml = fallback.stdout;
              }
              if (!xml) return { content: [{ type: 'text', text: 'Hierarchy dump failed' }], isError: true };
              return { content: [{ type: 'text', text: xml }] };
            } catch (e) {
              return { content: [{ type: 'text', text: 'Hierarchy dump failed: ' + e.message }], isError: true };
            }
          }

          case 'android_pageinfo': {
            const { id } = args;
            const conn = androidConnections.get(id);
            if (!conn) return { content: [{ type: 'text', text: 'not connected' }], isError: true };
            try {
              const shot = await runAdbBuffer(['-s', conn.deviceId, 'exec-out', 'screencap', '-p'], 10000);
              const screenshot = shot.code === 0 && shot.stdout.length ? shot.stdout.toString('base64') : '';
              let xml = '';
              const dump = await runAdbArgs(['-s', conn.deviceId, 'shell', 'uiautomator2', 'dump', '/sdcard/dump.xml'], 5000);
              if (dump.code === 0) {
                const cat = await runAdbArgs(['-s', conn.deviceId, 'shell', 'cat', '/sdcard/dump.xml'], 5000);
                if (cat.code === 0) xml = cat.stdout;
              }
              if (!xml) {
                const fallback = await runAdbArgs(['-s', conn.deviceId, 'shell', 'dumpsys', 'uifault', 'uihierarchy'], 5000);
                if (fallback.code === 0) xml = fallback.stdout;
              }
              const prop = async (key) => {
                const r = await runAdbArgs(['-s', conn.deviceId, 'shell', 'getprop', key], 3000);
                return r.code === 0 ? r.stdout.trim() : '';
              };
              const [model, manufacturer, version] = await Promise.all([
                prop('ro.product.model'), prop('ro.product.manufacturer'), prop('ro.build.version.release'),
              ]);
              return { content: [{ type: 'text', text: JSON.stringify({ screenshot, xml, deviceInfo: { model, manufacturer, version } }) }] };
            } catch (e) {
              return { content: [{ type: 'text', text: 'Page info failed: ' + e.message }], isError: true };
            }
          }

          case 'android_tap': {
            const { id, x, y } = args;
            const conn = androidConnections.get(id);
            if (!conn) return { content: [{ type: 'text', text: 'not connected' }], isError: true };
            const safeX = sanitizeCoordinate(x);
            const safeY = sanitizeCoordinate(y);
            try {
              const r = await runAdbArgs(['-s', conn.deviceId, 'shell', 'input', 'tap', String(safeX), String(safeY)], 5000);
              if (r.code !== 0) throw new Error(r.stderr.trim() || 'tap failed');
              return { content: [{ type: 'text', text: 'ok' }] };
            } catch (e) {
              return { content: [{ type: 'text', text: e.message }], isError: true };
            }
          }

          case 'android_swipe': {
            const { id, startX, startY, endX, endY, duration } = args;
            const conn = androidConnections.get(id);
            if (!conn) return { content: [{ type: 'text', text: 'not connected' }], isError: true };
            const safeStartX = sanitizeCoordinate(startX);
            const safeStartY = sanitizeCoordinate(startY);
            const safeEndX = sanitizeCoordinate(endX);
            const safeEndY = sanitizeCoordinate(endY);
            const safeDur = sanitizeCoordinate(duration, 300);
            try {
              const r = await runAdbArgs(['-s', conn.deviceId, 'shell', 'input', 'touchscreen', 'swipe',
                String(safeStartX), String(safeStartY), String(safeEndX), String(safeEndY), String(safeDur)], 5000);
              if (r.code !== 0) throw new Error(r.stderr.trim() || 'swipe failed');
              return { content: [{ type: 'text', text: 'ok' }] };
            } catch (e) {
              return { content: [{ type: 'text', text: e.message }], isError: true };
            }
          }

          case 'android_text': {
            const { id, text } = args;
            const conn = androidConnections.get(id);
            if (!conn) return { content: [{ type: 'text', text: 'not connected' }], isError: true };
            if (!text || typeof text !== 'string') return { content: [{ type: 'text', text: 'Invalid text' }], isError: true };
            // Sanitize text: remove dangerous shell characters, keep only safe ones
            // Android input text uses %s for spaces
            const safeText = text.replace(/[^a-zA-Z0-9._+\-=:,@#% ]/g, '').substring(0, 500);
            const escaped = safeText.replace(/ /g, '%s');
            try {
              const r = await runAdbArgs(['-s', conn.deviceId, 'shell', 'input', 'text', escaped], 5000);
              if (r.code !== 0) throw new Error(r.stderr.trim() || 'text failed');
              return { content: [{ type: 'text', text: 'ok' }] };
            } catch (e) {
              return { content: [{ type: 'text', text: e.message }], isError: true };
            }
          }

          case 'android_key': {
            const { id, keycode } = args;
            const conn = androidConnections.get(id);
            if (!conn) return { content: [{ type: 'text', text: 'not connected' }], isError: true };
            const safeKeycode = parseInt(keycode, 10);
            if (isNaN(safeKeycode) || safeKeycode < 0 || safeKeycode > 300) return { content: [{ type: 'text', text: 'Invalid keycode' }], isError: true };
            try {
              const r = await runAdbArgs(['-s', conn.deviceId, 'shell', 'input', 'keyevent', String(safeKeycode)], 5000);
              if (r.code !== 0) throw new Error(r.stderr.trim() || 'keyevent failed');
              return { content: [{ type: 'text', text: 'ok' }] };
            } catch (e) {
              return { content: [{ type: 'text', text: e.message }], isError: true };
            }
          }

          case 'android_disconnect': {
            const { id } = args;
            const conn = androidConnections.get(id);
            if (conn) { androidConnections.delete(id); if (mainWindow) mainWindow.webContents.send('android:data:' + id, '[Android device disconnected]\r\n'); }
            return { content: [{ type: 'text', text: 'disconnected' }] };
          }

          // ── Control Service ────────────────────────────────────────────────
          case 'control_mouse_position': {
            if (!controlService?.mouse) return { content: [{ type: 'text', text: 'control service not available' }], isError: true };
            const result = await controlService.mouse.getPosition();
            return { content: [{ type: 'text', text: JSON.stringify(result) }] };
          }

          case 'control_mouse_move': {
            if (!controlService?.mouse) return { content: [{ type: 'text', text: 'control service not available' }], isError: true };
            await controlService.mouse.setPosition(args.x, args.y);
            return { content: [{ type: 'text', text: JSON.stringify({ ok: true }) }] };
          }

          case 'control_mouse_click': {
            if (!controlService?.mouse) return { content: [{ type: 'text', text: 'control service not available' }], isError: true };
            await controlService.mouse.click(args.x, args.y, args.button);
            return { content: [{ type: 'text', text: JSON.stringify({ ok: true }) }] };
          }

          case 'control_mouse_drag': {
            if (!controlService?.mouse) return { content: [{ type: 'text', text: 'control service not available' }], isError: true };
            await controlService.mouse.drag(args.fromX, args.fromY, args.toX, args.toY);
            return { content: [{ type: 'text', text: JSON.stringify({ ok: true }) }] };
          }

          case 'control_keyboard_type': {
            if (!isAutomationSupported()) return automationDeniedToolResult();
            if (!controlService?.keyboard) return { content: [{ type: 'text', text: 'control service not available' }], isError: true };
            await controlService.keyboard.typeText(args.text);
            return { content: [{ type: 'text', text: JSON.stringify({ ok: true }) }] };
          }

          case 'control_keyboard_press': {
            if (!isAutomationSupported()) return automationDeniedToolResult();
            if (!controlService?.keyboard) return { content: [{ type: 'text', text: 'control service not available' }], isError: true };
            await controlService.keyboard.pressKey(args.key);
            return { content: [{ type: 'text', text: JSON.stringify({ ok: true }) }] };
          }

          case 'control_keyboard_press_keys': {
            if (!isAutomationSupported()) return automationDeniedToolResult();
            if (!controlService?.keyboard) return { content: [{ type: 'text', text: 'control service not available' }], isError: true };
            await controlService.keyboard.pressKeys(args.keys);
            return { content: [{ type: 'text', text: JSON.stringify({ ok: true }) }] };
          }

          case 'control_screen_capture': {
            if (!mainWindow) return { content: [{ type: 'text', text: 'no window' }], isError: true };
            try {
              const img = await mainWindow.webContents.capturePage();
              return { content: [{ type: 'image', data: img.toPNG().toString('base64'), mimeType: 'image/png' }] };
            } catch (e) { return { content: [{ type: 'text', text: e.message }], isError: true }; }
          }

          case 'control_screen_capture_region': {
            if (!mainWindow) return { content: [{ type: 'text', text: 'no window' }], isError: true };
            try {
              const img = await mainWindow.webContents.capturePage();
              const size = img.getSize();
              const x = Math.max(0, Math.min(args.x || 0, size.width));
              const y = Math.max(0, Math.min(args.y || 0, size.height));
              const w = Math.max(1, Math.min(args.width || size.width, size.width - x));
              const h = Math.max(1, Math.min(args.height || size.height, size.height - y));
              const cropped = img.crop({ x, y, width: w, height: h });
              return { content: [{ type: 'image', data: cropped.toPNG().toString('base64'), mimeType: 'image/png' }] };
            } catch (e) { return { content: [{ type: 'text', text: e.message }], isError: true }; }
          }

          case 'control_screen_capture_window': {
            if (!mainWindow) return { content: [{ type: 'text', text: 'no window' }], isError: true };
            try {
              const img = await mainWindow.webContents.capturePage();
              return { content: [{ type: 'image', data: img.toPNG().toString('base64'), mimeType: 'image/png' }] };
            } catch (e) { return { content: [{ type: 'text', text: e.message }], isError: true }; }
          }

          case 'control_screen_bring_to_foreground': {
            if (!controlService?.screen) return { content: [{ type: 'text', text: 'control service not available' }], isError: true };
            await controlService.screen.bringToForeground();
            return { content: [{ type: 'text', text: JSON.stringify({ ok: true }) }] };
          }

          case 'control_screen_list': {
            if (!controlService?.screen?.list) return { content: [{ type: 'text', text: 'control service not available' }], isError: true };
            try {
              const screens = await controlService.screen.list();
              return { content: [{ type: 'text', text: JSON.stringify(screens) }] };
            } catch (e) {
              return { content: [{ type: 'text', text: 'Screen list failed: ' + e.message }], isError: true };
            }
          }

          // ── ADB ────────────────────────────────────────────────────────────
          case 'exec_adb': {
            const { args: adbArgs } = args;
            if (!Array.isArray(adbArgs)) return { content: [{ type: 'text', text: 'args must be an array' }], isError: true };
            const r = await runAdbArgs(adbArgs, 15000);
            return { content: [{ type: 'text', text: JSON.stringify({ ok: r.code === 0, stdout: r.stdout, stderr: r.stderr, code: r.code }) }] };
          }

          // ── App Debug ──────────────────────────────────────────────────────
          case 'app_get_state': {
            if (!mainWindow) return { content: [{ type: 'text', text: 'no window' }], isError: true };
            try {
              const result = await mainWindow.webContents.executeJavaScript(`
                (function() {
                  const tabs = window.__seelelink_tabs || window.connTabs || [];
                  const activeId = window.__seelelink_active_tab || window.activeConnTabId || null;
                  const activeTabType = window.activeTab || null;
                  return JSON.stringify({
                    tabCount: tabs.length,
                    activeConnTabId: activeId,
                    activeTab: activeTabType,
                    tabs: tabs.map(function(t) { return { id: t.id, type: t.conn && t.conn.type, name: t.conn && t.conn.name, isConnected: t.isConnected, connId: t.connId }; })
                  });
                })()
              `, { timeout: 3000 });
              return { content: [{ type: 'text', text: result }] };
            } catch (e) {
              return { content: [{ type: 'text', text: JSON.stringify({ tabCount: 0, activeConnTabId: null, activeTab: null, error: e.message }) }] };
            }
          }

          case 'app_send_text': {
            if (!mainWindow) return { content: [{ type: 'text', text: 'no window' }], isError: true };
            for (const ch of (args.text || '')) {
              mainWindow.webContents.sendInputEvent({ type: 'keyDown', keyCode: ch, modifiers: [] });
              mainWindow.webContents.sendInputEvent({ type: 'keyUp', keyCode: ch, modifiers: [] });
            }
            return { content: [{ type: 'text', text: JSON.stringify({ ok: true, sent: args.text }) }] };
          }

          case 'app_get_connections': {
            try {
              const conns = loadConnectionsPublic();
              return { content: [{ type: 'text', text: JSON.stringify(conns) }] };
            } catch (e) {
              return { content: [{ type: 'text', text: JSON.stringify([]) }] };
            }
          }

          // ── Window Control ─────────────────────────────────────────────
          case 'window_bounds': {
            if (!mainWindow) return { content: [{ type: 'text', text: 'no window' }], isError: true };
            const b = mainWindow.getBounds();
            const c = mainWindow.getContentBounds();
            return { content: [{ type: 'text', text: JSON.stringify({ window: b, content: c, titleBarOffset: b.height - c.height }) }] };
          }

          case 'window_minimize': {
            if (mainWindow) mainWindow.minimize();
            return { content: [{ type: 'text', text: JSON.stringify({ ok: true }) }] };
          }

          case 'window_maximize': {
            if (mainWindow) {
              if (mainWindow.isMaximized()) mainWindow.unmaximize();
              else mainWindow.maximize();
            }
            return { content: [{ type: 'text', text: JSON.stringify({ ok: true }) }] };
          }

          case 'window_close': {
            if (mainWindow) mainWindow.close();
            return { content: [{ type: 'text', text: JSON.stringify({ ok: true }) }] };
          }

          case 'window_switch_tab': {
            broadcastSwitchTab(args.tab);
            return { content: [{ type: 'text', text: JSON.stringify({ ok: true, tab: args.tab }) }] };
          }

          // ── IR ─────────────────────────────────────────────────────────
          case 'ir_load': {
            try {
              const data = loadIRData();
              return { content: [{ type: 'text', text: JSON.stringify(data) }] };
            } catch (e) {
              return { content: [{ type: 'text', text: e.message }], isError: true };
            }
          }

          case 'ir_save': {
            try {
              saveIRData(args.data);
              return { content: [{ type: 'text', text: 'saved' }] };
            } catch (e) {
              return { content: [{ type: 'text', text: e.message }], isError: true };
            }
          }

          // ── Session Log ────────────────────────────────────────────────
          case 'log_get_config': {
            return { content: [{ type: 'text', text: JSON.stringify(getLogConfigPublic()) }] };
          }

          case 'log_set_config': {
            applyLogConfigPatch(args);
            saveConfig(appConfig);
            return { content: [{ type: 'text', text: JSON.stringify(getLogConfigPublic()) }] };
          }

          case 'log_get_dir': {
            return { content: [{ type: 'text', text: getLogDir() }] };
          }

          case 'log_open_folder': {
            let folder;
            if (args.logId) {
              const logPath = getSessionLogPath(args.logId);
              if (logPath) folder = path.dirname(logPath);
            } else {
              folder = getLogDir();
            }
            if (folder) { try { adapter.openFolder(shell, folder); } catch (e) { /* ignore */ } }
            return { content: [{ type: 'text', text: folder || '' }] };
          }

          // ── Settings ──────────────────────────────────────────────────
          case 'control_api_get_config': {
            const cfg = loadConfig().controlApi;
            return { content: [{ type: 'text', text: JSON.stringify({ enabled: cfg.enabled, host: cfg.host, port: cfg.port, listening: controlServer !== null }) }] };
          }

          case 'control_api_set_config': {
            const cfg = loadConfig();
            if (args.enabled !== undefined) cfg.controlApi.enabled = args.enabled;
            if (args.host !== undefined) cfg.controlApi.host = args.host;
            if (args.port !== undefined) cfg.controlApi.port = args.port;
            saveConfig(cfg);
            appConfig = cfg;
            startControlServer(cfg.controlApi);
            return { content: [{ type: 'text', text: JSON.stringify(cfg.controlApi) }] };
          }

          case 'mcp_api_get_config': {
            const pub = publicMcpConfig(loadConfig().mcpApi);
            return { content: [{ type: 'text', text: JSON.stringify({ enabled: pub.enabled, host: pub.host, port: pub.port, tokenSet: pub.tokenSet, tokenError: pub.tokenError, listening: pub.listening }) }] };
          }

          case 'mcp_api_set_config': {
            const cfg = loadConfig();
            const next = { ...cfg.mcpApi };
            if (args.enabled !== undefined) next.enabled = args.enabled;
            if (args.host !== undefined) next.host = args.host;
            if (args.port !== undefined) next.port = args.port;
            const tokenProvided = args.token !== undefined;
            const plainToken = tokenProvided ? String(args.token || '') : '';
            // Validate with the plaintext token before encrypting it for storage.
            const validationCfg = tokenProvided ? { ...next, token: plainToken || null } : next;
            if (next.enabled) {
              const validation = validateMcpServerConfig(validationCfg);
              if (!validation.ok) {
                return { content: [{ type: 'text', text: JSON.stringify({ ok: false, error: validation.error }) }], isError: true };
              }
            }
            if (tokenProvided) {
              const setRes = setMcpToken(plainToken, next);
              if (!setRes.ok) {
                return { content: [{ type: 'text', text: JSON.stringify({ ok: false, error: setRes.error }) }], isError: true };
              }
            }
            // No-op calls must not restart the HTTP server that is serving this
            // very request (that would hang up the client).
            const changed =
              next.enabled !== cfg.mcpApi.enabled ||
              next.host !== cfg.mcpApi.host ||
              next.port !== cfg.mcpApi.port ||
              (tokenProvided && (plainToken !== '' || !!cfg.mcpApi.token));
            if (!changed) {
              return { content: [{ type: 'text', text: JSON.stringify(publicMcpConfig(next)) }] };
            }
            cfg.mcpApi = next;
            saveConfig(cfg);
            appConfig = cfg;
            // This tool is served by the MCP HTTP server itself. Restarting it
            // synchronously would close the socket for the current request, so
            // schedule the restart after the response is sent.
            setImmediate(() => {
              startMcpServer(cfg.mcpApi).catch((e) => log('MCP restart error:', e.message));
            });
            return { content: [{ type: 'text', text: JSON.stringify({ ...publicMcpConfig(cfg.mcpApi), restarting: true }) }] };
          }

          // ── App Debug ─────────────────────────────────────────────────
          case 'app_focus_tab': {
            if (!mainWindow) return { content: [{ type: 'text', text: 'no window' }], isError: true };
            try {
              // Safe: pass via postMessage to avoid template injection
              mainWindow.webContents.postMessage('seelelink:focus-tab', { tabId: args.tabId });
              return { content: [{ type: 'text', text: JSON.stringify({ ok: true }) }] };
            } catch (e) {
              return { content: [{ type: 'text', text: e.message }], isError: true };
            }
          }

          case 'app_get_focus': {
            if (!mainWindow) return { content: [{ type: 'text', text: 'no window' }], isError: true };
            try {
              const result = await mainWindow.webContents.executeJavaScript(`
                (function() {
                  const el = document.activeElement;
                  if (!el) return null;
                  return { tagName: el.tagName, className: el.className || '', id: el.id || '', textContent: (el.textContent || '').slice(0, 100) };
                })()
              `, { timeout: 3000 });
              return { content: [{ type: 'text', text: result ? JSON.stringify(result) : 'null' }] };
            } catch (e) {
              return { content: [{ type: 'text', text: e.message }], isError: true };
            }
          }

          case 'app_open_and_connect': {
            if (!mainWindow) return { content: [{ type: 'text', text: 'no window' }], isError: true };
            try {
              // Safe: pass via postMessage to avoid template injection
              mainWindow.webContents.postMessage('seelelink:open-connect', args);
              return { content: [{ type: 'text', text: JSON.stringify({ ok: true }) }] };
            } catch (e) {
              return { content: [{ type: 'text', text: e.message }], isError: true };
            }
          }

          case 'app_debug_iframes': {
            if (!mainWindow) return { content: [{ type: 'text', text: 'no window' }], isError: true };
            try {
              const result = await mainWindow.webContents.executeJavaScript(`
                JSON.stringify(window.__seelelink_iframes || [])
              `, { timeout: 3000 });
              return { content: [{ type: 'text', text: result }] };
            } catch (e) {
              return { content: [{ type: 'text', text: JSON.stringify([]) }] };
            }
          }

          // ── Keyboard (copy/paste/cut/selectAll) ────────────────────────────
          case 'control_keyboard_copy': {
            if (!isAutomationSupported()) return automationDeniedToolResult();
            if (!controlService?.keyboard) return { content: [{ type: 'text', text: 'control service not available' }], isError: true };
            try { await controlService.keyboard.copy(); return { content: [{ type: 'text', text: JSON.stringify({ ok: true }) }] }; }
            catch (e) { return { content: [{ type: 'text', text: JSON.stringify({ ok: false, error: e.message }) }] }; }
          }
          case 'control_keyboard_paste': {
            if (!isAutomationSupported()) return automationDeniedToolResult();
            if (!controlService?.keyboard) return { content: [{ type: 'text', text: 'control service not available' }], isError: true };
            try { await controlService.keyboard.paste(); return { content: [{ type: 'text', text: JSON.stringify({ ok: true }) }] }; }
            catch (e) { return { content: [{ type: 'text', text: JSON.stringify({ ok: false, error: e.message }) }] }; }
          }
          case 'control_keyboard_cut': {
            if (!isAutomationSupported()) return automationDeniedToolResult();
            if (!controlService?.keyboard) return { content: [{ type: 'text', text: 'control service not available' }], isError: true };
            try { await controlService.keyboard.cut(); return { content: [{ type: 'text', text: JSON.stringify({ ok: true }) }] }; }
            catch (e) { return { content: [{ type: 'text', text: JSON.stringify({ ok: false, error: e.message }) }] }; }
          }
          case 'control_keyboard_select_all': {
            if (!isAutomationSupported()) return automationDeniedToolResult();
            if (!controlService?.keyboard) return { content: [{ type: 'text', text: 'control service not available' }], isError: true };
            try { await controlService.keyboard.selectAll(); return { content: [{ type: 'text', text: JSON.stringify({ ok: true }) }] }; }
            catch (e) { return { content: [{ type: 'text', text: JSON.stringify({ ok: false, error: e.message }) }] }; }
          }

          // ── Debug ─────────────────────────────────────────────────────────
          case 'control_debug_set_level': {
            if (!controlService?.debug) return { content: [{ type: 'text', text: 'control service not available' }], isError: true };
            const ok = controlService.debug.setLevel(args.level);
            return { content: [{ type: 'text', text: JSON.stringify({ ok, level: controlService.debug.getLevel() }) }] };
          }
          case 'control_debug_export': {
            if (!controlService?.debug) return { content: [{ type: 'text', text: 'control service not available' }], isError: true };
            try {
              const data = controlService.debug.export(args.format);
              return { content: [{ type: 'text', text: JSON.stringify({ ok: true, data }) }] };
            } catch (e) {
              return { content: [{ type: 'text', text: JSON.stringify({ ok: false, error: e.message }) }] };
            }
          }

          // ── Window State ─────────────────────────────────────────────────
          case 'window_is_maximized': {
            return { content: [{ type: 'text', text: JSON.stringify({ isMaximized: mainWindow ? mainWindow.isMaximized() : false }) }] };
          }
          case 'window_start_debug': {
            if (mainWindow) mainWindow.webContents.send('window:startDebug');
            return { content: [{ type: 'text', text: JSON.stringify({ ok: true }) }] };
          }
          case 'window_stop_debug': {
            if (mainWindow) mainWindow.webContents.send('window:stopDebug');
            return { content: [{ type: 'text', text: JSON.stringify({ ok: true }) }] };
          }

          // ── Android ───────────────────────────────────────────────────────
          case 'android_get_local_ip': {
            try {
              const interfaces = os.networkInterfaces();
              const ips = [];
              for (const [name, addrs] of Object.entries(interfaces)) {
                if (!addrs) continue;
                for (const addr of addrs) {
                  if (addr.family === 'IPv4' && !addr.internal) {
                    ips.push({ name, ip: addr.address, netmask: addr.netmask, mac: addr.mac });
                  }
                }
              }
              return { content: [{ type: 'text', text: JSON.stringify({ ok: true, ips }) }] };
            } catch (e) {
              return { content: [{ type: 'text', text: JSON.stringify({ ok: false, error: e.message }) }] };
            }
          }
          case 'android_scan_network': {
            // schema 使用平铺参数(timeout/targetIp/port),兼容历史的 options 嵌套
            const o = args.options && typeof args.options === 'object' ? args.options : {};
            const merged = {
              timeout: args.timeout !== undefined ? args.timeout : o.timeout,
              targetIp: args.targetIp !== undefined ? args.targetIp : o.targetIp,
              port: args.port !== undefined ? args.port : o.port,
              allowSubnetScan: args.allowSubnetScan !== undefined ? args.allowSubnetScan === true : o.allowSubnetScan === true,
            };
            const result = await handleControlCommand({ cmd: 'android:scanNetwork', args: [merged] });
            return { content: [{ type: 'text', text: JSON.stringify(result) }] };
          }

          // ── Config ────────────────────────────────────────────────────────
          case 'control_api_find_available_port': {
            const host = (args.host || '127.0.0.1');
            return new Promise((resolve) => {
              findAvailablePort(host, 9000, (port) => {
                resolve({ content: [{ type: 'text', text: JSON.stringify({ ok: true, port }) }] });
              });
            });
          }
          case 'mcp_api_find_available_port': {
            const host = (args.host || '127.0.0.1');
            return new Promise((resolve) => {
              findAvailablePort(host, 9100, (port) => {
                resolve({ content: [{ type: 'text', text: JSON.stringify({ ok: true, port }) }] });
              });
            });
          }

          // ── Plugins ───────────────────────────────────────────────────────
          case 'plugin_list': {
            const list = Array.from(loadedPlugins.values()).map(p => ({
              id: p.manifest.id, name: p.manifest.name, version: p.manifest.version,
              type: p.manifest.type, description: p.manifest.description || '', enabled: p.enabled,
            }));
            return { content: [{ type: 'text', text: JSON.stringify(list) }] };
          }
          case 'plugin_get': {
            const p = loadedPlugins.get(args.pluginId);
            if (!p) return { content: [{ type: 'text', text: JSON.stringify({ error: 'Plugin not found' }) }], isError: true };
            return { content: [{ type: 'text', text: JSON.stringify({
              id: p.manifest.id, name: p.manifest.name, version: p.manifest.version,
              type: p.manifest.type, description: p.manifest.description || '', enabled: p.enabled,
              hasActivate: !!p.instance.onActivate, hasDeactivate: !!p.instance.onDeactivate, hasUninstall: !!p.instance.onUninstall,
            }) }] };
          }
          case 'plugin_enable': {
            try { await enablePlugin(args.pluginId); return { content: [{ type: 'text', text: JSON.stringify({ ok: true }) }] }; }
            catch (e) { return { content: [{ type: 'text', text: JSON.stringify({ ok: false, error: e.message }) }] }; }
          }
          case 'plugin_disable': {
            try { await disablePlugin(args.pluginId); return { content: [{ type: 'text', text: JSON.stringify({ ok: true }) }] }; }
            catch (e) { return { content: [{ type: 'text', text: JSON.stringify({ ok: false, error: e.message }) }] }; }
          }
          case 'plugin_uninstall': {
            const p = loadedPlugins.get(args.pluginId);
            if (!p) return { content: [{ type: 'text', text: JSON.stringify({ error: 'Plugin not found' }) }], isError: true };
            try {
              if (p.enabled) await disablePlugin(args.pluginId);
              if (p.instance.onUninstall) { try { await p.instance.onUninstall(); } catch (e) { log('plugin uninstall hook failed:', e.message); } }
              if (fs.existsSync(p.dir)) fs.rmSync(p.dir, { recursive: true, force: true });
              loadedPlugins.delete(args.pluginId);
              const cfgFile = path.join(PLUGIN_CONFIG_DIR, `${args.pluginId}.json`);
              if (fs.existsSync(cfgFile)) fs.unlinkSync(cfgFile);
              return { content: [{ type: 'text', text: JSON.stringify({ ok: true }) }] };
            } catch (e) { return { content: [{ type: 'text', text: JSON.stringify({ ok: false, error: e.message }) }] }; }
          }

          // ── Dialog ───────────────────────────────────────────────────────
          case 'dialog_open_directory': {
            const result = await handleControlCommand({ cmd: 'dialog:openDirectory', args: [] });
            return { content: [{ type: 'text', text: JSON.stringify(result) }] };
          }

          // ── App Info ─────────────────────────────────────────────────────
          case 'app_get_info': {
            return { content: [{ type: 'text', text: JSON.stringify({
              name: 'SeeleLink',
              version: app.getVersion(),
              platform: process.platform,
              arch: process.arch,
              electron: process.versions.electron,
              node: process.versions.node,
            }) }] };
          }

          // ── Device Agent (LAN) ─────────────────────────────────────────
          case 'device_list': {
            const list = Array.from(deviceOps.devices.values()).map((d) => ({
              name: d.name, host: d.host, port: d.port, caps: d.caps,
              version: d.version, auth: d.auth,
              lastSeen: new Date(d.lastSeen).toISOString(),
            }));
            return ok({ ok: true, devices: list });
          }
          case 'device_status':
            return ok(await deviceOps.status(args));
          case 'device_command':
            return ok(await deviceOps.command(args));
          case 'device_display_image': {
            let data = args.data;
            if (args.path) {
              try { data = fs.readFileSync(args.path).toString('base64'); }
              catch (e) { return fail('cannot read image: ' + e.message); }
            }
            if (!data) return fail('path or data required');
            return ok(await deviceOps.command({
              host: args.host, port: args.port, token: args.token,
              cmd: 'device:display:image',
              args: { format: 'png', data, fit: args.fit || 'contain' },
            }));
          }
          case 'device_display_plug':
            return ok(await deviceOps.command({
              host: args.host, port: args.port, token: args.token,
              cmd: 'device:display:plug', args: { on: !!args.on },
            }));
          case 'device_udisk_mount':
            return ok(await deviceOps.command({
              host: args.host, port: args.port, token: args.token,
              cmd: 'device:usb:udisk:mount',
              args: args.backing ? { backing: args.backing } : {},
            }));
          case 'device_udisk_eject':
            return ok(await deviceOps.command({
              host: args.host, port: args.port, token: args.token,
              cmd: 'device:usb:udisk:eject',
            }));
          case 'device_serial_list':
            return ok(await deviceOps.command({
              host: args.host, port: args.port, token: args.token,
              cmd: 'device:serial:list',
            }));
          case 'device_serial_open':
            return ok(await deviceOps.command({
              host: args.host, port: args.port, token: args.token,
              cmd: 'device:serial:open',
              args: { device: args.device, baud: args.baud || 115200 },
            }));
          case 'device_serial_write': {
            const text = String(args.data || '') + (args.newline === false ? '' : '\r\n');
            return ok(await deviceOps.command({
              host: args.host, port: args.port, token: args.token,
              cmd: 'device:serial:write',
              args: { data: Buffer.from(text, 'utf8').toString('base64') },
            }));
          }
          case 'device_serial_close':
            return ok(await deviceOps.command({
              host: args.host, port: args.port, token: args.token,
              cmd: 'device:serial:close',
            }));
          case 'device_ftp_list':
            return ok(await deviceOps.command({
              host: args.host, port: args.port, token: args.token,
              cmd: 'device:ftp:list', args: { path: args.path || '/' },
            }));

          // ── FTP ────────────────────────────────────────────────────────
          case 'ftp_connect': {
            const pw = resolveSavedConnectionPassword(args.connectionId || args.savedConnectionId, args.password);
            if (!pw.ok) return fail(pw.error);
            return ok(await ftpOps.connect(args.connId, {
              host: args.host, port: args.port, username: args.username, password: pw.password,
            }));
          }
          case 'ftp_list':
            return ok(await ftpOps.list(args.connId, args.dir));
          case 'ftp_pwd':
            return ok(await ftpOps.pwd(args.connId));
          case 'ftp_cwd':
            return ok(await ftpOps.cwd(args.connId, args.dir));
          case 'ftp_mkdir':
            return ok(await ftpOps.mkdir(args.connId, args.dir));
          case 'ftp_delete':
            return ok(await ftpOps.del(args.connId, args.path));
          case 'ftp_upload':
            return ok(await ftpOps.upload(args.connId, args.localPath, args.remoteDir));
          case 'ftp_download':
            return ok(await ftpOps.download(args.connId, args.remotePath, args.localDir, args.expectedSize, args.transferId));
          case 'ftp_cancel':
            return ok(ftpOps.cancel(args.transferId));
          case 'ftp_disconnect':
            return ok(ftpOps.disconnect(args.connId));

          // ── Android screen mirroring (scrcpy) ──────────────────────────
          case 'android_stream_start':
            return ok(await scrcpyManager.start(args.deviceId, args.options || {}));
          case 'android_stream_stop':
            return ok(await scrcpyManager.stop(args.deviceId));
          case 'android_stream_status':
            return ok(scrcpyManager.status(args.deviceId));
          case 'android_stream_control':
            return ok(scrcpyManager.sendControl(args.deviceId, args.event));

          // ── IR board ───────────────────────────────────────────────────
          case 'irboard_list':
            return ok(await irBoardOps.list({ force: !!args.force, probe: args.probe === true }));
          case 'irboard_connect':
            return ok(await irBoardOps.connect(args.connId, args.port));
          case 'irboard_send': {
            let params;
            try {
              params = irBoardOps.normalizeFrameParams(args.header, args.addr, args.cmd);
            } catch (e) {
              return fail('invalid irboard_send arguments: ' + e.message);
            }
            const connId = irBoardOps.resolveConnId(args.connId);
            return ok(await irBoardOps.send(connId, params.header, params.addr, params.cmd));
          }
          case 'irboard_send_raw':
            return ok(await irBoardOps.sendRaw(irBoardOps.resolveConnId(args.connId), args.hex));
          case 'irboard_disconnect':
            return ok(irBoardOps.disconnect(irBoardOps.resolveConnId(args.connId)));

          // ── ADB Bridge ─────────────────────────────────────────────────
          case 'adb_bridge_status':
            return ok(await adbBridgeOps.status());
          case 'adb_bridge_start_server':
            return ok(await adbBridgeOps.startServer());
          case 'adb_bridge_start':
            return ok(await adbBridgeOps.startTunnel(args));
          case 'adb_bridge_stop':
            return ok(adbBridgeOps.stopTunnel());
          case 'adb_bridge_tunnel_status':
            return ok(await adbBridgeOps.tunnelStatus());

          // ── WebBridge ──────────────────────────────────────────────────
          case 'web_bridge_get_config': {
            const connectedIps = [];
            for (const [, cl] of webBridgeClients) {
              if (cl.authenticated) connectedIps.push(cl.ip);
            }
            let lanIp = '127.0.0.1';
            for (const addrs of Object.values(os.networkInterfaces())) {
              for (const a of addrs || []) {
                if (a.family === 'IPv4' && !a.internal) { lanIp = a.address; break; }
              }
              if (lanIp !== '127.0.0.1') break;
            }
            const wbPublic = getWebBridgePublicConfig();
            return ok({
              enabled: appConfig.webBridge?.enabled ?? true,
              // D-02: never return the token through config queries.
              hasToken: !!(appConfig.webBridge?.token || appConfig.webBridge?.tokenUnavailable),
              tokenSet: !!(appConfig.webBridge?.token || appConfig.webBridge?.tokenUnavailable),
              tokenError: wbPublic.tokenError,
              port: appConfig.webBridge?.port || 9382,
              host: wbPublic.host,
              allowRemote: appConfig.webBridge?.allowRemote === true,
              remote: wbPublic.remote,
              connectedIps,
              lanIp,
            });
          }
          case 'web_bridge_set_enabled': {
            if (!appConfig.webBridge) appConfig.webBridge = {};
            appConfig.webBridge.enabled = !!args.enabled;
            saveConfig(appConfig);
            if (appConfig.webBridge.enabled) {
              const started = await startWebBridgeServer(appConfig.webBridge);
              if (!started) {
                const bind = getWebBridgeRuntimePolicy(appConfig.webBridge).bind;
                return fail(bind.error || 'WebBridge failed to start');
              }
            } else {
              stopWebBridgeServer();
            }
            return ok({ ok: true, enabled: appConfig.webBridge.enabled });
          }
          case 'web_bridge_regenerate_token': {
            const newToken = generateToken();
            const setRes = setWebBridgeToken(newToken);
            if (!setRes.ok) return fail(setRes.error);
            saveConfig(appConfig);
            return ok({ ok: true, token: newToken });
          }
          case 'web_bridge_set_token': {
            if (!args.token || args.token.length < 8) return fail('token must be at least 8 characters');
            if (!appConfig.webBridge) appConfig.webBridge = {};
            const tokenBind = validateWebBridgeBindConfig({ ...appConfig.webBridge, token: args.token }, process.env);
            if (!tokenBind.allowed && tokenBind.remote) return fail(tokenBind.error);
            const setRes = setWebBridgeToken(args.token);
            if (!setRes.ok) return fail(setRes.error);
            saveConfig(appConfig);
            return ok({ ok: true });
          }

          // ── Log sessions ───────────────────────────────────────────────
          case 'log_session_start':
            return ok(await logSessionOps.startLogcat(args.connId, args.options || {}));
          case 'log_session_stop':
            return ok(logSessionOps.stopLogcat(args.connId));
          case 'log_session_list':
            return ok(logSessionOps.list());
          case 'log_session_cleanup':
            return ok(logSessionOps.cleanup());
          case 'log_session_delete':
            return ok(logSessionOps.delSession(args.device, args.session));
          case 'log_session_open':
            return ok(logSessionOps.openSession(args.device, args.session));
          case 'log_session_config':
            return ok(logSessionOps.getSetConfig(args.patch));

          // ── Presets ────────────────────────────────────────────────────
          case 'presets_list':
            return ok(await presetOps.list());
          case 'presets_get':
            return ok(await presetOps.get(args.id));

          // ── Startup ────────────────────────────────────────────────────
          case 'startup_get_config': {
            const cfg = appConfig.startup || {};
            return ok({
              autoLaunch: readAutoLaunchState(),
              launchHidden: cfg.launchHidden !== false,
              minimizeToTray: cfg.minimizeToTray !== false,
            });
          }
          case 'startup_set_config': {
            const cfg = { ...appConfig.startup, ...args };
            appConfig.startup = cfg;
            saveConfig(appConfig);
            if (adapter.capabilities().features.autoLaunch && typeof args.autoLaunch === 'boolean') {
              try {
                if (process.platform === 'darwin') {
                  app.setLoginItemSettings({ openAtLogin: args.autoLaunch, openAsHidden: cfg.launchHidden !== false });
                } else {
                  app.setLoginItemSettings({ openAtLogin: args.autoLaunch, args: cfg.launchHidden !== false ? ['--hidden'] : [] });
                }
              } catch (e) { log('startup:setConfig auto-launch error:', e.message); }
            }
            return ok({
              autoLaunch: readAutoLaunchState(),
              launchHidden: cfg.launchHidden !== false,
              minimizeToTray: cfg.minimizeToTray !== false,
            });
          }

          // ── Update ─────────────────────────────────────────────────────
          case 'update_get_state':
            return ok(updater ? { ...updater.state } : { status: 'unavailable' });
          case 'update_check':
            if (!updater) return fail('updater not ready');
            return ok(await updater.check());
          case 'update_download':
            if (!updater) return fail('updater not ready');
            return ok(await updater.download());
          case 'update_install':
            if (!updater) return fail('updater not ready');
            return ok(await updater.install());

          // ── Misc / recently added ──────────────────────────────────────
          case 'adb_get_status':
            return ok(await pollAdbStatus(true));
          case 'app_get_capabilities':
            return ok(platformLayer.getCapabilities());
          case 'app_save_connection': {
            const conn = args.connection;
            if (!conn || !conn.id) return fail('connection.id required');
            const conns = upsertConnection(loadStoredConnections(), conn);
            try { saveConnections(conns); } catch (e) { return fail(e.message); }
            broadcastConnectionsChanged();
            return ok({ ok: true, id: conn.id });
          }
          case 'app_delete_connection': {
            if (!args.id) return fail('id required');
            try { saveConnections(loadStoredConnections().filter((c) => c.id !== args.id)); }
            catch (e) { return fail(e.message); }
            broadcastConnectionsChanged();
            return ok({ ok: true, id: args.id });
          }
          case 'shell_show_item_in_folder':
            try { shell.showItemInFolder(String(args.targetPath)); return ok({ ok: true }); }
            catch (e) { return fail(e.message); }
          case 'window_is_fullscreen':
            return ok({ isFullScreen: mainWindow ? mainWindow.isFullScreen() : false });
          case 'window_hide':
            if (mainWindow) mainWindow.hide();
            return ok({ ok: true });
          case 'control_mouse_double_click': {
            if (!controlService?.mouse) return fail('control service not available');
            try { await controlService.mouse.doubleClick(args.x, args.y); return ok({ ok: true }); }
            catch (e) { return fail(e.message); }
          }
          case 'control_debug_get_logs':
            if (!controlService?.debug) return fail('control service not available');
            return ok(controlService.debug.getLogs(args.filter));
          case 'control_debug_get_stats':
            if (!controlService?.debug) return fail('control service not available');
            return ok(controlService.debug.getStats());
          case 'control_debug_clear':
            if (!controlService?.debug) return fail('control service not available');
            controlService.debug.clear();
            return ok({ ok: true });
          case 'control_platform_info': {
            const platform = require('./platform/index.cjs');
            const info = platform.getPlatformInfo();
            return ok({ type: info.platform, arch: info.arch });
          }
          case 'android_get_local_ip_for_target':
            return ok(await handleControlCommand({ cmd: 'android:getLocalIpForTarget', args: [args.target] }));

          default:
            return { content: [{ type: 'text', text: 'Unknown tool: ' + name }], isError: true };
        }
      } catch (err) {
        return { content: [{ type: 'text', text: err.message }], isError: true };
      }
    });
      return srv;
    }


    // HTTP server for MCP
    const server = http.createServer(async (req, res) => {
      // CORS: browser origins are restricted. Non-browser clients (no Origin)
// are still allowed; a disallowed Origin is rejected before any tool runs,
// not just stripped from the response (CORS alone does not stop side effects).
      const origin = req.headers.origin || '';
      const originAllowed = isMcpOriginAllowed(cfg, origin);
      if (!originAllowed) {
        res.writeHead(403, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32003, message: 'Origin not allowed' } }));
        return;
      }
      if (origin) res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, MCP-Session-ID, Authorization');
      if (req.method === 'OPTIONS') { res.writeHead(204); res.end(); return; }

      if (req.url === '/health') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ status: 'ok', service: 'SeeleLink MCP' }));
        return;
      }

      // Optional Bearer token auth: 设置 mcpApi.token 后,非健康检查请求必须携带
      // Authorization: Bearer <token>
      const cfgToken = runtimeToken;
      if (cfgToken) {
        const auth = req.headers['authorization'] || '';
        const sp = auth.indexOf(' ');
        const scheme = sp > 0 ? auth.slice(0, sp) : '';
        const token = sp > 0 ? auth.slice(sp + 1) : '';
        if (scheme !== 'Bearer' || !timingSafeEqualString(token, cfgToken)) {
          log('MCP: unauthorized request (missing/invalid Bearer token)');
          res.writeHead(401, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32001, message: 'Unauthorized: missing or invalid Bearer token' } }));
          return;
        }
      }

      // Parse body for POST requests (bounded size, R2-08)
      let body = null;
      if (req.method === 'POST') {
        try {
          body = await new Promise((resolve, reject) => {
            let data = '';
            let tooLarge = false;
            req.on('data', chunk => {
              if (tooLarge) return;
              data += chunk;
              if (Buffer.byteLength(data, 'utf8') > MAX_MCP_BODY_BYTES) {
                tooLarge = true;
                const err = new Error('request body too large');
                err.code = 'BODY_TOO_LARGE';
                reject(err);
              }
            });
            req.on('end', () => {
              if (tooLarge) return;
              try { resolve(data ? JSON.parse(data) : null); }
              catch (e) { reject(e); }
            });
            req.on('error', reject);
          });
        } catch (e) {
          if (e && e.code === 'BODY_TOO_LARGE') {
            log('MCP body too large (limit', MAX_MCP_BODY_BYTES, 'bytes)');
            try { req.resume(); } catch (e2) { /* ignore */ }
            res.writeHead(413, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32002, message: 'Request body too large' } }));
            return;
          }
          log('MCP body parse error:', e.message);
        }
      }

      log('MCP: new request, method=' + req.method + ', url=' + req.url);
      // Create fresh stateless transport per request with JSON response mode
      // JSON mode: returns all responses as JSON and closes immediately (no SSE stream left open)
      // Stateless mode: SDK enforces one-request-per-transport
      const reqTransport = new StreamableHTTPServerTransport({
        enableJsonResponse: true,
      });
      const reqServer = createMcpServer();
      try {
        await reqServer.connect(reqTransport);
        await reqTransport.handleRequest(req, res, body);
      } catch (err) {
        log('MCP error:', err.message);
        if (!res.headersSent) { res.writeHead(500); res.end(); }
      } finally {
        try { await reqServer.close(); } catch (e) {}
      }
    });

    server.on('error', (e) => {
      log('MCP HTTP server error:', e.message);
      if (mcpHttpServer === server) mcpHttpServer = null;
    });
    // Resolve only after the socket is actually listening (or after a bind
    // error), so mcpApi:getConfig's `listening` field is accurate.
    await new Promise((resolve) => {
      const onListenError = (e) => {
        log('MCP server listen error:', e.message);
        resolve();
      };
      server.once('error', onListenError);
      server.listen(cfg.port, cfg.host, () => {
        server.removeListener('error', onListenError);
        log('MCP server listening on ' + cfg.host + ':' + cfg.port + ' (HTTP+SSE)');
        mcpHttpServer = server;
        resolve();
      });
    });
  } catch (e) {
    log('MCP server start error:', e.message);
  }
}

async function stopMcpServer() {
  const server = mcpHttpServer;
  mcpHttpServer = null;
  if (server) {
    await new Promise((resolve) => {
      let settled = false;
      let timer;
      const finish = () => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        resolve();
      };
      timer = setTimeout(finish, 1500);
      try { server.close(finish); } catch (e) { finish(); }
      // Force-close keep-alive sockets so close() cannot hang a restart.
      try { server.closeAllConnections?.(); } catch (e) { /* ignore */ }
    });
  }
  if (mcpServer) {
    try { mcpServer.close(); } catch (e) {}
    mcpServer = null;
    log('MCP server stopped');
  }
}

// ============================================================
// Control API Command Handler
// ============================================================

// NOTE: Whitelist removed for debug purposes - all commands are allowed
// const ALLOWED_CONTROL_COMMANDS = new Set([...]);

// ── Global ADB Path Finder ──────────────────────────────────────────────
// Defined globally so both handleControlCommand and scanAndroidNetwork can use it
function findAdbPath() {
  const { existsSync } = require('fs');
  const { execSync } = require('child_process');

  // Try PATH first（finder 由平台适配器提供：where / which）
  try {
    const output = execSync(adapter.adb.finder, { encoding: 'utf8', timeout: 5000 });
    const adbInPath = output.trim().split(/\r?\n/)[0];
    log('[ADB] Found in PATH:', adbInPath);
    if (adbInPath && existsSync(adbInPath)) return adbInPath;
  } catch (e) {
    log('[ADB] Not found in PATH:', e.message);
  }

  // 平台常见安装目录
  for (const dir of adapter.adb.searchDirs(os.homedir())) {
    const candidate = path.join(dir, adapter.adb.name);
    try {
      if (existsSync(candidate)) {
        log('[ADB] Found at:', candidate);
        return candidate;
      }
    } catch (e) { /* ignore */ }
  }

  log('[ADB] WARNING: adb not found, returning fallback');
  return adapter.adb.name;
}

// ============================================================
// scrcpy 投屏 — server jar 路径 / 视频帧广播 / 会话管理
// ============================================================
function getScrcpyServerPath() {
  if (app.isPackaged) {
    return path.join(process.resourcesPath, 'scrcpy', 'scrcpy-server');
  }
  return path.join(__dirname, '..', 'vendor', 'scrcpy', 'scrcpy-server');
}

/**
 * 视频事件分发:
 *  - Electron 渲染进程: IPC 直接传 Buffer(结构化克隆, 不走 base64)
 *  - WebBridge 浏览器: 先发 JSON 头, 再发二进制帧(客户端按序配对)
 */
function broadcastAndroidVideo(deviceId, ev) {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('android:video:' + deviceId, {
      type: ev.type,
      keyframe: ev.keyframe,
      pts: ev.pts,
      width: ev.width,
      height: ev.height,
      codec: ev.codec,
      data: ev.data,
      error: ev.error,
    });
  }

  const header = (ev.type === 'data' || ev.type === 'config')
    ? {
        type: 'android:video',
        deviceId,
        kind: ev.type,
        keyframe: !!ev.keyframe,
        pts: ev.pts || 0,
        codec: ev.codec,
        size: ev.data ? ev.data.length : 0,
      }
    : {
        type: 'android:video',
        deviceId,
        kind: ev.type,
        width: ev.width,
        height: ev.height,
        error: ev.error,
      };

  for (const [, client] of webBridgeClients) {
    if (!client.authenticated || client.ws.readyState !== 1) continue;
    try {
      client.ws.send(JSON.stringify(header));
      if (ev.type === 'data' || ev.type === 'config') client.ws.send(ev.data);
    } catch (e) { /* client gone */ }
  }
}

const scrcpyManager = new ScrcpyManager({
  getAdbPath: () => cachedFindAdbPath(),
  getServerPath: () => getScrcpyServerPath(),
  log,
  onEvent: (deviceId, ev) => broadcastAndroidVideo(deviceId, ev),
});

// 鼠标/键盘自动化命令的共享门禁集合定义在文件顶部(WebBridge/TCP/IPC/MCP 共用)。

async function handleControlCommand(req, context = {}) {
  if (!req || typeof req !== 'object') return { error: 'invalid request' };
  const { cmd, args = [] } = req;
  // Channel matters for token-bearing MCP config methods: the TCP Control API
  // is unauthenticated (loopback by default), while WebBridge is token-gated.
  const channel = context.channel || 'tcp';

  // Control API is loopback-only + unauthenticated by default; non-loopback
  // binds require SEELELINK_ALLOW_REMOTE_CONTROL=1. Per-action policy still
  // enforces local-only high-risk commands (serial:release) and WebBridge
  // ownership even when a caller reaches this shared handler directly.
  if (typeof cmd !== 'string') {
    return { error: 'command must be a string' };
  }
  const actionAuthz = authorizeControlAction({
    action: cmd,
    channel,
    remote: !!context.remote,
    data: args[0],
    clientId: context.clientId,
    ownedByClient: context.ownedByClient,
  });
  if (!actionAuthz.allowed) {
    return { ok: false, error: actionAuthz.error };
  }
  if (AUTOMATION_CONTROL_COMMANDS.has(cmd)) {
    const automation = automationGate();
    if (!automation.allowed) return { ok: false, error: automation.error };
  }

  switch (cmd) {
    case 'ping': return 'pong';

    case 'status': {
      return {
        ssh: Array.from(sshConnections.keys()),
        ps: Array.from(psConnections.keys()),
        cmd: Array.from(cmdConnections.keys()),
        serial: Array.from(serialConnections.keys()).map(k => ({ port: k, connId: serialConnections.get(k).connId })),
        ws: Array.from(wsConnections.keys()).map(id => ({ id, url: wsConnections.get(id).url })),
      };
    }

    case 'health': {
      const health = { ssh: [], ps: [], cmd: [], serial: [], ws: [], timestamp: Date.now() };

      // SSH health check - client._channel indicates if shell is active
      for (const [id, conn] of sshConnections) {
        const alive = conn.client && conn.client._channel && !conn.client._channel.destroyed;
        health.ssh.push({ id, alive });
      }

      // PowerShell health check - pty should have a pid
      for (const [id, conn] of psConnections) {
        const alive = conn.pty && conn.pty.pid > 0;
        health.ps.push({ id, alive });
      }

      // CMD health check
      for (const [id, conn] of cmdConnections) {
        const alive = conn.pty && conn.pty.pid > 0;
        health.cmd.push({ id, alive });
      }

      // Serial health check - port should be open
      for (const [port, info] of serialConnections) {
        const alive = info.port && info.port.isOpen;
        health.serial.push({ port, connId: info.connId, alive });
      }

      // WebSocket health check - readyState should be OPEN (1)
      for (const [id, conn] of wsConnections) {
        const alive = conn.ws && conn.ws.readyState === 1;
        health.ws.push({ id, url: conn.url, alive });
      }

      return health;
    }

    case 'list': {
      const results = [];
      for (const [id] of sshConnections) results.push({ type: 'ssh', id });
      for (const [id] of psConnections) results.push({ type: 'ps', id });
      for (const [id] of cmdConnections) results.push({ type: 'cmd', id });
      for (const [port, info] of serialConnections) results.push({ type: 'serial', id: port, connId: info.connId });
      for (const [id] of wsConnections) results.push({ type: 'ws', id, url: wsConnections.get(id).url });
      return results;
    }

    case 'serial:list': {
      return listSerialPortsSafe();
    }

    // 单独探测波特率(不建立会话)
    case 'serial:detectBaud': {
      const port = typeof args[0] === 'object' ? args[0] && args[0].port : args[0];
      const force = typeof args[0] === 'object' ? !!(args[0] && args[0].force) : false;
      const optIn = (typeof args[0] === 'object' && args[0] && args[0].allowProbe === true)
        || !!(appConfig.serial && appConfig.serial.autoProbe === true);
      if (!port) return { ok: false, error: 'port required' };
      if (!isValidSerialPort(port)) return { ok: false, error: 'invalid serial port' };
      if (!optIn) return { ok: false, error: 'baud probe requires explicit opt-in (allowProbe:true or settings.serial.autoProbe=true)' };
      try {
        const r = await detectSerialBaud(port, {
          force,
          log,
          validatePort: isValidSerialPort,
          arbiter: serialArbiter,
          owner: `baud-probe:${port}`,
          onLeak: (p, sp) => markSuspectSerialPort(p, sp),
          onCreate: (p, sp) => trackSerialPort(p, sp),
        });
        return { ok: true, ...r };
      } catch (e) {
        return { ok: false, error: e.message };
      }
    }

    // 串口状态:当前连接 + 可能仍持有句柄的"僵尸"端口
    case 'serial:state': {
      return {
        connections: Array.from(serialConnections.values())
          .filter((i) => {
            if (context.channel !== 'webbridge' || !context.clientId || !context.ownedByClient) return true;
            return context.ownedByClient.get(i.connId) === context.clientId;
          })
          .map(i => ({
            ...serialConnectionStatus(i),
            port: i.portPath,
            isOpen: !!(i.port && i.port.isOpen),
            shared: !!i.shared,
            generation: i.generation,
          })),
        refCounts: Object.fromEntries(serialPortRefCount),
        suspects: Array.from(suspectSerialPorts.keys()),
        // 每个端口还保留着多少个历史实例(>0 且无 connections 说明可能有僵尸句柄)
        tracked: Object.fromEntries(Array.from(serialPortInstances.entries()).map(([p, set]) => [p, set.size])),
      };
    }

    // 结构化连接状态(含网络串口状态机/reconnect/lastError;不返回任何 token)
    case 'serial:status': {
      let connId = args[0];
      if (connId && typeof connId === 'object') connId = connId.connId;
      const list = Array.from(serialConnections.values())
        .filter((i) => !connId || i.connId === connId)
        .filter((i) => {
          if (context.channel !== 'webbridge' || !context.clientId || !context.ownedByClient) return true;
          return context.ownedByClient.get(i.connId) === context.clientId;
        })
        .map(serialConnectionStatus);
      return { ok: true, connections: list };
    }

    // Tailnet 网络串口配对/发现(本地显式操作;不扫描网络、不自动连接)
    case 'netSerial:list': {
      return { ok: true, ...getNetSerialConfigPublic() };
    }
    case 'netSerial:pair': {
      const payload = args.length === 1 ? args[0] : (args.length > 1 ? args : {});
      return await pairNetSerialPeer(payload);
    }
    case 'netSerial:unpair': {
      const payload = args.length === 1 ? args[0] : (args.length > 1 ? args : {});
      return unpairNetSerialPeer(payload);
    }
    case 'netSerial:discover': {
      return await discoverNetSerialPeers();
    }

    // 强制释放某个端口上残留的句柄(close 报错后的补救;失败则提示重启)
    case 'serial:release': {
      const portPath = typeof args[0] === 'object' ? args[0] && args[0].port : args[0];
      if (!portPath) return { ok: false, error: 'port required' };
      const portKey = serialKey(portPath);
      // Local-only force release: close any active hub sessions for this port first.
      const active = [...serialConnections.values()].filter(i => (i.portKey || serialKey(i.portPath)) === portKey);
      for (const info of active) { try { disconnectSerialByConnId(info.connId); } catch (e) { /* ignore */ } }
      serialArbiter.releaseAll(portPath);
      const sp = suspectSerialPorts.get(portKey) || lastSerialPortByPath.get(portKey);
      let released = false;
      if (sp) released = await tryForceCloseSerialPort(sp, portPath);
      // 不再只关 suspect/last 一个对象:该端口上所有历史实例都尝试关一遍,
      // 否则关到的是已经关闭的旧对象,真正的僵尸句柄还在。
      const allReleased = await releaseSerialPortInstances(portPath, { skipActive: false });
      const remaining = (serialPortInstances.get(portKey) || new Set()).size;
      if (released || allReleased) return { ok: true, released: true, port: portPath, remaining };
      if (remaining === 0) return { ok: true, released: false, reason: 'no tracked handle for ' + portPath };
      return { ok: false, error: 'handle still held for ' + portPath + '; replug the USB adapter or restart SeeleLink' };
    }

    case 'ps:connect': {
      // Args can be [connId] or [{ connId }] depending on caller
      let connId = args[0];
      if (typeof connId === 'object') connId = connId.connId;
      // Auto-generate connId if not provided
      if (!connId) connId = 'ps-' + Date.now() + '-' + Math.random().toString(36).slice(2, 7);
      try {
        const r = await connectPowerShell(connId);
        return { connected: true, connId, message: r };
      } catch (e) {
        return { connected: false, error: e.message };
      }
    }

    case 'ps:send': {
      const [connId, cmdText] = args;
      const conn = psConnections.get(connId);
      if (!conn) return { ok: false, error: 'not connected' };
      if (conn.logId) writeSessionLog(conn.logId, 'send', cmdText);
      conn.pty.write(cmdText);
      return { ok: true, connId, sent: cmdText };
    }

    case 'ps:disconnect': {
      const [connId] = args;
      return await disconnectPowerShell(connId);
    }

    case 'cmd:connect': {
      let connId = args[0];
      if (typeof connId === 'object') connId = connId.connId;
      // Auto-generate connId if not provided
      if (!connId) connId = 'cmd-' + Date.now() + '-' + Math.random().toString(36).slice(2, 7);
      try {
        const r = await connectCMD(connId);
        return { connected: true, connId, message: r };
      } catch (e) {
        return { connected: false, error: e.message };
      }
    }

    case 'cmd:send': {
      const [connId, cmdText] = args;
      const conn = cmdConnections.get(connId);
      if (!conn) return { ok: false, error: 'not connected' };
      if (conn.logId) writeSessionLog(conn.logId, 'send', cmdText);
      conn.pty.write(cmdText);
      return { ok: true, connId, sent: cmdText };
    }

    case 'cmd:disconnect': {
      const [connId] = args;
      return await disconnectCMD(connId);
    }

    case 'ssh:connect': {
      let [connId, host, port, username, password] = args;
      let connectionId = null;
      // Handle object format
      if (typeof connId === 'object') {
        username = connId.username; password = connId.password; host = connId.host; port = connId.port;
        connectionId = connId.connectionId || connId.savedConnectionId || null;
        connId = connId.connId;
      }
      if (!connId) connId = 'ssh-' + Date.now() + '-' + Math.random().toString(36).slice(2, 7);
      const pw = resolveSavedConnectionPassword(connectionId, password);
      if (!pw.ok) return { connected: false, error: pw.error };
      try {
        const r = await connectSSH(connId, host, port, username, pw.password);
        return { connected: true, connId, message: r };
      } catch (e) {
        return { connected: false, error: e.message };
      }
    }

    case 'ssh:send': {
      const [connId, cmdText] = args;
      const conn = sshConnections.get(connId);
      if (!conn) return { ok: false, error: 'not connected' };
      if (conn.logId) writeSessionLog(conn.logId, 'send', cmdText);
      conn.stream.write(cmdText);
      return { ok: true, connId, sent: cmdText };
    }

    case 'ssh:disconnect': {
      const [connId] = args;
      return await disconnectSSH(connId);
    }

    case 'serial:connect': {
      const request = normalizeSerialRequest(args);
      if (!request.ok) {
        return {
          connected: false,
          code: request.code || 'INVALID_REQUEST',
          error: request.error,
          ...(request.reason ? { reason: request.reason } : {}),
        };
      }
      const connId = request.connId || ('serial-' + Date.now() + '-' + Math.random().toString(36).slice(2, 7));
      try {
        const result = await connectSerialFromRequest(connId, request, {});
        return {
          connected: true,
          connId,
          port: result.port,
          baudRate: result.baudRate,
          transport: result.transport,
          device: request.device || null,
          message: result.message,
        };
      } catch (e) {
        return { connected: false, code: e.code || 'CONNECT_FAILED', error: e.message };
      }
    }

    case 'serial:send': {
      let connId, data;
      if (args[0] && typeof args[0] === 'object' && !Array.isArray(args[0])) {
        connId = args[0].connId;
        data = args[0].data;
      } else {
        [connId, data] = args;
      }
      if (!connId) return { ok: false, error: 'connId required' };
      const res = await writeSerialData(connId, data);
      if (!res.ok) return { ok: false, error: res.error, code: res.code };
      return { ok: true, connId, sent: data };
    }

    // 读取某连接最近输出(环形缓冲尾部),供 AI 执行命令后取回结果
    case 'terminal:output': {
      const connId = Array.isArray(args) ? args[0] : args.connId;
      const maxChars = Array.isArray(args) ? (typeof args[1] === 'number' ? args[1] : undefined) : args.maxChars;
      if (!connId || typeof connId !== 'string') return { ok: false, error: 'connId required' };
      let type = null;
      if (sshConnections.has(connId)) type = 'ssh';
      else if (psConnections.has(connId)) type = 'powershell';
      else if (cmdConnections.has(connId)) type = 'cmd';
      else if (serialConnections.has(connId)) type = 'serial';
      else if (wsConnections.has(connId)) type = 'ws';
      if (!type) return { ok: false, error: 'not connected' };
      return { ok: true, connId, type, output: readOutputTail(connId, maxChars) };
    }

    case 'serial:disconnect': {
      let connId = args[0];
      if (connId && typeof connId === 'object') connId = connId.connId;
      if (!connId) return { ok: false, error: 'connId required' };
      return await disconnectSerialByConnId(connId);
    }

    // ── Android ────────────────────────────────────────────────────────
    case 'android:connect': {
      let [connId, rawDeviceId] = args;
      if (typeof connId === 'object') { rawDeviceId = connId.deviceId; connId = connId.connId; }
      if (!connId) connId = 'android-' + Date.now() + '-' + Math.random().toString(36).slice(2, 7);
      // Sanitize deviceId to prevent shell injection
      const deviceId = sanitizeDeviceId(rawDeviceId);
      if (!deviceId) return { ok: false, error: 'device ID required' };
      // R2-05: reject duplicate connId / deviceId so a second connection cannot
      // overwrite the first client's Android connection or stream ownership.
      if (androidConnections.has(connId)) return { ok: false, error: 'connection already exists: ' + connId };
      const existingDevice = Array.from(androidConnections.entries())
        .find(([, info]) => info && info.deviceId === deviceId);
      if (existingDevice) {
        return { ok: false, error: 'device already connected: ' + deviceId + ' (connId ' + existingDevice[0] + ')' };
      }
      if (androidConnections.size >= MAX_CONNECTIONS.android) return { ok: false, error: 'max Android connections reached' };
      try {
        // Check if device is connected
        const state = await runAdbArgs(['-s', deviceId, 'get-state'], 5000);
        if (state.code !== 0) {
          return { ok: false, error: 'device not found or offline' };
        }
        // Re-check after the async adb round-trip (concurrent connect race).
        if (androidConnections.has(connId)) return { ok: false, error: 'connection already exists: ' + connId };
        const racedDevice = Array.from(androidConnections.entries())
          .find(([, info]) => info && info.deviceId === deviceId);
        if (racedDevice) {
          return { ok: false, error: 'device already connected: ' + deviceId + ' (connId ' + racedDevice[0] + ')' };
        }

        // Store connection
        const entry = { deviceId, client: null };
        androidConnections.set(connId, entry);
        if (context && typeof context.onAndroidEntry === 'function') context.onAndroidEntry(entry);
        if (mainWindow) mainWindow.webContents.send('android:data:' + connId, '[Android device connected: ' + deviceId + ']\r\n');
        return { ok: true, connId, deviceId };
      } catch (e) {
        return { ok: false, error: e.message };
      }
    }

    case 'android:devices': {
      // Return list of connected Android devices
      try {
        const r = await runAdbArgs(['devices', '-l'], 10000);
        if (r.code !== 0) return { ok: false, error: r.stderr.trim() || 'adb devices failed' };
        const output = r.stdout;
        const devices = [];
        const lines = output.split('\n').filter(l => l.trim() && !l.includes('List of devices'));
        for (const line of lines) {
          const parts = line.trim().split(/\s+/);
          if (parts.length >= 2 && parts[1] === 'device') {
            const deviceId = parts[0];
            const device = { id: deviceId };
            // Parse model from adb devices -l output
            const modelMatch = line.match(/model:(\S+)/);
            if (modelMatch) device.model = modelMatch[1].replace(/_/g, ' ');
            devices.push(device);
          }
        }
        return { ok: true, devices };
      } catch (e) {
        return { ok: false, error: e.message };
      }
    }

    case 'android:screenshot': {
      // Accept both positional args ([connId]) and WebBridge object form ({ connId }).
      const connId = typeof args[0] === 'object' && args[0] !== null ? args[0].connId : args[0];
      const conn = androidConnections.get(connId);
      if (!conn) return { ok: false, error: 'not connected' };
      try {
        // Use spawn + chunk collect: execSync's default 1MB maxBuffer overflows
        // on large TV screens ("ENOBUFS"). Same approach as exec:adb:screenshot.
        const { spawn } = require('child_process');
        const adbPath = cachedFindAdbPath();
        return await new Promise((resolve) => {
          const proc = spawn(adbPath, ['-s', conn.deviceId, 'exec-out', 'screencap', '-p']);
          const chunks = [];
          proc.stdout.on('data', (c) => chunks.push(c));
          proc.on('error', (e) => resolve({ ok: false, error: e.message }));
          proc.on('close', (code) => {
            if (code === 0 && chunks.length > 0) {
              const buffer = Buffer.concat(chunks);
              resolve({ ok: true, screenshot: buffer.toString('base64') });
            } else {
              resolve({ ok: false, error: 'screencap failed with code ' + code });
            }
          });
          setTimeout(() => { try { proc.kill(); } catch (e) {} resolve({ ok: false, error: 'timeout' }); }, 15000);
        });
      } catch (e) {
        return { ok: false, error: e.message };
      }
    }

    case 'android:hierarchy': {
      const connId = typeof args[0] === 'object' && args[0] !== null ? args[0].connId : args[0];
      const conn = androidConnections.get(connId);
      if (!conn) return { ok: false, error: 'not connected' };
      try {
        // Try uiautomator2 first
        const dump = await runAdbArgs(['-s', conn.deviceId, 'shell', 'uiautomator2', 'dump', '/sdcard/window_dump.xml'], 10000);
        if (dump.code === 0) {
          const cat = await runAdbArgs(['-s', conn.deviceId, 'shell', 'cat', '/sdcard/window_dump.xml'], 10000);
          if (cat.code === 0) return { ok: true, xml: cat.stdout };
        }
        // Fallback to dumpsys
        const xml = await runAdbArgs(['-s', conn.deviceId, 'shell', 'dumpsys', 'uifault', 'uihierarchy'], 10000);
        if (xml.code !== 0) return { ok: false, error: xml.stderr.trim() || 'hierarchy failed' };
        return { ok: true, xml: xml.stdout };
      } catch (e) {
        return { ok: false, error: e.message };
      }
    }

    case 'android:pageinfo': {
      const connId = typeof args[0] === 'object' && args[0] !== null ? args[0].connId : args[0];
      const conn = androidConnections.get(connId);
      if (!conn) return { ok: false, error: 'not connected' };
      try {
        // Get screenshot (spawn + chunks — execSync's 1MB maxBuffer overflows on TV)
        let screenshot = '';
        try {
          const adbPath = cachedFindAdbPath();
          await new Promise((resolve) => {
            const proc = spawn(adbPath, ['-s', conn.deviceId, 'exec-out', 'screencap', '-p']);
            const chunks = [];
            proc.stdout.on('data', (c) => chunks.push(c));
            proc.on('error', () => resolve());
            proc.on('close', (code) => {
              if (code === 0 && chunks.length > 0) screenshot = Buffer.concat(chunks).toString('base64');
              resolve();
            });
            setTimeout(() => { try { proc.kill(); } catch (e) {} resolve(); }, 15000);
          });
        } catch (e) {}

        // Get hierarchy
        let xml = '';
        const dump = await runAdbArgs(['-s', conn.deviceId, 'shell', 'uiautomator2', 'dump', '/sdcard/window_dump.xml'], 10000);
        if (dump.code === 0) {
          const cat = await runAdbArgs(['-s', conn.deviceId, 'shell', 'cat', '/sdcard/window_dump.xml'], 10000);
          if (cat.code === 0) xml = cat.stdout;
        }
        if (!xml) {
          const fallback = await runAdbArgs(['-s', conn.deviceId, 'shell', 'dumpsys', 'uifault', 'uihierarchy'], 10000);
          if (fallback.code === 0) xml = fallback.stdout;
        }

        // Get device info
        let deviceInfo = {};
        try {
          const props = await runAdbArgs(['-s', conn.deviceId, 'shell', 'getprop',
            'ro.product.model', 'ro.product.manufacturer', 'ro.build.version.release'], 5000);
          if (props.code === 0) {
            const [model, manufacturer, version] = props.stdout.trim().split('\n');
            deviceInfo = { model: model?.trim(), manufacturer: manufacturer?.trim(), version: version?.trim() };
          }
        } catch (e) {}

        return { ok: true, screenshot, xml, deviceInfo };
      } catch (e) {
        return { ok: false, error: e.message };
      }
    }

    case 'android:tap': {
      const [uid, x, y] = args;
      const connId = typeof uid === 'object' && uid !== null ? uid.connId : uid;
      const tapX = sanitizeCoordinate(typeof uid === 'object' && uid !== null ? uid.x : x, 0);
      const tapY = sanitizeCoordinate(typeof uid === 'object' && uid !== null ? uid.y : y, 0);
      const conn = androidConnections.get(connId);
      if (!conn) return { ok: false, error: 'not connected' };
      try {
        const r = await runAdbArgs(['-s', conn.deviceId, 'shell', 'input', 'tap', String(tapX), String(tapY)], 5000);
        return r.code === 0 ? { ok: true } : { ok: false, error: r.stderr.trim() || 'tap failed' };
      } catch (e) {
        return { ok: false, error: e.message };
      }
    }

    case 'android:swipe': {
      const [swId, startX, startY, endX, endY, duration = 300] = args;
      const isObj = typeof swId === 'object' && swId !== null;
      const [swX1, swY1, swX2, swY2] = isObj
        ? [swId.startX, swId.startY, swId.endX, swId.endY]
        : [startX, startY, endX, endY];
      const swipeDuration = sanitizeCoordinate(isObj ? (swId.duration ?? 300) : duration, 300);
      const connId = isObj ? swId.connId : swId;
      const conn = androidConnections.get(connId);
      if (!conn) return { ok: false, error: 'not connected' };
      try {
        const r = await runAdbArgs(['-s', conn.deviceId, 'shell', 'input', 'touchscreen', 'swipe',
          String(sanitizeCoordinate(swX1, 0)), String(sanitizeCoordinate(swY1, 0)),
          String(sanitizeCoordinate(swX2, 0)), String(sanitizeCoordinate(swY2, 0)),
          String(swipeDuration)], 5000);
        return r.code === 0 ? { ok: true } : { ok: false, error: r.stderr.trim() || 'swipe failed' };
      } catch (e) {
        return { ok: false, error: e.message };
      }
    }

    case 'android:text': {
      const [txtId, txt] = args;
      const connId = typeof txtId === 'object' && txtId !== null ? txtId.connId : txtId;
      const text = typeof txtId === 'object' && txtId !== null ? txtId.text : txt;
      const conn = androidConnections.get(connId);
      if (!conn) return { ok: false, error: 'not connected' };
      try {
        // P2-12: Allow spaces in text (was rejecting them)
        if (typeof text !== 'string' || !/^[a-zA-Z0-9., _-]+$/.test(text)) {
          return { ok: false, error: 'text contains invalid characters' };
        }
        const r = await runAdbArgs(['-s', conn.deviceId, 'shell', 'input', 'text', text], 5000);
        return r.code === 0 ? { ok: true } : { ok: false, error: r.stderr.trim() || 'text failed' };
      } catch (e) {
        return { ok: false, error: e.message };
      }
    }

    case 'android:key': {
      const [keyId, keyCode] = args;
      const connId = typeof keyId === 'object' && keyId !== null ? keyId.connId : keyId;
      const theKeycode = Number(typeof keyId === 'object' && keyId !== null ? keyId.keycode : keyCode);
      if (!Number.isInteger(theKeycode) || theKeycode < 0 || theKeycode > 255) {
        return { ok: false, error: 'invalid keycode' };
      }
      const conn = androidConnections.get(connId);
      if (!conn) return { ok: false, error: 'not connected' };
      try {
        const r = await runAdbArgs(['-s', conn.deviceId, 'shell', 'input', 'keyevent', String(theKeycode)], 5000);
        return r.code === 0 ? { ok: true } : { ok: false, error: r.stderr.trim() || 'keyevent failed' };
      } catch (e) {
        return { ok: false, error: e.message };
      }
    }

    case 'android:disconnect': {
      const [dcId] = args;
      const connId = typeof dcId === 'object' && dcId !== null ? dcId.connId : dcId;
      const conn = androidConnections.get(connId);
      if (conn) {
        androidConnections.delete(connId);
        if (mainWindow) mainWindow.webContents.send('android:data:' + connId, '[Android device disconnected]\r\n');
        return { ok: true };
      }
      return { ok: false, error: 'not found' };
    }

    case 'ws:connect': {
      let [connId, url] = args;
      if (typeof connId === 'object') { url = connId.url; connId = connId.connId; }
      if (!connId) connId = 'ws-' + Date.now() + '-' + Math.random().toString(36).slice(2, 7);
      try {
        const r = await connectWebSocket(connId, url);
        return { connected: true, connId, url, message: r };
      } catch (e) {
        return { connected: false, error: e.message };
      }
    }

    case 'ws:send': {
      const [connId, data] = args;
      const conn = wsConnections.get(connId);
      if (!conn) return { ok: false, error: 'not connected' };
      if (conn.ws.readyState !== 1) return { ok: false, error: 'not open' };
      try { conn.ws.send(data); return { ok: true, connId, sent: data }; } catch (e) { return { ok: false, error: e.message }; }
    }

    case 'ws:disconnect': {
      const [connId] = args;
      return await disconnectWebSocket(connId);
    }

    // ── Control Service (Mouse/Keyboard/Screen/Debug) ─────────────────
    case 'control:mouse:position': {
      if (!controlService?.mouse) return { error: 'control service not available' };
      try { return await controlService.mouse.getPosition(); } catch (e) { return { error: e.message }; }
    }
    case 'control:mouse:move': {
      if (!controlService?.mouse) return { error: 'control service not available' };
      try { await controlService.mouse.setPosition(args.x, args.y); return { ok: true }; } catch (e) { return { error: e.message }; }
    }
    case 'control:mouse:click': {
      if (!controlService?.mouse) return { error: 'control service not available' };
      try { await controlService.mouse.click(args.x, args.y, args.button); return { ok: true }; } catch (e) { return { error: e.message }; }
    }
    case 'control:mouse:doubleClick': {
      if (!controlService?.mouse) return { error: 'control service not available' };
      try { await controlService.mouse.doubleClick(args.x, args.y); return { ok: true }; } catch (e) { return { error: e.message }; }
    }
    case 'control:mouse:drag': {
      if (!controlService?.mouse) return { error: 'control service not available' };
      try { await controlService.mouse.drag(args.fromX, args.fromY, args.toX, args.toY); return { ok: true }; } catch (e) { return { error: e.message }; }
    }
    case 'control:keyboard:type': {
      if (!controlService?.keyboard) return { error: 'control service not available' };
      try { await controlService.keyboard.typeText(args.text); return { ok: true }; } catch (e) { return { error: e.message }; }
    }
    case 'control:keyboard:press': {
      if (!controlService?.keyboard) return { error: 'control service not available' };
      try { await controlService.keyboard.pressKey(args.key); return { ok: true }; } catch (e) { return { error: e.message }; }
    }
    case 'control:keyboard:pressKeys': {
      if (!controlService?.keyboard) return { error: 'control service not available' };
      try { await controlService.keyboard.pressKeys(args.keys); return { ok: true }; } catch (e) { return { error: e.message }; }
    }
    case 'control:screen:capture': {
      // Use Electron's capturePage for reliability — GDI BitBlt/PrintWindow fail in non-elevated context
      if (!mainWindow) return { error: 'no window' };
      try {
        const img = await mainWindow.webContents.capturePage();
        const png = img.toPNG();
        return { base64: png.toString('base64'), width: img.getSize().width, height: img.getSize().height, format: 'png', timestamp: Date.now(), screen: 'app' };
      } catch (e) { return { error: e.message }; }
    }
    case 'control:screen:captureRegion': {
      // Use Electron's capturePage and crop the result
      if (!mainWindow) return { error: 'no window' };
      try {
        const img = await mainWindow.webContents.capturePage();
        const size = img.getSize();
        const x = Math.max(0, Math.min(args.x || 0, size.width));
        const y = Math.max(0, Math.min(args.y || 0, size.height));
        const w = Math.max(1, Math.min(args.width || size.width, size.width - x));
        const h = Math.max(1, Math.min(args.height || size.height, size.height - y));
        const cropped = img.crop({ x, y, width: w, height: h });
        const png = cropped.toPNG();
        return { base64: png.toString('base64'), width: w, height: h, format: 'png', timestamp: Date.now() };
      } catch (e) { return { error: e.message }; }
    }
    case 'control:screen:captureWindow': {
      if (!mainWindow) return { error: 'no window' };
      try {
        const bounds = args[0] || { x: 0, y: 0, width: 800, height: 600 };
        const img = await mainWindow.webContents.capturePage({ x: bounds.x, y: bounds.y, width: bounds.width, height: bounds.height });
        const png = img.toPNG();
        return { ok: true, base64: png.toString('base64'), width: img.getSize().width, height: img.getSize().height };
      } catch (e) { return { ok: false, error: e.message }; }
    }
    case 'control:screen:bringToForeground': {
      try {
        if (controlService?.screen?.bringToForeground) {
          await controlService.screen.bringToForeground(args[0]);
        }
        return { ok: true };
      } catch (e) { return { ok: false, error: e.message }; }
    }
    case 'control:screen:list': {
      if (!controlService?.screen?.list) return { ok: false, error: 'not supported' };
      try {
        const result = await controlService.screen.list();
        return { ok: true, result };
      } catch (e) { return { ok: false, error: e.message }; }
    }
    case 'control:screen:captureAndSave': {
      if (!mainWindow) return { error: 'no window' };
      try {
        const [filePath, format = 'png'] = args;
        const img = await mainWindow.webContents.capturePage();
        const buf = format === 'jpeg' || format === 'jpg' ? img.toJPEG(90) : img.toPNG();
        const fs = require('fs');
        const path = require('path');
        const absPath = path.isAbsolute(filePath) ? filePath : path.join(process.cwd(), filePath);
        fs.writeFileSync(absPath, buf);
        return { ok: true, path: absPath, size: buf.length };
      } catch (e) { return { ok: false, error: e.message }; }
    }
    case 'control:debug:getLogs': {
      if (!controlService?.debug) return { error: 'control service not available' };
      return controlService.debug.getLogs(args.filter);
    }
    case 'control:debug:getStats': {
      if (!controlService?.debug) return { error: 'control service not available' };
      return controlService.debug.getStats();
    }
    case 'control:debug:clear': {
      if (!controlService?.debug) return { error: 'control service not available' };
      controlService.debug.clear();
      return { ok: true };
    }
    case 'control:platform:info': {
      const platform = require('./platform/index.cjs');
      const info = platform.getPlatformInfo();
      return { type: info.platform, arch: info.arch };
    }

    case 'quit': { app.quit(); return 'goodbye'; }

    // ── Window Control ────────────────────────────────────────────────
    case 'window:capture': {
      if (!mainWindow) return { error: 'no window' };
      try {
        const img = await mainWindow.webContents.capturePage();
        const png = img.toPNG();
        return { png: png.toString('base64') };
      } catch (e) { return { error: e.message }; }
    }

    case 'window:eval': {
      // P1-6: Restrict to development mode only — arbitrary JS execution is unsafe
      if (process.env.NODE_ENV !== 'development') return { error: 'not available in production' };
      if (!mainWindow) return { error: 'no window' };
      const [script] = args;
      try {
        const result = await mainWindow.webContents.executeJavaScript(script);
        return { result: String(result) };
      } catch (e) { return { error: e.message }; }
    }

    case 'window:bounds': {
      if (!mainWindow) return { error: 'no window' };
      const b = mainWindow.getBounds();
      const c = mainWindow.getContentBounds();
      return { window: b, content: c, titleBarOffset: b.height - c.height };
    }

    case 'window:click': {
      if (!isAutomationSupported()) return { ok: false, error: '当前平台未实现桌面自动化（鼠标）' };
      if (!mainWindow || args.length < 2) return { error: 'requires x, y args' };
      // Focus and show window before clicking
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
      const [x, y] = args;
      const bounds = mainWindow.getBounds();
      const absX = Math.round(bounds.x + sanitizeCoordinate(x, 0));
      const absY = Math.round(bounds.y + sanitizeCoordinate(y, 0));
      if (isNaN(absX) || isNaN(absY)) return { error: 'Invalid coordinates' };
      const { exec } = require('child_process');
      const ps = [
        'Add-Type @"using System;using System.Runtime.InteropServices;public class Win32{[DllImport("user32.dll")]public static extern bool SetCursorPos(int x,int y);[DllImport("user32.dll")]public static extern void mouse_event(uint f,uint dx,uint dy,uint d,uint ei);}"@',
        '[Win32]::SetCursorPos(' + absX + ',' + absY + ')',
        'Start-Sleep -Milliseconds 100',
        '[Win32]::mouse_event(0x2,0,0,0,0)',
        'Start-Sleep -Milliseconds 50',
        '[Win32]::mouse_event(0x4,0,0,0,0)',
      ].join('; ');
      exec('powershell -Command "' + ps.replace(/"/g, '\\"') + '"', (e) => { if (e) log('Mouse move exec error:', e.message); });
      return { ok: true, absX, absY };
    }

    case 'window:switchTab': {
      if (!mainWindow) return { error: 'no window' };
      const [tab] = args;
      log('window:switchTab received, sending to renderer:', tab);
      broadcastSwitchTab(tab);
      log('window:switchTab sent successfully');
      return { ok: true, tab };
    }

    case 'window:moveMouse': {
      if (!isAutomationSupported()) return { ok: false, error: '当前平台未实现桌面自动化（鼠标）' };
      if (!mainWindow || args.length < 2) return { error: 'requires x, y args' };
      const [x, y] = args;
      const bounds = mainWindow.getBounds();
      const absX = Math.round(bounds.x + sanitizeCoordinate(x, 0));
      const absY = Math.round(bounds.y + sanitizeCoordinate(y, 0));
      if (isNaN(absX) || isNaN(absY)) return { error: 'Invalid coordinates' };
      const { exec } = require('child_process');
      exec('powershell -Command "Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.Cursor]::Position = [System.Drawing.Point]::new(' + absX + ',' + absY + ')"', (e) => { if (e) log('Mouse move exec error:', e.message); });
      return { ok: true, absX, absY };
    }

    case 'window:sendKeys': {
      if (!mainWindow || !args.length) return { error: 'requires keys array args' };
      try {
        for (const key of args) {
          const kc = keyToKeyCode(key);
          if (!kc) continue;
          mainWindow.webContents.sendInputEvent({ type: 'keyDown', keyCode: kc.vk, modifiers: kc.modifiers || [] });
          mainWindow.webContents.sendInputEvent({ type: 'keyUp', keyCode: kc.vk, modifiers: kc.modifiers || [] });
        }
        return { ok: true, sent: args };
      } catch (e) { return { error: e.message }; }
    }

    // ── ADB Commands ─────────────────────────────────────────────────

    // ── ADB Commands ─────────────────────────────────────────────────

    case 'exec:adb': {
      // args from WebBridge invoke is [data] where data = { args: [...] }
      // args from IPC is already the array
      log('[exec:adb] args:', JSON.stringify(args));
      const adbArgs = Array.isArray(args[0]) ? args[0] : (args[0] && args[0].args) ? args[0].args : args;
      log('[exec:adb] adbArgs:', JSON.stringify(adbArgs));
      const adbPath = cachedFindAdbPath();
      log('[exec:adb] adbPath:', adbPath);
      return new Promise((resolve) => {
        try {
          const { spawn } = require('child_process');
          let stdout = '';
          let stderr = '';
          const adbPath = cachedFindAdbPath();
          const proc = spawn(adbPath, adbArgs);
          proc.stdout.on('data', (d) => { stdout += d.toString(); });
          proc.stderr.on('data', (d) => { stderr += d.toString(); });
          proc.on('close', (code) => {
            resolve({ ok: code === 0, stdout, stderr, code });
          });
          proc.on('error', (e) => resolve({ ok: false, error: e.message, stdout, stderr }));
          setTimeout(() => { try { proc.kill(); } catch {} resolve({ ok: false, error: 'timeout', stdout, stderr }); }, 20000);
        } catch (e) { resolve({ ok: false, error: e.message }); }
      });
    }

    case 'exec:adb:screenshot': {
      // args from WebBridge invoke = [{ deviceId }];IPC = [deviceId](兼容两种)
      const deviceId = Array.isArray(args[0]) ? args[0][0] : (args[0] && typeof args[0] === 'object' && args[0].deviceId) ? args[0].deviceId : args[0];
      return new Promise((resolve) => {
        try {
          const { spawn } = require('child_process');
          const { Buffer } = require('buffer');
          const adbPath = cachedFindAdbPath();
          const adbArgs = ['-s', deviceId, 'exec-out', 'screencap', '-p'];
          const proc = spawn(adbPath, adbArgs);

          const chunks = [];
          proc.stdout.on('data', (chunk) => chunks.push(chunk));

          proc.on('close', (code) => {
            if (code === 0 && chunks.length > 0) {
              const buffer = Buffer.concat(chunks);
              const base64 = buffer.toString('base64');
              resolve({ ok: true, screenshot: base64 });
            } else {
              resolve({ ok: false, error: 'screencap failed with code ' + code });
            }
          });

          proc.on('error', (e) => resolve({ ok: false, error: e.message }));
          setTimeout(() => { try { proc.kill(); } catch {} resolve({ ok: false, error: 'timeout' }); }, 15000);
        } catch (e) { resolve({ ok: false, error: e.message }); }
      });
    }

    // ── Serial 预设指令按钮(data.serialPresets) ────────────────────────
    // 预设按钮是全局共享的:所有 serial 会话读写同一个 __global__ 键。
    // 旧版本按连接 id 存储,首次读取全局配置时自动迁移一份(之后各会话一致)。
    // 参数形状兼容两种调用:IPC [connId,(presets)] 与 WebBridge [{connId,(presets)}]
    case 'serial:presets:get': {
      const first = args[0];
      const connId = (first && typeof first === 'object' && first.connId != null) ? first.connId : first;
      const all = getUserData('serialPresets') || {};
      if (connId === SERIAL_PRESETS_GLOBAL_KEY && all && typeof all === 'object') {
        if (!Object.prototype.hasOwnProperty.call(all, SERIAL_PRESETS_GLOBAL_KEY)) {
          // 迁移旧版按连接保存的预设(取第一份非空配置)
          const legacyKey = Object.keys(all).find(k => k !== SERIAL_PRESETS_GLOBAL_KEY && Array.isArray(all[k]) && all[k].length > 0);
          if (legacyKey) {
            all[SERIAL_PRESETS_GLOBAL_KEY] = all[legacyKey];
            setUserData('serialPresets', all);
          }
        }
      }
      const presets = (all && typeof all === 'object' && Array.isArray(all[connId])) ? all[connId] : [];
      return { ok: true, presets, count: presets.length };
    }

    case 'serial:presets:save': {
      const first = args[0];
      const connId = (first && typeof first === 'object' && first.connId != null) ? first.connId : first;
      const presets = (first && typeof first === 'object' && Array.isArray(first.presets)) ? first.presets : args[1];
      let all = getUserData('serialPresets') || {};
      if (!all || typeof all !== 'object') all = {};
      all[connId] = Array.isArray(presets) ? presets : [];
      setUserData('serialPresets', all);
      return { ok: true, presets: all[connId], count: all[connId].length };
    }

    // ── ADB Bridge 已保存隧道(data.adbTunnels) ─────────────────────────
    // 参数形状兼容 IPC [tunnel]/[id] 与 WebBridge [{tunnel}]/[{id}]
    case 'adb-bridge:list-tunnels': {
      const tunnels = getUserData('adbTunnels', adbTunnelsLegacyFile) || [];
      return { ok: true, tunnels: Array.isArray(tunnels) ? tunnels : [] };
    }
    case 'adb-bridge:save-tunnel': {
      const first = args[0];
      const tunnel = (first && typeof first === 'object' && first.tunnel) ? first.tunnel : first;
      if (!tunnel || typeof tunnel !== 'object' || !tunnel.id) return { ok: false, error: 'invalid tunnel' };
      const doc = yamlDoc();
      const tunnels = Array.isArray(doc.data && doc.data.adbTunnels) ? doc.data.adbTunnels : [];
      const idx = tunnels.findIndex(t => t.id === tunnel.id);
      const next = idx >= 0 ? tunnels.map(t => (t.id === tunnel.id ? tunnel : t)) : [...tunnels, tunnel];
      setUserData('adbTunnels', next);
      return { ok: true, tunnels: next };
    }
    case 'adb-bridge:delete-tunnel': {
      const first = args[0];
      const id = (first && typeof first === 'object' && first.id != null) ? first.id : first;
      if (id == null) return { ok: false, error: 'invalid id' };
      const doc = yamlDoc();
      const tunnels = Array.isArray(doc.data && doc.data.adbTunnels) ? doc.data.adbTunnels : [];
      const next = tunnels.filter(t => t.id !== id);
      setUserData('adbTunnels', next);
      return { ok: true, tunnels: next };
    }

    // ── App Debug Commands ─────────────────────────────────────────────
    case 'app:getState': {
      if (!mainWindow) return { error: 'no window' };
      try {
        const state = await mainWindow.webContents.executeJavaScript(`
          (function() {
            const tabs = window.connTabs || [];
            const activeId = window.activeConnTabId;
            const activeTab = tabs.find(t => t.id === activeId);
            return {
              tabCount: tabs.length,
              activeTabId: activeId,
              tabs: tabs.map(t => ({
                id: t.id,
                type: t.conn?.type,
                name: t.conn?.name,
                isConnected: t.isConnected,
                connId: t.connId
              }))
            };
          })()
        `);
        return state;
      } catch (e) { return { error: e.message }; }
    }

    case 'app:sendText': {
      if (!mainWindow) return { error: 'no window' };
      try {
        const [text] = args;
        // Send text via keyboard events character by character
        for (const char of text) {
          const code = char.charCodeAt(0);
          let keyCode, vk;
          if (char === '\n' || char === '\r') {
            keyCode = 'Return'; vk = 0x0D;
          } else if (char === '\t') {
            keyCode = 'Tab'; vk = 0x09;
          } else if (char >= 'a' && char <= 'z') {
            keyCode = char.toUpperCase(); vk = char.toUpperCase().charCodeAt(0);
          } else if (char >= 'A' && char <= 'Z') {
            keyCode = char; vk = char.charCodeAt(0);
          } else if (char >= '0' && char <= '9') {
            keyCode = char; vk = char.charCodeAt(0);
          } else {
            keyCode = char; vk = char.charCodeAt(0);
          }
          mainWindow.webContents.sendInputEvent({ type: 'keyDown', keyCode: keyCode, modifiers: [] });
          mainWindow.webContents.sendInputEvent({ type: 'char', keyCode: keyCode, modifiers: [] });
          mainWindow.webContents.sendInputEvent({ type: 'keyUp', keyCode: keyCode, modifiers: [] });
        }
        return { ok: true, sent: text };
      } catch (e) { return { error: e.message }; }
    }

    case 'app:focusTab': {
      if (!mainWindow) return { error: 'no window' };
      try {
        const [tabId] = args;
        // Safe: use postMessage to avoid template injection
        mainWindow.webContents.postMessage('seelelink:focus-tab', { tabId });
        return { ok: true, tabId };
      } catch (e) { return { error: e.message }; }
    }

    case 'app:getFocus': {
      if (!mainWindow) return { error: 'no window' };
      try {
        const focus = await mainWindow.webContents.executeJavaScript(`
          (function() {
            const active = document.activeElement;
            if (!active) return { tagName: null, className: null };
            return {
              tagName: active.tagName,
              className: active.className,
              id: active.id,
              textContent: active.textContent?.substring(0, 100)
            };
          })()
        `);
        return focus;
      } catch (e) { return { error: e.message }; }
    }

    case 'app:show': {
      if (!mainWindow || mainWindow.isDestroyed()) {
        createWindow();
      } else {
        if (mainWindow.isMinimized()) mainWindow.restore();
        mainWindow.show();
        mainWindow.focus();
      }
      log('app:show - window brought to front');
      return { shown: true };
    }

    case 'app:openAndConnect': {
      if (!mainWindow) return { error: 'no window' };
      try {
        const [connType, connId, host, username, password] = args;
        // Safe: use postMessage to avoid template injection
        mainWindow.webContents.postMessage('seelelink:open-connect', { connType, connId, host, username, password });
        return { ok: true };
      } catch (e) { return { error: e.message }; }
    }

    case 'app:debugIframes': {
      if (!mainWindow) return { error: 'no window' };
      try {
        const debug = await mainWindow.webContents.executeJavaScript(`
          (function() {
            const frames = document.querySelectorAll('iframe');
            const result = [];
            for (const frame of frames) {
              let iframeDoc = null;
              let iframeTerminal = null;
              try {
                iframeDoc = frame.contentDocument ? 'accessible' : 'denied';
                if (frame.contentWindow && frame.contentWindow.document) {
                  const term = frame.contentWindow.document.getElementById('terminal');
                  iframeTerminal = term ? 'found' : 'not-found';
                }
              } catch (e) {
                iframeDoc = 'error: ' + e.message;
              }
              result.push({
                id: frame.id,
                name: frame.name,
                src: frame.src,
                docAccess: iframeDoc,
                terminalEl: iframeTerminal,
                readyState: frame.contentWindow?.document?.readyState
              });
            }
            return result;
          })()
        `);
        return debug;
      } catch (e) { return { error: e.message }; }
    }

    case 'app:getConnections': {
      // Return saved connections without plaintext passwords.
      return loadConnectionsPublic();
    }

    // ── Window Control ───────────────────────────────────────────────
    case 'window:minimize': {
      if (mainWindow) mainWindow.minimize();
      return { ok: true };
    }
    case 'window:maximize': {
      if (mainWindow) { if (mainWindow.isMaximized()) mainWindow.unmaximize(); else mainWindow.maximize(); }
      return { ok: true };
    }
    case 'window:isMaximized': {
      return { ok: true, result: mainWindow ? mainWindow.isMaximized() : false };
    }
    case 'window:isFullScreen': {
      return { ok: true, result: mainWindow ? mainWindow.isFullScreen() : false };
    }
    case 'window:startDebug': {
      if (mainWindow) mainWindow.webContents.send('window:startDebug');
      return { ok: true };
    }
    case 'window:stopDebug': {
      if (mainWindow) mainWindow.webContents.send('window:stopDebug');
      return { ok: true };
    }

    // ── Keyboard ─────────────────────────────────────────────────
    case 'control:keyboard:copy': {
      if (!controlService?.keyboard) return { ok: false, error: 'control service not available' };
      try { await controlService.keyboard.copy(); return { ok: true }; } catch (e) { return { ok: false, error: e.message }; }
    }
    case 'control:keyboard:paste': {
      if (!controlService?.keyboard) return { ok: false, error: 'control service not available' };
      try { await controlService.keyboard.paste(); return { ok: true }; } catch (e) { return { ok: false, error: e.message }; }
    }
    case 'control:keyboard:cut': {
      if (!controlService?.keyboard) return { ok: false, error: 'control service not available' };
      try { await controlService.keyboard.cut(); return { ok: true }; } catch (e) { return { ok: false, error: e.message }; }
    }
    case 'control:keyboard:selectAll': {
      if (!controlService?.keyboard) return { ok: false, error: 'control service not available' };
      try { await controlService.keyboard.selectAll(); return { ok: true }; } catch (e) { return { ok: false, error: e.message }; }
    }

    // ── Debug ──────────────────────────────────────────────────────
    case 'control:debug:setLevel': {
      if (!controlService?.debug) return { ok: false, error: 'control service not available' };
      const level = args[0];
      const ok = controlService.debug.setLevel(level);
      return { ok, level: controlService.debug.getLevel() };
    }
    case 'control:debug:export': {
      if (!controlService?.debug) return { ok: false, error: 'control service not available' };
      try { const data = controlService.debug.export(args[0]); return { ok: true, data }; } catch (e) { return { ok: false, error: e.message }; }
    }

    // ── Config ───────────────────────────────────────────────────
    case 'controlApi:getConfig': {
      return { ok: true, result: { enabled: appConfig.controlApi?.enabled ?? true, host: appConfig.controlApi?.host || '127.0.0.1', port: appConfig.controlApi?.port || 9380 } };
    }
    case 'controlApi:setConfig': {
      if (!args[0] || typeof args[0] !== 'object') return { ok: false, error: 'config object required' };
      const cfg = args[0];
      if (!appConfig.controlApi) appConfig.controlApi = {};
      if (cfg.enabled !== undefined) appConfig.controlApi.enabled = cfg.enabled;
      if (cfg.host !== undefined) appConfig.controlApi.host = cfg.host;
      if (cfg.port !== undefined) appConfig.controlApi.port = cfg.port;
      saveConfig(appConfig);
      return { ok: true, result: appConfig.controlApi };
    }
    case 'controlApi:findAvailablePort': {
      const host = (args[0] && args[0].host) ? args[0].host : '127.0.0.1';
      return new Promise((resolve) => {
        findAvailablePort(host, 9000, (port) => { resolve({ ok: true, result: { port } }); });
      });
    }
    case 'mcpApi:getConfig': {
      return { ok: true, result: publicMcpConfig(appConfig.mcpApi) };
    }
    case 'mcpApi:getCopyConfig': {
      // The TCP Control API is unauthenticated; never expose the token there.
      if (channel === 'tcp') {
        return { ok: false, error: 'mcpApi:getCopyConfig is denied over the Control API (use Settings or authenticated WebBridge)' };
      }
      const mcpCfg = loadConfig().mcpApi;
      const tokenRes = getMcpTokenResult(mcpCfg);
      if (!tokenRes.ok) return { ok: false, error: tokenRes.error };
      const revealCfg = { ...mcpCfg, token: tokenRes.value || null };
      const validation = validateMcpServerConfig(revealCfg);
      if (!validation.ok) return { ok: false, error: validation.error };
      if (mcpHttpServer === null) return { ok: false, error: 'MCP Server 未运行（端口可能被占用或配置无效）' };
      // Explicit one-time reveal (Copy Config); never logged or returned by getConfig.
      const snippet = buildMcpCopyConfig(revealCfg);
      return {
        ok: true,
        result: {
          json: snippet.json,
          enabled: !!mcpCfg.enabled,
          host: mcpCfg.host,
          port: mcpCfg.port,
          tokenSet: !!mcpCfg.token,
          listening: true,
        },
      };
    }
    case 'mcpApi:setConfig': {
      if (!args[0] || typeof args[0] !== 'object') return { ok: false, error: 'config object required' };
      const cfg = args[0];
      // The TCP Control API is unauthenticated; reject token writes there.
      if (channel === 'tcp' && cfg.token !== undefined) {
        return { ok: false, error: 'Setting an MCP token is denied over the Control API (use Settings or authenticated WebBridge)' };
      }
      const next = { ...(appConfig.mcpApi || {}) };
      if (cfg.enabled !== undefined) next.enabled = cfg.enabled;
      if (cfg.host !== undefined) next.host = cfg.host;
      if (cfg.port !== undefined) next.port = cfg.port;
      const tokenProvided = cfg.token !== undefined;
      const plainToken = tokenProvided ? String(cfg.token || '') : '';
      const validationCfg = tokenProvided ? { ...next, token: plainToken || null } : next;
      // Validate before applying; disabling is always allowed.
      if (next.enabled) {
        const validation = validateMcpServerConfig(validationCfg);
        if (!validation.ok) return { ok: false, error: validation.error, saved: false };
      }
      if (tokenProvided) {
        const setRes = setMcpToken(plainToken, next);
        if (!setRes.ok) return { ok: false, error: setRes.error, saved: false };
      }
      appConfig.mcpApi = next;
      saveConfig(appConfig);
      await startMcpServer(appConfig.mcpApi);
      const pub = publicMcpConfig(appConfig.mcpApi);
      if (appConfig.mcpApi.enabled && mcpHttpServer === null) {
        return {
          ok: false,
          error: 'MCP Server 未运行（端口可能被占用或配置无效）',
          result: { ...pub, ok: false, listening: false, saved: true },
        };
      }
      return { ok: true, result: { ...pub, saved: true } };
    }
    case 'mcpApi:restart': {
      const cfg = loadConfig().mcpApi;
      if (cfg.enabled) {
        const validation = validateMcpServerConfig(cfg);
        if (!validation.ok) return { ok: false, error: validation.error };
      }
      await startMcpServer(cfg);
      if (cfg.enabled && mcpHttpServer === null) {
        return { ok: false, error: 'MCP Server 未运行（端口可能被占用或配置无效）' };
      }
      return { ok: true, result: { listening: mcpHttpServer !== null } };
    }
    case 'mcpApi:findAvailablePort': {
      const host = (args[0] && args[0].host) ? args[0].host : '127.0.0.1';
      return new Promise((resolve) => {
        findAvailablePort(host, 9100, (port) => { resolve({ ok: true, result: { port } }); });
      });
    }

    // ── Log ────────────────────────────────────────────────────
    case 'log:getConfig': {
      return { ok: true, result: getLogConfigPublic() };
    }
    case 'log:setConfig': {
      if (args[0] && typeof args[0] === 'object') applyLogConfigPatch(args[0]);
      saveConfig(appConfig);
      return { ok: true, result: getLogConfigPublic() };
    }
    case 'log:getDir': {
      return { ok: true, result: getLogDir() };
    }
    case 'log:openFolder': {
      const folder = getLogDir();
      if (folder) { try { adapter.openFolder(shell, folder); } catch (e) { /* ignore */ } }
      return { ok: true };
    }

    // ── Window Capture Config ────────────────────────────────────
    case 'windowCapture:getConfig': {
      return { ok: true, result: { mode: appConfig.windowCapture?.mode || 'auto' } };
    }
    case 'windowCapture:setConfig': {
      const mode = args[0];
      if (!appConfig.windowCapture) appConfig.windowCapture = {};
      if (['auto', 'foreground', 'gdi'].includes(mode)) appConfig.windowCapture.mode = mode;
      saveConfig(appConfig);
      return { ok: true, result: appConfig.windowCapture };
    }

    // ── Dialog ─────────────────────────────────────────────────
    case 'dialog:openDirectory': {
      const { dialog } = require('electron');
      return new Promise((resolve) => {
        dialog.showOpenDialog({ properties: ['openDirectory'] }).then(({ canceled, filePaths }) => {
          resolve({ ok: !canceled, result: filePaths[0] || null });
        }).catch(e => resolve({ ok: false, error: e.message }));
      });
    }

    // ── File manager (reveal a downloaded file / folder) ────────
    case 'shell:showItemInFolder': {
      try {
        shell.showItemInFolder(String(args && args[0] || ''));
        return { ok: true };
      } catch (e) {
        return { ok: false, error: e.message };
      }
    }

    // ── Android ───────────────────────────────────────────────
    case 'android:getLocalIp': {
      try {
        const interfaces = os.networkInterfaces();
        const ips = [];
        for (const [name, addrs] of Object.entries(interfaces)) {
          if (!addrs) continue;
          for (const addr of addrs) {
            if (addr.family === 'IPv4' && !addr.internal) {
              ips.push({ name, ip: addr.address, netmask: addr.netmask, mac: addr.mac });
            }
          }
        }
        return { ok: true, ips };
      } catch (e) { return { ok: false, error: e.message }; }
    }
    case 'android:scanNetwork': {
      // F-01: ipcMain has no invoke(); call the shared implementation directly.
      try {
        const result = await scanAndroidNetwork(args[0] || {});
        return result;
      } catch (e) { return { ok: false, error: e.message }; }
    }
    case 'android:getLocalIpForTarget': {
      try {
        const result = await getLocalIpForTarget(args[0] || '');
        return result;
      } catch (e) { return { ok: false, error: e.message }; }
    }

    // ── scrcpy 实时投屏(视频 + 控制) ───────────────────────────
    case 'android:stream:start': {
      const p = (args[0] && typeof args[0] === 'object') ? args[0] : {};
      return await scrcpyManager.start(p.deviceId, p.options || {});
    }
    case 'android:stream:stop': {
      const p = (args[0] && typeof args[0] === 'object') ? args[0] : {};
      return await scrcpyManager.stop(p.deviceId);
    }
    case 'android:stream:control': {
      const p = (args[0] && typeof args[0] === 'object') ? args[0] : {};
      return scrcpyManager.sendControl(p.deviceId, p.event);
    }
    case 'android:stream:status': {
      const p = (args[0] && typeof args[0] === 'object') ? args[0] : {};
      return scrcpyManager.status(p.deviceId);
    }
    case 'android:stream:bootstrap': {
      const p = (args[0] && typeof args[0] === 'object') ? args[0] : {};
      return scrcpyManager.getBootstrap(p.deviceId);
    }

    // ── App Info ────────────────────────────────────────────────
    case 'app:getInfo': {
      return { ok: true, result: { name: 'SeeleLink', version: app.getVersion(), platform: process.platform, arch: process.arch, electron: process.versions.electron, node: process.versions.node } };
    }
    case 'app:getCapabilities': {
      return { ok: true, result: platformLayer.getCapabilities() };
    }

    // ── Execute commands ────────────────────────────────────────
    case 'ps:execute': {
      const arg = args[0] && typeof args[0] === 'object' ? args[0] : {};
      const conn = psConnections.get(arg.connId);
      if (!conn || !conn.pty) return 'not connected';
      try { conn.pty.write(arg.cmd); if (conn.logId) writeSessionLog(conn.logId, 'send', arg.cmd); return 'executed'; }
      catch (e) { return 'error: ' + e.message; }
    }
    case 'cmd:execute': {
      const arg = args[0] && typeof args[0] === 'object' ? args[0] : {};
      const conn = cmdConnections.get(arg.connId);
      if (!conn || !conn.pty) return 'not connected';
      try { conn.pty.write(arg.cmd); if (conn.logId) writeSessionLog(conn.logId, 'send', arg.cmd); return 'executed'; }
      catch (e) { return 'error: ' + e.message; }
    }
    case 'cmd:ready': {
      const arg = args[0] && typeof args[0] === 'object' ? args[0] : {};
      return cmdConnections.has(arg.connId) ? 'ready' : 'not connected';
    }
    case 'serial:execute': {
      let arg = args[0];
      if (!arg || typeof arg !== 'object' || Array.isArray(arg)) {
        arg = { connId: args[0], data: args[1] };
      }
      const res = await writeSerialData(arg.connId, arg.data);
      if (!res.ok) {
        if (res.code === 'NOT_CONNECTED') return 'not connected';
        return { ok: false, error: res.error, code: res.code };
      }
      return 'sent';
    }
    case 'ssh:execute': {
      const arg = args[0] && typeof args[0] === 'object' ? args[0] : {};
      const conn = sshConnections.get(arg.connId);
      if (!conn || !conn.stream) return 'not connected';
      try { conn.stream.write(arg.cmd); streamWriteCount++; if (conn.logId) writeSessionLog(conn.logId, 'send', arg.cmd); return 'executed'; }
      catch (e) { return 'error: ' + e.message; }
    }
    case 'window:getBounds': {
      if (!mainWindow) return { error: 'no window' };
      const b = mainWindow.getBounds();
      const c = mainWindow.getContentBounds();
      return { window: b, content: c, titleBarOffset: b.height - c.height };
    }

    // ── Plugin commands ─────────────────────────────────────────
    case 'plugin:list': {
      return Array.from(loadedPlugins.values()).map(p => ({ id: p.manifest.id, name: p.manifest.name, version: p.manifest.version, type: p.manifest.type, description: p.manifest.description || '', enabled: p.enabled }));
    }
    case 'plugin:get': {
      const plugin = loadedPlugins.get(args[0] || '');
      if (!plugin) return null;
      return { id: plugin.manifest.id, name: plugin.manifest.name, version: plugin.manifest.version, type: plugin.manifest.type, description: plugin.manifest.description || '', enabled: plugin.enabled, hasActivate: !!plugin.instance.onActivate, hasDeactivate: !!plugin.instance.onDeactivate, hasUninstall: !!plugin.instance.onUninstall };
    }
    case 'plugin:enable': {
      try { await enablePlugin(args[0] || ''); return { ok: true }; } catch (e) { return { ok: false, error: e.message }; }
    }
    case 'plugin:disable': {
      try { await disablePlugin(args[0] || ''); return { ok: true }; } catch (e) { return { ok: false, error: e.message }; }
    }
    case 'plugin:uninstall': {
      const plugin = loadedPlugins.get(args[0] || '');
      if (!plugin) return { ok: false, error: 'Plugin not found' };
      try {
        if (plugin.enabled) await disablePlugin(args[0]);
        if (plugin.instance.onUninstall) { try { await plugin.instance.onUninstall(); } catch (e) { log('Plugin', args[0], 'onUninstall failed:', e.message); } }
        if (fs.existsSync(plugin.dir)) fs.rmSync(plugin.dir, { recursive: true, force: true });
        loadedPlugins.delete(args[0]);
        const configFile = path.join(PLUGIN_CONFIG_DIR, `${args[0]}.json`);
        if (fs.existsSync(configFile)) fs.unlinkSync(configFile);
        return { ok: true };
      } catch (e) { return { ok: false, error: e.message }; }
    }
    case 'plugin:getDir': {
      return PLUGINS_DIR;
    }
    case 'plugin:openFolder': {
      const { shell } = require('electron');
      shell.openPath(PLUGINS_DIR);
      return { ok: true };
    }

    // ── IR commands ─────────────────────────────────────────────
    case 'ir:load': {
      return loadIRData();
    }
    case 'ir:save': {
      try { saveIRData(args[0] || {}); return 'saved'; } catch (e) { return 'error: ' + e.message; }
    }

    default: throw new Error('Unknown command: ' + cmd);
  }
}

// ============================================================
// App Lifecycle
// ============================================================
app.whenReady().then(() => {
  log('App ready');
  log(`SeeleLink version ${app.getVersion()} (packaged=${app.isPackaged}, arch=${process.arch})`);

  // A-03: migrate legacy secrets to OS keychain + tighten permissions first.
  migrateSecretsAtStartup();

  // Ensure WebBridge token exists (generate on first run; encrypted in keychain)
  if (!appConfig.webBridge) appConfig.webBridge = { ...DEFAULT_WEB_BRIDGE_CONFIG };
  if (!appConfig.webBridge.token && !appConfig.webBridge.tokenUnavailable && !secretMigrationErrors.has('WebBridge token')) {
    const setRes = setWebBridgeToken(generateToken());
    if (setRes.ok) {
      saveConfig(appConfig);
      log('WebBridge token generated (stored in OS keychain)');
    } else {
      log('WARNING: WebBridge token could not be stored in OS keychain:', setRes.error);
    }
  }

  // Ensure log directory exists on startup (0700)
  const logDir = getLogDir();
  try {
    ensurePrivateDir(logDir);
    if (!fs.existsSync(logDir)) log('Created log directory:', logDir);
  } catch (e) { log('Log directory setup error:', e.message); }

  // Cleanup old session logs on startup
  cleanupOldLogs();

  // 更新服务:注册 IPC 通道(必须在窗口加载前完成)
  updater = createUpdater({
    log,
    getWindow: () => mainWindow,
    onBeforeInstall: () => { quitting = true; },
    getManifestUrl: () => appConfig.update?.manifestUrl || '',
  });
  updater.registerIpc();

  // macOS: 原生菜单栏 + 原生"关于"面板；其他平台移除默认菜单
  if (process.platform === 'darwin') {
    app.setAboutPanelOptions({
      applicationName: 'SeeleLink',
      applicationVersion: app.getVersion(),
      version: app.getVersion(),
      copyright: 'Copyright © 2026 SeeleLink',
      credits: '统一连接工具 · SSH / Serial / PowerShell / Bash / WebSocket / Android / IR',
    });
  }
  buildApplicationMenu();

  createWindow();
  startControlServer(appConfig.controlApi);
  startMcpServer(appConfig.mcpApi);
  startWebBridgeServer(appConfig.webBridge);
  // Web UI static server follows WebBridge exposure: loopback by default, only
  // binds the remote host when WebBridge itself was explicitly opted in.
  const webUiBind = getWebBridgeRuntimePolicy(appConfig.webBridge).bind;
  startWebUIServer(9383, webUiBind.allowed && webUiBind.remote ? webUiBind.host : '127.0.0.1');

  // Background mode: system tray keeps the app alive in the background.
  // The tray also re-creates the window on click if it was destroyed.
  createTray();
  startAdbTracker();
  applyAutoLaunch();
  // 统一工作区:确保子目录存在;日志组件同步到解析后的日志目录
  ensureWorkspaceDirs();
  if (!(appConfig.log && appConfig.log.path)) {
    try { logSessionOps.getSetConfig({ logsRoot: getLogDir() }); } catch (err) { log('workspace log sync error:', err.message); }
  }

  // Initialize plugin system
  initializePlugins();

  // 自动检查更新(仅打包版本生效;启动延迟 + 每 6 小时)
  updater.startAutoCheck({ autoCheck: appConfig.update?.autoCheck !== false });
});

// Window-all-closed → background mode keeps running (services stay up).
// The app only exits via a real quit (tray Exit / File→Exit), which sets
// `quitting = true` and lets the window really close.
app.on('window-all-closed', (e) => {
  log('Window all closed (background mode keeps running)');
  // Keep WebBridge / Control API / MCP / tray alive in background mode.
  // Nothing to shut down unless we are actually quitting.
});

// macOS: 点 Dock 图标时唤回窗口(关闭按钮只隐藏窗口，不退出应用)
app.on('activate', () => {
  if (!mainWindow) { createWindow(); return; }
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
});

app.on('before-quit', () => {
  quitting = true;
  stopAdbTracker();
  log('App quitting (before-quit)');
});

app.on('will-quit', async () => {
  log('App will-quit — cleaning up');
  try { scrcpyManager.stopAll(); } catch (e) { /* ignore */ }
  if (psProcess) { try { psProcess.kill(); } catch (e) {} }
  for (const [id, conn] of sshConnections) { try { conn.client.end(); } catch (e) {} }
  sshConnections.clear();
  for (const [logId, sessionLog] of sessionLogs) {
    if (sessionLog.flushTimer) { clearTimeout(sessionLog.flushTimer); sessionLog.flushTimer = null; }
    try { sessionLog.stream.end(); } catch (e) {}
    sessionLogs.delete(logId);
  }
  for (const [id] of psConnections) { try { disconnectPowerShell(id); } catch (e) {} }
  for (const [id] of cmdConnections) { try { disconnectCMD(id); } catch (e) {} }
  for (const [id] of serialConnections) { try { disconnectSerialByConnId(id); } catch (e) {} }
  for (const [id] of wsConnections) { try { disconnectWebSocket(id); } catch (e) {} }
  try { irBoardOps.cleanupAll(); } catch (e) { /* ignore */ }
  await shutdownPlugins();
  stopControlServer();
  await stopMcpServer();
  stopWebBridgeServer();
  stopWebUIServer();
  if (tray) { try { tray.destroy(); } catch (e) {} tray = null; }
});

// ============================================================
// IPC Handlers
// ============================================================

// PowerShell
ipcMain.handle('ps:connect', async (event, { connId }) => {
  log('PS connect requested:', connId);
  try {
    return await connectPowerShell(connId);
  } catch (e) {
    log('PS connect error:', e.message);
    return 'error: ' + e.message;
  }
});

ipcMain.handle('ps:execute', async (event, { connId, cmd }) => {
  log('PS execute for', connId, 'bytes:', Buffer.byteLength(String(cmd ?? ''), 'utf8'));
  const conn = psConnections.get(connId);
  if (conn && conn.pty) {
    try {
      conn.pty.write(cmd);
      if (conn.logId) writeSessionLog(conn.logId, 'send', cmd);
      log('PS execute: written ok');
      return 'executed';
    }
    catch (e) { log('PS execute error:', e.message); return 'error: ' + e.message; }
  }
  return 'not connected';
});

ipcMain.handle('ps:resize', async (event, { connId, cols, rows }) => {
  const conn = psConnections.get(connId);
  if (conn && conn.pty && typeof conn.pty.resize === 'function') {
    try {
      conn.pty.resize(cols, rows);
      return 'resized';
    } catch (e) { return 'error: ' + e.message; }
  }
  return 'not connected';
});

ipcMain.handle('ps:disconnect', async (event, connId) => {
  log('PS disconnect:', connId);
  return disconnectPowerShell(connId);
});

// CMD
ipcMain.handle('cmd:connect', async (event, { connId }) => {
  try {
    const result = await connectCMD(connId);
    log('CMD connect result:', result);
    return result;
  } catch (e) {
    log('CMD connect error:', e.message);
    return 'error: ' + e.message;
  }
});

ipcMain.handle('cmd:execute', async (event, { connId, cmd }) => {
  const conn = cmdConnections.get(connId);
  if (conn && conn.pty) {
    try {
      conn.pty.write(cmd);
      if (conn.logId) writeSessionLog(conn.logId, 'send', cmd);
      log('CMD execute: written ok');
      return 'executed';
    }
    catch (e) { log('CMD execute error:', e.message); return 'error: ' + e.message; }
  }
  return 'not connected';
});

ipcMain.handle('cmd:ready', async (event, { connId }) => {
  log('CMD ready for', connId);
  return 'ready';
});

ipcMain.handle('cmd:resize', async (event, { connId, cols, rows }) => {
  const conn = cmdConnections.get(connId);
  if (conn && conn.pty && typeof conn.pty.resize === 'function') {
    try {
      conn.pty.resize(cols, rows);
      return 'resized';
    } catch (e) { return 'error: ' + e.message; }
  }
  return 'not connected';
});

ipcMain.handle('cmd:disconnect', async (event, connId) => {
  log('CMD disconnect:', connId);
  return disconnectCMD(connId);
});

// Serial
ipcMain.handle('serial:connect', async (event, params) => {
  if (!params || typeof params !== 'object' || !params.connId) {
    return { ok: false, code: 'INVALID_REQUEST', error: 'connId required' };
  }
  const request = normalizeSerialRequest(params);
  if (!request.ok) {
    return {
      ok: false,
      code: request.code || 'INVALID_REQUEST',
      error: request.error,
      ...(request.reason ? { reason: request.reason } : {}),
    };
  }
  const { connId } = request;
  log('Serial connect requested:', connId, request.displayPort, request.baudRate, 'transport:', request.transport);
  if (request.transport === 'local') {
    // 同一实例里 IR 遥控器仍占着这个口时给出明确提示,而不是裸的 Access denied
    const irHolder = [...irBoardOps.sessions.values()].find(s => s.port === request.port);
    if (irHolder) {
      const msg = `[Port ${request.port} is in use by the IR remote; close the IR tab first]\r\n`;
      if (mainWindow) mainWindow.webContents.send('serial:data:' + connId, msg);
      return 'error: ' + msg.trim();
    }
  }
  try {
    const result = await connectSerialFromRequest(connId, request, {
      notify: (msg) => {
        if (mainWindow) mainWindow.webContents.send('serial:data:' + connId, msg);
      },
    });
    return result.message;
  } catch (e) {
    const friendly = request.transport === 'local' ? friendlySerialError(request.port, e) : e.message;
    log('Serial connect error:', e.message);
    return 'error: ' + friendly;
  }
});

// 单独探测波特率(UI/测试/Control API 可复用);不打开正式会话
ipcMain.handle('serial:detectBaud', async (event, params) => {
  const port = params && params.port;
  if (!port) return { ok: false, error: 'port required' };
  if (!isValidSerialPort(port)) return { ok: false, error: 'invalid serial port' };
  const optIn = !!(params && params.allowProbe === true)
    || !!(appConfig.serial && appConfig.serial.autoProbe === true);
  if (!optIn) return { ok: false, error: 'baud probe requires explicit opt-in (allowProbe:true or settings.serial.autoProbe=true)' };
  try {
    const r = await detectSerialBaud(port, {
      force: !!(params && params.force),
      log,
      validatePort: isValidSerialPort,
      arbiter: serialArbiter,
      owner: `baud-probe:${port}`,
      onLeak: (p, sp) => markSuspectSerialPort(p, sp),
      onCreate: (p, sp) => trackSerialPort(p, sp),
    });
    return { ok: true, ...r };
  } catch (e) {
    return { ok: false, error: e.message };
  }
});

ipcMain.handle('serial:execute', async (event, { connId, data }) => {
  log('Serial execute for', connId, 'bytes:', Buffer.byteLength(String(data ?? ''), 'utf8'));
  const res = await writeSerialData(connId, data);
  if (!res.ok) {
    if (res.code === 'NOT_CONNECTED') return 'not connected';
    log('Serial execute error:', res.error);
    return 'error: ' + res.error;
  }
  log('Serial execute: written ok');
  return 'executed';
});

ipcMain.handle('serial:disconnect', async (event, connId) => {
  log('Serial disconnect for', connId);
  return disconnectSerialByConnId(connId);
});

ipcMain.handle('serial:status', async (event, connId) => {
  const id = connId && typeof connId === 'object' ? connId.connId : connId;
  return handleControlCommand({ cmd: 'serial:status', args: id ? [id] : [] });
});

// Tailnet network serial pairing/discovery (local IPC only; no scanning).
ipcMain.handle('netSerial:config:get', () => ({ ok: true, ...getNetSerialConfigPublic() }));
ipcMain.handle('netSerial:pair', async (event, params) => pairNetSerialPeer(params));
ipcMain.handle('netSerial:unpair', async (event, params) => unpairNetSerialPeer(params));
ipcMain.handle('netSerial:discover', async () => discoverNetSerialPeers());

// ── Serial 预设指令按钮(按 connId 存 config.yaml data.serialPresets)──
// 与 exec:adb 相同的模式:WebBridge invoke 走 handleControlCommand,IPC 也转发到同一处。
ipcMain.handle('serial:presets:get', async (event, connId) => {
  return handleControlCommand({ cmd: 'serial:presets:get', args: [connId] });
});
ipcMain.handle('serial:presets:save', async (event, connId, presets) => {
  return handleControlCommand({ cmd: 'serial:presets:save', args: [connId, presets] });
});

ipcMain.handle('serial:list', async () => {
  log('Serial list requested');
  return listSerialPortsSafe();
});

// SSH
ipcMain.handle('ssh:connect', async (event, params) => {
  const validationError = validateParams(params, ['connId', 'host', 'username']);
  if (validationError) return 'error: ' + validationError;
  const { connId, host, port, username, password, connectionId, savedConnectionId } = params;
  log('SSH connect requested:', connId, host, port || 22, username);
  const pw = resolveSavedConnectionPassword(connectionId || savedConnectionId, password);
  if (!pw.ok) return 'error: ' + pw.error;
  try {
    return await connectSSH(connId, host, port, username, pw.password);
  } catch (e) {
    log('SSH connect error:', e.message);
    return 'error: ' + e.message;
  }
});

ipcMain.handle('ssh:execute', async (event, { connId, cmd }) => {
  executeCount++;
  log('SSH execute for', connId, 'bytes:', Buffer.byteLength(String(cmd ?? ''), 'utf8'), '#', executeCount);
  const conn = sshConnections.get(connId);
  if (!conn) return 'not connected';
  if (!conn.stream) return 'connection not ready';
  try {
    conn.stream.write(cmd);
    streamWriteCount++;
    if (conn.logId) writeSessionLog(conn.logId, 'send', cmd);
    log('SSH execute: written ok for', connId, 'streamWrites:', streamWriteCount);
  }
  catch (e) { log('SSH execute error for', connId, ':', e.message); }
  return 'executed';
});

ipcMain.handle('ssh:resize', async (event, { connId, cols, rows }) => {
  const conn = sshConnections.get(connId);
  if (conn && conn.stream && typeof conn.stream.setWindow === 'function') {
    try {
      conn.stream.setWindow(Number(rows) || 24, Number(cols) || 80, 0, 0);
      return 'resized';
    } catch (e) { return 'error: ' + e.message; }
  }
  return 'not connected';
});

ipcMain.handle('ssh:disconnect', async (event, connId) => {
  log('SSH disconnect for', connId);
  return disconnectSSH(connId);
});

// Log receiver from renderer
ipcMain.on('log', (event, ...args) => { log(...args); });

// Connection Store
ipcMain.handle('saveConnection', async (event, conn) => {
  log('Save connection:', JSON.stringify(redactConnForLog(conn)));
  const conns = upsertConnection(loadStoredConnections(), conn);
  saveConnections(conns);
  broadcastConnectionsChanged();  // Notify all clients
  return 'saved';
});

ipcMain.handle('loadConnections', async () => {
  log('Load connections');
  return loadConnectionsPublic();
});

ipcMain.handle('deleteConnection', async (event, id) => {
  log('Delete connection:', id);
  const conns = loadStoredConnections().filter(c => c.id !== id);
  saveConnections(conns);
  broadcastConnectionsChanged();  // Notify all clients
  return 'deleted';
});

// ============================================================
// IR Storage
// ============================================================
const irDataFilePath = path.join(os.homedir(), '.seelelink', 'ir-data.json');

const defaultIRData = {
  deviceTypes: [
    { id: 'dt-ac', name: '通用空调', category: '空调', description: '支持常见品牌空调' },
    { id: 'dt-tv', name: '通用电视', category: '电视', description: '支持常见品牌电视' },
    { id: 'dt-fan', name: '通用风扇', category: '风扇', description: '支持常见品牌风扇' },
    { id: 'dt-stb', name: '通用机顶盒', category: '机顶盒', description: '支持常见品牌机顶盒' },
    { id: 'dt-projector', name: '通用投影仪', category: '投影仪', description: '支持常见品牌投影仪' },
    { id: 'dt-tv', name: '电视', category: '电视', description: 'Android 电视(ADB 按键指令,keyevent 值见 src/ui/keycodes.ts)' },
  ],
  commands: [
    // 空调命令
    { id: 'cmd-ac-power', name: '电源', category: '空调', deviceTypeId: 'dt-ac', frequency: 38000, pattern: 'IR_POWER_PATTERN', protocol: 'nec', description: '开关机' },
    { id: 'cmd-ac-cool', name: '制冷', category: '空调', deviceTypeId: 'dt-ac', frequency: 38000, pattern: 'IR_COOL_PATTERN', protocol: 'nec', description: '制冷模式' },
    { id: 'cmd-ac-heat', name: '制热', category: '空调', deviceTypeId: 'dt-ac', frequency: 38000, pattern: 'IR_HEAT_PATTERN', protocol: 'nec', description: '制热模式' },
    { id: 'cmd-ac-temp-up', name: '温度+', category: '空调', deviceTypeId: 'dt-ac', frequency: 38000, pattern: 'IR_TEMP_UP_PATTERN', protocol: 'nec', description: '温度升高' },
    { id: 'cmd-ac-temp-down', name: '温度-', category: '空调', deviceTypeId: 'dt-ac', frequency: 38000, pattern: 'IR_TEMP_DOWN_PATTERN', protocol: 'nec', description: '温度降低' },
    { id: 'cmd-ac-fan', name: '风扇', category: '空调', deviceTypeId: 'dt-ac', frequency: 38000, pattern: 'IR_FAN_PATTERN', protocol: 'nec', description: '送风模式' },
    // 电视命令
    { id: 'cmd-tv-power', name: '电源', category: '电视', deviceTypeId: 'dt-tv', frequency: 38000, pattern: 'TV_POWER', protocol: 'nec', description: '开关机' },
    { id: 'cmd-tv-vol-up', name: '音量+', category: '电视', deviceTypeId: 'dt-tv', frequency: 38000, pattern: 'TV_VOL_UP', protocol: 'nec', description: '音量增加' },
    { id: 'cmd-tv-vol-down', name: '音量-', category: '电视', deviceTypeId: 'dt-tv', frequency: 38000, pattern: 'TV_VOL_DOWN', protocol: 'nec', description: '音量减少' },
    { id: 'cmd-tv-ch-up', name: '频道+', category: '电视', deviceTypeId: 'dt-tv', frequency: 38000, pattern: 'TV_CH_UP', protocol: 'nec', description: '频道增加' },
    { id: 'cmd-tv-ch-down', name: '频道-', category: '电视', deviceTypeId: 'dt-tv', frequency: 38000, pattern: 'TV_CH_DOWN', protocol: 'nec', description: '频道减少' },
    // 风扇命令
    { id: 'cmd-fan-power', name: '电源', category: '风扇', deviceTypeId: 'dt-fan', frequency: 38000, pattern: 'FAN_POWER', protocol: 'nec', description: '开关机' },
    { id: 'cmd-fan-speed', name: '档位', category: '风扇', deviceTypeId: 'dt-fan', frequency: 38000, pattern: 'FAN_SPEED', protocol: 'nec', description: '切换档位' },
    // 机顶盒命令
    { id: 'cmd-stb-power', name: '电源', category: '机顶盒', deviceTypeId: 'dt-stb', frequency: 38000, pattern: 'STB_POWER', protocol: 'nec', description: '开关机' },
    { id: 'cmd-stb-ok', name: '确认', category: '机顶盒', deviceTypeId: 'dt-stb', frequency: 38000, pattern: 'STB_OK', protocol: 'nec', description: '确认' },
    // 投影仪命令
    { id: 'cmd-proj-power', name: '电源', category: '投影仪', deviceTypeId: 'dt-projector', frequency: 38000, pattern: 'PROJ_POWER', protocol: 'nec', description: '开关机' },
    // ── 电视(ADB 按键指令;keyevent 值为沉淀值,见 src/ui/keycodes.ts)──
    { id: 'cmd-tv-power', name: '电源', category: '电视', deviceTypeId: 'dt-tv', adbArgs: ['shell', 'input', 'keyevent', '26'], description: 'KEYCODE_POWER' },
    { id: 'cmd-tv-input', name: '信号源', category: '电视', deviceTypeId: 'dt-tv', adbArgs: ['shell', 'input', 'keyevent', '178'], description: 'KEYCODE_TV_INPUT' },
    { id: 'cmd-tv-up', name: '上', category: '电视', deviceTypeId: 'dt-tv', adbArgs: ['shell', 'input', 'keyevent', '19'], description: 'DPAD_UP' },
    { id: 'cmd-tv-down', name: '下', category: '电视', deviceTypeId: 'dt-tv', adbArgs: ['shell', 'input', 'keyevent', '20'], description: 'DPAD_DOWN' },
    { id: 'cmd-tv-left', name: '左', category: '电视', deviceTypeId: 'dt-tv', adbArgs: ['shell', 'input', 'keyevent', '21'], description: 'DPAD_LEFT' },
    { id: 'cmd-tv-right', name: '右', category: '电视', deviceTypeId: 'dt-tv', adbArgs: ['shell', 'input', 'keyevent', '22'], description: 'DPAD_RIGHT' },
    { id: 'cmd-tv-ok', name: '确认', category: '电视', deviceTypeId: 'dt-tv', adbArgs: ['shell', 'input', 'keyevent', '23'], description: 'DPAD_CENTER' },
    { id: 'cmd-tv-back', name: '返回', category: '电视', deviceTypeId: 'dt-tv', adbArgs: ['shell', 'input', 'keyevent', '4'], description: 'KEYCODE_BACK' },
    { id: 'cmd-tv-home', name: '主页', category: '电视', deviceTypeId: 'dt-tv', adbArgs: ['shell', 'input', 'keyevent', '3'], description: 'KEYCODE_HOME' },
    { id: 'cmd-tv-menu', name: '菜单', category: '电视', deviceTypeId: 'dt-tv', adbArgs: ['shell', 'input', 'keyevent', '122'], description: 'KEYCODE_MENU' },
    { id: 'cmd-tv-vol-up', name: '音量+', category: '电视', deviceTypeId: 'dt-tv', adbArgs: ['shell', 'input', 'keyevent', '24'], description: 'VOLUME_UP' },
    { id: 'cmd-tv-vol-down', name: '音量-', category: '电视', deviceTypeId: 'dt-tv', adbArgs: ['shell', 'input', 'keyevent', '25'], description: 'VOLUME_DOWN' },
    { id: 'cmd-tv-mute', name: '静音', category: '电视', deviceTypeId: 'dt-tv', adbArgs: ['shell', 'input', 'keyevent', '164'], description: 'VOLUME_MUTE' },
    { id: 'cmd-tv-ch-up', name: '频道+', category: '电视', deviceTypeId: 'dt-tv', adbArgs: ['shell', 'input', 'keyevent', '52'], description: 'CHANNEL_UP' },
    { id: 'cmd-tv-ch-down', name: '频道-', category: '电视', deviceTypeId: 'dt-tv', adbArgs: ['shell', 'input', 'keyevent', '53'], description: 'CHANNEL_DOWN' },
    { id: 'cmd-tv-play', name: '播放/暂停', category: '电视', deviceTypeId: 'dt-tv', adbArgs: ['shell', 'input', 'keyevent', '85'], description: 'MEDIA_PLAY_PAUSE' },
    { id: 'cmd-tv-stop', name: '停止', category: '电视', deviceTypeId: 'dt-tv', adbArgs: ['shell', 'input', 'keyevent', '86'], description: 'MEDIA_STOP' },
  ],
  devices: [],
  sequences: [],
};

function loadIRData() {
  try {
    const data = getUserData('ir', irDataFilePath);
    const deviceTypes = (data && data.deviceTypes) || [];
    const commands = (data && data.commands) || [];
    // 补齐内置默认类型/指令(如电视 ADB 按键),不覆盖用户已有的(按 id)
    for (const d of defaultIRData.deviceTypes) {
      if (!deviceTypes.some(x => x.id === d.id)) deviceTypes.push(d);
    }
    for (const c of defaultIRData.commands) {
      if (!commands.some(x => x.id === c.id)) commands.push(c);
    }
    return {
      deviceTypes: deviceTypes.length ? deviceTypes : defaultIRData.deviceTypes,
      commands: commands.length ? commands : defaultIRData.commands,
      devices: (data && data.devices) || [],
      sequences: (data && data.sequences) || [],
    };
  } catch (e) { log('Load IR data error:', e); }
  return { ...defaultIRData };
}

function saveIRData(data) {
  try {
    setUserData('ir', data);
  } catch (e) { log('Save IR data error:', e); }
}

ipcMain.handle('ir:load', async () => {
  return loadIRData();
});

ipcMain.handle('ir:save', async (event, data) => {
  saveIRData(data);
  return 'saved';
});

// ============================================================
// ADB Bridge 已保存隧道配置(data.adbTunnels,桌面端持久化)
// 运行态(启动/停止/状态)在 adb-bridge.cjs,这里只管配置对象。
// ============================================================
const adbTunnelsLegacyFile = path.join(os.homedir(), '.seelelink', 'adb-tunnels.json');

// ADB Bridge 已保存隧道(data.adbTunnels):IPC 转发到 handleControlCommand,
// 与 WebBridge 走同一条路径(README/浏览器模式都可用)。
ipcMain.handle('adb-bridge:list-tunnels', async () => {
  return handleControlCommand({ cmd: 'adb-bridge:list-tunnels', args: [] });
});
ipcMain.handle('adb-bridge:save-tunnel', async (event, tunnel) => {
  return handleControlCommand({ cmd: 'adb-bridge:save-tunnel', args: [tunnel] });
});
ipcMain.handle('adb-bridge:delete-tunnel', async (event, id) => {
  return handleControlCommand({ cmd: 'adb-bridge:delete-tunnel', args: [id] });
});

// ============================================================
// Window Controls (for frameless window)
// ============================================================
ipcMain.on('window:minimize', () => {
  if (mainWindow) mainWindow.minimize();
});

ipcMain.on('window:maximize', () => {
  if (!mainWindow) return;
  if (mainWindow.isMaximized()) mainWindow.unmaximize();
  else mainWindow.maximize();
});

// Title-bar close → hide to tray (background mode). Actual exit is app:quit.
ipcMain.on('window:close', () => {
  if (mainWindow) mainWindow.close(); // close event handler hides to tray
});

ipcMain.handle('window:isMaximized', () => {
  return mainWindow ? mainWindow.isMaximized() : false;
});

ipcMain.handle('window:isFullScreen', () => {
  return mainWindow ? mainWindow.isFullScreen() : false;
});

// Real exit (File → Exit / tray Exit / window_close flow). Sets quitting so
// the close handler lets the window actually die.
ipcMain.on('app:quit', () => {
  quitting = true;
  app.quit();
});

// Force-hide to tray via IPC (used by UI "后台模式" toggle / menu).
ipcMain.on('window:hide', () => {
  if (mainWindow) mainWindow.hide();
});

// ============================================================
// Window Control & Automation API
// ============================================================

// Check if a captured NativeImage is blank (e.g. minimized/background window returns black pixels)
function isImageBlank(img) {
  if (img.isEmpty()) return true;
  const size = img.getSize();
  if (size.width === 0 || size.height === 0) return true;
  try {
    const buf = img.toBitmap();
    // BGRA format, sample every 10th pixel for speed
    const stride = size.width * 4;
    let nonBlackPixels = 0;
    for (let y = 0; y < size.height; y += 10) {
      for (let x = 0; x < size.width; x += 10) {
        const offset = y * stride + x * 4;
        if (buf[offset] > 5 || buf[offset + 1] > 5 || buf[offset + 2] > 5) {
          nonBlackPixels++;
        }
      }
    }
    return nonBlackPixels === 0;
  } catch (e) {
    return true;
  }
}

// Multi-mode window capture: respects appConfig.windowCapture.mode
// mode: "auto" (page capture, fallback to GDI if blank)
//       "foreground" (SetForegroundWindow then page capture)
//       "gdi" (GDI full-screen crop to window bounds)
async function doWindowCapture() {
  if (!mainWindow) return { error: 'no window' };
  const mode = appConfig.windowCapture?.mode || 'auto';

  // Foreground mode: bring window to front first
  if (mode === 'foreground') {
    try {
      if (process.platform === 'darwin') {
        // macOS: Electron's own window focus APIs; no PowerShell/Win32 here.
        if (mainWindow.isMinimized()) mainWindow.restore();
        mainWindow.show();
        mainWindow.focus();
        try { app.focus({ steal: true }); } catch (e) { /* older Electron */ }
        await new Promise(r => setTimeout(r, 200));
      } else {
        const { exec } = require('child_process');
        // Use Get-Process to get current process HWND and call SetForegroundWindow
        const psScript = `
          Add-Type @"using System;using System.Diagnostics;using System.Runtime.InteropServices;public class WF{[DllImport("user32.dll")]public static extern IntPtr GetForegroundWindow();[DllImport("user32.dll")]public static extern bool SetForegroundWindow(IntPtr hWnd);} "@
          $proc = Get-Process -Id $PID
          if ($proc.MainWindowHandle -ne [IntPtr]::Zero) {
            [WF]::SetForegroundWindow($proc.MainWindowHandle)
          }
        `;
        exec(`powershell -NoProfile -ExecutionPolicy Bypass -Command "${psScript.replace(/"/g, '\\"')}"`, (e) => { if (e) log('bringToForeground exec error:', e.message); });
        await new Promise(r => setTimeout(r, 200)); // allow window to come forward
      }
    } catch (e) {
      log('bringToForeground error:', e.message);
    }
  }

  // GDI mode: capture full screen then crop to window bounds
  if (mode === 'gdi') {
    if (controlService?.screen) {
      try {
        const bounds = mainWindow.getBounds();
        const result = await controlService.screen.captureWindow(bounds);
        return { png: result.base64, mode: 'gdi', width: result.width, height: result.height };
      } catch (e) {
        log('GDI capture error:', e.message);
        return { error: 'GDI capture failed: ' + e.message };
      }
    }
    return { error: 'GDI capture unavailable (control handlers not loaded)' };
  }

  // Default: page capture (with auto fallback)
  try {
    const img = await mainWindow.webContents.capturePage();
    if (isImageBlank(img) && mode === 'auto') {
      // Auto fallback: page was blank, use GDI crop
      if (controlService?.screen) {
        try {
          const bounds = mainWindow.getBounds();
          const result = await controlService.screen.captureWindow(bounds);
          return { png: result.base64, mode: 'gdi-fallback', width: result.width, height: result.height };
        } catch (e) {
          log('GDI fallback error:', e.message);
        }
      }
    }
    return { png: img.toPNG().toString('base64'), mode: 'page' };
  } catch (e) {
    return { error: e.message };
  }
}

// Capture screenshot of the window (multi-mode)
ipcMain.handle('window:capture', async () => {
  return doWindowCapture();
});

// Execute JavaScript in renderer and return result
ipcMain.handle('window:eval', async (_, script) => {
  // P1-6: Restrict to development mode only — arbitrary JS execution is unsafe
  if (process.env.NODE_ENV !== 'development') return { error: 'not available in production' };
  if (!mainWindow) return { error: 'no window' };
  if (typeof script !== 'string' || !script.trim()) return { error: 'invalid script' };
  try {
    const result = await mainWindow.webContents.executeJavaScript(script);
    return { result };
  } catch (e) { return { error: e.message }; }
});

// Execute adb command via IPC
ipcMain.handle('exec:adb', async (_, args) => {
  return await handleControlCommand({ cmd: 'exec:adb', args });
});

// Execute adb screenshot via IPC
ipcMain.handle('exec:adb:screenshot', async (_, deviceId) => {
  return await handleControlCommand({ cmd: 'exec:adb:screenshot', args: [deviceId] });
});

// scrcpy 实时投屏 — 启动/停止/状态/控制
ipcMain.handle('android:stream:start', async (_, params) => {
  return await handleControlCommand({ cmd: 'android:stream:start', args: [params] });
});
ipcMain.handle('android:stream:stop', async (_, params) => {
  return await handleControlCommand({ cmd: 'android:stream:stop', args: [params] });
});
ipcMain.handle('android:stream:status', async (_, params) => {
  return await handleControlCommand({ cmd: 'android:stream:status', args: [params] });
});
ipcMain.handle('android:stream:bootstrap', async (_, params) => {
  return await handleControlCommand({ cmd: 'android:stream:bootstrap', args: [params] });
});
// 高频输入: 用 send 而不是 invoke, 不等待响应
ipcMain.on('android:stream:control', (_, params) => {
  handleControlCommand({ cmd: 'android:stream:control', args: [params] }).catch(() => {});
});

// Local renderer Android session connect/disconnect. The renderer drives adb
// directly for device sessions, but preload exposes these IPC channels and the
// unified session registry closes Android tabs through android:disconnect.
// Register handlers so closing a tab never produces an unhandled IPC rejection,
// and clean up the tracked backend connection + scrcpy stream if present.
ipcMain.handle('android:connect', async (_, params) => {
  const p = (params && typeof params === 'object') ? params : {};
  if (!p.connId || !p.deviceId) return { ok: false, error: 'connId and deviceId required' };
  return await handleControlCommand({
    cmd: 'android:connect',
    args: [{ connId: p.connId, deviceId: p.deviceId }],
  });
});

ipcMain.handle('android:disconnect', async (_, rawConnId) => {
  const connId = rawConnId && typeof rawConnId === 'object' ? rawConnId.connId : rawConnId;
  if (!connId) return { ok: false, error: 'connId required' };
  const entry = androidConnections.get(connId);
  const deviceId = entry && entry.deviceId;
  const result = await handleControlCommand({ cmd: 'android:disconnect', args: [{ connId }] });
  if (deviceId) {
    try { await scrcpyManager.stop(deviceId); } catch (e) { /* ignore stream cleanup errors */ }
  }
  return { ok: true, removed: !!entry, result };
});

// Get window bounds on screen
ipcMain.handle('window:getBounds', () => {
  if (!mainWindow) return null;
  const b = mainWindow.getBounds();
  const c = mainWindow.getContentBounds(); // viewable content area
  return {
    window: b,          // full window including title bar
    content: c,         // content area only
    // offset = title bar height
    titleBarOffset: b.height - c.height,
  };
});

// Switch to a specific tab (sent to renderer)
ipcMain.on('window:switchTab', (event, tab) => {
  broadcastSwitchTab(tab);
});

// Click at window-relative coordinates
ipcMain.on('window:click', (event, params) => {
  if (!params || typeof params !== 'object') return;
  if (!isAutomationSupported()) { log('window:click ignored: platform has no desktop automation'); return; }
  const { x, y, button } = params;
  if (!mainWindow) return;
  const bounds = mainWindow.getBounds();
  const absX = bounds.x + Math.round(sanitizeCoordinate(x, 0));
  const absY = bounds.y + Math.round(sanitizeCoordinate(y, 0));
  if (isNaN(absX) || isNaN(absY)) return;
  // Validate button parameter - only allow 'left' or 'right'
  const isRight = button === 'right';
  const btnName = isRight ? 'Right' : 'Left';
  const { execSync } = require('child_process');
  try {
    execSync(`powershell -Command "
      Add-Type -AssemblyName System.Windows.Forms
      [System.Windows.Forms.Cursor]::Position = [System.Drawing.Point]::new(${absX}, ${absY})
      Start-Sleep -Milliseconds 10
      [System.Windows.Forms.MouseEvent]::MouseDown([System.Windows.Forms.MouseButtons]::${btnName})
      [System.Windows.Forms.MouseEvent]::MouseUp([System.Windows.Forms.MouseButtons]::${btnName})
    "`);
  } catch (e) { log('Click error:', e); }
});

// Move mouse to window-relative coordinates
ipcMain.on('window:moveMouse', (event, params) => {
  if (!params || typeof params !== 'object') return;
  if (!isAutomationSupported()) { log('window:moveMouse ignored: platform has no desktop automation'); return; }
  const { x, y } = params;
  if (!mainWindow) return;
  const bounds = mainWindow.getBounds();
  const absX = Math.round(bounds.x + sanitizeCoordinate(x, 0));
  const absY = Math.round(bounds.y + sanitizeCoordinate(y, 0));
  if (isNaN(absX) || isNaN(absY)) return;
  const { execSync } = require('child_process');
  try {
    execSync(`powershell -Command "[System.Windows.Forms.Cursor]::Position = [System.Drawing.Point]::new(${absX}, ${absY})"`);
  } catch (e) { log('MoveMouse error:', e); }
});

// Send keyboard keys
ipcMain.on('window:sendKeys', (event, keys) => {
  if (!mainWindow || !keys || !Array.isArray(keys)) return;
  for (const key of keys) {
    const keyCode = keyToKeyCode(key);
    if (!keyCode) continue;
    mainWindow.webContents.sendInputEvent({ type: 'keyDown', keyCode: keyCode.vk, modifiers: keyCode.modifiers || [] });
    mainWindow.webContents.sendInputEvent({ type: 'keyUp', keyCode: keyCode.vk, modifiers: keyCode.modifiers || [] });
  }
});

// Debug mode: forward all input events from webContents to renderer
let debugMode = false;
let debugRegistered = false;

function ensureDebugListener() {
  if (!mainWindow || debugRegistered) return;
  debugRegistered = true;
  mainWindow.webContents.on('before-input-event', (event, input) => {
    if (!debugMode) return;
    if (input.type === 'mouseClicked') {
      mainWindow.webContents.send('debug:mouseClick', { x: input.x, y: input.y, button: input.button });
    } else if (input.type === 'mouseMoved') {
      mainWindow.webContents.send('debug:mouseMove', { x: input.x, y: input.y });
    } else if (input.type === 'keyDown') {
      mainWindow.webContents.send('debug:keyDown', { key: input.key, code: input.code });
    }
  });
}

ipcMain.on('window:startDebug', () => {
  ensureDebugListener();
  debugMode = true;
  log('Debug mode started');
});
ipcMain.on('window:stopDebug', () => { debugMode = false; log('Debug mode stopped'); });

// Key string to keyCode helper
function keyToKeyCode(key) {
  const map = {
    'Enter': { vk: 'Enter' }, 'Tab': { vk: 'Tab' }, 'Escape': { vk: 'Escape' },
    'Backspace': { vk: 'Back' }, 'Delete': { vk: 'Delete' },
    'ArrowUp': { vk: 'Up' }, 'ArrowDown': { vk: 'Down' },
    'ArrowLeft': { vk: 'Left' }, 'ArrowRight': { vk: 'Right' },
    ' ': { vk: 'Space' }, 'Home': { vk: 'Home' }, 'End': { vk: 'End' },
    'PageUp': { vk: 'PageUp' }, 'PageDown': { vk: 'PageDown' },
    'F1': { vk: 'F1' }, 'F2': { vk: 'F2' }, 'F3': { vk: 'F3' },
    'F4': { vk: 'F4' }, 'F5': { vk: 'F5' }, 'F6': { vk: 'F6' },
    'F7': { vk: 'F7' }, 'F8': { vk: 'F8' }, 'F9': { vk: 'F9' },
    'F10': { vk: 'F10' }, 'F11': { vk: 'F11' }, 'F12': { vk: 'F12' },
  };
  if (map[key]) return map[key];
  // Single character A-Z, 0-9
  if (/^[A-Za-z0-9]$/.test(key)) return { vk: key.toUpperCase() };
  // Ctrl/Shift/Alt combinations: "Ctrl+a", "Shift+b", etc.
  const lower = key.toLowerCase();
  if (lower.startsWith('ctrl+')) {
    const inner = keyToKeyCode(key.slice(5));
    if (inner) return { vk: inner.vk, modifiers: ['control'] };
  }
  if (lower.startsWith('shift+')) {
    const inner = keyToKeyCode(key.slice(6));
    if (inner) return { vk: inner.vk, modifiers: ['shift'] };
  }
  if (lower.startsWith('alt+')) {
    const inner = keyToKeyCode(key.slice(4));
    if (inner) return { vk: inner.vk, modifiers: ['alt'] };
  }
  return null;
}

// ============================================================
// Settings API - Control Server Management
// ============================================================

// Get current control API config
ipcMain.handle('controlApi:getConfig', async () => {
  const cfg = loadConfig().controlApi;
  return {
    enabled: cfg.enabled,
    host: cfg.host,
    port: cfg.port,
    // Determine actual listening status
    listening: controlServer !== null,
  };
});

// Update control API config and restart server
ipcMain.handle('controlApi:setConfig', async (event, { enabled, host, port }) => {
  log('controlApi:setConfig', { enabled, host, port });
  const cfg = loadConfig();
  if (enabled !== undefined) cfg.controlApi.enabled = enabled;
  if (host !== undefined) cfg.controlApi.host = host;
  if (port !== undefined) cfg.controlApi.port = port;
  saveConfig(cfg);
  appConfig = cfg;
  // Restart server with new config
  startControlServer(cfg.controlApi);
  return cfg.controlApi;
});

// Find a random available port
ipcMain.handle('controlApi:findAvailablePort', async (event, { host }) => {
  return new Promise((resolve) => {
    findAvailablePort(host || '127.0.0.1', 9000, (port) => {
      resolve(port);
    });
  });
});

// ============================================================
// WebSocket IPC Handlers
// ============================================================
ipcMain.handle('ws:connect', async (event, params) => {
  const validationError = validateParams(params, ['connId', 'url']);
  if (validationError) return 'error: ' + validationError;
  const { connId, url } = params;
  log('WS connect requested:', connId, url);
  try {
    return await connectWebSocket(connId, url);
  } catch (e) {
    log('WS connect error:', e.message);
    return 'error: ' + e.message;
  }
});

ipcMain.handle('ws:send', async (event, { connId, data }) => {
  log('WS send for', connId, ':', data.substring(0, 100));
  const conn = wsConnections.get(connId);
  if (!conn) return 'not connected';
  if (conn.ws.readyState !== 1) return 'not open (state: ' + conn.ws.readyState + ')';
  try {
    conn.ws.send(data);
    if (conn.logId) writeSessionLog(conn.logId, 'send', '> ' + data);
    return 'sent';
  } catch (e) { log('WS send error:', e.message); return 'error: ' + e.message; }
});

ipcMain.handle('ws:disconnect', async (event, connId) => {
  log('WS disconnect for', connId);
  return disconnectWebSocket(connId);
});

// ============================================================
// Plugin Management IPC Handlers
// ============================================================

// Get list of all discovered plugins
ipcMain.handle('plugin:list', async () => {
  return Array.from(loadedPlugins.values()).map(p => ({
    id: p.manifest.id,
    name: p.manifest.name,
    version: p.manifest.version,
    type: p.manifest.type,
    description: p.manifest.description || '',
    enabled: p.enabled,
  }));
});

// Get plugin details
ipcMain.handle('plugin:get', async (event, pluginId) => {
  const plugin = loadedPlugins.get(pluginId);
  if (!plugin) return null;
  return {
    id: plugin.manifest.id,
    name: plugin.manifest.name,
    version: plugin.manifest.version,
    type: plugin.manifest.type,
    description: plugin.manifest.description || '',
    enabled: plugin.enabled,
    hasActivate: !!plugin.instance.onActivate,
    hasDeactivate: !!plugin.instance.onDeactivate,
    hasUninstall: !!plugin.instance.onUninstall,
  };
});

// Enable a plugin
ipcMain.handle('plugin:enable', async (event, pluginId) => {
  try {
    await enablePlugin(pluginId);
    return { ok: true };
  } catch (e) {
    return { error: e.message };
  }
});

// Disable a plugin
ipcMain.handle('plugin:disable', async (event, pluginId) => {
  try {
    await disablePlugin(pluginId);
    return { ok: true };
  } catch (e) {
    return { error: e.message };
  }
});

// Uninstall a plugin (disable first, then remove files)
ipcMain.handle('plugin:uninstall', async (event, pluginId) => {
  const plugin = loadedPlugins.get(pluginId);
  if (!plugin) return { error: 'Plugin not found' };
  try {
    if (plugin.enabled) {
      await disablePlugin(pluginId);
    }
    if (plugin.instance.onUninstall) {
      try {
        await plugin.instance.onUninstall();
      } catch (e) {
        log('Plugin', pluginId, 'onUninstall failed:', e.message);
      }
    }
    // Remove plugin directory
    if (fs.existsSync(plugin.dir)) {
      fs.rmSync(plugin.dir, { recursive: true, force: true });
    }
    loadedPlugins.delete(pluginId);
    // Remove plugin config
    const configFile = path.join(PLUGIN_CONFIG_DIR, `${pluginId}.json`);
    if (fs.existsSync(configFile)) {
      fs.unlinkSync(configFile);
    }
    return { ok: true };
  } catch (e) {
    return { error: e.message };
  }
});

// Get plugin directory path
ipcMain.handle('plugin:getDir', async () => {
  return PLUGINS_DIR;
});

// Open plugins folder in file explorer
ipcMain.handle('plugin:openFolder', async () => {
  const { shell } = require('electron');
  shell.openPath(PLUGINS_DIR);
  return { ok: true };
});

// 平台能力描述（渲染层据此决定窗口 chrome / 终端类型 / 功能显隐）
ipcMain.handle('app:getCapabilities', async () => platformLayer.getCapabilities());

// Get app info (paths)
ipcMain.handle('app:getInfo', async () => {
  // Get the LAN IP address that other machines can use to reach this host
  const nets = os.networkInterfaces();
  let lanIp = '127.0.0.1';
  for (const name of Object.keys(nets)) {
    for (const net of nets[name]) {
      if (net.family === 'IPv4' && !net.internal) {
        lanIp = net.address;
        break;
      }
    }
    if (lanIp !== '127.0.0.1') break;
  }

  return {
    exePath: app.isPackaged
      ? process.execPath
      : path.join(__dirname, '..'),
    mdPath: app.isPackaged
      ? path.join(process.resourcesPath, 'app.asar', 'SEELINK_CONTROL.md')
      : path.join(__dirname, '..', 'SEELINK_CONTROL.md'),
    version: app.getVersion(),
    userDataPath: app.getPath('userData'),
    webBridgeClients: webBridgeClients.size,
    webBridgeEnabled: appConfig.webBridge?.enabled ?? true,
    lanIp: lanIp,
    webUiPort: 9383,
    webBridgePort: 9382,
  };
});

// ── 更新设置(自动检查开关 + 自定义更新源)──────────────────────────────
ipcMain.handle('update:getConfig', async () => ({
  autoCheck: appConfig.update?.autoCheck !== false,
  manifestUrl: appConfig.update?.manifestUrl || '',
}));

ipcMain.handle('update:setConfig', async (_event, patch) => {
  const src = patch && typeof patch === 'object' ? patch : {};
  const next = { ...(appConfig.update || {}) };
  if (Object.prototype.hasOwnProperty.call(src, 'autoCheck')) {
    next.autoCheck = src.autoCheck !== false;
  }
  if (Object.prototype.hasOwnProperty.call(src, 'manifestUrl')) {
    const raw = typeof src.manifestUrl === 'string' ? src.manifestUrl.trim() : '';
    if (!raw) {
      delete next.manifestUrl;
    } else {
      try {
        next.manifestUrl = updatePolicy.normalizeManifestUrl(raw, '自定义更新源地址', { allowInsecurePrivate: true });
      } catch (err) {
        return {
          autoCheck: appConfig.update?.autoCheck !== false,
          manifestUrl: appConfig.update?.manifestUrl || '',
          error: err && err.message ? err.message : '更新源地址无效',
        };
      }
    }
  }
  appConfig.update = next;
  saveConfig(appConfig);
  if (updater) {
    updater.stopAutoCheck();
    if (typeof updater.reloadConfig === 'function') updater.reloadConfig();
    if (next.autoCheck !== false) updater.startAutoCheck({ autoCheck: true });
  }
  return { autoCheck: next.autoCheck !== false, manifestUrl: next.manifestUrl || '', error: null };
});

// ── Startup / Background-mode config (Settings UI + tray) ─────────────
/**
 * Read the OS-level "run at logon" truth. In dev mode Electron writes the
 * login item under the untranslated product name ("electron.app.Electron"),
 * but app.getLoginItemSettings() reads back by app.getName() — which on a
 * dev build is a *different* key, so it reports false. To keep UI state in
 * sync we scan HKCU Run for our own executable path (both dev + packaged).
 */
function readAutoLaunchState() {
  // 平台差异（mac 登录项 / Windows 注册表）由适配器处理
  try { return adapter.loginItemGet(app) === true; } catch (e) { return false; }
}

ipcMain.handle('startup:getConfig', async () => {
  const cfg = appConfig.startup || {};
  return {
    autoLaunch: readAutoLaunchState(),
    launchHidden: cfg.launchHidden !== false,
    minimizeToTray: cfg.minimizeToTray !== false,
  };
});

ipcMain.handle('startup:setConfig', async (event, next) => {
  const cfg = { ...appConfig.startup, ...(next || {}) };
  appConfig.startup = cfg;
  saveConfig(appConfig);
  if (typeof next?.autoLaunch === 'boolean') {
    app.setLoginItemSettings({
      openAtLogin: next.autoLaunch,
      args: cfg.launchHidden !== false ? ['--hidden'] : [],
    });
    log('startup:setConfig autoLaunch=', next.autoLaunch, 'launchHidden=', cfg.launchHidden);
  }
  return {
    autoLaunch: readAutoLaunchState(),
    launchHidden: cfg.launchHidden !== false,
    minimizeToTray: cfg.minimizeToTray !== false,
  };
});

// ── ADB status snapshot (Settings UI / status bar) ────────────────────
ipcMain.handle('adb:getStatus', async () => {
  return pollAdbStatus(true);
});

// ============================================================
// Settings API - WebBridge Management
// ============================================================

ipcMain.handle('webBridge:getConfig', async () => {
  return getWebBridgePublicConfig();
});

ipcMain.handle('webBridge:setEnabled', async (event, enabled) => {
  log('webBridge:setEnabled', enabled);
  if (!appConfig.webBridge) appConfig.webBridge = {};
  appConfig.webBridge.enabled = enabled;
  saveConfig(appConfig);

  if (enabled) {
    const started = await startWebBridgeServer(appConfig.webBridge);
    if (!started) {
      const policy = getWebBridgeRuntimePolicy(appConfig.webBridge);
      return { ok: false, error: policy.tokenError || policy.bind.error || 'WebBridge failed to start' };
    }
  } else {
    stopWebBridgeServer();
  }
  return { ok: true };
});

ipcMain.handle('webBridge:regenerateToken', async () => {
  const newToken = generateToken();
  log('webBridge:regenerateToken');
  const setRes = setWebBridgeToken(newToken);
  if (!setRes.ok) return { ok: false, error: setRes.error };
  saveConfig(appConfig);
  return newToken;
});

ipcMain.handle('webBridge:setToken', async (event, token) => {
  // IPC: token is first arg; WebBridge: token is in data.token
  const t = (typeof token === 'string') ? token : (token && typeof token.token === 'string' ? token.token : null);
  if (!t || typeof t !== 'string' || t.length < 8) {
    return { ok: false, error: 'Token must be at least 8 characters' };
  }
  log('webBridge:setToken');
  if (!appConfig.webBridge) appConfig.webBridge = {};
  const tokenBind = validateWebBridgeBindConfig({ ...appConfig.webBridge, token: t }, process.env);
  if (!tokenBind.allowed && tokenBind.remote) {
    return { ok: false, error: tokenBind.error };
  }
  const setRes = setWebBridgeToken(t);
  if (!setRes.ok) return { ok: false, error: setRes.error };
  saveConfig(appConfig);
  return { ok: true };
});

// ============================================================
// Settings API - MCP Server Management
// ============================================================

// Get current MCP config (never includes the token; use getCopyConfig for that)
ipcMain.handle('mcpApi:getConfig', async () => {
  return publicMcpConfig(loadConfig().mcpApi);
});

// Dedicated Copy Config path: reads the persisted config (including the token)
// and returns only the ready-to-paste JSON. The token is never logged and is
// not part of the broad getConfig response. Only the authenticated renderer
// reaches this IPC; the unauthenticated TCP path denies it.
ipcMain.handle('mcpApi:getCopyConfig', async () => {
  const cfg = loadConfig().mcpApi;
  const tokenRes = getMcpTokenResult(cfg);
  if (!tokenRes.ok) return { ok: false, error: tokenRes.error };
  const revealCfg = { ...cfg, token: tokenRes.value || null };
  const validation = validateMcpServerConfig(revealCfg);
  if (!validation.ok) return { ok: false, error: validation.error };
  if (mcpHttpServer === null) return { ok: false, error: 'MCP Server 未运行（端口可能被占用或配置无效）' };
  const snippet = buildMcpCopyConfig(revealCfg);
  return {
    ok: true,
    json: snippet.json,
    enabled: !!cfg.enabled,
    host: cfg.host,
    port: cfg.port,
    tokenSet: !!cfg.token,
    listening: true,
  };
});

// Update MCP config and restart server
ipcMain.handle('mcpApi:setConfig', async (event, { enabled, host, port, token }) => {
  log('mcpApi:setConfig', { enabled, host, port, token: token ? '***' : undefined });
  const cfg = loadConfig();
  const next = { ...cfg.mcpApi };
  if (enabled !== undefined) next.enabled = enabled;
  if (host !== undefined) next.host = host;
  if (port !== undefined) next.port = port;
  const tokenProvided = token !== undefined;
  const plainToken = tokenProvided ? String(token || '') : '';
  const validationCfg = tokenProvided ? { ...next, token: plainToken || null } : next;
  // Validate before applying; disabling is always allowed.
  if (next.enabled) {
    const validation = validateMcpServerConfig(validationCfg);
    if (!validation.ok) return { ok: false, error: validation.error, saved: false };
  }
  if (tokenProvided) {
    const setRes = setMcpToken(plainToken, next);
    if (!setRes.ok) return { ok: false, error: setRes.error, saved: false };
  }
  cfg.mcpApi = next;
  saveConfig(cfg);
  appConfig = cfg;
  await startMcpServer(cfg.mcpApi);
  const pub = publicMcpConfig(cfg.mcpApi);
  if (cfg.mcpApi.enabled && mcpHttpServer === null) {
    // The config is valid and persisted, but the server failed to bind.
    // Return a real failure so the UI does not show a false success.
    return { ...pub, ok: false, error: 'MCP Server 未运行（端口可能被占用或配置无效）', listening: false, saved: true };
  }
  return { ...pub, saved: true };
});

// Settings 里的"重启服务":显式停再起(承载 host/port/token 变更)
ipcMain.handle('controlApi:restart', async () => {
  stopControlServer();
  startControlServer(appConfig.controlApi);
  return { ok: true };
});
ipcMain.handle('mcpApi:restart', async () => {
  const cfg = appConfig.mcpApi;
  if (cfg.enabled) {
    const validation = validateMcpServerConfig(cfg);
    if (!validation.ok) return { ok: false, error: validation.error, listening: false };
  }
  await startMcpServer(cfg);
  if (cfg.enabled && mcpHttpServer === null) {
    return { ok: false, error: 'MCP Server 未运行（端口可能被占用或配置无效）', listening: false };
  }
  return { ok: true, listening: mcpHttpServer !== null };
});

// Find a random available port for MCP
ipcMain.handle('mcpApi:findAvailablePort', async (event, { host }) => {
  return new Promise((resolve) => {
    findAvailablePort(host || '127.0.0.1', 9100, (port) => {
      resolve(port);
    });
  });
});

// ============================================================
// Android - Local IP & LAN Discovery
// ============================================================

// Get local machine IP addresses
ipcMain.handle('android:getLocalIp', async () => {
  const { execSync } = require('child_process');
  try {
    const interfaces = os.networkInterfaces();
    const ips = [];

    for (const [name, addrs] of Object.entries(interfaces)) {
      if (!addrs) continue;
      for (const addr of addrs) {
        if (addr.family === 'IPv4' && !addr.internal) {
          ips.push({
            name,
            ip: addr.address,
            netmask: addr.netmask,
            mac: addr.mac,
          });
        }
      }
    }
    return { ok: true, ips };
  } catch (e) {
    return { ok: false, error: e.message };
  }
});

// Get the local IP that would be used to reach an Android device at given IP
// Shared implementation for IPC and Control API (F-01: no ipcMain.invoke).
async function getLocalIpForTarget(targetIp) {
  try {
    return findLocalIpForTarget(targetIp);
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

ipcMain.handle('android:getLocalIpForTarget', async (event, targetIp) => {
  return getLocalIpForTarget(targetIp);
});

// Scan LAN for Android devices via port 5555 + ADB mDNS discovery
// Shared function for both IPC and WebBridge
async function scanAndroidNetwork(options = {}) {
  const { timeout = 3000, targetIp = null, port = 5555 } = options;
  // F0-07: no implicit /24 subnet scan. A whole-subnet scan requires explicit
  // opt-in (allowSubnetScan:true) or a single explicit targetIp.
  const allowSubnetScan = options.allowSubnetScan === true;
  if (!targetIp && !allowSubnetScan) {
    log('[AndroidScan] implicit subnet scan disabled; provide targetIp or allowSubnetScan:true');
    return {
      ok: false,
      error: 'implicit subnet scan disabled; provide targetIp or explicit allowSubnetScan:true',
      devices: [],
      scanned: 0,
    };
  }
  let normalizedTargetIp = null;
  if (targetIp) {
    const check = validateAndroidScanTarget(targetIp);
    if (!check.ok) {
      return { ok: false, error: check.error, devices: [], scanned: 0 };
    }
    normalizedTargetIp = check.ip;
  }
  const scanPortNum = Number(port);
  if (!Number.isInteger(scanPortNum) || scanPortNum < 1 || scanPortNum > 65535) {
    return { ok: false, error: 'port must be an integer 1-65535', devices: [], scanned: 0 };
  }
  const { exec } = require('child_process');
  const net = require('net');
  const adbPath = cachedFindAdbPath();
  const results = [];
  const localIps = [];

  // Step 1: Get local IPs to determine subnet(s)
  try {
    const interfaces = os.networkInterfaces();
    for (const [, addrs] of Object.entries(interfaces)) {
      if (!addrs) continue;
      for (const addr of addrs) {
        if (addr.family === 'IPv4' && !addr.internal) {
          localIps.push(addr.address);
        }
      }
    }
  } catch (e) { log('scanNetwork: failed to get interfaces:', e.message); }

  if (localIps.length === 0) {
    return { ok: false, error: 'No local IP found', devices: [] };
  }

  // Step 2: If a specific target IP is given, check that single IP
  const subnetsToScan = [];
  if (normalizedTargetIp) {
    const parts = normalizedTargetIp.split('.').map(Number);
    const subnet = parts.slice(0, 3).join('.');
    subnetsToScan.push({ subnet, prefix: subnet + '.', start: parts[3], end: parts[3] });
  } else {
    // Collect unique subnets
    for (const localIp of localIps) {
      const parts = localIp.split('.').map(Number);
      const subnet = parts.slice(0, 3).join('.');
      if (!subnetsToScan.find(s => s.subnet === subnet)) {
        subnetsToScan.push({ subnet, prefix: subnet + '.', start: 1, end: 254 });
      }
    }
  }

  // Step 3: TCP port scan for port 5555 on each subnet
  const scanPort = (ip, portNum, timeoutMs) => {
    return new Promise((resolve) => {
      const socket = new net.Socket();
      let resolved = false;
      const timer = setTimeout(() => {
        if (!resolved) { resolved = true; socket.destroy(); resolve(false); }
      }, timeoutMs);
      socket.connect(portNum, ip, () => {
        if (!resolved) { resolved = true; clearTimeout(timer); socket.destroy(); resolve(true); }
      });
      socket.on('error', () => {
        if (!resolved) { resolved = true; clearTimeout(timer); socket.destroy(); resolve(false); }
      });
      socket.on('timeout', () => {
        if (!resolved) { resolved = true; clearTimeout(timer); socket.destroy(); resolve(false); }
      });
    });
  };

  // Step 4: For each potential device found, try adb connect
  const tryConnect = (ip, portNum) => {
    return new Promise((resolve) => {
      exec(`"${adbPath}" connect ${ip}:${portNum}`, { timeout: 8000 }, (err, stdout, stderr) => {
        if (err) {
          // Timeout or network error - skip this IP, it's not a working ADB device
          resolve({ ip, port: portNum, connected: false, skipped: true, error: err.message });
          return;
        }
        const out = stdout.toLowerCase();
        if (out.includes('connected') || out.includes('already connected')) {
          resolve({ ip, port: portNum, connected: true, skipped: false });
        } else if (out.includes('unauthorized')) {
          // Device needs authorization - report as discovered but needs auth
          resolve({ ip, port: portNum, connected: false, skipped: false, unauthorized: true, error: stdout.trim() });
        } else {
          // Other failure (e.g., "failed to authenticate", etc.) - skip
          resolve({ ip, port: portNum, connected: false, skipped: true, error: stdout.trim() });
        }
      });
    });
  };

  // Step 5: Get device info after successful connection
  const getDeviceInfo = (deviceId) => {
    return new Promise((resolve) => {
      exec(`"${adbPath}" -s ${deviceId} shell getprop ro.product.model`, { timeout: 5000 }, (err, stdout) => {
        const model = err ? null : stdout.trim() || null;
        exec(`"${adbPath}" -s ${deviceId} shell getprop ro.product.manufacturer`, { timeout: 5000 }, (err2, stdout2) => {
          const manufacturer = err2 ? null : stdout2.trim() || null;
          exec(`"${adbPath}" -s ${deviceId} shell getprop ro.build.version.release`, { timeout: 5000 }, (err3, stdout3) => {
            const version = err3 ? null : stdout3.trim() || null;
            resolve({ model, manufacturer, version });
          });
        });
      });
    });
  };

  try {
    const found = [];
    const scanTimeout = parseInt(timeout) || 3000;
    const scanCount = subnetsToScan.reduce((sum, s) => sum + (s.end - s.start + 1), 0);
    log(`[AndroidScan] Scanning ${scanCount} IPs across ${subnetsToScan.length} subnet(s), timeout=${scanTimeout}ms`);

    // Scan all IPs concurrently with a limit
    // 50 → 128:自动轮询时 /24 网段扫描从 ~24s 降到 ~6-8s,
    // 否则"正在更新"提示几乎一直挂着,反而像卡住。
    const concurrency = 128;
    for (const subnetInfo of subnetsToScan) {
      const ips = [];
      for (let i = subnetInfo.start; i <= subnetInfo.end; i++) {
        ips.push(subnetInfo.prefix + i);
      }

      // Process in batches
      for (let batch = 0; batch < ips.length; batch += concurrency) {
        const batch_ips = ips.slice(batch, batch + concurrency);
        const batchResults = await Promise.all(
          batch_ips.map(ip => scanPort(ip, scanPortNum, scanTimeout))
        );
        for (let j = 0; j < batch_ips.length; j++) {
          if (batchResults[j]) {
            found.push(batch_ips[j]);
          }
        }
      }
    }

    log(`[AndroidScan] Found ${found.length} IPs with port ${scanPortNum} open`);

    // Step 6: Try adb connect on found IPs
    const connectResults = await Promise.all(found.map(ip => tryConnect(ip, scanPortNum)));

    // Step 7: Filter to successful connections and get device info
    for (const result of connectResults) {
      // Skip devices that couldn't connect (timeout, network error, etc.)
      if (result.skipped) {
        log(`[AndroidScan] Skipped ${result.ip}:${result.port} - ${result.error || 'connection failed'}`);
        continue;
      }
      if (result.unauthorized) {
        // Device found but needs authorization
        results.push({
          id: `${result.ip}:${result.port}`,
          ip: result.ip,
          port: result.port,
          type: 'network',
          status: 'unauthorized',
          error: result.error,
        });
        continue;
      }
      if (result.connected) {
        const deviceId = `${result.ip}:${result.port}`;
        const info = await getDeviceInfo(deviceId);
        results.push({
          id: deviceId,
          ip: result.ip,
          port: result.port,
          type: 'network',
          status: 'discovered',
          ...info,
        });
      }
    }

    log(`[AndroidScan] ${results.length} devices discovered`);
    return { ok: true, devices: results, scanned: found.length };

  } catch (e) {
    log('android:scanNetwork error:', e.message);
    return { ok: false, error: e.message, devices: [] };
  }
}

// IPC handler that delegates to shared function
ipcMain.handle('android:scanNetwork', async (event, options = {}) => {
  return scanAndroidNetwork(options);
});

// ── Window Capture Config ─────────────────────────────────────────────────

// Get current window capture mode
ipcMain.handle('windowCapture:getConfig', async () => {
  return appConfig.windowCapture || { mode: 'auto' };
});

// Set window capture mode: "auto" | "foreground" | "gdi"
ipcMain.handle('windowCapture:setConfig', async (event, { mode }) => {
  if (!['auto', 'foreground', 'gdi'].includes(mode)) {
    return { error: 'Invalid mode. Use: auto, foreground, gdi' };
  }
  const cfg = loadConfig();
  cfg.windowCapture = { mode };
  saveConfig(cfg);
  appConfig = cfg;
  log('windowCapture: mode set to', mode);
  return cfg.windowCapture;
});
