// SeeleLink device agent integration — discovery + control client.
//
// The agent broadcasts a JSON beacon on UDP/9399; we listen, keep a small
// registry and push changes to the renderer.  Commands travel over plain
// HTTP (POST /api/command) and events over the agent's WebSocket.
const dgram = require('dgram');
const http = require('http');
const https = require('https');
const net = require('net');
const { WebSocket } = require('ws');
const { resolveTailnetTarget } = require('./tailnet-policy.cjs');
const { resolveLanDeviceTarget, parseBool: parseBoolOption } = require('./lan-policy.cjs');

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

function formatUrlHost(host) {
  const h = String(host || '');
  return h.includes(':') && !h.startsWith('[') ? `[${h}]` : h;
}

/**
 * Normalize per-request/global TLS option. Accepts boolean or an options
 * object ({ ca, cert, key, rejectUnauthorized, servername, minVersion }).
 */
function normalizeDeviceTlsOption(value) {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'string') {
    const v = value.trim().toLowerCase();
    if (v === 'true') return true;
    if (v === 'false') return false;
    // Unknown strings are not treated as truthy TLS config; fail closed to plain
    // HTTP unless the operator explicitly configures true/object.
    return false;
  }
  if (value && typeof value === 'object') return value;
  return false;
}

function resolveDeviceTlsOption(params, tlsProvider) {
  if (params && params.tls !== undefined) return normalizeDeviceTlsOption(params.tls);
  if (typeof tlsProvider === 'function') {
    try { return normalizeDeviceTlsOption(tlsProvider()); } catch { /* ignore */ }
  }
  return false;
}

/**
 * Build HTTP/HTTPS/WS connection config (R2-04). Certificate verification is
 * ON by default (`rejectUnauthorized !== false`); when connecting to a pinned
 * IP the original hostname is used as TLS SNI servername.
 */
function buildDeviceConnectionConfig({ tls, host, connectHost, port, path = '/', method = 'GET', headers = {} } = {}) {
  const tlsOpts = tls === true ? {} : (tls && typeof tls === 'object' ? tls : null);
  const useTls = !!tlsOpts;
  const targetHost = connectHost || host;
  const urlHost = formatUrlHost(targetHost);
  const protocol = useTls ? 'https:' : 'http:';
  const url = `${protocol}//${urlHost}:${Number(port)}${path}`;
  const reqHeaders = { ...headers };
  const servername = tlsOpts && tlsOpts.servername
    ? tlsOpts.servername
    : (host && net.isIP(String(host).replace(/^\[|\]$/g, '')) === 0 ? String(host) : undefined);
  const requestOptions = {
    host: targetHost,
    port: Number(port),
    path,
    method,
    headers: reqHeaders,
  };
  const wsOptions = { headers: reqHeaders };
  if (useTls) {
    requestOptions.rejectUnauthorized = tlsOpts.rejectUnauthorized !== false;
    for (const key of ['ca', 'cert', 'key', 'minVersion', 'ciphers', 'pfx', 'passphrase']) {
      if (tlsOpts[key] !== undefined) requestOptions[key] = tlsOpts[key];
    }
    if (servername) requestOptions.servername = servername;
    wsOptions.rejectUnauthorized = requestOptions.rejectUnauthorized;
    for (const key of ['ca', 'cert', 'key', 'minVersion', 'ciphers', 'pfx', 'passphrase', 'servername']) {
      if (requestOptions[key] !== undefined) wsOptions[key] = requestOptions[key];
    }
  }
  return { useTls, protocol, url, requestOptions, wsOptions };
}

function httpJson({ host, port, tlsHost, token, path, method, body, timeout, tls }) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? null : JSON.stringify(body);
    const headers = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    if (data) {
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = Buffer.byteLength(data);
    }
    const config = buildDeviceConnectionConfig({
      tls,
      host: tlsHost || host,
      connectHost: host,
      port,
      path,
      method: method || (data ? 'POST' : 'GET'),
      headers,
    });
    const lib = config.useTls ? https : http;
    const req = lib.request(
      { ...config.requestOptions, timeout: timeout || REQUEST_TIMEOUT },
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

function registerDeviceIpc({ ipcMain, log, resolveToken, setToken, tokenStatus, policyProvider, lookup, tlsProvider }) {
  const devices = new Map();      // key -> device record
  const wsClients = new Map();    // key -> WebSocket
  let udp = null;
  let pruneTimer = null;

  const logger = log || (() => {});

  /**
   * F0-06 / R2-02: Device Agent targets go through the tailnet/allowlist/
   * pairing policy; legacy LAN DevicePage is allowed only with explicit
   * device.allowLocalNetwork=true + exact device.lanAllowlist entry (private
   * LAN IPv4 only, loopback/link-local/metadata/public always rejected).
   * MagicDNS/LAN hostnames are resolved once and the validated IP is pinned.
   */
  async function validateTarget(host, port) {
    const policy = typeof policyProvider === 'function'
      ? (policyProvider() || {})
      : { requirePaired: true, peers: [], allowlist: [], allowLocalNetwork: false, lanAllowlist: [] };
    const lookupFn = typeof lookup === 'function' ? lookup : policy.lookup;
    let check;
    try {
      check = await resolveTailnetTarget(host, port, {
        allowlist: policy.allowlist,
        requirePaired: policy.requirePaired,
        peers: policy.peers,
        lookup: lookupFn,
      });
    } catch (e) {
      check = { allowed: false, error: e && e.message ? e.message : 'target validation failed' };
    }
    if (check.allowed) {
      return { ok: true, host: check.host, connectHost: check.connectHost, port: check.port, target: check };
    }
    if (parseBoolOption(policy.allowLocalNetwork, false)) {
      let lan;
      try {
        lan = await resolveLanDeviceTarget(host, port, {
          allowLocalNetwork: true,
          lanAllowlist: policy.lanAllowlist,
          lookup: lookupFn,
        });
      } catch (e) {
        lan = { allowed: false, error: e && e.message ? e.message : 'LAN target validation failed' };
      }
      if (lan.allowed) {
        return { ok: true, host: lan.host, connectHost: lan.connectHost, port: lan.port, target: lan };
      }
      return { ok: false, error: lan.error || check.error || 'target not allowed', reason: lan.reason };
    }
    return { ok: false, error: check.error || 'target not allowed', reason: check.reason };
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
  async function subscribe(params) {
    const { host, port, token } = params || {};
    const target = await validateTarget(host, port);
    if (!target.ok) return { ok: false, error: target.error };
    const key = `${target.host}:${target.port}`;
    if (wsClients.has(key)) return { ok: true, already: true };
    const auth = resolveAuthToken(token);
    if (!auth.ok) return { ok: false, error: auth.error };
    // D-02: never put the token in the URL query; use Authorization header.
    // F0-09: connect to the pinned/validated IP, not the raw hostname.
    // R2-04: support wss:// + certificate verification options.
    const tls = resolveDeviceTlsOption(params, tlsProvider);
    const headers = auth.token ? { Authorization: `Bearer ${auth.token}` } : {};
    const config = buildDeviceConnectionConfig({
      tls, host: target.host, connectHost: target.connectHost, port: target.port, path: '/ws', headers,
    });
    const url = config.url;
    const options = config.wsOptions;
    const ws = new WebSocket(url, options);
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
    const tls = resolveDeviceTlsOption(params, tlsProvider);
    try {
      return await httpJson({
        host: target.connectHost, tlsHost: target.host, port: target.port, token: auth.token,
        path: '/api/status', method: 'GET', tls,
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
    const tls = resolveDeviceTlsOption(params, tlsProvider);
    try {
      return await httpJson({
        host: target.connectHost,
        tlsHost: target.host,
        port: target.port,
        token: auth.token,
        path: '/api/command',
        method: 'POST',
        body: { cmd, args: args || {} },
        timeout: cmd === 'device:display:image' ? IMAGE_TIMEOUT : REQUEST_TIMEOUT,
        tls,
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

module.exports = {
  registerDeviceIpc,
  DISCOVERY_PORT,
  resolveDeviceTlsOption,
  buildDeviceConnectionConfig,
};