/**
 * Unified serial transport adapters (F-01).
 *
 * Application code (main.cjs) talks to a transport through one interface:
 *   kind, endpoint, isOpen (getter), open(), write(data[, cb]), close([cb]),
 *   on/once/off/removeAllListeners for 'data' | 'error' | 'close'.
 *
 * Two adapters isolate the underlying implementations:
 *   - local: SerialPort (serialport native module) via createLocalSerialTransport
 *   - tcp:   net.Socket via createTcpSerialTransport (tailnet policy enforced)
 *
 * The legacy local serial path keeps its zombie-handle bookkeeping on
 * transport.raw, so both transports expose the same event/write/close/isOpen
 * surface without leaking SerialPort specifics into the network path.
 *
 * Pure CJS, no Electron imports; injectable constructors/sockets for tests.
 */
'use strict';

const net = require('net');
const { EventEmitter } = require('events');
const { isValidSerialPort } = require('./utils.cjs');
const { validateTailnetTarget, resolveTailnetTarget } = require('./tailnet-policy.cjs');
const {
  NET_SERIAL_STATES,
  DEFAULT_AGENT_PORT,
  createDeviceAgentTransport,
  normalizeRemoteSerialDevice,
  isValidTokenString,
  normalizeReconnectOptions,
  computeReconnectDelay,
  normalizeNetSerialLimits,
  classifyNetSerialError,
  structuredError,
} = require('./net-serial.cjs');

const SERIAL_TRANSPORTS = new Set(['local', 'tcp', 'agent']);
const DEFAULT_NETWORK_BAUD = 115200;

function isAutoBaud(baudRate) {
  if (baudRate === undefined || baudRate === null || baudRate === '') return true;
  const raw = typeof baudRate === 'string' ? baudRate.trim() : baudRate;
  return /^auto$/i.test(String(raw)) || String(raw) === '自动';
}

/** Network transports never run local SerialPort baud probing. */
function resolveNetworkBaud(baudRate) {
  if (isAutoBaud(baudRate)) return DEFAULT_NETWORK_BAUD;
  const n = parseInt(baudRate, 10);
  return Number.isFinite(n) && n > 0 ? n : DEFAULT_NETWORK_BAUD;
}

function parseHostPortEndpoint(endpoint) {
  if (typeof endpoint !== 'string' || !endpoint) return null;
  const idx = endpoint.lastIndexOf(':');
  if (idx <= 0 || idx === endpoint.length - 1) return null;
  const host = endpoint.slice(0, idx);
  const port = endpoint.slice(idx + 1);
  if (!/^\d+$/.test(port)) return null;
  return { host, port: Number(port) };
}

/**
 * Normalize serial:connect payloads from all four entry points.
 *
 * Backward compatible: legacy {connId, port, baudRate} (and positional
 * [connId, port, baudRate] / [{connId, port, baudRate}]) default to
 * transport:'local'. Network requests use {transport:'tcp', host, tcpPort}
 * (or port:'host:port') and must pass the tailnet target policy.
 */
function normalizeSerialConnectRequest(params, opts = {}) {
  let raw;
  if (Array.isArray(params)) {
    if (params.length === 1 && params[0] && typeof params[0] === 'object' && !Array.isArray(params[0])) {
      raw = { ...params[0] };
    } else {
      const [connId, port, baudRate] = params;
      if (connId && typeof connId === 'object' && !Array.isArray(connId)) raw = { ...connId };
      else raw = { connId, port, baudRate };
    }
  } else if (params && typeof params === 'object') {
    raw = { ...params };
  } else {
    return { ok: false, code: 'INVALID_REQUEST', error: 'serial connect parameters required' };
  }

  const connId = typeof raw.connId === 'string' && raw.connId.trim() ? raw.connId : null;
  const transportRaw = raw.transport;
  const transport = (transportRaw === undefined || transportRaw === null || transportRaw === '')
    ? 'local'
    : String(transportRaw).trim().toLowerCase();
  if (!SERIAL_TRANSPORTS.has(transport)) {
    return { ok: false, code: 'UNSUPPORTED_TRANSPORT', error: 'unsupported serial transport: ' + String(transportRaw) };
  }
  const baudRate = raw.baudRate;
  const allowProbe = raw.allowProbe === true;

  if (transport === 'local') {
    const port = raw.port;
    if (!isValidSerialPort(port)) return { ok: false, code: 'INVALID_PORT', error: 'invalid serial port' };
    return {
      ok: true,
      transport: 'local',
      connId,
      port,
      portPath: port,
      displayPort: port,
      host: null,
      tcpPort: null,
      baudRate,
      allowProbe,
      // Optional USB physical-port binding (locationID / adapter label) for
      // path-drift detection. Legacy callers omit these fields.
      serialLocationId: raw.serialLocationId !== undefined ? raw.serialLocationId
        : (raw.serialUsbLocationId !== undefined ? raw.serialUsbLocationId : raw.locationId),
      serialAdapterLabel: raw.serialAdapterLabel !== undefined ? raw.serialAdapterLabel : raw.adapterLabel,
      allowDrift: raw.allowDrift === true,
      target: null,
    };
  }

  // Network transports (tcp / agent): only tailnet peers / 100.64.0.0/10 / *.ts.net.
  let host = raw.host;
  let tcpPort = raw.tcpPort !== undefined ? raw.tcpPort : raw.portNumber;
  let device = raw.device !== undefined ? raw.device
    : (raw.serialDevice !== undefined ? raw.serialDevice : raw.remoteDevice);
  if ((host === undefined || host === null || host === '') && typeof raw.endpoint === 'string') {
    const parsed = parseHostPortEndpoint(raw.endpoint);
    if (parsed) {
      host = parsed.host;
      if (tcpPort === undefined || tcpPort === null || tcpPort === '') tcpPort = parsed.port;
    }
  }
  if (typeof raw.port === 'string') {
    if (transport === 'agent' && raw.port.startsWith('/dev/') && (device === undefined || device === null || device === '')) {
      device = raw.port;
    } else if (host === undefined || host === null || host === '' || tcpPort === undefined || tcpPort === null || tcpPort === '') {
      const parsed = parseHostPortEndpoint(raw.port);
      if (parsed) {
        if (host === undefined || host === null || host === '') host = parsed.host;
        if (tcpPort === undefined || tcpPort === null || tcpPort === '') tcpPort = parsed.port;
      }
    }
  }
  if (transport === 'agent' && (tcpPort === undefined || tcpPort === null || tcpPort === '')) {
    tcpPort = DEFAULT_AGENT_PORT;
  }
  const policy = opts.policy && typeof opts.policy === 'object' ? opts.policy : {};
  const check = validateTailnetTarget(host, tcpPort, policy);
  if (!check.allowed) {
    return {
      ok: false,
      code: check.reason === 'invalid-port' ? 'INVALID_PORT' : 'TAILNET_TARGET_REJECTED',
      error: check.error || 'target not allowed',
      reason: check.reason,
    };
  }
  if (transport === 'tcp') {
    return {
      ok: true,
      transport: 'tcp',
      connId,
      port: check.endpoint,
      portPath: check.endpoint,
      displayPort: check.endpoint,
      host: check.host,
      tcpPort: check.port,
      baudRate,
      allowProbe,
      target: check,
      reconnect: raw.reconnect,
    };
  }
  // Device Agent transport: remote serial device + optional token/TLS.
  const deviceCheck = normalizeRemoteSerialDevice(device);
  if (!deviceCheck.ok) return { ok: false, code: 'INVALID_DEVICE', error: deviceCheck.error };
  if (!isValidTokenString(raw.token)) return { ok: false, code: 'INVALID_TOKEN', error: 'invalid token' };
  let tls = false;
  if (raw.tls === true) tls = true;
  else if (raw.tls && typeof raw.tls === 'object') {
    const out = {};
    for (const key of ['ca', 'cert', 'key', 'rejectUnauthorized', 'servername', 'minVersion', 'ciphers', 'pfx', 'passphrase']) {
      if (raw.tls[key] !== undefined) out[key] = raw.tls[key];
    }
    tls = out;
  }
  const token = typeof raw.token === 'string' && raw.token ? raw.token : undefined;
  return {
    ok: true,
    transport: 'agent',
    connId,
    port: check.endpoint,
    portPath: check.endpoint,
    displayPort: check.endpoint,
    host: check.host,
    tcpPort: check.port,
    baudRate,
    allowProbe,
    target: check,
    device: deviceCheck.device,
    token,
    hasToken: !!token,
    tls,
    reconnect: raw.reconnect,
  };
}

/** Wrap a SerialPort instance behind the unified transport interface. */
function createLocalSerialTransport(options = {}) {
  const { path: portPath, baudRate, SerialPortCtor, autoOpen = true } = options;
  if (!isValidSerialPort(portPath)) throw new Error('invalid serial port');
  const SerialPort = SerialPortCtor || require('serialport').SerialPort;
  const raw = new SerialPort({
    path: portPath,
    baudRate: parseInt(baudRate, 10) || DEFAULT_NETWORK_BAUD,
    dataBits: 8,
    parity: 'none',
    stopBits: 1,
    autoOpen,
    // OS-level exclusivity: flock(LOCK_EX|LOCK_NB) on POSIX / exclusive open on Windows.
    lock: options.lock !== false,
  });
  const emitter = new EventEmitter();
  raw.on('open', () => emitter.emit('open'));
  raw.on('data', (d) => emitter.emit('data', d));
  raw.on('error', (e) => { if (emitter.listenerCount('error') > 0) emitter.emit('error', e); });
  raw.on('close', (hadError) => emitter.emit('close', hadError));

  const transport = {
    kind: 'local',
    endpoint: portPath,
    portPath,
    raw,
    get isOpen() { return !!raw.isOpen; },
    open() {
      return new Promise((resolve, reject) => {
        if (raw.isOpen) return resolve();
        try {
          raw.open((err) => (err ? reject(err) : resolve()));
        } catch (e) { reject(e); }
      });
    },
    write(data, cb) { return raw.write(data, cb); },
    close(cb) {
      return new Promise((resolve) => {
        let settled = false;
        const done = (err) => {
          if (settled) return;
          settled = true;
          if (typeof cb === 'function') { try { cb(err); } catch (e) { /* ignore */ } }
          resolve(err || null);
        };
        try {
          if (typeof raw.close === 'function') raw.close(done);
          else done(null);
        } catch (e) { done(e); }
      });
    },
    on(event, fn) { emitter.on(event, fn); return transport; },
    once(event, fn) { emitter.once(event, fn); return transport; },
    off(event, fn) { emitter.off(event, fn); return transport; },
    removeAllListeners(event) { emitter.removeAllListeners(event); return transport; },
  };
  return transport;
}

/**
 * TCP transport over Node net.Socket. The tailnet target policy is enforced
 * BEFORE any socket is created; there is no probing/scanning.
 *
 * State machine: idle -> connecting -> ready -> reconnecting -> closed/error.
 * Heartbeat for raw TCP is OS-level keepalive only (never injects bytes into
 * the serial stream); unexpected close triggers exponential-backoff reconnect.
 */
function createTcpSerialTransport(options = {}) {
  const {
    host, port, policy = {}, connect, timeoutMs = 10000, localAddress, lookup,
    reconnect, limits: limitsOpt,
  } = options;
  const check = validateTailnetTarget(host, port, policy);
  if (!check.allowed) {
    const err = structuredError('TAILNET_TARGET_REJECTED', check.error || 'target not allowed', {
      retryable: false,
      reason: check.reason,
    });
    err.reason = check.reason;
    throw err;
  }
  const connectFn = typeof connect === 'function'
    ? connect
    : (opts) => net.connect(opts);
  const reconnectOpts = normalizeReconnectOptions(reconnect);
  const limits = normalizeNetSerialLimits(limitsOpt);
  const emitter = new EventEmitter();
  let socket = null;
  let state = NET_SERIAL_STATES.IDLE;
  let generation = 0;
  let target = check;
  let attempt = 0;
  let nextRetryMs = null;
  let retryTimer = null;
  let connectPromise = null;
  let abortHandshake = null;
  let manualClose = false;
  let closeEmitted = false;
  let lastError = null;

  function getStatus() {
    return {
      transport: 'tcp',
      state,
      endpoint: (target && target.endpoint) || check.endpoint,
      host: check.host,
      port: check.port,
      isOpen: state === NET_SERIAL_STATES.READY && !!socket && !socket.destroyed,
      attempt,
      nextRetryMs,
      reconnectEnabled: reconnectOpts.enabled,
      lastError: lastError
        ? { code: lastError.code || 'ERROR', message: lastError.message, retryable: !!lastError.retryable }
        : null,
    };
  }

  function emitState() {
    const status = getStatus();
    if (emitter.listenerCount('state') > 0) {
      try { emitter.emit('state', status); } catch (e) { /* ignore */ }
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

  function cleanupSocket() {
    const old = socket;
    socket = null;
    if (old) {
      try {
        if (!old.destroyed && typeof old.destroy === 'function') old.destroy();
      } catch (e) { /* ignore */ }
    }
  }

  function terminalError(err) {
    lastError = classifyNetSerialError(err, { code: 'NETWORK_ERROR' });
    state = NET_SERIAL_STATES.ERROR;
    nextRetryMs = null;
    emitState();
    emitError(lastError);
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
    const structured = classifyNetSerialError(causeErr, { code: 'NETWORK_ERROR' });
    lastError = structured;
    if (!reconnectOpts.enabled || !structured.retryable) {
      terminalClosed(structured);
      return;
    }
    if (attempt >= reconnectOpts.maxAttempts) {
      const exhausted = structuredError('MAX_RETRIES', `reconnect failed after ${attempt} attempt(s): ${structured.message}`, { retryable: false });
      exhausted.reason = structured.code;
      terminalError(exhausted);
      return;
    }
    attempt += 1;
    const delay = computeReconnectDelay(attempt, reconnectOpts);
    nextRetryMs = delay;
    state = NET_SERIAL_STATES.RECONNECTING;
    emitState();
    if (retryTimer) clearTimeout(retryTimer);
    retryTimer = setTimeout(async () => {
      retryTimer = null;
      if (manualClose) return;
      try {
        await connectOnce();
        if (manualClose) { cleanupSocket(); return; }
        attempt = 0;
        nextRetryMs = null;
        lastError = null;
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
    if (gen !== generation) return;
    generation += 1;
    cleanupSocket();
    if (manualClose) {
      state = NET_SERIAL_STATES.CLOSED;
      nextRetryMs = null;
      emitState();
      emitCloseOnce(false);
      return;
    }
    if (state === NET_SERIAL_STATES.CLOSED || state === NET_SERIAL_STATES.ERROR) return;
    if (state === NET_SERIAL_STATES.READY) {
      scheduleRetry(causeErr || structuredError('NETWORK_ERROR', 'serial connection closed', { retryable: true }));
    }
  }

  async function connectOnce() {
    const gen = ++generation;
    let resolved;
    try {
      resolved = await resolveTailnetTarget(host, port, { ...policy, ...(lookup ? { lookup } : {}) });
    } catch (e) {
      throw classifyNetSerialError(e, { code: 'DNS_ERROR' });
    }
    if (manualClose) throw structuredError('CLOSED', 'connection closed during open', { retryable: false });
    if (!resolved || !resolved.allowed) {
      const err = structuredError('TAILNET_TARGET_REJECTED', (resolved && resolved.error) || 'target not allowed', {
        retryable: false,
        reason: resolved && resolved.reason,
      });
      err.reason = resolved && resolved.reason;
      throw err;
    }
    target = resolved;
    return await new Promise((resolve, reject) => {
      let settled = false;
      let timer = null;
      const finish = (err) => {
        if (settled) return;
        settled = true;
        if (timer) clearTimeout(timer);
        if (abortHandshake === abortThis) abortHandshake = null;
        if (err) reject(classifyNetSerialError(err, { code: 'NETWORK_ERROR' }));
        else resolve();
      };
      const abortThis = (err) => finish(err);
      abortHandshake = abortThis;
      timer = setTimeout(() => {
        try { if (socket) socket.destroy(); } catch (e) { /* ignore */ }
        finish(structuredError('CONNECT_TIMEOUT', 'serial connection timeout', { retryable: true }));
      }, timeoutMs);
      if (typeof timer.unref === 'function') timer.unref();
      try {
        const connectOpts = { host: resolved.connectHost, port: resolved.port };
        if (localAddress) connectOpts.localAddress = localAddress;
        socket = connectFn(connectOpts);
      } catch (e) {
        finish(e);
        return;
      }
      if (socket && typeof socket.setNoDelay === 'function') {
        try { socket.setNoDelay(true); } catch (e) { /* ignore */ }
      }
      if (socket && typeof socket.setKeepAlive === 'function') {
        try { socket.setKeepAlive(true, 30000); } catch (e) { /* ignore */ }
      }
      socket.once('connect', () => {
        if (gen !== generation) return;
        finish(null);
      });
      socket.on('error', (e) => {
        if (gen !== generation) return;
        const err = classifyNetSerialError(e, { code: 'NETWORK_ERROR' });
        if (!settled) finish(err);
        else handleDisconnect(gen, err);
      });
      socket.on('data', (chunk) => {
        if (gen !== generation) return;
        if (emitter.listenerCount('data') > 0) emitter.emit('data', chunk);
      });
      socket.on('close', () => {
        if (gen !== generation) return;
        const err = structuredError('NETWORK_ERROR', 'serial connection closed', { retryable: true });
        if (!settled) finish(err);
        else handleDisconnect(gen, err);
      });
    });
  }

  const transport = {
    kind: 'tcp',
    endpoint: check.endpoint,
    host: check.host,
    port: check.port,
    get target() { return target; },
    get state() { return state; },
    get isOpen() { return state === NET_SERIAL_STATES.READY && !!socket && !socket.destroyed; },
    getStatus,
    open() {
      if (state === NET_SERIAL_STATES.READY && socket && !socket.destroyed) return Promise.resolve();
      if (state === NET_SERIAL_STATES.CONNECTING && connectPromise) return connectPromise;
      manualClose = false;
      closeEmitted = false;
      if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; }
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
          emitState();
        } catch (e) {
          const structured = classifyNetSerialError(e, { code: 'NETWORK_ERROR' });
          if (manualClose || state === NET_SERIAL_STATES.CLOSED) {
            generation += 1;
            cleanupSocket();
            throw structuredError('CLOSED', 'connection closed during open', { retryable: false });
          }
          generation += 1;
          cleanupSocket();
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
      if (state !== NET_SERIAL_STATES.READY || !socket || socket.destroyed) {
        const err = structuredError('NOT_CONNECTED', 'serial transport is not open', { retryable: true });
        if (typeof cb === 'function') { try { cb(err); } catch (e) { /* ignore */ } return false; }
        throw err;
      }
      const size = typeof data === 'string' ? Buffer.byteLength(data, 'utf8') : (data && data.length) || 0;
      if (size > limits.maxWriteBytes) {
        const err = structuredError('PAYLOAD_TOO_LARGE', `serial write exceeds ${limits.maxWriteBytes} bytes`, { retryable: false });
        if (typeof cb === 'function') { try { cb(err); } catch (e) { /* ignore */ } return false; }
        throw err;
      }
      const buffered = typeof socket.writableLength === 'number' ? socket.writableLength : 0;
      if (buffered > limits.maxBufferedBytes) {
        const err = structuredError('BACKPRESSURE', 'serial connection is backpressured; retry later', { retryable: true });
        if (typeof cb === 'function') { try { cb(err); } catch (e) { /* ignore */ } return false; }
        throw err;
      }
      return socket.write(data, cb);
    },
    writeAsync(data) {
      return new Promise((resolve, reject) => {
        try {
          transport.write(data, (err) => {
            if (err) reject(classifyNetSerialError(err, { code: 'WRITE_FAILED' }));
            else resolve(true);
          });
        } catch (e) {
          reject(classifyNetSerialError(e, { code: 'WRITE_FAILED' }));
        }
      });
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
        if (retryTimer) { clearTimeout(retryTimer); retryTimer = null; }
        nextRetryMs = null;
        attempt = 0;
        if (abortHandshake) {
          const abort = abortHandshake;
          abortHandshake = null;
          try { abort(structuredError('CLOSED', 'connection closed during open', { retryable: false })); } catch (e) { /* ignore */ }
        }
        const s = socket;
        const finishClose = () => {
          const prevState = state;
          socket = null;
          state = NET_SERIAL_STATES.CLOSED;
          lastError = null;
          if (prevState !== NET_SERIAL_STATES.CLOSED) emitState();
          emitCloseOnce(false);
          done();
        };
        if (!s || s.destroyed) {
          generation += 1;
          finishClose();
          return;
        }
        const timer = setTimeout(() => {
          try { s.destroy(); } catch (e) { /* ignore */ }
          generation += 1;
          finishClose();
        }, 1000);
        if (typeof timer.unref === 'function') timer.unref();
        s.once('close', () => {
          clearTimeout(timer);
          finishClose();
        });
        try {
          if (typeof s.end === 'function') s.end();
          else s.destroy();
        } catch (e) {
          clearTimeout(timer);
          try { s.destroy(); } catch (e2) { /* ignore */ }
          generation += 1;
          finishClose();
        }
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
  SERIAL_TRANSPORTS,
  DEFAULT_NETWORK_BAUD,
  DEFAULT_AGENT_PORT,
  isAutoBaud,
  resolveNetworkBaud,
  normalizeSerialConnectRequest,
  createLocalSerialTransport,
  createTcpSerialTransport,
  createAgentSerialTransport: createDeviceAgentTransport,
};
