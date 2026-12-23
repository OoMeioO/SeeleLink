'use strict';

/**
 * Offscreen / hidden Electron entry for interaction tests.
 *
 * Loaded as the Electron app entry (`electron <this-dir>`); it forces every
 * BrowserWindow to be hidden, unfocused, non-focusable and offscreen, hides
 * the macOS dock, blocks fixed ports (9383/106/177) and then requires the real
 * SeeleLink main process from the repo snapshot.
 *
 * Test-only support code. No product behavior is changed when this wrapper
 * is not used. Env:
 *   SEELE_HIDDEN_SNAPSHOT      repo root (defaults to 5 levels up)
 *   SEELE_HIDDEN_AUDIT_FILE    optional JSONL audit file
 *   SEELE_HIDDEN_BLOCK_PORTS   "1" (default) blocks 9383/106/177
 *   SEELE_FAKE_SERIAL_PORTS    comma-separated fake /dev/cu.* paths; replaces
 *                              require('serialport') with an in-memory fake
 *                              (list/open/close/write echo "OK\r\n")
 */

const Module = require('module');
const fs = require('fs');
const path = require('path');
const net = require('net');
const { EventEmitter } = require('events');

const snapshot = process.env.SEELE_HIDDEN_SNAPSHOT || path.resolve(__dirname, '..', '..', '..', '..', '..');

const electron = require('electron');
const { app, BrowserWindow: OriginalBrowserWindow } = electron;

try { app.commandLine.appendSwitch('use-mock-keychain'); } catch (e) { /* ignore */ }
try { app.commandLine.appendSwitch('password-store', 'basic'); } catch (e) { /* ignore */ }

const blockPorts = process.env.SEELE_HIDDEN_BLOCK_PORTS !== '0';
if (blockPorts) {
  const blockedPorts = new Set([9383, 106, 177]);
  const originalListen = net.Server.prototype.listen;
  net.Server.prototype.listen = function blockedFixedPortListen(...args) {
    const first = args[0];
    const port = first && typeof first === 'object' ? Number(first.port) : Number(first);
    if (blockedPorts.has(port)) {
      const auditFile = process.env.SEELE_HIDDEN_AUDIT_FILE;
      if (typeof auditFile === 'string' && auditFile) {
        try {
          fs.appendFileSync(auditFile, JSON.stringify({ at: new Date().toISOString(), label: 'blocked-fixed-port', port, pid: process.pid }) + '\n');
        } catch (e) { /* ignore */ }
      }
      return this;
    }
    return originalListen.apply(this, args);
  };
}

function hideDock() {
  try { if (app.dock && typeof app.dock.hide === 'function') app.dock.hide(); } catch (e) { /* ignore */ }
}
function auditHiddenState(label) {
  const file = process.env.SEELE_HIDDEN_AUDIT_FILE;
  if (!file) return;
  try {
    const tracked = globalThis.__seeleHiddenWindows || [];
    const record = {
      at: new Date().toISOString(),
      label,
      pid: process.pid,
      dockVisible: app.dock && typeof app.dock.isVisible === 'function' ? app.dock.isVisible() : null,
      windows: tracked.map(w => ({
        visible: w.isVisible(),
        focused: w.isFocused(),
        focusable: typeof w.isFocusable === 'function' ? w.isFocusable() : null,
        skipTaskbarApi: typeof w.isSkipTaskbar === 'function' ? w.isSkipTaskbar() : null,
        constructorOptions: w.__seeleConstructorOptions || null,
        destroyed: w.isDestroyed(),
      })),
    };
    fs.appendFileSync(file, JSON.stringify(record) + '\n');
  } catch (e) { /* ignore audit errors */ }
}
hideDock();
try { app.focus = () => {}; } catch (e) { /* ignore */ }
try { app.show = () => {}; } catch (e) { /* ignore */ }
try { app.setActivationPolicy('accessory'); } catch (e) { /* ignore */ }

const hiddenMethods = ['show', 'showInactive', 'focus', 'moveTop', 'restore'];
const proto = OriginalBrowserWindow.prototype;
for (const method of hiddenMethods) {
  try { proto[method] = function hiddenNoop() {}; } catch (e) { /* ignore */ }
}

const hiddenWindows = [];
globalThis.__seeleHiddenWindows = hiddenWindows;
globalThis.__kianaHiddenWindows = hiddenWindows;
globalThis.__seeleOriginalBrowserWindow = OriginalBrowserWindow;

function decorateWindow(win, forcedOptions, webPreferences) {
  if (!win || win.isDestroyed?.()) return win;
  if (!win.__seeleHiddenWindow) {
    win.__seeleHiddenWindow = true;
    win.__seeleConstructorOptions = {
      show: forcedOptions.show,
      focusable: forcedOptions.focusable,
      skipTaskbar: forcedOptions.skipTaskbar,
      paintWhenInitiallyHidden: forcedOptions.paintWhenInitiallyHidden,
      offscreen: webPreferences.offscreen,
      backgroundThrottling: webPreferences.backgroundThrottling,
    };
    hiddenWindows.push(win);
    win.on('closed', () => {
      const i = hiddenWindows.indexOf(win);
      if (i >= 0) hiddenWindows.splice(i, 1);
    });
  }
  for (const method of hiddenMethods) {
    try { win[method] = function hiddenNoop() {}; } catch (e) { /* ignore */ }
  }
  try { win.setSkipTaskbar(true); } catch (e) { /* ignore */ }
  try { win.setFocusable(false); } catch (e) { /* ignore */ }
  try { win.hide(); } catch (e) { /* ignore */ }
  try { win.on('show', () => { try { win.hide(); } catch (e) { /* ignore */ } }); } catch (e) { /* ignore */ }
  setImmediate(() => auditHiddenState('window-created'));
  return win;
}

const HiddenBrowserWindow = new Proxy(OriginalBrowserWindow, {
  construct(target, args) {
    const options = (args && args[0]) || {};
    const webPreferences = {
      ...(options.webPreferences || {}),
      offscreen: true,
      backgroundThrottling: false,
      paintWhenInitiallyHidden: true,
    };
    const forcedOptions = {
      ...options,
      show: false,
      focusable: false,
      skipTaskbar: true,
      paintWhenInitiallyHidden: true,
      webPreferences,
    };
    globalThis.__seelePendingOptions = { forcedOptions, webPreferences };
    try {
      const win = Reflect.construct(target, [forcedOptions]);
      return decorateWindow(win, forcedOptions, webPreferences);
    } finally {
      globalThis.__seelePendingOptions = null;
    }
  },
  get(target, prop) {
    if (prop === 'prototype') return target.prototype;
    const value = Reflect.get(target, prop, target);
    return typeof value === 'function' ? value.bind(target) : value;
  },
});

try {
  app.on('browser-window-created', (_event, win) => {
    const pending = globalThis.__seelePendingOptions || {
      forcedOptions: { show: false, focusable: false, skipTaskbar: true, paintWhenInitiallyHidden: true },
      webPreferences: { offscreen: true, backgroundThrottling: false },
    };
    decorateWindow(win, pending.forcedOptions, pending.webPreferences);
    setImmediate(() => auditHiddenState('browser-window-created'));
  });
} catch (e) { /* ignore */ }

app.whenReady().then(() => { hideDock(); auditHiddenState('app-ready'); }).catch(() => {});
app.on('activate', hideDock);
setTimeout(() => auditHiddenState('after-1500ms'), 1500).unref?.();

// ── Optional deterministic serialport fake ──────────────────────────────────
function buildFakeSerialModule(paths) {
  class FakeSerialPort extends EventEmitter {
    constructor(options) {
      super();
      const opts = typeof options === 'string' ? { path: options } : (options || {});
      this.path = opts.path;
      this.baudRate = opts.baudRate || 115200;
      this.isOpen = false;
      this._opening = false;
      if (opts.autoOpen !== false) {
        setImmediate(() => this.open(() => {}));
      }
    }
    open(cb) {
      if (this.isOpen) {
        const err = new Error('Port is already open');
        if (typeof cb === 'function') cb(err);
        return;
      }
      this._opening = true;
      setImmediate(() => {
        this._opening = false;
        this.isOpen = true;
        if (typeof cb === 'function') cb(null);
        this.emit('open');
      });
    }
    close(cb) {
      if (!this.isOpen) {
        if (typeof cb === 'function') cb(new Error('Port is not open'));
        return;
      }
      this.isOpen = false;
      setImmediate(() => {
        if (typeof cb === 'function') cb(null);
        this.emit('close', false);
      });
    }
    write(data, cb) {
      if (!this.isOpen) {
        if (typeof cb === 'function') cb(new Error('Port is not open'));
        return false;
      }
      const text = Buffer.isBuffer(data) ? data.toString('utf8') : String(data);
      const reply = process.env.SEELE_FAKE_SERIAL_SILENT === '1' ? null : `OK ${text.replace(/[\r\n]/g, '')}\r\n`;
      setImmediate(() => {
        if (reply) this.emit('data', Buffer.from(reply, 'utf8'));
        if (typeof cb === 'function') cb(null);
      });
      return true;
    }
    drain(cb) { if (typeof cb === 'function') setImmediate(cb); }
    flush(cb) { if (typeof cb === 'function') setImmediate(cb); }
    set(opts, cb) { Object.assign(this, opts || {}); if (typeof cb === 'function') setImmediate(cb); }
    update(opts, cb) { Object.assign(this, opts || {}); if (typeof cb === 'function') setImmediate(cb); }
    static list() {
      return Promise.resolve(paths.map(p => ({
        path: p,
        manufacturer: 'SeeleLink Fake Serial',
        serialNumber: 'FAKE-SERIAL',
        pnpId: '',
        vendorId: '',
        productId: '',
      })));
    }
  }
  return { SerialPort: FakeSerialPort };
}

const fakeSerialEnv = process.env.SEELE_FAKE_SERIAL_PORTS;
const fakeSerialModule = fakeSerialEnv
  ? buildFakeSerialModule(fakeSerialEnv.split(',').map(s => s.trim()).filter(Boolean))
  : null;

const originalLoad = Module._load;
Module._load = function hiddenElectronLoad(request, parent, isMain) {
  if (request === 'serialport' && fakeSerialModule) {
    return fakeSerialModule;
  }
  const exported = originalLoad.apply(this, arguments);
  if (request === 'electron') {
    return new Proxy(exported, {
      get(target, prop, receiver) {
        if (prop === 'BrowserWindow') return HiddenBrowserWindow;
        return Reflect.get(target, prop, receiver);
      },
    });
  }
  return exported;
};
try { electron.BrowserWindow = HiddenBrowserWindow; } catch (e) { /* ignore */ }

require(path.join(snapshot, 'electron', 'main.cjs'));
