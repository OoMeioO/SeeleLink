// SeeleLink device agent integration — discovery + control client.
//
// The agent broadcasts a JSON beacon on UDP/9399; we listen, keep a small
// registry and push changes to the renderer.  Commands travel over plain
// HTTP (POST /api/command) and events over the agent's WebSocket.
const dgram = require('dgram');
const http = require('http');
const { WebSocket } = require('ws');
const { resolveTailnetTarget } = require('./tailnet-policy.cjs');

const DISCOVERY_PORT = 9399;
const STALE_MS = 15000;
const REQUEST_TIMEOUT = 15000;
// Image push decodes + scales on the device CPU; give it room instead of the
// default request timeout (a 1080p PNG can take several seconds).
const IMAGE_TIMEOUT = 120000;

function broadcast(channel, payload) {
  let wins = [];
  try {
    const { BrowserWindow } = require('electron');
    wins = BrowserWindow ? BrowserWindow.getAllWindows() : [];
  } catch {
    /* non-Electron (unit test) */
  }
  for (const win of wins) {
    try {
      win.webContents.send(channel, payload);
    } catch {
      /* window closed between iteration and send */
    }
  }
}

function httpJson({ host, port, token, path, method, body, timeout }) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : JSON.stringify(body);
    const headers = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    if (data) {
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = Buffer.byteLength(data);
    }
    const req = http.request(
      { host, port, path, method: method || (data ? 'POST' : 'GET'), headers, timeout: timeout || REQUEST_TIMEOUT },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          try {
            resolve(JSON.parse(text));
          } catch {
            reject(new Error(`invalid response (${res.statusCode}): ${text.slice(0, 120)}`));
          }
        });
      },
    );
    req.on('timeout', () => req.destroy(new Error('request timeout')));
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}

function registerDeviceIpc({ ipcMain, log, resolveToken, setToken, tokenStatus, policyProvider, lookup }) {
  const devices = new Map();      // key -> device record
  const wsClients = new Map();    // key -> WebSocket
  let udp = null;
  let pruneTimer = null;

  const logger = log || (() => {});

  /**
   * F0-06: Device Agent targets go through the same tailnet/allowlist/pairing
   * policy as network serial: reject loopback/link-local/cloud-metadata/
   * public/private-LAN arbitrary addresses; MagicDNS is resolved and pinned.
   */
  async function validateTarget(host, port) {
    const policy = typeof policyProvider === 'function'
      ? (policyProvider() || {})
      : { requirePaired: true, peers: [], allowlist: [] };
    let check;
    try {
      check = await resolveTailnetTarget(host, port, {
        ...policy,
        lookup: typeof lookup === 'function' ? lookup : policy.lookup,
      });
    } catch (e) {
      return { ok: false, error: e && e.message ? e.message : 'target validation failed' };
    }
    if (!check.allowed) {
      return { ok: false, error: check.error || 'target not allowed', reason: check.reason };
    }
    return { ok: true, host: check.host, connectHost: check.connectHost, port: check.port, target: check };
  }

  /**
   * Resolve the auth token for a request. A caller-provided token wins;
   * otherwise use the OS-keychain stored token. Returns { ok, token, error }.
   */
  function resolveAuthToken(provided) {
    if (typeof provided === 'string' && provided.length > 0) {
      return { ok: true, token: provided };
    }
    if (typeof resolveToken === 'function') {
      try {
        const r = resolveToken();
        if (r && typeof r === 'object' && r.error) return { ok: false, error: r.error };
        return { ok: true, token: typeof r === 'string' ? r : '' };
      } catch (e) {
        return { ok: false, error: e.message };
      }
    }
    return { ok: true, token: '' };
  }

  // -- discovery -----------------------------------------------------------
  function startDiscovery() {
    if (udp) return { ok: true, already: true };
    udp = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    udp.on('message', (msg, rinfo) => {
      let info;
      try {
        info = JSON.parse(msg.toString('utf8'));
      } catch {
        return;
      }
      if (!info || info.magic !== 'SEELELINK') return;
      const key = `${rinfo.address}:${info.port}`;
      const record = {
        key,
        host: rinfo.address,
        port: info.port,
        name: info.name || rinfo.address,
        caps: Array.isArray(info.caps) ? info.caps : [],
        auth: Boolean(info.auth),
        version: info.version || '',
        // sender-side interface name (usb0 / wlan0), used to badge USB links
        iface: info.iface || '',
        lastSeen: Date.now(),
      };
      const existed = devices.has(key);
      devices.set(key, record);
      broadcast('device:found', record);
      if (!existed) logger(`[device] discovered ${record.name} @ ${key}`);
    });
    udp.on('error', (err) => {
      logger(`[device] discovery error: ${err.message}`);
    });
    try {
      udp.bind(DISCOVERY_PORT);
    } catch (err) {
      logger(`[device] cannot bind udp/${DISCOVERY_PORT}: ${err.message}`);
      udp = null;
      return { ok: false, error: err.message };
    }
    pruneTimer = setInterval(() => {
      const now = Date.now();
      for (const [key, record] of devices) {
        if (now - record.lastSeen > STALE_MS) {
          devices.delete(key);
          broadcast('device:lost', { key });
          unsubscribe(key);
        }
      }
    }, 5000);
    return { ok: true };
  }

  function stopDiscovery() {
    if (pruneTimer) {
      clearInterval(pruneTimer);
      pruneTimer = null;
    }
    if (udp) {
      try {
        udp.close();
      } catch {
        /* already closed */
      }
      udp = null;
    }
    return { ok: true };
  }

  // -- websocket events ----------------------------------------------------
  async function subscribe({ host, port, token }) {
    const target = await validateTarget(host, port);
    if (!target.ok) return { ok: false, error: target.error };
    const key = `${target.host}:${target.port}`;
    if (wsClients.has(key)) return { ok: true, already: true };
    const auth = resolveAuthToken(token);
    if (!auth.ok) return { ok: false, error: auth.error };
    // D-02: never put the token in the URL query; use Authorization header.
    // F0-09: connect to the pinned/validated IP, not the raw hostname.
    const url = `ws://${target.connectHost}:${target.port}/ws`;
    const options = auth.token ? { headers: { Authorization: `Bearer ${auth.token}` } } : undefined;
    const ws = options ? new WebSocket(url, options) : new WebSocket(url);
    ws.on('message', (data) => {
      broadcast('device:event', { key, data: data.toString() });
    });
    ws.on('open', () => {
      broadcast('device:connected', { key });
    });
    ws.on('close', () => {
      wsClients.delete(key);
      broadcast('device:disconnected', { key });
    });
    ws.on('error', (err) => {
      logger(`[device] ws ${key} error: ${err.message}`);
    });
    wsClients.set(key, ws);
    return { ok: true };
  }

  function unsubscribe(key) {
    const ws = wsClients.get(key);
    if (ws) {
      try {
        ws.close();
      } catch {
        /* ignore */
      }
      wsClients.delete(key);
    }
    return { ok: true };
  }

  // -- request helpers (also used by MCP tools in main.cjs) -----------------
  async function status(params) {
    const { host, port, token } = params || {};
    if (!host || !port) return { ok: false, error: 'host and port required' };
    const target = await validateTarget(host, port);
    if (!target.ok) return { ok: false, error: target.error };
    const auth = resolveAuthToken(token);
    if (!auth.ok) return { ok: false, error: auth.error };
    try {
      return await httpJson({
        host: target.connectHost, port: target.port, token: auth.token, path: '/api/status', method: 'GET',
      });
    } catch (err) {
      return { ok: false, error: err.message };
    }
  }

  async function command(params) {
    const { host, port, token, cmd, args } = params || {};
    if (!host || !port) return { ok: false, error: 'host and port required' };
    if (!cmd) return { ok: false, error: 'cmd required' };
    const target = await validateTarget(host, port);
    if (!target.ok) return { ok: false, error: target.error };
    const auth = resolveAuthToken(token);
    if (!auth.ok) return { ok: false, error: auth.error };
    try {
      return await httpJson({
        host: target.connectHost,
        port: target.port,
        token: auth.token,
        path: '/api/command',
        method: 'POST',
        body: { cmd, args: args || {} },
        timeout: cmd === 'device:display:image' ? IMAGE_TIMEOUT : REQUEST_TIMEOUT,
      });
    } catch (err) {
      return { ok: false, error: err.message };
    }
  }

  // -- ipc ----------------------------------------------------------------
  ipcMain.handle('device:discovery:start', () => startDiscovery());
  ipcMain.handle('device:discovery:stop', () => stopDiscovery());
  ipcMain.handle('device:list', () => ({ ok: true, devices: Array.from(devices.values()) }));
  ipcMain.handle('device:command', (_event, params) => command(params || {}));
  ipcMain.handle('device:status', (_event, params) => status(params || {}));
  ipcMain.handle('device:subscribe', (_event, params) => subscribe(params || {}));
  ipcMain.handle('device:unsubscribe', (_event, key) => unsubscribe(key));
  ipcMain.handle('device:token:status', () => {
    if (typeof tokenStatus === 'function') return tokenStatus();
    return { ok: true, hasToken: false, error: null };
  });
  ipcMain.handle('device:token:set', (_event, token) => {
    if (typeof setToken !== 'function') return { ok: false, error: 'token storage unavailable' };
    return setToken(typeof token === 'string' ? token : '');
  });

  return { startDiscovery, stopDiscovery, subscribe, unsubscribe, devices, status, command, resolveAuthToken, validateTarget };
}

module.exports = { registerDeviceIpc, DISCOVERY_PORT };