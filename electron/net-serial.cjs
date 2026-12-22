/**
 * Network serial transport: SeeleLink Device Agent client (HTTP + WebSocket).
 *
 * Protocol (matches agent/seelelink_agent, fixed A-02 baseline):
 *   - HTTP GET  /api/status  (Authorization: Bearer <token>; no query token)
 *   - WS   /ws               (Authorization: Bearer <token>; no query token)
 *       server -> {"type":"hello","result":<status>}
 *       client -> {"cmd":"device:serial:open","args":{"device","baud"},"id":N}
 *       client -> {"cmd":"device:serial:write","args":{"data":"<base64>"},"id":N}
 *       server -> {"type":"serial:data","dev":"...","data":"<base64>"}
 *       server -> {"ok":true|false,"result"?:...,"error"?:...,"id":N}
 *
 * Transport interface matches serial-transport.cjs:
 *   kind, endpoint, isOpen (getter), state (getter), getStatus(),
 *   open(), write(data[, cb]), close([cb]), on/once/off/removeAllListeners
 *   for events: 'data' (Buffer) | 'error' (Error) | 'close' (hadError)
 *               | 'state' (status object).
 *
 * State machine: idle -> connecting -> ready -> reconnecting -> closed/error.
 *
 * Security / limits:
 *   - tailnet target policy is enforced before any HTTP/WS request
 *   - token only in Authorization header; never in URLs, status, errors or logs
 *   - bounded frame size, write payload size, outbound queue and pending writes
 *   - heartbeat (WS ping/pong) detects half-open connections and triggers reconnect
 *   - exponential backoff with bounded jitter and max attempts
 *
 * Pure CJS, no Electron imports; injectable resolver/HTTP/WS for unit tests.
 */
'use strict';

const http = require('http');
const https = require('https');
const net = require('net');
const path = require('path');
const { EventEmitter } = require('events');
const { validateTailnetTarget, resolveTailnetTarget } = require('./tailnet-policy.cjs');
const { redactText } = require('./log-redact.cjs');

const NET_SERIAL_STATES = Object.freeze({
  IDLE: 'idle',
  CONNECTING: 'connecting',
  READY: 'ready',
  RECONNECTING: 'reconnecting',
  CLOSED: 'closed',
  ERROR: 'error',
});

const DEFAULT_AGENT_PORT = 9400;

const DEFAULT_TIMEOUTS = Object.freeze({
  connectMs: 10000,
  requestMs: 10000,
  heartbeatIntervalMs: 15000,
  heartbeatTimeoutMs: 10000,
  writeTimeoutMs: 5000,
});

const DEFAULT_LIMITS = Object.freeze({
  maxFrameBytes: 1024 * 1024,
  maxWriteBytes: 64 * 1024,
  maxBufferedBytes: 1024 * 1024,
  maxPendingWrites: 16,
  maxResponseBytes: 1024 * 1024,
});

const DEFAULT_RECONNECT = Object.freeze({
  enabled: true,
  initialDelayMs: 500,
  maxDelayMs: 30000,
  factor: 2,
  jitter: 0.2,
  maxAttempts: 10,
});

function parseBoolStrict(value, fallback) {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'string') {
    const v = value.trim().toLowerCase();
    if (v === 'true') return true;
    if (v === 'false') return false;
  }
  return fallback;
}

function clampNumber(value, min, max, fallback) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function normalizeReconnectOptions(value, base = DEFAULT_RECONNECT) {
  const defaults = { ...DEFAULT_RECONNECT, ...(base || {}) };
  if (value === false || value === 'false') return { ...defaults, enabled: false };
  if (value === undefined || value === null || value === '' || value === true || value === 'true') {
    return { ...defaults, enabled: true };
  }
  if (typeof value !== 'object') return { ...defaults };
  const initialDelayMs = clampNumber(value.initialDelayMs, 10, 60000, defaults.initialDelayMs);
  const maxDelayMs = clampNumber(value.maxDelayMs, initialDelayMs, 300000, Math.max(initialDelayMs, defaults.maxDelayMs));
  const factor = clampNumber(value.factor, 1.05, 10, defaults.factor);
  const jitter = clampNumber(value.jitter, 0, 1, defaults.jitter);
  let maxAttempts = defaults.maxAttempts;
  if (value.maxAttempts !== undefined) {
    const n = Number(value.maxAttempts);
    if (Number.isFinite(n) && n >= 1) maxAttempts = Math.min(1000, Math.floor(n));
  }
  return {
    enabled: parseBoolStrict(value.enabled, defaults.enabled),
    initialDelayMs,
    maxDelayMs,
    factor,
    jitter,
    maxAttempts,
  };
}

/** Exponential backoff with bounded jitter. attempt is 1-based. */
function computeReconnectDelay(attempt, options = DEFAULT_RECONNECT, random = Math.random) {
  const opts = normalizeReconnectOptions(options, DEFAULT_RECONNECT);
  const n = Math.max(1, Math.floor(Number(attempt) || 1));
  const base = Math.min(opts.maxDelayMs, opts.initialDelayMs * Math.pow(opts.factor, n - 1));
  let r = 0.5;
  if (typeof random === 'function') {
    const v = Number(random());
    if (Number.isFinite(v)) r = Math.min(1, Math.max(0, v));
  }
  const delta = base * opts.jitter * (2 * r - 1);
  return Math.max(0, Math.round(base + delta));
}

function normalizeNetSerialLimits(value) {
  const v = value && typeof value === 'object' ? value : {};
  return {
    maxFrameBytes: Math.floor(clampNumber(v.maxFrameBytes, 1024, 16 * 1024 * 1024, DEFAULT_LIMITS.maxFrameBytes)),
    maxWriteBytes: Math.floor(clampNumber(v.maxWriteBytes, 1, 16 * 1024 * 1024, DEFAULT_LIMITS.maxWriteBytes)),
    maxBufferedBytes: Math.floor(clampNumber(v.maxBufferedBytes, 1024, 64 * 1024 * 1024, DEFAULT_LIMITS.maxBufferedBytes)),
    maxPendingWrites: Math.floor(clampNumber(v.maxPendingWrites, 1, 1024, DEFAULT_LIMITS.maxPendingWrites)),
    maxResponseBytes: Math.floor(clampNumber(v.maxResponseBytes, 1024, 64 * 1024 * 1024, DEFAULT_LIMITS.maxResponseBytes)),
  };
}

function normalizeTimeouts(value) {
  const v = value && typeof value === 'object' ? value : {};
  return {
    connectMs: Math.floor(clampNumber(v.connectMs, 100, 120000, DEFAULT_TIMEOUTS.connectMs)),
    requestMs: Math.floor(clampNumber(v.requestMs, 100, 120000, DEFAULT_TIMEOUTS.requestMs)),
    heartbeatIntervalMs: Math.floor(clampNumber(v.heartbeatIntervalMs, 0, 600000, DEFAULT_TIMEOUTS.heartbeatIntervalMs)),
    heartbeatTimeoutMs: Math.floor(clampNumber(v.heartbeatTimeoutMs, 50, 600000, DEFAULT_TIMEOUTS.heartbeatTimeoutMs)),
    writeTimeoutMs: Math.floor(clampNumber(v.writeTimeoutMs, 100, 120000, DEFAULT_TIMEOUTS.writeTimeoutMs)),
  };
}

/** Remote serial device path on the agent host: absolute /dev/ path, no traversal. */
function normalizeRemoteSerialDevice(device) {
  if (device === undefined || device === null || device === '') return { ok: true, device: null };
  if (typeof device !== 'string') return { ok: false, error: 'serial device must be a string' };
  if (device.length > 255) return { ok: false, error: 'serial device path too long' };
  if (device.includes('\u0000') || /[\s\u0000-\u001f\u007f]/.test(device)) {
    return { ok: false, error: 'serial device path contains invalid characters' };
  }
  if (!device.startsWith('/dev/')) return { ok: false, error: 'serial device must be an absolute /dev/ path' };
  if (device.includes('//') || device.split('/').some((seg) => seg === '..' || seg === '.')) {
    return { ok: false, error: 'serial device path contains traversal segments' };
  }
  if (!/^\/dev\/[A-Za-z0-9._/-]+$/.test(device)) {
    return { ok: false, error: 'serial device path contains invalid characters' };
  }
  return { ok: true, device };
}

function isValidTokenString(token) {
  if (token === undefined || token === null || token === '') return true;
  if (typeof token !== 'string') return false;
  if (token.length > 4096) return false;
  if (/[\r\n\u0000]/.test(token)) return false;
  return true;
}

function scrubSecrets(message, secrets = []) {
  let msg = String(message === undefined || message === null ? '' : message);
  for (const secret of secrets) {
    if (typeof secret === 'string' && secret.length > 0) {
      msg = msg.split(secret).join('***');
    }
  }
  try {
    return redactText(msg);
  } catch (e) {
    return '***';
  }
}

function makeNetSerialError(code, message, extra = {}) {
  const err = new Error(String(message || code));
  err.code = code;
  if (extra.retryable !== undefined) err.retryable = !!extra.retryable;
  if (extra.statusCode !== undefined) err.statusCode = extra.statusCode;
  if (extra.reason !== undefined) err.reason = extra.reason;
  return err;
}

/** Convert any transport/socket/protocol error into a structured, redacted error. */
function classifyNetSerialError(err, options = {}) {
  const secrets = Array.isArray(options.secrets) ? options.secrets : [];
  const fallbackCode = options.code || 'NETWORK_ERROR';
  if (!err) return makeNetSerialError(fallbackCode, 'unknown error', { retryable: true });
  if (err.netSerialStructured) {
    const out = makeNetSerialError(err.code || fallbackCode, scrubSecrets(err.message, secrets), {
      retryable: err.retryable,
      statusCode: err.statusCode,
      reason: err.reason,
    });
    out.netSerialStructured = true;
    return out;
  }
  const rawCode = err.code || err.errno || '';
  const message = scrubSecrets(err.message || String(err), secrets);
  const statusCode = Number(err.statusCode || (err.response && err.response.statusCode) || 0) || undefined;
  let code = fallbackCode;
  let retryable = true;
  switch (rawCode) {
    case 'ECONNREFUSED':
      code = 'CONNECT_REFUSED';
      retryable = true;
      break;
    case 'ETIMEDOUT':
    case 'ESOCKETTIMEDOUT':
      code = 'CONNECT_TIMEOUT';
      retryable = true;
      break;
    case 'ENOTFOUND':
    case 'EAI_AGAIN':
    case 'EAI_NONAME':
      code = 'DNS_ERROR';
      retryable = true;
      break;
    case 'ECONNRESET':
    case 'EPIPE':
    case 'EHOSTUNREACH':
    case 'ENETUNREACH':
    case 'ECONNABORTED':
      code = 'NETWORK_ERROR';
      retryable = true;
      break;
    case 'TAILNET_TARGET_REJECTED':
      code = 'TARGET_REJECTED';
      retryable = false;
      break;
    case 'AUTH_FAILED':
      code = 'AUTH_FAILED';
      retryable = false;
      break;
    default:
      if (err.netSerialCode) code = err.netSerialCode;
      else if (rawCode && /^[A-Z][A-Z0-9_]+$/.test(String(rawCode))) code = String(rawCode);
      else if (statusCode === 401 || statusCode === 403) { code = 'AUTH_FAILED'; retryable = false; }
      else if (statusCode >= 400 && statusCode < 500) { code = 'HTTP_ERROR'; retryable = false; }
      else if (statusCode >= 500) { code = 'HTTP_ERROR'; retryable = true; }
      break;
  }
  if (err.retryable !== undefined) retryable = !!err.retryable;
  if (code === 'AUTH_FAILED' || code === 'TARGET_REJECTED' || code === 'PROTOCOL_ERROR') retryable = false;
  const out = makeNetSerialError(code, message, { retryable, statusCode, reason: err.reason });
  out.netSerialStructured = true;
  return out;
}

function structuredError(code, message, extra = {}) {
  const err = makeNetSerialError(code, message, extra);
  err.netSerialStructured = true;
  return err;
}

function formatUrlHost(host) {
  const h = String(host || '');
  return h.includes(':') && !h.startsWith('[') ? `[${h}]` : h;
}

/** Build HTTP/HTTPS/WS options. TLS verification is ON unless explicitly disabled. */
function buildAgentConnectionConfig({ tls, host, connectHost, port, path = '/', method = 'GET', headers = {} } = {}) {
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
  return { useTls, protocol, url, requestOptions, wsOptions, servername };
}

/**
 * JSON HTTP request against the Device Agent. Authorization header only.
 * Never throws raw errors containing the token.
 */
function agentHttpRequest(options = {}) {
  const {
    host,
    connectHost,
    port,
    tls,
    token,
    path = '/api/status',
    method = 'GET',
    body,
    timeoutMs = DEFAULT_TIMEOUTS.requestMs,
    maxResponseBytes = DEFAULT_LIMITS.maxResponseBytes,
    httpImpl,
    httpsImpl,
    secrets = [],
    signal,
  } = options;
  const tokenSecret = typeof token === 'string' && token ? [token] : [];
  const allSecrets = [...tokenSecret, ...(Array.isArray(secrets) ? secrets : [])];
  return new Promise((resolve, reject) => {
    let settled = false;
    let timer = null;
    let req = null;
    const fail = (err) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      reject(classifyNetSerialError(err, { code: 'NETWORK_ERROR', secrets: allSecrets }));
    };
    const done = (value) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve(value);
    };
    if (signal && signal.aborted) {
      fail(structuredError('CLOSED', 'agent request aborted', { retryable: false }));
      return;
    }

    let payload = null;
    const headers = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    if (body !== undefined) {
      payload = JSON.stringify(body);
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = Buffer.byteLength(payload);
    }
    const config = buildAgentConnectionConfig({
      tls,
      host,
      connectHost,
      port,
      path,
      method,
      headers,
    });
    const lib = config.useTls ? (httpsImpl || https) : (httpImpl || http);
    try {
      req = lib.request({ ...config.requestOptions, timeout: timeoutMs }, (res) => {
        const chunks = [];
        let total = 0;
        res.on('data', (chunk) => {
          total += chunk.length;
          if (total > maxResponseBytes) {
            try { req.destroy(); } catch (e) { /* ignore */ }
            fail(structuredError('RESPONSE_TOO_LARGE', `agent response exceeds ${maxResponseBytes} bytes`, { retryable: false }));
            return;
          }
          chunks.push(chunk);
        });
        res.on('error', (e) => fail(e));
        res.on('end', () => {
          if (settled) return;
          const text = Buffer.concat(chunks).toString('utf8');
          let json = null;
          try {
            json = text ? JSON.parse(text) : null;
          } catch (e) {
            fail(structuredError('INVALID_RESPONSE', `invalid agent response (HTTP ${res.statusCode})`, { retryable: false, statusCode: res.statusCode }));
            return;
          }
          const statusCode = Number(res.statusCode) || 0;
          if (statusCode < 200 || statusCode >= 300) {
            if (statusCode === 401 || statusCode === 403) {
              fail(structuredError('AUTH_FAILED', 'agent authentication failed (HTTP ' + statusCode + ')', { retryable: false, statusCode }));
            } else {
              fail(structuredError('HTTP_ERROR', `agent request failed (HTTP ${statusCode})`, {
                retryable: statusCode >= 500,
                statusCode,
              }));
            }
            return;
          }
          if (!json || typeof json !== 'object') {
            fail(structuredError('INVALID_RESPONSE', 'agent returned an invalid JSON payload', { retryable: false, statusCode }));
            return;
          }
          if (json.ok === false) {
            const msg = scrubSecrets(json.error || 'agent command failed', allSecrets);
            const code = statusCode === 401 || statusCode === 403 ? 'AUTH_FAILED' : 'AGENT_ERROR';
            fail(structuredError(code, msg, { retryable: code !== 'AUTH_FAILED', statusCode }));
            return;
          }
          done({ statusCode, json });
        });
      });
      req.on('timeout', () => {
        try { req.destroy(); } catch (e) { /* ignore */ }
        fail(structuredError('REQUEST_TIMEOUT', 'agent request timeout', { retryable: true }));
      });
      req.on('error', (e) => fail(e));
      if (signal && typeof signal.addEventListener === 'function') {
        signal.addEventListener('abort', () => {
          try { if (req) req.destroy(); } catch (e) { /* ignore */ }
          fail(structuredError('CLOSED', 'agent request aborted', { retryable: false }));
        }, { once: true });
      }
      timer = setTimeout(() => {
        try { if (req) req.destroy(); } catch (e) { /* ignore */ }
        fail(structuredError('REQUEST_TIMEOUT', 'agent request timeout', { retryable: true }));
      }, timeoutMs);
      if (typeof timer.unref === 'function') timer.unref();
      if (payload !== null) req.write(payload);
      req.end();
    } catch (e) {
      fail(e);
    }
  });
}

function decodeBase64Strict(value, maxBytes) {
  if (typeof value !== 'string') return null;
  if (value.length === 0) return Buffer.alloc(0);
  if (value.length > Math.ceil(maxBytes / 3) * 4 + 4) return null;
  if (value.length % 4 !== 0) return null;
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(value)) return null;
  const buf = Buffer.from(value, 'base64');
  if (buf.toString('base64') !== value) return null;
  if (buf.length > maxBytes) return null;
  return buf;
}

function toBuffer(data) {
  if (Buffer.isBuffer(data)) return data;
  if (data instanceof Uint8Array) return Buffer.from(data);
  if (data === undefined || data === null) return Buffer.alloc(0);
  return Buffer.from(String(data), 'utf8');
}

/** Compare two POSIX device paths (agent host paths; no local fs realpath). */
function sameDevicePath(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const norm = (value) => {
    const trimmed = value.trim();
    if (!trimmed) return '';
    let out = path.posix.normalize(trimmed.replace(/\/+/g, '/'));
    if (out.length > 1 && out.endsWith('/')) out = out.slice(0, -1);
    return out;
  };
  const na = norm(a);
  const nb = norm(b);
  return !!na && na === nb;
}

/**
 * Device Agent serial transport (HTTP/WS 9400 equivalent protocol).
 */
function createDeviceAgentTransport(options = {}) {
  const host = options.host;
  const port = options.port === undefined || options.port === null || options.port === ''
    ? DEFAULT_AGENT_PORT
    : Number(options.port);
  const policy = options.policy && typeof options.policy === 'object' ? options.policy : {};
  const tls = options.tls === true ? true : (options.tls && typeof options.tls === 'object' ? options.tls : false);
  const token = typeof options.token === 'string' ? options.token : '';
  const baudRate = Number(options.baudRate) > 0 ? Number(options.baudRate) : 115200;
  // Accept a simple `timeoutMs` shorthand (connect/request timeout) alongside
  // the full `timeouts` object; explicit `timeouts` fields win.
  const timeoutShorthand = Number(options.timeoutMs) > 0
    ? { connectMs: options.timeoutMs, requestMs: options.timeoutMs }
    : {};
  const timeouts = normalizeTimeouts({
    ...timeoutShorthand,
    ...(options.timeouts && typeof options.timeouts === 'object' ? options.timeouts : {}),
  });
  const limits = normalizeNetSerialLimits(options.limits);
  const reconnect = normalizeReconnectOptions(options.reconnect);
  const lookup = typeof options.lookup === 'function' ? options.lookup : undefined;

  if (!isValidTokenString(token)) throw structuredError('INVALID_TOKEN', 'invalid agent token', { retryable: false });
  const deviceCheck = normalizeRemoteSerialDevice(options.device);
  if (!deviceCheck.ok) throw structuredError('INVALID_DEVICE', deviceCheck.error, { retryable: false });
  let deviceOption = deviceCheck.device;

  const check = validateTailnetTarget(host, port, policy);
  if (!check.allowed) {
    throw structuredError('TAILNET_TARGET_REJECTED', check.error || 'target not allowed', {
      retryable: false,
      reason: check.reason,
    });
  }

  const resolveTargetFn = typeof options.resolveTarget === 'function'
    ? options.resolveTarget
    : (h, p) => resolveTailnetTarget(h, p, { ...policy, ...(lookup ? { lookup } : {}) });
  const httpImpl = options.httpImpl;
  const httpsImpl = options.httpsImpl;
  const WebSocketCtor = options.WebSocket || require('ws').WebSocket;
  const wsFactory = typeof options.wsFactory === 'function'
    ? options.wsFactory
    : (url, wsOpts) => new WebSocketCtor(url, wsOpts);

  const emitter = new EventEmitter();
  const secrets = token ? [token] : [];

  let state = NET_SERIAL_STATES.IDLE;
  let ws = null;
  let socketGeneration = 0;
  let socketReady = false;
  let resolveTargetResult = null;
  // requestedDevice is the user path (may be a /dev/serial/by-id alias);
  // currentDevice is the real path reported by the Agent after open.
  let requestedDevice = deviceOption;
  let currentDevice = deviceOption;
  let negotiatingDevice = false;
  let earlyData = [];
  let earlyDataBytes = 0;
  let helloResult = null;
  let lastError = null;
  let attempt = 0;
  let nextRetryMs = null;
  let retryTimer = null;
  let connectPromise = null;
  let abortHandshake = null;
  let abortHttp = null;
  let manualClose = false;
  let closeEmitted = false;
  let heartbeatInterval = null;
  let heartbeatDeadline = null;
  let nextCmdId = 1;
  let pendingWrites = 0;
  const pending = new Map(); // id -> { resolve, reject, timer, cmd }

  function emitSerialData(buf) {
    if (buf.length > 0 && emitter.listenerCount('data') > 0) emitter.emit('data', buf);
  }

  function clearEarlyData() {
    earlyData = [];
    earlyDataBytes = 0;
  }

  function bufferEarlyData(dev, buf) {
    // A serial:data frame can race ahead of the device:serial:open reply
    // (Agent starts the reader before the reply is queued). Buffer bounded
    // frames until the Agent-reported realpath is known, then filter/flush.
    const maxFrames = 64;
    if (earlyData.length >= maxFrames) {
      const dropped = earlyData.shift();
      if (dropped) earlyDataBytes = Math.max(0, earlyDataBytes - dropped.buf.length);
    }
    if (earlyDataBytes + buf.length > limits.maxFrameBytes) return;
    earlyData.push({ dev, buf });
    earlyDataBytes += buf.length;
  }

  function flushEarlyData() {
    const frames = earlyData;
    earlyData = [];
    earlyDataBytes = 0;
    for (const frame of frames) {
      if (!frame.dev || deviceMatches(frame.dev)) emitSerialData(frame.buf);
    }
  }

  function deviceMatches(dev) {
    if (typeof dev !== 'string' || !dev.trim()) return true;
    if (currentDevice && sameDevicePath(dev, currentDevice)) return true;
    if (requestedDevice && sameDevicePath(dev, requestedDevice)) return true;
    return !currentDevice && !requestedDevice;
  }

  function getStatus() {
    return {
      transport: 'agent',
      state,
      endpoint: check.endpoint,
      host: check.host,
      port,
      device: currentDevice || null,
      requestedDevice: requestedDevice || null,
      baudRate,
      isOpen: state === NET_SERIAL_STATES.READY && !!ws && ws.readyState === 1,
      attempt,
      nextRetryMs,
      reconnectEnabled: reconnect.enabled,
      lastError: lastError
        ? { code: lastError.code || 'ERROR', message: lastError.message, retryable: !!lastError.retryable }
        : null,
    };
  }

  function emitState() {
    const status = getStatus();
    if (emitter.listenerCount('state') > 0) {
      try { emitter.emit('state', status); } catch (e) { /* listener errors must not break transport */ }
    }
  }

  function emitError(err) {
    if (emitter.listenerCount('error') > 0) {
      try { emitter.emit('error', err); } catch (e) { /* ignore */ }
    }
  }

  function emitCloseOnce(hadError) {
    if (closeEmitted) return;
    closeEmitted = true;
    if (emitter.listenerCount('close') > 0) {
      try { emitter.emit('close', !!hadError); } catch (e) { /* ignore */ }
    }
  }

  function stopHeartbeat() {
    if (heartbeatInterval) {
      clearInterval(heartbeatInterval);
      heartbeatInterval = null;
    }
    if (heartbeatDeadline) {
      clearTimeout(heartbeatDeadline);
      heartbeatDeadline = null;
    }
  }

  function startHeartbeat(gen) {
    stopHeartbeat();
    if (!timeouts.heartbeatIntervalMs || timeouts.heartbeatIntervalMs <= 0) return;
    heartbeatInterval = setInterval(() => {
      if (gen !== socketGeneration || !ws || ws.readyState !== 1) return;
      // A pong is still outstanding: keep waiting for the deadline rather than
      // resetting it on every interval (otherwise interval < timeout never fires).
      if (heartbeatDeadline) return;
      try {
        ws.ping();
      } catch (e) {
        handleDisconnect(gen, structuredError('HEARTBEAT_FAILED', 'agent heartbeat send failed', { retryable: true }));
        return;
      }
      heartbeatDeadline = setTimeout(() => {
        heartbeatDeadline = null;
        if (gen !== socketGeneration || !ws || ws.readyState !== 1) return;
        handleDisconnect(gen, structuredError('HEARTBEAT_TIMEOUT', 'agent heartbeat timeout', { retryable: true }));
        try { ws.terminate(); } catch (e) { /* ignore */ }
      }, timeouts.heartbeatTimeoutMs);
      if (typeof heartbeatDeadline.unref === 'function') heartbeatDeadline.unref();
    }, timeouts.heartbeatIntervalMs);
    if (typeof heartbeatInterval.unref === 'function') heartbeatInterval.unref();
  }

  function onPong(gen) {
    if (gen !== socketGeneration) return;
    if (heartbeatDeadline) {
      clearTimeout(heartbeatDeadline);
      heartbeatDeadline = null;
    }
  }

  function rejectPending(err) {
    const list = Array.from(pending.values());
    pending.clear();
    pendingWrites = 0;
    for (const entry of list) {
      if (entry.timer) clearTimeout(entry.timer);
      try { entry.reject(err); } catch (e) { /* ignore */ }
    }
  }

  function settlePending(id, msg) {
    const key = String(id);
    const entry = pending.get(key);
    if (!entry) return;
    pending.delete(key);
    if (entry.timer) clearTimeout(entry.timer);
    if (msg && msg.ok === false) {
      const raw = msg.error || 'agent command failed';
      const err = structuredError('AGENT_ERROR', scrubSecrets(raw, secrets), { retryable: false });
      entry.reject(err);
      return;
    }
    entry.resolve(msg && msg.result !== undefined ? msg.result : msg);
  }

  function sendCommand(cmd, args, timeoutMs) {
    return new Promise((resolve, reject) => {
      if (!ws || ws.readyState !== 1 || !socketReady) {
        reject(structuredError('NOT_CONNECTED', 'agent connection is not ready', { retryable: true }));
        return;
      }
      const id = String(nextCmdId++);
      const entry = { resolve, reject, timer: null, cmd };
      entry.timer = setTimeout(() => {
        if (pending.get(id) !== entry) return;
        pending.delete(id);
        reject(structuredError('COMMAND_TIMEOUT', `agent command timeout: ${cmd}`, { retryable: true }));
      }, timeoutMs || timeouts.requestMs);
      if (typeof entry.timer.unref === 'function') entry.timer.unref();
      pending.set(id, entry);
      try {
        ws.send(JSON.stringify({ cmd, args: args || {}, id }), (err) => {
          if (!err) return;
          const cur = pending.get(id);
          if (!cur) return;
          pending.delete(id);
          if (cur.timer) clearTimeout(cur.timer);
          cur.reject(structuredError('NETWORK_ERROR', scrubSecrets(err.message || 'send failed', secrets), { retryable: true }));
        });
      } catch (e) {
        pending.delete(id);
        clearTimeout(entry.timer);
        reject(structuredError('NETWORK_ERROR', scrubSecrets(e.message || 'send failed', secrets), { retryable: true }));
      }
    });
  }

  function protocolFailure(gen, message) {
    const err = structuredError('PROTOCOL_ERROR', message, { retryable: false });
    if (!socketReady) return err;
    handleDisconnect(gen, err);
    return err;
  }

  function handleWsMessage(gen, data, isBinary) {
    if (gen !== socketGeneration) return;
    if (isBinary) {
      const buf = toBuffer(data);
      if (buf.length > limits.maxFrameBytes) {
        protocolFailure(gen, `binary frame exceeds ${limits.maxFrameBytes} bytes`);
        return;
      }
      if (buf.length > 0 && emitter.listenerCount('data') > 0) emitter.emit('data', buf);
      return;
    }
    const text = toBuffer(data).toString('utf8');
    if (Buffer.byteLength(text, 'utf8') > limits.maxFrameBytes) {
      protocolFailure(gen, `frame exceeds ${limits.maxFrameBytes} bytes`);
      return;
    }
    let msg;
    try {
      msg = JSON.parse(text);
    } catch (e) {
      protocolFailure(gen, 'invalid JSON frame from agent');
      return;
    }
    if (!msg || typeof msg !== 'object') {
      protocolFailure(gen, 'invalid frame from agent');
      return;
    }
    if (msg.type === 'serial:data') {
      const dev = typeof msg.dev === 'string' ? msg.dev : '';
      const mismatch = !!dev && !deviceMatches(dev);
      if (mismatch && !negotiatingDevice) {
        return; // stale event from a previous session/device
      }
      const buf = decodeBase64Strict(msg.data, limits.maxFrameBytes);
      if (!buf) {
        protocolFailure(gen, 'invalid or oversized serial:data frame');
        return;
      }
      if (mismatch) {
        bufferEarlyData(dev, buf);
        return;
      }
      emitSerialData(buf);
      return;
    }
    if (msg.type === 'serial:closed') {
      const dev = typeof msg.dev === 'string' ? msg.dev : '';
      if (dev && !deviceMatches(dev) && !negotiatingDevice) return; // stale close from another session/device
      const reason = typeof msg.reason === 'string' && msg.reason ? scrubSecrets(msg.reason, secrets) : 'serial port closed';
      handleDisconnect(gen, structuredError('SERIAL_CLOSED', `agent closed serial port (${reason})`, { retryable: true }));
      return;
    }
    if (msg.id !== undefined && msg.id !== null && pending.has(String(msg.id))) {
      settlePending(msg.id, msg);
      return;
    }
    // Unknown event types are ignored for forward compatibility.
  }

  function cleanupSocket() {
    stopHeartbeat();
    socketReady = false;
    negotiatingDevice = false;
    clearEarlyData();
    const old = ws;
    ws = null;
    if (old) {
      try {
        if (old.readyState === 1 || old.readyState === 0) old.close(1000);
        else if (typeof old.terminate === 'function') old.terminate();
      } catch (e) { /* ignore */ }
    }
  }

  function terminalError(err) {
    const structured = classifyNetSerialError(err, { code: 'NETWORK_ERROR', secrets });
    lastError = structured;
    state = NET_SERIAL_STATES.ERROR;
    nextRetryMs = null;
    emitState();
    emitError(structured);
    emitCloseOnce(true);
  }

  function terminalClosed(causeErr) {
    if (causeErr) {
      terminalError(causeErr);
      return;
    }
    state = NET_SERIAL_STATES.CLOSED;
    nextRetryMs = null;
    emitState();
    emitCloseOnce(false);
  }

  function scheduleRetry(causeErr) {
    if (manualClose) return;
    const structured = classifyNetSerialError(causeErr, { code: 'NETWORK_ERROR', secrets });
    lastError = structured;
    if (!reconnect.enabled || !structured.retryable) {
      terminalClosed(structured.retryable ? null : structured);
      return;
    }
    if (attempt >= reconnect.maxAttempts) {
      const exhausted = structuredError('MAX_RETRIES', `reconnect failed after ${attempt} attempt(s): ${structured.message}`, { retryable: false });
      exhausted.reason = structured.code;
      terminalError(exhausted);
      return;
    }
    attempt += 1;
    const delay = computeReconnectDelay(attempt, reconnect);
    nextRetryMs = delay;
    state = NET_SERIAL_STATES.RECONNECTING;
    emitState();
    if (retryTimer) clearTimeout(retryTimer);
    retryTimer = setTimeout(async () => {
      retryTimer = null;
      if (manualClose) return;
      try {
        await connectOnce();
        if (manualClose) {
          cleanupSocket();
          return;
        }
        attempt = 0;
        nextRetryMs = null;
        lastError = null;
        startHeartbeat(socketGeneration);
        state = NET_SERIAL_STATES.READY;
        emitState();
      } catch (e) {
        if (manualClose) return;
        cleanupSocket();
        scheduleRetry(e);
      }
    }, delay);
    if (typeof retryTimer.unref === 'function') retryTimer.unref();
  }

  function handleDisconnect(gen, causeErr) {
    if (gen !== socketGeneration) return;
    if (manualClose || state === NET_SERIAL_STATES.CLOSED || state === NET_SERIAL_STATES.ERROR) return;
    socketGeneration += 1;
    stopHeartbeat();
    rejectPending(structuredError('DISCONNECTED', 'agent connection lost', { retryable: true }));
    cleanupSocket();
    if (state === NET_SERIAL_STATES.READY) {
      scheduleRetry(causeErr || structuredError('NETWORK_ERROR', 'agent connection closed', { retryable: true }));
    }
  }

  async function connectOnce() {
    const gen = ++socketGeneration;
    socketReady = false;
    const target = await resolveTargetFn(host, port);
    if (manualClose) throw structuredError('CLOSED', 'connection closed during open', { retryable: false });
    if (!target || target.allowed !== true) {
      const err = structuredError('TARGET_REJECTED', (target && target.error) || 'target not allowed', {
        retryable: false,
        reason: target && target.reason,
      });
      err.netSerialStructured = true;
      throw err;
    }
    resolveTargetResult = target;
    const connectHost = target.connectHost || target.host;
    const connectPort = target.port || port;

    // 1) HTTP /api/status: verifies auth + capabilities before opening WS.
    const ac = typeof AbortController === 'function' ? new AbortController() : null;
    const abortThisHttp = ac ? () => ac.abort() : null;
    abortHttp = abortThisHttp;
    let statusRes;
    try {
      statusRes = await (typeof options.httpRequest === 'function'
        ? options.httpRequest({ host: check.host, connectHost, port: connectPort, tls, token, path: '/api/status', method: 'GET', timeoutMs: timeouts.requestMs, maxResponseBytes: limits.maxResponseBytes, signal: ac ? ac.signal : undefined })
        : agentHttpRequest({
          host: check.host,
          connectHost,
          port: connectPort,
          tls,
          token,
          path: '/api/status',
          method: 'GET',
          timeoutMs: timeouts.requestMs,
          maxResponseBytes: limits.maxResponseBytes,
          httpImpl,
          httpsImpl,
          signal: ac ? ac.signal : undefined,
        }));
    } finally {
      if (abortHttp === abortThisHttp) abortHttp = null;
    }
    if (manualClose) throw structuredError('CLOSED', 'connection closed during open', { retryable: false });
    if (!statusRes || !statusRes.json || typeof statusRes.json !== 'object') {
      throw structuredError('INVALID_RESPONSE', 'agent status response invalid', { retryable: false });
    }
    const statusPayload = statusRes.json.result !== undefined ? statusRes.json.result : statusRes.json;
    if (statusPayload && statusPayload.caps && typeof statusPayload.caps === 'object'
      && statusPayload.caps.serial === undefined) {
      throw structuredError('CAPABILITY_UNAVAILABLE', 'agent does not expose a serial backend', { retryable: false });
    }

    // 2) WebSocket /ws with Authorization header (never query token).
    const headers = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    const config = buildAgentConnectionConfig({
      tls,
      host: check.host,
      connectHost,
      port: connectPort,
      path: '/ws',
      method: 'GET',
      headers,
    });
    const wsUrl = config.url.replace(/^http/, 'ws');
    const wsOptions = {
      ...config.wsOptions,
      headers,
      maxPayload: limits.maxFrameBytes,
      handshakeTimeout: timeouts.connectMs,
    };
    if (config.servername && !wsOptions.servername) wsOptions.servername = config.servername;

    let socket;
    try {
      socket = wsFactory(wsUrl, wsOptions);
    } catch (e) {
      throw classifyNetSerialError(e, { code: 'NETWORK_ERROR', secrets });
    }
    ws = socket;

    // 3) Wait for open + hello, then keep the same listeners for steady state.
    await new Promise((resolve, reject) => {
      let settled = false;
      let timer = null;
      const finish = (err) => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        if (abortHandshake === abortThis) abortHandshake = null;
        if (err) reject(err);
        else resolve();
      };
      const abortThis = (err) => finish(err);
      abortHandshake = abortThis;
      timer = setTimeout(() => finish(structuredError('CONNECT_TIMEOUT', 'agent websocket handshake timeout', { retryable: true })), timeouts.requestMs);
      if (typeof timer.unref === 'function') timer.unref();

      const onError = (e) => {
        const err = classifyNetSerialError(e, { code: 'NETWORK_ERROR', secrets });
        if (!settled) finish(err);
        else if (gen === socketGeneration) handleDisconnect(gen, err);
      };
      const onClose = (code, reason) => {
        const detail = reason ? Buffer.from(reason).toString('utf8') : '';
        const err = structuredError('NETWORK_ERROR', `agent websocket closed (${code}${detail ? ': ' + detail : ''})`, { retryable: true });
        if (!settled) finish(err);
        else if (gen === socketGeneration) handleDisconnect(gen, err);
      };
      const onUnexpected = (req, res) => {
        const statusCode = Number(res && res.statusCode) || 0;
        try { if (res && res.resume) res.resume(); } catch (e) { /* ignore */ }
        try { if (req && req.destroy) req.destroy(); } catch (e) { /* ignore */ }
        if (statusCode === 401 || statusCode === 403) {
          finish(structuredError('AUTH_FAILED', 'agent authentication failed (HTTP ' + statusCode + ')', { retryable: false, statusCode }));
        } else {
          finish(structuredError('HTTP_ERROR', `agent websocket upgrade failed (HTTP ${statusCode})`, { retryable: statusCode >= 500, statusCode }));
        }
      };
      const onMessage = (data, isBinary) => {
        if (settled) {
          if (gen === socketGeneration) handleWsMessage(gen, data, isBinary);
          return;
        }
        if (isBinary) {
          finish(structuredError('PROTOCOL_ERROR', 'expected hello frame from agent', { retryable: false }));
          return;
        }
        let msg;
        try { msg = JSON.parse(toBuffer(data).toString('utf8')); } catch (e) {
          finish(structuredError('PROTOCOL_ERROR', 'invalid hello frame from agent', { retryable: false }));
          return;
        }
        if (msg && msg.type === 'hello') {
          helloResult = msg.result || null;
          socketReady = true;
          finish(null);
          return;
        }
        finish(structuredError('PROTOCOL_ERROR', 'agent did not send hello first', { retryable: false }));
      };
      socket.on('error', onError);
      socket.on('close', onClose);
      if (typeof socket.on === 'function') socket.on('unexpected-response', onUnexpected);
      socket.on('message', onMessage);
      socket.on('pong', () => onPong(gen));
    });

    if (manualClose) {
      cleanupSocket();
      throw structuredError('CLOSED', 'connection closed during open', { retryable: false });
    }

    // 4) Resolve remote serial device (explicit or first port reported by agent).
    if (!requestedDevice && !currentDevice) {
      const ports = (helloResult && helloResult.caps && helloResult.caps.serial && Array.isArray(helloResult.caps.serial.ports))
        ? helloResult.caps.serial.ports
        : (statusPayload && statusPayload.caps && statusPayload.caps.serial && Array.isArray(statusPayload.caps.serial.ports)
          ? statusPayload.caps.serial.ports
          : []);
      const first = ports.find((p) => p && typeof p.path === 'string' && p.path);
      if (!first) {
        throw structuredError('NO_SERIAL_PORT', 'agent reported no serial ports', { retryable: false });
      }
      const normalized = normalizeRemoteSerialDevice(first.path);
      if (!normalized.ok) {
        throw structuredError('PROTOCOL_ERROR', 'agent reported an invalid serial device path', { retryable: false });
      }
      requestedDevice = normalized.device;
      currentDevice = normalized.device;
    }

    // 5) Open the remote serial port on this WS client (ownership is tied to
    //    the WS connection, released automatically by the agent on close).
    //    Reconnect re-opens the user-requested path (so a /dev/serial/by-id
    //    alias can follow a re-plugged device) and then adopts the real path
    //    returned by the Agent for RX filtering / status (P2-BLK-01).
    const openDevice = requestedDevice || currentDevice;
    negotiatingDevice = true;
    clearEarlyData();
    let openResult;
    try {
      openResult = await sendCommand('device:serial:open', { device: openDevice, baud: baudRate }, timeouts.requestMs);
    } catch (e) {
      negotiatingDevice = false;
      clearEarlyData();
      const structured = classifyNetSerialError(e, { code: 'SERIAL_OPEN_FAILED', secrets });
      if (structured.code === 'AGENT_ERROR') {
        const nonRetryable = /not in the allowlist|invalid serial device|unsupported baud|path traversal|not a tty|invalid baud/i.test(structured.message);
        throw structuredError('SERIAL_OPEN_FAILED', structured.message, { retryable: !nonRetryable });
      }
      throw structured;
    }
    const reportedDevice = openResult && typeof openResult === 'object' && typeof openResult.device === 'string'
      ? openResult.device
      : null;
    if (reportedDevice) {
      const normalized = normalizeRemoteSerialDevice(reportedDevice);
      if (!normalized.ok) {
        negotiatingDevice = false;
        clearEarlyData();
        throw structuredError('PROTOCOL_ERROR', 'agent reported an invalid serial device path', { retryable: false });
      }
      currentDevice = normalized.device;
    } else if (!currentDevice) {
      currentDevice = openDevice;
    }
    negotiatingDevice = false;
    flushEarlyData();
  }

  function isSessionLostAgentError(message) {
    return /serial port not open|port is not open|not open|owned by another|closed during write|device disconnected|no such device|input\/output error/i.test(String(message || ''));
  }

  function startWrite(data) {
    if (state !== NET_SERIAL_STATES.READY || !ws || ws.readyState !== 1) {
      throw structuredError('NOT_CONNECTED', 'agent serial transport is not ready', { retryable: true });
    }
    const buf = toBuffer(data);
    if (buf.length === 0) return Promise.resolve();
    if (buf.length > limits.maxWriteBytes) {
      throw structuredError('PAYLOAD_TOO_LARGE', `serial write exceeds ${limits.maxWriteBytes} bytes`, { retryable: false });
    }
    const buffered = typeof ws.bufferedAmount === 'number' ? ws.bufferedAmount : 0;
    if (pendingWrites >= limits.maxPendingWrites || buffered > limits.maxBufferedBytes) {
      throw structuredError('BACKPRESSURE', 'agent connection is backpressured; retry later', { retryable: true });
    }
    const gen = socketGeneration;
    pendingWrites += 1;
    return sendCommand('device:serial:write', { data: buf.toString('base64') }, timeouts.writeTimeoutMs).then(
      () => { pendingWrites = Math.max(0, pendingWrites - 1); },
      (err) => {
        pendingWrites = Math.max(0, pendingWrites - 1);
        const structured = classifyNetSerialError(err, { code: 'WRITE_FAILED', secrets });
        if (structured.code === 'AGENT_ERROR' && isSessionLostAgentError(structured.message)) {
          // P2-BLK-02: an Agent session that vanished without a close event
          // (idle/TTL/hot-unplug) is treated as a lost connection so the
          // transport reconnects and re-opens the serial port.
          handleDisconnect(gen, structuredError('SERIAL_CLOSED', structured.message, { retryable: true }));
        }
        throw structured;
      },
    );
  }

  const transport = {
    kind: 'agent',
    endpoint: check.endpoint,
    host: check.host,
    port,
    baudRate,
    get device() { return currentDevice || null; },
    get state() { return state; },
    get isOpen() { return state === NET_SERIAL_STATES.READY && !!ws && ws.readyState === 1; },
    getStatus,

    open() {
      if (state === NET_SERIAL_STATES.READY && ws && ws.readyState === 1) return Promise.resolve();
      if (state === NET_SERIAL_STATES.CONNECTING && connectPromise) return connectPromise;
      manualClose = false;
      closeEmitted = false;
      if (retryTimer) {
        clearTimeout(retryTimer);
        retryTimer = null;
      }
      attempt = 0;
      nextRetryMs = null;
      lastError = null;
      state = NET_SERIAL_STATES.CONNECTING;
      emitState();
      connectPromise = (async () => {
        try {
          await connectOnce();
          if (manualClose) {
            cleanupSocket();
            throw structuredError('CLOSED', 'connection closed during open', { retryable: false });
          }
          state = NET_SERIAL_STATES.READY;
          attempt = 0;
          nextRetryMs = null;
          lastError = null;
          startHeartbeat(socketGeneration);
          emitState();
          return;
        } catch (e) {
          const structured = classifyNetSerialError(e, { code: 'NETWORK_ERROR', secrets });
          if (manualClose || state === NET_SERIAL_STATES.CLOSED) {
            cleanupSocket();
            rejectPending(structuredError('DISCONNECTED', 'agent connection closed', { retryable: false }));
            throw structuredError('CLOSED', 'connection closed during open', { retryable: false });
          }
          cleanupSocket();
          rejectPending(structuredError('DISCONNECTED', 'agent connection failed', { retryable: true }));
          lastError = structured;
          state = NET_SERIAL_STATES.ERROR;
          nextRetryMs = null;
          emitState();
          emitError(structured);
          emitCloseOnce(true);
          throw structured;
        } finally {
          connectPromise = null;
        }
      })();
      return connectPromise;
    },

    write(data, cb) {
      let promise;
      try {
        promise = startWrite(data);
      } catch (err) {
        if (typeof cb === 'function') { try { cb(err); } catch (e) { /* ignore */ } return false; }
        throw err;
      }
      promise.then(
        () => { if (typeof cb === 'function') { try { cb(null); } catch (e) { /* ignore */ } } },
        (err) => {
          const structured = classifyNetSerialError(err, { code: 'WRITE_FAILED', secrets });
          if (typeof cb === 'function') { try { cb(structured); } catch (e) { /* ignore */ } }
          else if (structured.code !== 'DISCONNECTED' && structured.code !== 'SERIAL_CLOSED') emitError(structured);
        },
      );
      return true;
    },

    /** Awaitable write for API surfaces: resolves on Agent ack, rejects on failure. */
    async writeAsync(data) {
      await startWrite(data);
      return true;
    },

    close(cb) {
      return new Promise((resolve) => {
        let settled = false;
        const done = () => {
          if (settled) return;
          settled = true;
          if (typeof cb === 'function') { try { cb(); } catch (e) { /* ignore */ } }
          resolve();
        };
        manualClose = true;
        if (retryTimer) {
          clearTimeout(retryTimer);
          retryTimer = null;
        }
        nextRetryMs = null;
        attempt = 0;
        socketGeneration += 1;
        if (abortHttp) {
          const abort = abortHttp;
          abortHttp = null;
          try { abort(); } catch (e) { /* ignore */ }
        }
        if (abortHandshake) {
          const abort = abortHandshake;
          abortHandshake = null;
          try { abort(structuredError('CLOSED', 'connection closed during open', { retryable: false })); } catch (e) { /* ignore */ }
        }
        stopHeartbeat();
        rejectPending(structuredError('CLOSED', 'agent connection closed', { retryable: false }));
        cleanupSocket();
        const wasClosed = state === NET_SERIAL_STATES.CLOSED;
        state = NET_SERIAL_STATES.CLOSED;
        lastError = null;
        emitState();
        if (!wasClosed) emitCloseOnce(false);
        done();
      });
    },

    on(event, fn) { emitter.on(event, fn); return transport; },
    once(event, fn) { emitter.once(event, fn); return transport; },
    off(event, fn) { emitter.off(event, fn); return transport; },
    removeAllListeners(event) { emitter.removeAllListeners(event); return transport; },
  };
  return transport;
}

module.exports = {
  NET_SERIAL_STATES,
  DEFAULT_AGENT_PORT,
  DEFAULT_TIMEOUTS,
  DEFAULT_LIMITS,
  DEFAULT_RECONNECT,
  normalizeReconnectOptions,
  computeReconnectDelay,
  normalizeNetSerialLimits,
  normalizeTimeouts,
  normalizeRemoteSerialDevice,
  isValidTokenString,
  classifyNetSerialError,
  structuredError,
  buildAgentConnectionConfig,
  agentHttpRequest,
  decodeBase64Strict,
  sameDevicePath,
  createDeviceAgentTransport,
};
