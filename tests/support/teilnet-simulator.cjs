#!/usr/bin/env node
/**
 * Loopback TCP / RFC2217 serial simulator for SeeleLink tailnet serial tests.
 *
 * Test-only support code: production modules must never require this file.
 * Independent wire-protocol implementation (does NOT reuse production codecs)
 * so symmetric encoder/decoder bugs cannot hide each other.
 *
 * Built-ins only (`net`), zero new dependencies. Binds 127.0.0.1 by default
 * and uses port 0 for automated tests; non-loopback binds are rejected.
 *
 * Modes:
 *   raw      transparent 8-bit byte stream (no Telnet negotiation)
 *   rfc2217 Telnet IAC + COM-PORT-OPTION (44) with RFC 2217 subnegotiation
 *
 * Profiles: echo, line, silent, binary, flaky, modem
 *
 * Fault injection (explicit options or device methods):
 *   - outbound fragmentation / coalescing / slow writes / paused writes
 *   - inbound fragmentation
 *   - handshake anomalies: silent / delay / reject / malformed / drop-early
 *   - FIN / RST / half-open / pause reading (backpressure) / flap
 *   - stop & restart (ECONNREFUSED) and port change
 *   - malformed/oversize SB and negotiation flood from the client side
 */
'use strict';

const net = require('net');
const {
  PROFILE_NAMES,
  deterministicPattern,
  createSerialProfile,
} = require('./serial-profiles.cjs');

const IAC = 255;
const DONT = 254;
const DO = 253;
const WONT = 252;
const WILL = 251;
const SB = 250;
const SE = 240;
const COM_PORT_OPTION = 44;
const BINARY_OPTION = 0;

const SUB = Object.freeze({
  SET_BAUDRATE: 1,
  SET_DATASIZE: 2,
  SET_PARITY: 3,
  SET_STOPSIZE: 4,
  SET_CONTROL: 5,
  NOTIFY_LINESTATE: 6,
  NOTIFY_MODEMSTATE: 7,
  FLOWCONTROL_SUSPEND: 8,
  FLOWCONTROL_RESUME: 9,
  SET_LINESTATE_MASK: 10,
  SET_MODEMSTATE_MASK: 11,
  PURGE_DATA: 12,
});

const SUB_NAMES = Object.freeze({
  1: 'baudrate',
  2: 'datasize',
  3: 'parity',
  4: 'stopsize',
  5: 'control',
  6: 'notify-linestate',
  7: 'notify-modemstate',
  8: 'flowcontrol-suspend',
  9: 'flowcontrol-resume',
  10: 'linestate-mask',
  11: 'modemstate-mask',
  12: 'purge-data',
});

const SUB_VALUE_LEN = Object.freeze({
  1: 4,
  2: 1,
  3: 1,
  4: 1,
  5: 1,
  6: 1,
  7: 1,
  8: 0,
  9: 0,
  10: 1,
  11: 1,
  12: 1,
});

const PARITY_NAMES = Object.freeze({ 1: 'none', 2: 'odd', 3: 'even', 4: 'mark', 5: 'space' });
const DEFAULT_SUPPORTED_BAUDS = Object.freeze([9600, 19200, 38400, 57600, 115200, 230400, 460800, 921600]);
const DEFAULT_MAX_SUBOPTION = 1024;

const NEG_NAMES = Object.freeze({
  [WILL]: 'WILL',
  [WONT]: 'WONT',
  [DO]: 'DO',
  [DONT]: 'DONT',
});

function escapeIac(buf) {
  const input = Buffer.isBuffer(buf) ? buf : Buffer.from(buf || []);
  let count = 0;
  for (let i = 0; i < input.length; i++) if (input[i] === IAC) count++;
  if (count === 0) return input;
  const out = Buffer.alloc(input.length + count);
  let j = 0;
  for (let i = 0; i < input.length; i++) {
    out[j++] = input[i];
    if (input[i] === IAC) out[j++] = IAC;
  }
  return out;
}

function buildSuboptionFrame(sub, valueBuf) {
  const payload = Buffer.concat([Buffer.from([sub & 0xff]), valueBuf || Buffer.alloc(0)]);
  return Buffer.concat([
    Buffer.from([IAC, SB, COM_PORT_OPTION]),
    escapeIac(payload),
    Buffer.from([IAC, SE]),
  ]);
}

function resetSocket(socket) {
  if (!socket || socket.destroyed) return;
  if (socket.writableEnded) {
    try { socket.destroy(); } catch (e) { /* ignore */ }
    return;
  }
  try {
    if (typeof socket.resetAndDestroy === 'function') {
      socket.resetAndDestroy();
      return;
    }
  } catch (e) { /* fall through */ }
  try { socket.destroy(); } catch (e) { /* ignore */ }
}

function createUartState() {
  return {
    baudRate: 115200,
    dataBits: 8,
    parity: 1,
    parityName: 'none',
    stopSize: 1,
    stopBits: 1,
    flowControl: 1,
    break: false,
    dtr: true,
    rts: true,
    inboundFlow: 0,
    linestateMask: 0,
    modemstateMask: 0,
    linestate: 0,
    modemstate: 0,
    flowSuspended: false,
    purgeCount: 0,
    lastPurge: 0,
  };
}

function createTelnetParser(handlers) {
  const maxLen = Math.max(1, Number(handlers.maxSuboptionLength) || DEFAULT_MAX_SUBOPTION);
  let state = 'DATA';
  let cmd = 0;
  let sb = [];
  let data = [];

  function flushData() {
    if (data.length === 0) return;
    const buf = Buffer.from(data);
    data = [];
    handlers.onData(buf);
  }

  function feed(chunk) {
    const input = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk || []);
    for (let i = 0; i < input.length; i++) {
      const b = input[i];
      switch (state) {
        case 'DATA':
          if (b === IAC) {
            flushData();
            state = 'IAC';
          } else {
            data.push(b);
          }
          break;

        case 'IAC':
          if (b === IAC) {
            data.push(255);
            state = 'DATA';
          } else if (b === WILL || b === WONT || b === DO || b === DONT) {
            cmd = b;
            state = 'OPT';
          } else if (b === SB) {
            sb = [];
            state = 'SB';
          } else if (b === SE) {
            handlers.onProtocolError('unexpected-se', {});
            state = 'DATA';
          } else if (b >= 241 && b <= 249) {
            // NOP / GA / EL / EC / AYT / AO / IP / BRK: no data.
            state = 'DATA';
          } else {
            handlers.onProtocolError('malformed-iac', { byte: b });
            state = 'DATA';
          }
          break;

        case 'OPT':
          handlers.onNegotiation(cmd, b);
          state = 'DATA';
          break;

        case 'SB':
          if (b === IAC) {
            state = 'SB_IAC';
          } else if (sb.length < maxLen) {
            sb.push(b);
          } else {
            handlers.onProtocolError('sb-overflow', { max: maxLen });
            state = 'SB_DISCARD';
          }
          break;

        case 'SB_DISCARD':
          if (b === IAC) state = 'SB_DISCARD_IAC';
          break;

        case 'SB_DISCARD_IAC':
          if (b === SE) {
            state = 'DATA';
          } else if (b !== IAC) {
            state = 'SB_DISCARD';
          }
          break;

        case 'SB_IAC':
          if (b === SE) {
            const buf = Buffer.from(sb);
            sb = [];
            state = 'DATA';
            handlers.onSuboption(buf);
          } else if (b === IAC) {
            if (sb.length < maxLen) {
              sb.push(255);
              state = 'SB';
            } else {
              handlers.onProtocolError('sb-overflow', { max: maxLen });
              state = 'SB_DISCARD';
            }
          } else {
            handlers.onProtocolError('malformed-sb', { byte: b });
            state = 'SB_DISCARD';
          }
          break;

        default:
          state = 'DATA';
          break;
      }
    }
    flushData();
  }

  return { feed };
}

function validateLoopbackHost(host) {
  const h = String(host || '127.0.0.1');
  if (h !== '127.0.0.1' && h !== '::1' && h !== 'localhost') {
    throw new Error(`teilnet simulator binds loopback only (got ${h})`);
  }
  return h === 'localhost' ? '127.0.0.1' : h;
}

function waitUntil(predicate, timeoutMs = 300) {
  const deadline = Date.now() + timeoutMs;
  return new Promise((resolve) => {
    const check = () => {
      if (predicate() || Date.now() >= deadline) return resolve();
      setTimeout(check, 5);
    };
    check();
  });
}

async function createTeilNetSimulator(options = {}) {
  const mode = String(options.mode || 'raw').toLowerCase();
  if (mode !== 'raw' && mode !== 'rfc2217') {
    throw new Error(`unsupported simulator mode: ${options.mode}`);
  }
  const host = validateLoopbackHost(options.host);
  const deviceConfigs = Array.isArray(options.devices) && options.devices.length > 0
    ? options.devices
    : [{ profile: options.profile || 'echo' }];
  const simSockets = new Set();
  let closed = false;
  let closePromise = null;

  const devices = deviceConfigs.map((cfg, index) => createDevice({
    mode,
    host,
    index,
    config: cfg || {},
    simSockets,
    topPort: index === 0 && options.port !== undefined ? options.port : (cfg && cfg.port),
    supportedBauds: cfg && cfg.supportedBauds ? cfg.supportedBauds : options.supportedBauds,
    maxSuboptionLength: cfg && cfg.maxSuboptionLength ? cfg.maxSuboptionLength : options.maxSuboptionLength,
  }));

  for (const device of devices) {
    await device.start();
  }

  const simulator = {
    mode,
    host,
    devices,
    device(index = 0) {
      const d = devices[index];
      if (!d) throw new Error(`no simulator device at index ${index}`);
      return d;
    },
    get port() { return devices[0] ? devices[0].port : 0; },
    stats() {
      return {
        mode,
        host,
        activeConnections: devices.reduce((n, d) => n + d.sockets.size, 0),
        connections: devices.reduce((n, d) => n + d.stats.connections, 0),
        bytesIn: devices.reduce((n, d) => n + d.stats.bytesIn, 0),
        bytesOut: devices.reduce((n, d) => n + d.stats.bytesOut, 0),
        writes: devices.reduce((n, d) => n + d.stats.writes, 0),
        protocolErrors: devices.reduce((n, d) => n + d.stats.protocolErrors.length, 0),
        devices: devices.map((d) => ({
          index: d.index,
          profile: d.profile.name,
          port: d.port,
          connections: d.stats.connections,
          activeConnections: d.sockets.size,
        })),
      };
    },
    async close() {
      if (closePromise) return closePromise;
      closePromise = (async () => {
        closed = true;
        for (const device of devices) {
          await device.stop();
        }
        // Destroy any socket that slipped through (e.g. flap sockets).
        for (const socket of simSockets) resetSocket(socket);
        await waitUntil(() => simSockets.size === 0, 300);
        return {
          residualConnections: simSockets.size,
          stats: simulator.stats(),
        };
      })();
      return closePromise;
    },
  };

  return simulator;
}

function createDevice({ mode, host, index, config, simSockets, topPort, supportedBauds, maxSuboptionLength }) {
  const profileName = String(config.profile || config.name || 'echo').toLowerCase();
  if (!PROFILE_NAMES.includes(profileName)) {
    throw new Error(`unknown serial profile: ${config.profile}`);
  }
  const bauds = Array.isArray(supportedBauds) && supportedBauds.length > 0
    ? supportedBauds.map(Number).filter((n) => Number.isFinite(n) && n > 0)
    : Array.from(DEFAULT_SUPPORTED_BAUDS);

  const fault = {
    handshake: 'normal',
    handshakeDelayMs: 25,
    handshakeDropMs: 10,
    serverInitiate: false,
    binaryOption: true,
    writeChunkSize: 0,
    writeDelayMs: 0,
    coalesce: false,
    writePaused: false,
    fragmentInbound: 0,
    closeOnProtocolError: false,
    ...(config.fault || {}),
  };
  const flap = {
    failFirst: 0,
    mode: 'fin',
    ...(config.flap || {}),
  };

  const stats = {
    connections: 0,
    activeConnections: 0,
    bytesIn: 0,
    bytesOut: 0,
    writes: 0,
    flakyFailures: 0,
    malformedFramesSent: 0,
    negotiations: [],
    suboptions: [],
    rejected: [],
    unknownSuboptions: [],
    protocolErrors: [],
    notifications: [],
    errors: [],
  };

  let connSeq = 0;
  let listenPort = Number.isInteger(topPort) ? topPort : 0;
  const initialPort = listenPort;
  const state = createUartState();
  if (config.baud) {
    const b = Number(config.baud);
    if (Number.isFinite(b) && b > 0) state.baudRate = b;
  }

  const device = {
    index,
    host,
    mode,
    port: 0,
    server: null,
    started: false,
    profile: { name: profileName, options: config.options || {} },
    state,
    stats,
    fault,
    flap,
    sockets: new Set(),
    conns: new Map(),
    supportedBauds: bauds,
    maxSuboptionLength: Math.max(1, Number(maxSuboptionLength) || DEFAULT_MAX_SUBOPTION),
  };

  function scheduleConn(conn, fn, ms) {
    if (conn.closed || conn.closing) return null;
    const timer = setTimeout(() => {
      conn.timers.delete(timer);
      if (!conn.closed && !conn.closing) fn();
    }, Math.max(0, Number(ms) || 0));
    if (typeof timer.unref === 'function') timer.unref();
    conn.timers.add(timer);
    return timer;
  }

  function writeNow(conn, chunk) {
    if (conn.closing || conn.closed || conn.socket.destroyed || conn.socket.writableEnded) return;
    conn.writeCalls++;
    stats.writes++;
    stats.bytesOut += chunk.length;
    conn.bytesOut += chunk.length;
    try {
      conn.socket.write(chunk);
    } catch (e) {
      stats.errors.push({ connection: conn.id, message: e && e.message ? e.message : String(e) });
    }
  }

  function dispatchOut(conn, buf) {
    if (!buf || buf.length === 0) return;
    if (conn.closing || conn.closed || conn.socket.destroyed) return;
    const chunkSize = Math.max(0, Number(fault.writeChunkSize) || 0);
    if (chunkSize > 0 && buf.length > chunkSize) {
      for (let off = 0; off < buf.length; off += chunkSize) {
        conn.outQueue.push(buf.subarray(off, Math.min(buf.length, off + chunkSize)));
      }
    } else {
      conn.outQueue.push(buf);
    }
    pumpOut(conn);
  }

  function pumpOut(conn) {
    if (conn.closed || conn.closing || conn.outTimer) return;
    if (fault.writePaused) return;
    if (conn.outQueue.length === 0) return;
    const chunk = conn.outQueue.shift();
    writeNow(conn, chunk);
    if (conn.outQueue.length > 0) {
      const delay = Math.max(0, Number(fault.writeDelayMs) || 0);
      const timer = setTimeout(() => {
        conn.timers.delete(timer);
        conn.outTimer = null;
        pumpOut(conn);
      }, delay);
      if (typeof timer.unref === 'function') timer.unref();
      conn.timers.add(timer);
      conn.outTimer = timer;
    }
  }

  function enqueueRaw(conn, buf) {
    if (!buf || buf.length === 0 || conn.closing || conn.closed || conn.socket.destroyed) return;
    if (fault.coalesce) {
      conn.coalesce.push(buf);
      if (!conn.coalesceScheduled) {
        conn.coalesceScheduled = true;
        const timer = setTimeout(() => {
          conn.timers.delete(timer);
          conn.coalesceScheduled = false;
          const combined = Buffer.concat(conn.coalesce);
          conn.coalesce = [];
          dispatchOut(conn, combined);
        }, 0);
        if (typeof timer.unref === 'function') timer.unref();
        conn.timers.add(timer);
      }
      return;
    }
    dispatchOut(conn, buf);
  }

  function sendNegotiation(conn, cmd, opt) {
    enqueueRaw(conn, Buffer.from([IAC, cmd, opt & 0xff]));
  }

  function sendSuboption(conn, sub, valueBuf) {
    enqueueRaw(conn, buildSuboptionFrame(sub, valueBuf));
  }

  function sendData(conn, buf) {
    if (!buf || buf.length === 0) return;
    if (mode === 'rfc2217') enqueueRaw(conn, escapeIac(buf));
    else enqueueRaw(conn, buf);
  }

  function cleanupConnection(conn) {
    if (conn.closed) return;
    conn.closed = true;
    for (const timer of conn.timers) clearTimeout(timer);
    conn.timers.clear();
    conn.outTimer = null;
    conn.outQueue = [];
    conn.coalesce = [];
    conn.coalesceScheduled = false;
    try { conn.profile.dispose(); } catch (e) { /* ignore */ }
    device.conns.delete(conn.id);
    device.sockets.delete(conn.socket);
    simSockets.delete(conn.socket);
    stats.activeConnections = device.sockets.size;
  }

  function closeConnection(conn, closeMode = 'fin') {
    if (conn.closed || conn.closing) return;
    conn.closing = true;
    for (const timer of conn.timers) clearTimeout(timer);
    conn.timers.clear();
    conn.outTimer = null;
    conn.outQueue = [];
    if (closeMode === 'rst') {
      resetSocket(conn.socket);
      return;
    }
    try {
      conn.socket.end();
    } catch (e) {
      resetSocket(conn.socket);
      return;
    }
    const safety = setTimeout(() => {
      conn.timers.delete(safety);
      if (!conn.closed) resetSocket(conn.socket);
    }, 300);
    if (typeof safety.unref === 'function') safety.unref();
    conn.timers.add(safety);
  }

  function handleNegotiation(conn, cmd, opt) {
    stats.negotiations.push({
      connection: conn.id,
      cmd: NEG_NAMES[cmd] || String(cmd),
      option: opt,
    });
    const handshake = fault.handshake;
    if (handshake === 'silent') return;
    if (handshake === 'drop-early') {
      closeConnection(conn, 'rst');
      return;
    }
    const respond = () => {
      if (conn.closing || conn.closed) return;
      if (handshake === 'reject') {
        if (cmd === DO) sendNegotiation(conn, WONT, opt);
        else if (cmd === WILL) sendNegotiation(conn, DONT, opt);
        return;
      }
      if (cmd === DO) {
        if (opt === COM_PORT_OPTION) sendNegotiation(conn, WILL, opt);
        else if (opt === BINARY_OPTION && fault.binaryOption !== false) sendNegotiation(conn, WILL, opt);
        else sendNegotiation(conn, WONT, opt);
      } else if (cmd === WILL) {
        if (opt === COM_PORT_OPTION) sendNegotiation(conn, DO, opt);
        else if (opt === BINARY_OPTION && fault.binaryOption !== false) sendNegotiation(conn, DO, opt);
        else sendNegotiation(conn, DONT, opt);
      } else if (cmd === DONT) {
        if (opt === COM_PORT_OPTION || opt === BINARY_OPTION) sendNegotiation(conn, WONT, opt);
      } else if (cmd === WONT) {
        if (opt === COM_PORT_OPTION || opt === BINARY_OPTION) sendNegotiation(conn, DONT, opt);
      }
    };
    if (handshake === 'delay') scheduleConn(conn, respond, fault.handshakeDelayMs);
    else respond();
  }

  function handleSuboption(conn, buf) {
    if (buf.length === 0) {
      stats.protocolErrors.push({ connection: conn.id, type: 'empty-sb' });
      if (fault.closeOnProtocolError) closeConnection(conn, 'rst');
      return;
    }
    if (buf[0] !== COM_PORT_OPTION) {
      stats.protocolErrors.push({ connection: conn.id, type: 'unknown-option', option: buf[0] });
      if (fault.closeOnProtocolError) closeConnection(conn, 'rst');
      return;
    }
    if (buf.length < 2) {
      stats.protocolErrors.push({ connection: conn.id, type: 'empty-sb' });
      if (fault.closeOnProtocolError) closeConnection(conn, 'rst');
      return;
    }
    const sub = buf[1];
    const value = buf.subarray(2);
    const name = SUB_NAMES[sub] || null;
    if (!name) {
      stats.unknownSuboptions.push({ connection: conn.id, sub, value: value.toString('hex') });
      return;
    }
    const expected = SUB_VALUE_LEN[sub];
    if (value.length !== expected) {
      stats.protocolErrors.push({
        connection: conn.id,
        type: 'suboption-length',
        sub,
        expected,
        got: value.length,
      });
      if (fault.closeOnProtocolError) closeConnection(conn, 'rst');
      return;
    }

    const entry = {
      connection: conn.id,
      sub,
      name,
      request: null,
      reply: null,
      accepted: false,
      query: false,
    };

    const reply1 = (val) => {
      const out = Buffer.from([val & 0xff]);
      entry.reply = val & 0xff;
      sendSuboption(conn, sub + 100, out);
    };
    const reply4 = (val) => {
      const out = Buffer.alloc(4);
      out.writeUInt32BE(val >>> 0, 0);
      entry.reply = val >>> 0;
      sendSuboption(conn, sub + 100, out);
    };
    const reject = (current) => {
      entry.accepted = false;
      stats.rejected.push({ connection: conn.id, sub, name, request: entry.request });
      if (sub === SUB.SET_BAUDRATE) reply4(current);
      else if (expected === 1) reply1(current);
    };

    switch (sub) {
      case SUB.SET_BAUDRATE: {
        const val = value.readUInt32BE(0);
        entry.request = val;
        if (val === 0) {
          entry.query = true;
          entry.accepted = true;
          reply4(state.baudRate);
        } else if (device.supportedBauds.includes(val)) {
          state.baudRate = val;
          entry.accepted = true;
          reply4(val);
        } else {
          reject(state.baudRate);
        }
        break;
      }

      case SUB.SET_DATASIZE: {
        const val = value[0];
        entry.request = val;
        if (val === 0) {
          entry.query = true;
          entry.accepted = true;
          reply1(state.dataBits);
        } else if (val >= 5 && val <= 8) {
          if (state.stopSize === 3 && val !== 5) {
            reject(state.dataBits);
          } else {
            state.dataBits = val;
            entry.accepted = true;
            reply1(val);
          }
        } else {
          reject(state.dataBits);
        }
        break;
      }

      case SUB.SET_PARITY: {
        const val = value[0];
        entry.request = val;
        if (val === 0) {
          entry.query = true;
          entry.accepted = true;
          reply1(state.parity);
        } else if (PARITY_NAMES[val]) {
          state.parity = val;
          state.parityName = PARITY_NAMES[val];
          entry.accepted = true;
          reply1(val);
        } else {
          reject(state.parity);
        }
        break;
      }

      case SUB.SET_STOPSIZE: {
        const val = value[0];
        entry.request = val;
        if (val === 0) {
          entry.query = true;
          entry.accepted = true;
          reply1(state.stopSize);
        } else if (val === 1 || val === 2) {
          state.stopSize = val;
          state.stopBits = val === 1 ? 1 : 2;
          entry.accepted = true;
          reply1(val);
        } else if (val === 3 && state.dataBits === 5) {
          state.stopSize = 3;
          state.stopBits = 1.5;
          entry.accepted = true;
          reply1(val);
        } else {
          reject(state.stopSize);
        }
        break;
      }

      case SUB.SET_CONTROL: {
        const val = value[0];
        entry.request = val;
        if (val === 0) {
          entry.query = true;
          entry.accepted = true;
          reply1(state.flowControl);
        } else if (val >= 1 && val <= 3) {
          state.flowControl = val;
          entry.accepted = true;
          reply1(val);
        } else if (val >= 4 && val <= 12) {
          if (val === 4) state.break = true;
          else if (val === 5) state.break = false;
          else if (val === 6) state.dtr = true;
          else if (val === 7) state.dtr = false;
          else if (val === 8) state.rts = true;
          else if (val === 9) state.rts = false;
          else if (val >= 10) state.inboundFlow = val;
          entry.accepted = true;
          reply1(val);
        } else {
          reject(state.flowControl);
        }
        break;
      }

      case SUB.NOTIFY_LINESTATE:
      case SUB.NOTIFY_MODEMSTATE: {
        const val = value[0];
        entry.request = val;
        entry.query = val === 0;
        entry.accepted = true;
        const current = sub === SUB.NOTIFY_LINESTATE ? state.linestate : state.modemstate;
        entry.reply = current;
        sendSuboption(conn, sub + 100, Buffer.from([current & 0xff]));
        break;
      }

      case SUB.FLOWCONTROL_SUSPEND: {
        state.flowSuspended = true;
        entry.accepted = true;
        sendSuboption(conn, sub + 100, Buffer.alloc(0));
        break;
      }

      case SUB.FLOWCONTROL_RESUME: {
        state.flowSuspended = false;
        entry.accepted = true;
        sendSuboption(conn, sub + 100, Buffer.alloc(0));
        break;
      }

      case SUB.SET_LINESTATE_MASK:
      case SUB.SET_MODEMSTATE_MASK: {
        const val = value[0];
        entry.request = val;
        if (val === 0) {
          entry.query = true;
          entry.accepted = true;
          reply1(sub === SUB.SET_LINESTATE_MASK ? state.linestateMask : state.modemstateMask);
        } else {
          if (sub === SUB.SET_LINESTATE_MASK) state.linestateMask = val;
          else state.modemstateMask = val;
          entry.accepted = true;
          reply1(val);
        }
        break;
      }

      case SUB.PURGE_DATA: {
        const val = value[0];
        entry.request = val;
        if (val === 0) {
          entry.query = true;
          entry.accepted = true;
          reply1(0);
        } else if (val >= 1 && val <= 3) {
          state.purgeCount++;
          state.lastPurge = val;
          entry.accepted = true;
          reply1(val);
        } else {
          reject(0);
        }
        break;
      }

      default:
        break;
    }

    stats.suboptions.push(entry);
  }

  function handleData(conn, chunk) {
    if (!chunk || chunk.length === 0) return;
    stats.bytesIn += chunk.length;
    conn.bytesIn += chunk.length;
    const fragment = Math.max(0, Number(fault.fragmentInbound) || 0);
    if (fragment > 0 && chunk.length > fragment) {
      for (let off = 0; off < chunk.length; off += fragment) {
        conn.profile.onData(chunk.subarray(off, Math.min(chunk.length, off + fragment)));
      }
    } else {
      conn.profile.onData(chunk);
    }
  }

  function handleConnection(socket) {
    socket.on('error', (err) => {
      stats.errors.push({ code: err && err.code ? err.code : null, message: err && err.message ? err.message : String(err) });
    });
    try { socket.setNoDelay(true); } catch (e) { /* ignore */ }
    stats.connections++;
    device.sockets.add(socket);
    simSockets.add(socket);
    stats.activeConnections = device.sockets.size;
    socket.once('close', () => {
      device.sockets.delete(socket);
      simSockets.delete(socket);
      stats.activeConnections = device.sockets.size;
    });

    if (flap.failFirst > 0) {
      flap.failFirst--;
      stats.flakyFailures++;
      if (flap.mode === 'rst') {
        resetSocket(socket);
      } else {
        try { socket.end(); } catch (e) { resetSocket(socket); }
        const timer = setTimeout(() => {
          try { socket.destroy(); } catch (e) { /* ignore */ }
        }, 200);
        if (typeof timer.unref === 'function') timer.unref();
      }
      return;
    }

    const conn = {
      id: ++connSeq,
      socket,
      closed: false,
      closing: false,
      timers: new Set(),
      outQueue: [],
      outTimer: null,
      coalesce: [],
      coalesceScheduled: false,
      writeCalls: 0,
      bytesIn: 0,
      bytesOut: 0,
      profile: null,
      parser: null,
    };

    const io = {
      write(buf) { sendData(conn, buf); },
      notify(kind, value) {
        if (mode !== 'rfc2217' || conn.closing || conn.closed) return;
        if (kind === 'linestate') sendSuboption(conn, SUB.NOTIFY_LINESTATE + 100, Buffer.from([value & 0xff]));
        else if (kind === 'modemstate') sendSuboption(conn, SUB.NOTIFY_MODEMSTATE + 100, Buffer.from([value & 0xff]));
      },
      close(closeMode) { closeConnection(conn, closeMode); },
    };

    conn.profile = createSerialProfile(device.profile.name, {
      io,
      options: device.profile.options || {},
    });

    if (mode === 'rfc2217') {
      conn.parser = createTelnetParser({
        maxSuboptionLength: device.maxSuboptionLength,
        onData(buf) { handleData(conn, buf); },
        onNegotiation(cmd, opt) { handleNegotiation(conn, cmd, opt); },
        onSuboption(buf) { handleSuboption(conn, buf); },
        onProtocolError(type, detail) {
          stats.protocolErrors.push({ connection: conn.id, type, ...detail });
          if (fault.closeOnProtocolError) closeConnection(conn, 'rst');
        },
      });
    }

    device.conns.set(conn.id, conn);

    socket.on('data', (chunk) => {
      if (conn.closed || conn.closing) return;
      if (conn.parser) conn.parser.feed(chunk);
      else handleData(conn, chunk);
    });
    socket.on('close', () => cleanupConnection(conn));
    socket.on('end', () => {
      if (!conn.closed && !conn.closing) cleanupConnection(conn);
    });

    if (mode === 'rfc2217') {
      if (fault.handshake === 'drop-early') {
        scheduleConn(conn, () => closeConnection(conn, 'rst'), fault.handshakeDropMs);
      } else if (fault.handshake === 'malformed') {
        enqueueRaw(conn, Buffer.from([IAC, SB, COM_PORT_OPTION, SUB.SET_BAUDRATE, 0x00, IAC, 0x01]));
        stats.malformedFramesSent++;
      }
      if (fault.serverInitiate && fault.handshake !== 'silent' && fault.handshake !== 'reject' && fault.handshake !== 'drop-early') {
        sendNegotiation(conn, WILL, COM_PORT_OPTION);
      }
    }

    try { conn.profile.onConnect(); } catch (e) {
      stats.errors.push({ connection: conn.id, message: e && e.message ? e.message : String(e) });
    }
  }

  device.start = async function start() {
    if (device.started) return;
    const port = device.port || listenPort || 0;
    await new Promise((resolve, reject) => {
      const server = net.createServer({ allowHalfOpen: false }, (socket) => handleConnection(socket));
      let settled = false;
      server.once('error', (err) => {
        if (!settled) {
          settled = true;
          reject(err);
        } else {
          stats.errors.push({ message: err && err.message ? err.message : String(err) });
        }
      });
      server.listen(port, host, () => {
        settled = true;
        device.server = server;
        device.port = server.address().port;
        device.started = true;
        resolve();
      });
    });
  };

  device.stop = async function stop() {
    if (!device.started && !device.server) return device.sockets.size;
    device.started = false;
    const server = device.server;
    device.server = null;
    for (const conn of [...device.conns.values()]) {
      closeConnection(conn, 'rst');
    }
    for (const socket of [...device.sockets]) resetSocket(socket);
    if (server) {
      await new Promise((resolve) => {
        let done = false;
        const finish = () => {
          if (done) return;
          done = true;
          resolve();
        };
        const timer = setTimeout(finish, 300);
        if (typeof timer.unref === 'function') timer.unref();
        try { server.close(finish); } catch (e) { finish(); }
      });
    }
    await waitUntil(() => device.sockets.size === 0, 300);
    return device.sockets.size;
  };

  device.restart = async function restart(opts = {}) {
    const oldPort = device.port;
    await device.stop();
    if (opts.newPort) {
      listenPort = 0;
      device.port = 0;
    } else {
      listenPort = opts.port !== undefined ? Number(opts.port) : (initialPort || oldPort);
      device.port = listenPort;
    }
    await device.start();
    return device.port;
  };

  device.setProfile = function setProfile(name, profileOptions) {
    const next = String(name || '').toLowerCase();
    if (!PROFILE_NAMES.includes(next)) throw new Error(`unknown serial profile: ${name}`);
    device.profile = { name: next, options: profileOptions || {} };
  };

  device.setFault = function setFault(patch = {}) {
    Object.assign(fault, patch);
    if (fault.writePaused === false) {
      for (const conn of device.conns.values()) pumpOut(conn);
    }
  };

  device.setFlap = function setFlap(patch = {}) {
    Object.assign(flap, patch);
  };

  device.pauseReading = function pauseReading() {
    for (const socket of device.sockets) {
      try { socket.pause(); } catch (e) { /* ignore */ }
    }
  };

  device.resumeReading = function resumeReading() {
    for (const socket of device.sockets) {
      try { socket.resume(); } catch (e) { /* ignore */ }
    }
  };

  device.halfOpen = function halfOpen() {
    device.pauseReading();
  };

  device.pauseWrites = function pauseWrites() {
    fault.writePaused = true;
  };

  device.resumeWrites = function resumeWrites() {
    fault.writePaused = false;
    for (const conn of device.conns.values()) pumpOut(conn);
  };

  device.resetConnections = function resetConnections(closeMode = 'rst') {
    for (const conn of [...device.conns.values()]) closeConnection(conn, closeMode === 'fin' ? 'fin' : 'rst');
  };

  device.closeConnections = device.resetConnections;

  device.send = function send(buf) {
    const data = Buffer.isBuffer(buf) ? buf : Buffer.from(buf || []);
    let count = 0;
    for (const conn of device.conns.values()) {
      if (conn.closing || conn.closed) continue;
      sendData(conn, data);
      count += data.length;
    }
    return count;
  };

  device.sendToConnection = function sendToConnection(id, buf) {
    const conn = device.conns.get(id);
    if (!conn) return 0;
    const data = Buffer.isBuffer(buf) ? buf : Buffer.from(buf || []);
    sendData(conn, data);
    return data.length;
  };

  device.sendRaw = function sendRaw(buf) {
    const data = Buffer.isBuffer(buf) ? buf : Buffer.from(buf || []);
    for (const conn of device.conns.values()) enqueueRaw(conn, data);
    return data.length;
  };

  device.sendSuboption = function sendDeviceSuboption(sub, valueBuf) {
    for (const conn of device.conns.values()) sendSuboption(conn, sub, valueBuf);
  };

  device.notifyLinestate = function notifyLinestate(value) {
    state.linestate = value & 0xff;
    stats.notifications.push({ kind: 'linestate', value: state.linestate });
    if (mode === 'rfc2217') {
      for (const conn of device.conns.values()) {
        if (!conn.closing && !conn.closed) {
          sendSuboption(conn, SUB.NOTIFY_LINESTATE + 100, Buffer.from([state.linestate]));
        }
      }
    }
  };

  device.notifyModemstate = function notifyModemstate(value) {
    state.modemstate = value & 0xff;
    stats.notifications.push({ kind: 'modemstate', value: state.modemstate });
    if (mode === 'rfc2217') {
      for (const conn of device.conns.values()) {
        if (!conn.closing && !conn.closed) {
          sendSuboption(conn, SUB.NOTIFY_MODEMSTATE + 100, Buffer.from([state.modemstate]));
        }
      }
    }
  };

  device.activeConnections = function activeConnections() {
    return [...device.conns.values()].map((c) => ({
      id: c.id,
      writeCalls: c.writeCalls,
      bytesIn: c.bytesIn,
      bytesOut: c.bytesOut,
      queuedWrites: c.outQueue.length,
    }));
  };

  return device;
}

function parseCliArgs(argv) {
  const args = {
    mode: 'raw',
    host: '127.0.0.1',
    port: 0,
    devices: 1,
    profiles: ['echo'],
    baud: 115200,
    help: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--help' || a === '-h') args.help = true;
    else if (a === '--mode') args.mode = argv[++i];
    else if (a === '--host') args.host = argv[++i];
    else if (a === '--port') args.port = Number(argv[++i]);
    else if (a === '--devices') args.devices = Number(argv[++i]);
    else if (a === '--profile') args.profiles = [argv[++i]];
    else if (a === '--profiles') args.profiles = String(argv[++i] || '').split(',').filter(Boolean);
    else if (a === '--baud') args.baud = Number(argv[++i]);
    else throw new Error(`unknown argument: ${a}`);
  }
  return args;
}

async function main() {
  const args = parseCliArgs(process.argv.slice(2));
  if (args.help) {
    process.stdout.write([
      'Usage: node tests/support/teilnet-simulator.cjs [options]',
      '  --mode raw|rfc2217   wire mode (default raw)',
      '  --host 127.0.0.1     loopback only (default 127.0.0.1)',
      '  --port 0             TCP port (0 = auto-assign)',
      '  --devices 1          number of independent device servers',
      '  --profile echo       profile for one device',
      '  --profiles a,b       profiles for multiple devices',
      '  --baud 115200        initial RFC2217 baud rate',
      '  --help',
      '',
      `Profiles: ${PROFILE_NAMES.join(', ')}`,
      '',
    ].join('\n'));
    return 0;
  }
  const count = Math.max(1, Number.isInteger(args.devices) ? args.devices : 1);
  const devices = [];
  for (let i = 0; i < count; i++) {
    const profile = args.profiles[i] || args.profiles[0] || 'echo';
    devices.push({ profile, baud: args.baud });
  }
  const sim = await createTeilNetSimulator({
    mode: args.mode,
    host: args.host,
    port: args.port,
    devices,
  });
  for (const d of sim.devices) {
    process.stdout.write(`[teilnet-simulator] mode=${sim.mode} device=${d.index} profile=${d.profile.name} ${d.host}:${d.port}\n`);
  }
  await new Promise((resolve) => {
    const stop = () => resolve();
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
  });
  const result = await sim.close();
  process.stdout.write(`[teilnet-simulator] closed residual=${result.residualConnections}\n`);
  return 0;
}

if (require.main === module) {
  main().then((code) => {
    process.exitCode = code || 0;
  }).catch((err) => {
    process.stderr.write(`[teilnet-simulator] error: ${err && err.message ? err.message : err}\n`);
    process.exitCode = 1;
  });
}

module.exports = {
  IAC,
  DONT,
  DO,
  WONT,
  WILL,
  SB,
  SE,
  COM_PORT_OPTION,
  BINARY_OPTION,
  SUB,
  SUB_NAMES,
  SUB_VALUE_LEN,
  PARITY_NAMES,
  DEFAULT_SUPPORTED_BAUDS,
  PROFILE_NAMES,
  deterministicPattern,
  escapeIac,
  buildSuboptionFrame,
  createTelnetParser,
  createTeilNetSimulator,
  parseCliArgs,
};
