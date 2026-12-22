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

const SERIAL_TRANSPORTS = new Set(['local', 'tcp']);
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
    return { ok: false, error: 'serial connect parameters required' };
  }

  const connId = typeof raw.connId === 'string' && raw.connId.trim() ? raw.connId : null;
  const transportRaw = raw.transport;
  const transport = (transportRaw === undefined || transportRaw === null || transportRaw === '')
    ? 'local'
    : String(transportRaw).trim().toLowerCase();
  if (!SERIAL_TRANSPORTS.has(transport)) {
    return { ok: false, error: 'unsupported serial transport: ' + String(transportRaw) };
  }
  const baudRate = raw.baudRate;
  const allowProbe = raw.allowProbe === true;

  if (transport === 'local') {
    const port = raw.port;
    if (!isValidSerialPort(port)) return { ok: false, error: 'invalid serial port' };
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
      target: null,
    };
  }

  // Network transport (tcp): only tailnet peers / 100.64.0.0/10 / *.ts.net.
  let host = raw.host;
  let tcpPort = raw.tcpPort !== undefined ? raw.tcpPort : raw.portNumber;
  if ((host === undefined || host === null || host === '') && typeof raw.port === 'string') {
    const parsed = parseHostPortEndpoint(raw.port);
    if (parsed) {
      host = parsed.host;
      if (tcpPort === undefined || tcpPort === null || tcpPort === '') tcpPort = parsed.port;
    }
  }
  const policy = opts.policy && typeof opts.policy === 'object' ? opts.policy : {};
  const check = validateTailnetTarget(host, tcpPort, policy);
  if (!check.allowed) return { ok: false, error: check.error || 'target not allowed', reason: check.reason };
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
 */
function createTcpSerialTransport(options = {}) {
  const { host, port, policy = {}, connect, timeoutMs = 10000, localAddress, lookup } = options;
  const check = validateTailnetTarget(host, port, policy);
  if (!check.allowed) {
    const err = new Error(check.error || 'target not allowed');
    err.code = 'TAILNET_TARGET_REJECTED';
    err.reason = check.reason;
    throw err;
  }
  const connectFn = typeof connect === 'function'
    ? connect
    : (opts) => net.connect(opts);
  const emitter = new EventEmitter();
  let socket = null;
  let state = 'idle'; // idle | connecting | open | closed

  const transport = {
    kind: 'tcp',
    endpoint: check.endpoint,
    host: check.host,
    port: check.port,
    target: check,
    get isOpen() { return !!socket && !socket.destroyed && state === 'open'; },
    open() {
      if (state === 'open') return Promise.resolve();
      if (state === 'connecting') return Promise.reject(new Error('serial transport already connecting'));
      state = 'connecting';
      return (async () => {
        // F0-09: resolve MagicDNS once and validate every resolved address;
        // pin the validated IP for the actual connection (no DNS rebinding).
        let target;
        try {
          target = await resolveTailnetTarget(host, port, { ...policy, lookup });
        } catch (e) {
          state = 'closed';
          throw e;
        }
        if (!target.allowed) {
          state = 'closed';
          const err = new Error(target.error || 'target not allowed');
          err.code = 'TAILNET_TARGET_REJECTED';
          err.reason = target.reason;
          throw err;
        }
        transport.target = target;
        return await new Promise((resolve, reject) => {
          let settled = false;
          let timer = null;
          const finish = (err) => {
            if (settled) return;
            settled = true;
            if (timer) clearTimeout(timer);
            if (err) {
              state = 'closed';
              reject(err);
            } else {
              state = 'open';
              resolve();
            }
          };
          timer = setTimeout(() => {
            try { if (socket) socket.destroy(); } catch (e) { /* ignore */ }
            finish(new Error('serial connection timeout'));
          }, timeoutMs);
          try {
            const connectOpts = { host: target.connectHost, port: target.port };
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
          socket.once('connect', () => finish(null));
          socket.once('error', (e) => {
            if (!settled) {
              finish(e);
            } else if (emitter.listenerCount('error') > 0) {
              emitter.emit('error', e);
            }
          });
          socket.on('data', (chunk) => emitter.emit('data', chunk));
          socket.on('close', (hadError) => {
            state = 'closed';
            emitter.emit('close', !!hadError);
          });
        });
      })();
    },
    write(data, cb) {
      if (!transport.isOpen) throw new Error('serial transport is not open');
      return socket.write(data, cb);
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
        if (!socket || socket.destroyed) {
          state = 'closed';
          done();
          return;
        }
        const timer = setTimeout(() => {
          try { socket.destroy(); } catch (e) { /* ignore */ }
          done();
        }, 1000);
        socket.once('close', () => { clearTimeout(timer); done(); });
        try {
          if (typeof socket.end === 'function') socket.end();
          else socket.destroy();
        } catch (e) {
          clearTimeout(timer);
          try { socket.destroy(); } catch (e2) { /* ignore */ }
          done();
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
  isAutoBaud,
  resolveNetworkBaud,
  normalizeSerialConnectRequest,
  createLocalSerialTransport,
  createTcpSerialTransport,
};
