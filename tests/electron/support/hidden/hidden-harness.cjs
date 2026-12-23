'use strict';

/**
 * Hidden/offscreen Electron harness for SeeleLink interaction tests.
 *
 * Launches the built app (dist-electron/) through the offscreen wrapper with:
 *   --hidden --use-mock-keychain --password-store=basic
 * plus an isolated HOME / userData dir, disabled control/MCP/WebBridge
 * services, fake adb + fake tailscale on PATH, and optional fake serial ports.
 *
 * Usage:
 *   const { launchHidden } = require('./support/hidden/hidden-harness.cjs');
 *   const session = await launchHidden({ config: { connections: [...] } });
 *   // session.app / session.win / session.homeDir / session.errors ...
 *   await session.close();
 *
 * Test-only support code.
 */

const path = require('path');
const fs = require('fs');
const os = require('os');
const { execFileSync } = require('child_process');
const { _electron: electron } = require('playwright');
const yaml = require('js-yaml');

const REPO = path.resolve(__dirname, '..', '..', '..', '..');
const ELECTRON = require(path.join(REPO, 'node_modules', 'electron'));
const WRAPPER_APP = path.join(__dirname, 'offscreen-app');
const BIN_DIR = path.join(__dirname, 'bin');
const { buildTailscaleStatus } = require(path.join(REPO, 'tests', 'support', 'tailscale-fixtures.cjs'));

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function deepMerge(base, override) {
  if (!isPlainObject(base) || !isPlainObject(override)) {
    return override === undefined ? base : override;
  }
  const out = { ...base };
  for (const [k, v] of Object.entries(override)) {
    out[k] = isPlainObject(v) && isPlainObject(base[k]) ? deepMerge(base[k], v) : v;
  }
  return out;
}

function defaultConfig() {
  return {
    settings: {
      controlApi: { enabled: false, host: '127.0.0.1', port: 9380 },
      mcpApi: { enabled: false, host: '127.0.0.1', port: 9381 },
      webBridge: { enabled: false, host: '127.0.0.1', port: 9382, allowRemote: false, tokenUnavailable: true },
      netSerial: { allowlist: [], requirePaired: true, peers: [] },
      serial: { autoProbe: false, irProbe: false },
      device: { allowLocalNetwork: false, lanAllowlist: [], tls: false },
      log: { enabled: true, path: null, transcript: false, retentionDays: 7 },
      startup: { autoLaunch: false, launchHidden: false, minimizeToTray: false },
      followPath: { enabled: false },
      ui: { zoom: 100, layoutPreset: 'omni' },
      update: { autoCheck: false },
    },
    connections: [],
    data: {},
  };
}

function defaultTailscaleStatus() {
  return buildTailscaleStatus({
    peers: [
      { hostname: 'tower', dnsName: 'tower.example-tailnet.ts.net.', ips: ['100.64.0.20'], online: true, os: 'linux', tags: ['tag:serial'] },
      { hostname: 'laptop', dnsName: 'laptop.example-tailnet.ts.net.', ips: ['100.64.0.30'], online: false, os: 'windows', tags: [] },
    ],
  });
}

function findResidualElectronProcesses(marker) {
  try {
    const ps = execFileSync('ps', ['-axo', 'pid=,command='], { encoding: 'utf8' });
    return ps.split('\n').map(s => s.trim()).filter(Boolean)
      .filter(line => /Electron/i.test(line) && line.includes(marker));
  } catch (e) {
    return [];
  }
}

/**
 * Launch the hidden app.
 *
 * @param {object} [options]
 * @param {string} [options.runDir]            reuse/create run dir (default mkdtemp)
 * @param {string} [options.homeDir]           HOME dir (default <runDir>/home)
 * @param {object} [options.config]            merged over defaultConfig()
 * @param {string} [options.configYaml]        raw config.yaml (wins over config)
 * @param {object} [options.tailscaleStatus]   tailscale status JSON (default 2 peers)
 * @param {string} [options.fakeAdbPng]        PNG returned by fake adb screencap
 * @param {string[]|false} [options.fakeSerialPorts]  fake /dev/cu.* paths (false = real host)
 * @param {object} [options.env]               extra env vars
 * @param {boolean} [options.waitForGlobalBar] default true
 * @param {boolean} [options.keepRunDir]       default false (removed on close)
 * @param {number} [options.timeout]           launch timeout (default 30000)
 */
async function launchHidden(options = {}) {
  const runDir = options.runDir || fs.mkdtempSync(path.join(os.tmpdir(), 'seelelink-hidden-'));
  const homeDir = options.homeDir || path.join(runDir, 'home');
  const userDataDir = path.join(homeDir, 'electron-user-data');
  const seeleDir = path.join(homeDir, '.seelelink');
  fs.mkdirSync(seeleDir, { recursive: true });
  fs.mkdirSync(userDataDir, { recursive: true });

  const configPath = path.join(seeleDir, 'config.yaml');
  if (options.configYaml) {
    fs.writeFileSync(configPath, options.configYaml);
  } else if (options.config || !fs.existsSync(configPath)) {
    const cfg = deepMerge(defaultConfig(), options.config || {});
    fs.writeFileSync(configPath, yaml.dump(cfg, { noRefs: true, lineWidth: -1 }));
  }

  const tailscaleFile = path.join(runDir, 'tailscale-status.json');
  if (options.tailscaleStatus || !fs.existsSync(tailscaleFile)) {
    fs.writeFileSync(tailscaleFile, JSON.stringify(options.tailscaleStatus || defaultTailscaleStatus(), null, 2));
  }

  const adbLog = path.join(runDir, 'adb.log');
  const adbConnectedFile = path.join(runDir, 'adb-connected.txt');
  const tailscaleLog = path.join(runDir, 'tailscale.log');
  const auditFile = path.join(runDir, 'hidden-audit.jsonl');

  const env = {
    ...process.env,
    HOME: homeDir,
    USERPROFILE: homeDir,
    PATH: `${BIN_DIR}${path.delimiter}${process.env.PATH || ''}`,
    FAKE_ADB_LOG: adbLog,
    FAKE_ADB_CONNECTED_FILE: adbConnectedFile,
    FAKE_TAILSCALE_FILE: tailscaleFile,
    FAKE_TAILSCALE_LOG: tailscaleLog,
    SEELE_HIDDEN_SNAPSHOT: REPO,
    SEELE_HIDDEN_AUDIT_FILE: auditFile,
    SEELE_HIDDEN_BLOCK_PORTS: '1',
  };
  if (options.fakeAdbPng) env.FAKE_ADB_PNG = options.fakeAdbPng;
  if (options.fakeSerialPorts !== false) {
    const ports = Array.isArray(options.fakeSerialPorts) && options.fakeSerialPorts.length
      ? options.fakeSerialPorts
      : ['/dev/cu.seelelink-fake0', '/dev/cu.seelelink-fake1'];
    env.SEELE_FAKE_SERIAL_PORTS = ports.join(',');
  }
  delete env.ELECTRON_RUN_AS_NODE;
  for (const k of ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'http_proxy', 'https_proxy', 'all_proxy', 'NO_PROXY', 'no_proxy', 'NODE_USE_ENV_PROXY']) {
    delete env[k];
  }
  Object.assign(env, options.env || {});

  const app = await electron.launch({
    executablePath: ELECTRON,
    args: [
      '--no-sandbox',
      `--user-data-dir=${userDataDir}`,
      '--hidden',
      '--use-mock-keychain',
      '--password-store=basic',
      '--disable-background-timer-throttling',
      '--disable-renderer-backgrounding',
      '--disable-backgrounding-occluded-windows',
      WRAPPER_APP,
    ],
    cwd: REPO,
    env,
    timeout: options.timeout || 30000,
  });

  let stdout = '';
  let stderr = '';
  try {
    const child = app.process();
    child.stdout?.on('data', (d) => { stdout += d.toString(); });
    child.stderr?.on('data', (d) => { stderr += d.toString(); });
  } catch (e) { /* ignore */ }

  const consoleEntries = [];
  const pageErrors = [];
  let win = null;
  try {
    win = await app.firstWindow({ timeout: options.windowTimeout || 20000 });
    win.setDefaultTimeout(options.defaultTimeout || 12000);
    win.on('console', (m) => consoleEntries.push({ at: Date.now(), type: m.type(), text: m.text() }));
    win.on('pageerror', (e) => pageErrors.push({ at: Date.now(), message: e.message, stack: e.stack || '' }));
    await win.waitForLoadState('domcontentloaded');
    if (options.waitForGlobalBar !== false) {
      await win.waitForSelector('[data-testid="global-bar"]', { timeout: options.readyTimeout || 15000 });
      await sleep(options.settleMs ?? 650);
    }
  } catch (e) {
    try { await app.close(); } catch (err) { /* ignore */ }
    throw e;
  }

  const getHiddenState = () => app.evaluate(({ BrowserWindow, app: electronApp, safeStorage }) => {
    const tracked = globalThis.__seeleHiddenWindows || globalThis.__kianaHiddenWindows || [];
    let safeStorageCheck = null;
    try {
      const encrypted = safeStorage.encryptString('seelelink-hidden-mock-keychain');
      safeStorageCheck = {
        available: safeStorage.isEncryptionAvailable(),
        roundtrip: safeStorage.decryptString(encrypted) === 'seelelink-hidden-mock-keychain',
      };
    } catch (e) {
      safeStorageCheck = { error: e && e.message ? e.message : String(e) };
    }
    return {
      allWindows: BrowserWindow.getAllWindows().length,
      windows: tracked.map(w => ({
        visible: w.isVisible(),
        focused: w.isFocused(),
        focusable: typeof w.isFocusable === 'function' ? w.isFocusable() : null,
        skipTaskbarApi: typeof w.isSkipTaskbar === 'function' ? w.isSkipTaskbar() : null,
        constructorOptions: w.__seeleConstructorOptions || w.__kianaConstructorOptions || null,
        hiddenMarker: !!(w.__seeleHiddenWindow || w.__kianaHiddenWindow),
        destroyed: w.isDestroyed(),
      })),
      dockVisible: electronApp.dock && typeof electronApp.dock.isVisible === 'function' ? electronApp.dock.isVisible() : null,
      commandLine: {
        hidden: electronApp.commandLine.hasSwitch('hidden'),
        useMockKeychain: electronApp.commandLine.hasSwitch('use-mock-keychain'),
        passwordStore: electronApp.commandLine.getSwitchValue('password-store'),
      },
      safeStorageCheck,
      userData: electronApp.getPath('userData'),
      envHome: process.env.HOME,
    };
  });

  const hiddenState = await getHiddenState();
  const hiddenOk = hiddenState.windows.length > 0
    && hiddenState.windows.every(w => w.visible === false && w.focused === false && w.focusable === false && w.hiddenMarker && !w.destroyed)
    && hiddenState.windows.every(w => w.constructorOptions
      && w.constructorOptions.offscreen === true
      && w.constructorOptions.paintWhenInitiallyHidden === true
      && w.constructorOptions.skipTaskbar === true)
    && hiddenState.dockVisible === false
    && hiddenState.commandLine.useMockKeychain === true
    && hiddenState.safeStorageCheck
    && hiddenState.safeStorageCheck.available === true
    && hiddenState.safeStorageCheck.roundtrip === true
    && fs.realpathSync(hiddenState.userData) === fs.realpathSync(userDataDir);

  if (!hiddenOk) {
    try { await app.close(); } catch (e) { /* ignore */ }
    const err = new Error('Hidden/offscreen/mock-keychain precondition failed: ' + JSON.stringify(hiddenState));
    err.hiddenState = hiddenState;
    throw err;
  }

  const readConfig = () => yaml.load(fs.readFileSync(configPath, 'utf8')) || {};
  const writeConfig = (cfg) => {
    fs.writeFileSync(configPath, yaml.dump(cfg, { noRefs: true, lineWidth: -1 }));
  };
  const adbLogText = () => (fs.existsSync(adbLog) ? fs.readFileSync(adbLog, 'utf8') : '');
  const tailscaleLogText = () => (fs.existsSync(tailscaleLog) ? fs.readFileSync(tailscaleLog, 'utf8') : '');
  const auditRecords = () => (fs.existsSync(auditFile)
    ? fs.readFileSync(auditFile, 'utf8').split('\n').filter(Boolean).map(l => { try { return JSON.parse(l); } catch (e) { return null; } }).filter(Boolean)
    : []);

  let closed = false;
  const close = async (closeOptions = {}) => {
    if (closed) return { alreadyClosed: true };
    closed = true;
    try { await app.close(); } catch (e) { /* ignore */ }
    await sleep(closeOptions.settleMs ?? 500);
    const residual = findResidualElectronProcesses(runDir);
    let runDirRemoved = false;
    if (!options.keepRunDir && !closeOptions.keepRunDir) {
      try { fs.rmSync(runDir, { recursive: true, force: true }); runDirRemoved = !fs.existsSync(runDir); } catch (e) { runDirRemoved = false; }
    }
    return { residual, runDirRemoved, hiddenState };
  };

  return {
    app,
    win,
    homeDir,
    userDataDir,
    seeleDir,
    runDir,
    configPath,
    env,
    paths: { adbLog, adbConnectedFile, tailscaleFile, tailscaleLog, auditFile },
    consoleEntries,
    pageErrors,
    getHiddenState,
    readConfig,
    writeConfig,
    adbLogText,
    tailscaleLogText,
    auditRecords,
    getStdout: () => stdout,
    getStderr: () => stderr,
    close,
  };
}

module.exports = {
  REPO,
  ELECTRON,
  WRAPPER_APP,
  BIN_DIR,
  launchHidden,
  defaultConfig,
  defaultTailscaleStatus,
  findResidualElectronProcesses,
};
