#!/usr/bin/env node
/**
 * Mock SeeleLink Device Agent (HTTP + WebSocket equivalent of the 9400
 * protocol) for tailnet serial transport tests.
 *
 * Test-only support code: production modules must never require this file.
 * Built-ins only (`http`, `crypto`, `net`), zero new dependencies, with an
 * independent minimal RFC6455 implementation (no `ws` import).
 *
 * Mirrors the fixed Device Agent surface:
 *   GET  /api/ping              unauthenticated liveness
 *   GET  /api/status            status + capabilities (Bearer token)
 *   GET  /api/caps              capability map only (Bearer token)
 *   POST /api/command           {cmd, args} (Bearer token)
 *   GET  /ws                    WebSocket: hello event, text commands,
 *                               serial:data events (Bearer token)
 *
 * Security/limit behavior:
 *   - Authorization: Bearer <token> only; query-string token -> 400
 *   - no token configured => loopback only (unless allowRemoteWithoutToken)
 *   - HTTP body limit (413), chunked request bodies rejected (400)
 *   - connection cap (503), WS client cap (1013), WS frame cap (1009)
 *   - per-client rate limiting (optional), read/idle timeout
 *   - heartbeat WS ping/pong with timeout close
 *
 * Fault injection:
 *   handshake silent/delay/reject/malformed/drop-early, RST/FIN, flap,
 *   half-open, pause reading, paused/slow/chunked writes, response delay.
 */
'use strict';

const crypto = require('crypto');
const http = require('http');
const {
  PROFILE_NAMES,
  createSerialProfile,
} = require('./serial-profiles.cjs');

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const OP_CONT = 0x0;
const OP_TEXT = 0x1;
const OP_BINARY = 0x2;
const OP_CLOSE = 0x8;
const OP_PING = 0x9;
const OP_PONG = 0xa;

const STATUS_TEXT = {
  101: 'Switching Protocols',
  200: 'OK',
  400: 'Bad Request',
  401: 'Unauthorized',
  404: 'Not Found',
  413: 'Payload Too Large',
  429: 'Too Many Requests',
  500: 'Internal Server Error',
  503: 'Service Unavailable',
};

function acceptKey(key) {
  return crypto.createHash('sha1').update(String(key) + WS_GUID).digest('base64');
}

function encodeFrame(opcode, payload) {
  const data = Buffer.isBuffer(payload) ? payload : Buffer.from(payload || '');
  let header;
  if (data.length < 126) {
    header = Buffer.from([0x80 | opcode, data.length]);
  } else if (data.length < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | opcode;
    header[1] = 126;
    header.writeUInt16BE(data.length, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | opcode;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(data.length), 2);
  }
  return Buffer.concat([header, data]);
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

function isLoopbackIp(ip) {
  return ip === '127.0.0.1' || ip === '::1' || ip === '::ffff:127.0.0.1';
}

function validateLoopbackHost(host) {
  const h = String(host || '127.0.0.1');
  if (h !== '127.0.0.1' && h !== '::1' && h !== 'localhost') {
    throw new Error(`mock device agent binds loopback only (got ${h})`);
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

function sendRawHttp(socket, statusCode, payload) {
  const body = Buffer.from(JSON.stringify(payload));
  const head = Buffer.from(
    `HTTP/1.1 ${statusCode} ${STATUS_TEXT[statusCode] || 'Error'}\r\n` +
    'Content-Type: application/json; charset=utf-8\r\n' +
    `Content-Length: ${body.length}\r\n` +
    'Cache-Control: no-store\r\n' +
    'Connection: close\r\n\r\n',
  );
  try {
    socket.write(Buffer.concat([head, body]));
    socket.end();
  } catch (e) { /* ignore */ }
}

async function createMockDeviceAgent(options = {}) {
  const host = validateLoopbackHost(options.host);
  const token = typeof options.token === 'string' ? options.token : '';
  const allowRemoteWithoutToken = options.allowRemoteWithoutToken === true;
  const name = options.name || 'mock-agent';
  const maxConnections = Number.isFinite(options.maxConnections) ? options.maxConnections : 32;
  const maxWsClients = Number.isFinite(options.maxWsClients) ? options.maxWsClients : 8;
  const wsMaxFrameBytes = Number.isFinite(options.wsMaxFrameBytes) ? options.wsMaxFrameBytes : 1024 * 1024;
  const httpMaxBody = Number.isFinite(options.httpMaxBody) ? options.httpMaxBody : 32 * 1024 * 1024;
  const readTimeoutMs = Number.isFinite(options.readTimeoutMs) ? options.readTimeoutMs : 15000;
  const maxRefs = Number.isFinite(options.maxRefs) ? options.maxRefs : 16;
  const rateLimitPerSecond = Number(options.rateLimitPerSecond) || 0;
  const rateLimitBurst = Number(options.rateLimitBurst) || 60;
  const wsRateLimitPerSecond = Number(options.wsRateLimitPerSecond) || 0;
  const wsRateLimitBurst = Number(options.wsRateLimitBurst) || 100;
  const heartbeatIntervalMs = Number(options.heartbeatIntervalMs) || 0;
  const heartbeatTimeoutMs = Number(options.heartbeatTimeoutMs) || 0;
  const heartbeatMissedLimit = Number(options.heartbeatMissedLimit) || 0;

  const profileConfigs = options.profiles && typeof options.profiles === 'object'
    ? options.profiles
    : { '/dev/ttySIM0': { profile: options.profile || 'echo' } };
  const profiles = {};
  for (const [devicePath, cfg] of Object.entries(profileConfigs)) {
    const profileName = String((cfg && cfg.profile) || cfg || 'echo').toLowerCase();
    if (!PROFILE_NAMES.includes(profileName)) {
      throw new Error(`unknown serial profile: ${profileName}`);
    }
    profiles[devicePath] = {
      profile: profileName,
      options: (cfg && cfg.options) || {},
      description: (cfg && cfg.description) || `mock ${profileName}`,
    };
  }

  const startedAt = Date.now();
  const stats = {
    connections: 0,
    activeConnections: 0,
    httpRequests: 0,
    wsConnections: 0,
    activeWs: 0,
    wsFramesIn: 0,
    wsFramesOut: 0,
    binaryFrames: 0,
    textMessages: 0,
    pingsSent: 0,
    pongsReceived: 0,
    wsPingsReceived: 0,
    wsPongsSent: 0,
    heartbeatTimeouts: 0,
    flakyFailures: 0,
    rateLimited: 0,
    protocolErrors: [],
    errors: [],
    commands: [],
  };

  const fault = {
    handshake: 'normal', // normal | silent | delay | reject | malformed | drop-early
    handshakeDelayMs: 25,
    responseDelayMs: 0,
    slowReadDelayMs: 0,
    writeChunkSize: 0,
    writeDelayMs: 0,
    writePaused: false,
    rstOnConnect: false,
    ...(options.fault || {}),
  };
  const flap = {
    failFirst: 0,
    mode: 'fin', // fin | rst
    ...(options.flap || {}),
  };

  const sockets = new Set();
  const failedSockets = new WeakSet();
  const clients = new Set();
  const timers = new Set();
  const rateBuckets = new Map();
  let wsSeq = 0;
  let sessionSeq = 0;
  let serialSession = null;
  let server = null;
  let port = 0;
  let closed = false;
  let closePromise = null;

  function schedule(fn, ms) {
    if (closed) return null;
    const timer = setTimeout(() => {
      timers.delete(timer);
      if (!closed) fn();
    }, Math.max(0, Number(ms) || 0));
    if (typeof timer.unref === 'function') timer.unref();
    timers.add(timer);
    return timer;
  }

  function rateAllow(key, rate, burst) {
    if (!(rate > 0)) return true;
    const now = Date.now();
    let bucket = rateBuckets.get(key);
    if (!bucket) {
      bucket = { tokens: burst, last: now };
      rateBuckets.set(key, bucket);
    } else {
      const elapsed = Math.max(0, now - bucket.last) / 1000;
      bucket.tokens = Math.min(burst, bucket.tokens + elapsed * rate);
      bucket.last = now;
    }
    if (bucket.tokens >= 1) {
      bucket.tokens -= 1;
      return true;
    }
    return false;
  }

  function checkAuth(req, ip) {
    if (token) {
      const header = req.headers.authorization || '';
      if (!header.startsWith('Bearer ')) return false;
      const presented = header.slice(7).trim();
      if (!presented) return false;
      const a = Buffer.from(presented);
      const b = Buffer.from(token);
      return a.length === b.length && crypto.timingSafeEqual(a, b);
    }
    if (allowRemoteWithoutToken) return true;
    return isLoopbackIp(ip);
  }

  function capabilities() {
    const ports = Object.keys(profiles).map((p) => ({
      path: p,
      description: profiles[p].description,
    }));
    return {
      serial: {
        ports,
        open: serialSession
          ? {
            device: serialSession.device,
            baud: serialSession.baud,
            refs: serialSession.refs,
            clients: serialSession.owners.size,
          }
          : null,
        actions: ['status', 'list', 'open', 'close', 'write'],
      },
    };
  }

  function status() {
    return {
      name,
      version: '0.1.0-mock',
      host: 'mock-agent',
      ip: '127.0.0.1',
      port,
      uptime: Math.floor((Date.now() - startedAt) / 1000),
      caps: capabilities(),
    };
  }

  function broadcast(message) {
    const text = typeof message === 'string' ? message : JSON.stringify(message);
    for (const ws of [...clients]) {
      if (!ws.closing && !ws.closed) ws.sendText(text);
    }
  }

  function broadcastSerialData(devicePath, buf) {
    const data = Buffer.isBuffer(buf) ? buf : Buffer.from(buf || []);
    broadcast({
      type: 'serial:data',
      dev: devicePath,
      data: data.toString('base64'),
    });
  }

  function disposeSession(session) {
    if (!session) return;
    session.active = false;
    try { session.profile.dispose(); } catch (e) { /* ignore */ }
  }

  function closeSerialSession() {
    const session = serialSession;
    if (!session) return;
    serialSession = null;
    disposeSession(session);
  }

  function releaseClient(clientId) {
    const session = serialSession;
    if (!session) return;
    const owned = session.owners.get(clientId) || 0;
    if (owned <= 0) return;
    session.owners.delete(clientId);
    session.refs -= owned;
    if (session.refs <= 0) {
      serialSession = null;
      disposeSession(session);
    }
  }

  function openSerial(devicePath, baudRaw, clientId) {
    const baud = parseInt(baudRaw === undefined || baudRaw === null ? 115200 : baudRaw, 10);
    if (!Number.isFinite(baud) || baud <= 0) throw new Error(`invalid baud rate: ${baudRaw}`);
    const cfg = profiles[devicePath];
    if (!cfg) throw new Error(`serial device is not in the allowlist: ${devicePath}`);
    if (serialSession) {
      if (serialSession.device !== devicePath) {
        throw new Error(`serial port busy: ${serialSession.device} is already open`);
      }
      if (serialSession.baud !== baud) {
        throw new Error(`serial port ${devicePath} is already open at ${serialSession.baud} baud`);
      }
      if (serialSession.refs >= maxRefs) throw new Error(`too many open references for ${devicePath}`);
      serialSession.refs += 1;
      serialSession.owners.set(clientId, (serialSession.owners.get(clientId) || 0) + 1);
      return { ok: true, device: devicePath, baud, refs: serialSession.refs };
    }

    const session = {
      device: devicePath,
      baud,
      refs: 1,
      owners: new Map([[clientId, 1]]),
      generation: ++sessionSeq,
      active: true,
      profile: null,
    };
    const io = {
      write(buf) {
        if (session.active) broadcastSerialData(session.device, buf);
      },
      notify() {},
      close() {
        if (serialSession === session) {
          serialSession = null;
          disposeSession(session);
        }
      },
    };
    session.profile = createSerialProfile(cfg.profile, {
      io,
      options: cfg.options || {},
    });
    serialSession = session;
    try {
      session.profile.onConnect();
    } catch (e) {
      stats.errors.push({ message: e && e.message ? e.message : String(e) });
    }
    return { ok: true, device: devicePath, baud, refs: 1 };
  }

  function writeSerial(dataB64, clientId) {
    if (typeof dataB64 !== 'string') throw new Error('serial data must be a base64 string');
    if (dataB64.length > 0 && !/^[A-Za-z0-9+/]+={0,2}$/.test(dataB64)) {
      throw new Error('invalid base64 payload');
    }
    const buf = Buffer.from(dataB64, 'base64');
    const session = serialSession;
    if (!session || !session.active) throw new Error('serial port not open');
    if (!session.owners.has(clientId)) throw new Error('serial port is owned by another client');
    session.profile.onData(buf);
    return { ok: true, bytes: buf.length };
  }

  function closeSerial(clientId) {
    const session = serialSession;
    if (!session) return { ok: true };
    const owned = session.owners.get(clientId) || 0;
    if (owned <= 0) throw new Error('serial session is owned by another client');
    if (owned > 1) session.owners.set(clientId, owned - 1);
    else session.owners.delete(clientId);
    session.refs -= 1;
    if (session.refs > 0) return { ok: true, refs: session.refs };
    serialSession = null;
    disposeSession(session);
    return { ok: true };
  }

  function dispatch(cmd, args, clientId) {
    const command = typeof cmd === 'string' ? cmd : '';
    const a = args && typeof args === 'object' ? args : {};
    stats.commands.push({ cmd: command, clientId, at: Date.now() });
    try {
      if (command === 'device:status' || command === 'status' || command === '') {
        return { ok: true, result: status() };
      }
      if (command === 'device:caps' || command === 'caps') {
        return { ok: true, result: capabilities() };
      }
      if (command === 'ping') return { ok: true, result: 'pong' };
      if (command.startsWith('device:')) {
        const parts = command.split(':');
        if (parts.length < 3) return { ok: false, error: `malformed command: ${command}` };
        const namespace = parts[1];
        const action = parts.slice(2).join(':');
        if (namespace !== 'serial') {
          return { ok: false, error: `capability '${namespace}' not available` };
        }
        if (action === 'status') {
          return { ok: true, result: { ports: capabilities().serial.ports, open: capabilities().serial.open } };
        }
        if (action === 'list') {
          return { ok: true, result: { ports: capabilities().serial.ports } };
        }
        if (action === 'open') {
          return openSerial(a.device || a.dev, a.baud, clientId);
        }
        if (action === 'write') {
          return writeSerial(a.data || '', clientId);
        }
        if (action === 'close') {
          return closeSerial(clientId);
        }
        return { ok: false, error: `unknown serial action: ${action}` };
      }
      return { ok: false, error: `unknown command: ${command}` };
    } catch (e) {
      return { ok: false, error: e && e.message ? e.message : String(e) };
    }
  }

  function sendJson(res, statusCode, payload, extraHeaders) {
    if (res.writableEnded || res.destroyed) return;
    const body = Buffer.from(JSON.stringify(payload));
    try {
      res.writeHead(statusCode, {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Length': body.length,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        ...(extraHeaders || {}),
      });
      res.end(body);
    } catch (e) {
      try { res.destroy(); } catch (e2) { /* ignore */ }
    }
  }

  function respondJson(res, statusCode, payload, extraHeaders) {
    const delay = Math.max(0, Number(fault.responseDelayMs) || 0);
    if (delay > 0) {
      schedule(() => sendJson(res, statusCode, payload, extraHeaders), delay);
    } else {
      sendJson(res, statusCode, payload, extraHeaders);
    }
  }

  function readBody(req, callback) {
    let settled = false;
    const done = (err, buf) => {
      if (settled) return;
      settled = true;
      callback(err, buf);
    };
    if (req.headers['transfer-encoding']) {
      done(Object.assign(new Error('chunked request bodies are not supported'), { status: 400 }));
      return;
    }
    const rawLen = req.headers['content-length'];
    let length;
    if (rawLen === undefined) {
      length = 0;
    } else {
      length = Number(rawLen);
      if (!Number.isInteger(length) || length < 0) {
        done(Object.assign(new Error('invalid Content-Length'), { status: 400 }));
        return;
      }
    }
    if (length > httpMaxBody) {
      done(Object.assign(new Error('body too large'), { status: 413 }));
      return;
    }
    if (length === 0) {
      done(null, Buffer.alloc(0));
      return;
    }
    const chunks = [];
    let received = 0;
    let slowTimer = null;
    req.on('data', (chunk) => {
      chunks.push(chunk);
      received += chunk.length;
      if (received > httpMaxBody) {
        try { req.pause(); } catch (e) { /* ignore */ }
        done(Object.assign(new Error('body too large'), { status: 413 }));
        return;
      }
      const slow = Math.max(0, Number(fault.slowReadDelayMs) || 0);
      if (slow > 0 && !slowTimer) {
        req.pause();
        slowTimer = schedule(() => {
          slowTimer = null;
          try { req.resume(); } catch (e) { /* ignore */ }
        }, slow);
      }
    });
    req.on('end', () => {
      if (received < length) {
        done(Object.assign(new Error('incomplete body'), { status: 400 }));
        return;
      }
      done(null, Buffer.concat(chunks));
    });
    req.on('error', (err) => done(err));
    req.on('aborted', () => done(Object.assign(new Error('aborted'), { status: 400 })));
  }

  function handleRequest(req, res) {
    if (failedSockets.has(req.socket)) {
      try { req.destroy(); } catch (e) { /* ignore */ }
      return;
    }
    stats.httpRequests++;
    const ip = req.socket.remoteAddress || '';
    let url;
    try {
      url = new URL(req.url || '/', 'http://127.0.0.1');
    } catch (e) {
      respondJson(res, 400, { ok: false, error: 'bad request' });
      return;
    }
    if (url.searchParams.has('token')) {
      respondJson(res, 400, { ok: false, error: 'query token is not allowed; use Authorization header' });
      return;
    }
    if (!rateAllow(ip, rateLimitPerSecond, rateLimitBurst)) {
      stats.rateLimited++;
      respondJson(res, 429, { ok: false, error: 'rate limit exceeded' }, { 'Retry-After': '1' });
      return;
    }
    const path = url.pathname;

    if (req.method === 'GET') {
      if (path === '/api/ping') {
        respondJson(res, 200, { ok: true, result: 'pong' });
        return;
      }
      if (path === '/api/status' || path === '/api/caps' || path === '/') {
        if (!checkAuth(req, ip)) {
          respondJson(res, 401, { ok: false, error: 'unauthorized' });
          return;
        }
        if (path === '/api/caps') respondJson(res, 200, { ok: true, result: capabilities() });
        else respondJson(res, 200, { ok: true, result: status() });
        return;
      }
      respondJson(res, 404, { ok: false, error: 'not found' });
      return;
    }

    if (req.method === 'POST') {
      if (!checkAuth(req, ip)) {
        respondJson(res, 401, { ok: false, error: 'unauthorized' });
        return;
      }
      if (path !== '/api/command') {
        respondJson(res, 404, { ok: false, error: 'not found' });
        return;
      }
      readBody(req, (err, buf) => {
        if (err) {
          const code = err.status || 400;
          const extra = code === 413 ? { Connection: 'close' } : undefined;
          respondJson(res, code, { ok: false, error: err.message || 'bad request' }, extra);
          return;
        }
        let body;
        try {
          body = buf.length === 0 ? {} : JSON.parse(buf.toString('utf8'));
        } catch (e) {
          respondJson(res, 400, { ok: false, error: 'invalid json' });
          return;
        }
        if (!body || typeof body !== 'object' || Array.isArray(body)) {
          respondJson(res, 400, { ok: false, error: 'bad request' });
          return;
        }
        const reply = dispatch(body.cmd || '', body.args || {}, `http:${ip}`);
        respondJson(res, 200, reply);
      });
      return;
    }

    respondJson(res, 404, { ok: false, error: 'not found' });
  }

  function sendWsFrame(ws, opcode, payload, opts = {}) {
    if (ws.closed) return;
    if (ws.closing && opcode !== OP_CLOSE) return;
    const frame = encodeFrame(opcode, payload);
    stats.wsFramesOut++;
    if (opts.bypassQueue) {
      ws.writeNow(frame);
      return;
    }
    dispatchWsOut(ws, frame);
  }

  function dispatchWsOut(ws, frame) {
    if (ws.closed || ws.socket.destroyed) return;
    const chunkSize = Math.max(0, Number(fault.writeChunkSize) || 0);
    if (chunkSize > 0 && frame.length > chunkSize) {
      for (let off = 0; off < frame.length; off += chunkSize) {
        ws.outQueue.push(frame.subarray(off, Math.min(frame.length, off + chunkSize)));
      }
    } else {
      ws.outQueue.push(frame);
    }
    pumpWsOut(ws);
  }

  function pumpWsOut(ws) {
    if (ws.closed || ws.closing || ws.outTimer) return;
    if (fault.writePaused) return;
    if (ws.outQueue.length === 0) return;
    const chunk = ws.outQueue.shift();
    ws.writeNow(chunk);
    if (ws.outQueue.length > 0) {
      const delay = Math.max(0, Number(fault.writeDelayMs) || 0);
      ws.outTimer = schedule(() => {
        ws.outTimer = null;
        pumpWsOut(ws);
      }, delay);
    }
  }

  function handleWsMessage(ws, opcode, payload) {
    if (opcode === OP_TEXT) {
      stats.textMessages++;
      let msg;
      try {
        msg = JSON.parse(payload.toString('utf8'));
      } catch (e) {
        ws.sendText(JSON.stringify({ ok: false, error: 'bad json' }));
        return;
      }
      if (!msg || typeof msg !== 'object' || Array.isArray(msg)) {
        ws.sendText(JSON.stringify({ ok: false, error: 'bad json' }));
        return;
      }
      const reply = dispatch(msg.cmd || '', msg.args || {}, ws.clientId);
      if (reply.id === undefined) reply.id = msg.id === undefined ? null : msg.id;
      ws.sendText(JSON.stringify(reply));
      return;
    }
    if (opcode === OP_BINARY) {
      stats.binaryFrames++;
      return;
    }
    if (opcode === OP_PING) {
      stats.wsPingsReceived++;
      sendWsFrame(ws, OP_PONG, payload, { bypassQueue: true });
      stats.wsPongsSent++;
      return;
    }
    if (opcode === OP_PONG) {
      stats.pongsReceived++;
      ws.awaitingPong = false;
      ws.missedPongs = 0;
      if (ws.heartbeatTimeoutTimer) {
        clearTimeout(ws.heartbeatTimeoutTimer);
        timers.delete(ws.heartbeatTimeoutTimer);
        ws.heartbeatTimeoutTimer = null;
      }
      return;
    }
    if (opcode === OP_CLOSE) {
      ws.close(1000, '', { echo: false });
    }
  }

  function handleWsFrame(ws, frame) {
    const { fin, opcode, payload } = frame;
    if (opcode >= 0x8) {
      handleWsMessage(ws, opcode, payload);
      return;
    }
    if (opcode === OP_CONT) {
      if (ws.fragOpcode === null) {
        ws.close(1002, 'unexpected continuation');
        return;
      }
      if (ws.fragBytes + payload.length > ws.maxFrameSize) {
        ws.close(1009, 'frame too large');
        return;
      }
      ws.fragChunks.push(payload);
      ws.fragBytes += payload.length;
      if (fin) {
        const full = Buffer.concat(ws.fragChunks);
        const op = ws.fragOpcode;
        ws.fragOpcode = null;
        ws.fragChunks = [];
        ws.fragBytes = 0;
        handleWsMessage(ws, op, full);
      }
      return;
    }
    if (opcode !== OP_TEXT && opcode !== OP_BINARY) {
      ws.close(1002, 'unsupported opcode');
      return;
    }
    if (ws.fragOpcode !== null) {
      ws.close(1002, 'fragment already in progress');
      return;
    }
    if (!fin) {
      ws.fragOpcode = opcode;
      ws.fragChunks = [payload];
      ws.fragBytes = payload.length;
      return;
    }
    handleWsMessage(ws, opcode, payload);
  }

  function parseWsBuffer(ws) {
    while (!ws.closed && !ws.closing) {
      if (ws.buf.length < 2) return;
      const b1 = ws.buf[0];
      const b2 = ws.buf[1];
      const fin = (b1 & 0x80) !== 0;
      const opcode = b1 & 0x0f;
      const masked = (b2 & 0x80) !== 0;
      let length = b2 & 0x7f;
      let offset = 2;
      if (length === 126) {
        if (ws.buf.length < 4) return;
        length = ws.buf.readUInt16BE(2);
        offset = 4;
      } else if (length === 127) {
        if (ws.buf.length < 10) return;
        const big = ws.buf.readBigUInt64BE(2);
        if (big > BigInt(Number.MAX_SAFE_INTEGER)) {
          ws.close(1009, 'frame too large');
          return;
        }
        length = Number(big);
        offset = 10;
      }
      const isControl = opcode >= 0x8;
      if (isControl && length > 125) {
        ws.close(1002, 'control frame too large');
        return;
      }
      if (length > ws.maxFrameSize) {
        stats.protocolErrors.push({ type: 'frame-too-large', length, max: ws.maxFrameSize });
        ws.close(1009, 'frame too large');
        return;
      }
      const maskLen = masked ? 4 : 0;
      if (ws.buf.length < offset + maskLen + length) return;
      const mask = masked ? ws.buf.subarray(offset, offset + 4) : null;
      offset += maskLen;
      const raw = ws.buf.subarray(offset, offset + length);
      ws.buf = ws.buf.subarray(offset + length);
      let payload;
      if (masked && raw.length > 0) {
        payload = Buffer.alloc(raw.length);
        for (let i = 0; i < raw.length; i++) payload[i] = raw[i] ^ mask[i % 4];
      } else {
        payload = Buffer.from(raw);
      }
      stats.wsFramesIn++;
      handleWsFrame(ws, { fin, opcode, payload });
    }
  }

  function cleanupWs(ws) {
    if (ws.cleaned) return;
    ws.cleaned = true;
    ws.closed = true;
    if (ws.heartbeatTimer) {
      clearInterval(ws.heartbeatTimer);
      ws.heartbeatTimer = null;
    }
    if (ws.heartbeatTimeoutTimer) {
      clearTimeout(ws.heartbeatTimeoutTimer);
      timers.delete(ws.heartbeatTimeoutTimer);
      ws.heartbeatTimeoutTimer = null;
    }
    if (ws.outTimer) {
      clearTimeout(ws.outTimer);
      timers.delete(ws.outTimer);
      ws.outTimer = null;
    }
    ws.outQueue = [];
    clients.delete(ws);
    stats.activeWs = clients.size;
    releaseClient(ws.clientId);
  }

  function startHeartbeat(ws) {
    if (!(heartbeatIntervalMs > 0)) return;
    ws.heartbeatTimer = setInterval(() => {
      if (ws.closed || ws.closing) return;
      if (ws.awaitingPong) {
        ws.missedPongs++;
        if (heartbeatMissedLimit > 0 && ws.missedPongs >= heartbeatMissedLimit) {
          stats.heartbeatTimeouts++;
          ws.close(1001, 'heartbeat timeout');
        }
        return;
      }
      ws.awaitingPong = true;
      stats.pingsSent++;
      sendWsFrame(ws, OP_PING, Buffer.from('hb'));
      if (heartbeatTimeoutMs > 0) {
        ws.heartbeatTimeoutTimer = setTimeout(() => {
          timers.delete(ws.heartbeatTimeoutTimer);
          ws.heartbeatTimeoutTimer = null;
          if (!ws.closed && !ws.closing && ws.awaitingPong) {
            stats.heartbeatTimeouts++;
            ws.close(1001, 'heartbeat timeout');
          }
        }, heartbeatTimeoutMs);
        if (typeof ws.heartbeatTimeoutTimer.unref === 'function') ws.heartbeatTimeoutTimer.unref();
        timers.add(ws.heartbeatTimeoutTimer);
      }
    }, heartbeatIntervalMs);
    if (typeof ws.heartbeatTimer.unref === 'function') ws.heartbeatTimer.unref();
  }

  function setupWsConnection(req, socket, head, ip) {
    wsSeq += 1;
    const clientId = `ws:${ip}:${wsSeq}`;
    const ws = {
      id: wsSeq,
      clientId,
      socket,
      buf: Buffer.alloc(0),
      fragOpcode: null,
      fragChunks: [],
      fragBytes: 0,
      maxFrameSize: wsMaxFrameBytes,
      outQueue: [],
      outTimer: null,
      writeCalls: 0,
      closed: false,
      closing: false,
      cleaned: false,
      awaitingPong: false,
      missedPongs: 0,
      heartbeatTimer: null,
      heartbeatTimeoutTimer: null,
      writeNow(frame) {
        if (ws.closed || socket.destroyed || socket.writableEnded) return;
        ws.writeCalls++;
        try { socket.write(frame); } catch (e) {
          stats.errors.push({ message: e && e.message ? e.message : String(e) });
        }
      },
      sendText(text) {
        sendWsFrame(ws, OP_TEXT, Buffer.from(String(text), 'utf8'));
      },
      sendBinary(buf) {
        sendWsFrame(ws, OP_BINARY, buf);
      },
      sendPing(payload) {
        sendWsFrame(ws, OP_PING, payload || Buffer.alloc(0));
      },
      close(code = 1000, reason = '', opts = {}) {
        if (ws.closed || ws.closing) return;
        ws.closing = true;
        if (ws.heartbeatTimer) {
          clearInterval(ws.heartbeatTimer);
          ws.heartbeatTimer = null;
        }
        if (ws.heartbeatTimeoutTimer) {
          clearTimeout(ws.heartbeatTimeoutTimer);
          timers.delete(ws.heartbeatTimeoutTimer);
          ws.heartbeatTimeoutTimer = null;
        }
        if (opts.echo !== false) {
          const reasonBuf = Buffer.from(String(reason || ''), 'utf8').subarray(0, 123);
          const payload = Buffer.alloc(2 + reasonBuf.length);
          payload.writeUInt16BE(code & 0xffff, 0);
          reasonBuf.copy(payload, 2);
          sendWsFrame(ws, OP_CLOSE, payload, { bypassQueue: true });
        }
        try { socket.end(); } catch (e) { resetSocket(socket); }
        const timer = schedule(() => {
          if (!ws.closed) resetSocket(socket);
        }, 200);
        if (timer) timer.unref && timer.unref();
      },
    };

    if (clients.size >= maxWsClients) {
      // Handshake succeeded; reject at the application layer like the agent.
      const payload = Buffer.alloc(2 + 'too many websocket clients'.length);
      payload.writeUInt16BE(1013, 0);
      payload.write('too many websocket clients', 2, 'utf8');
      try { socket.write(encodeFrame(OP_CLOSE, payload)); } catch (e) { /* ignore */ }
      try { socket.end(); } catch (e) { resetSocket(socket); }
      const timer = schedule(() => resetSocket(socket), 100);
      if (timer) timer.unref && timer.unref();
      return;
    }

    clients.add(ws);
    stats.wsConnections++;
    stats.activeWs = clients.size;

    socket.on('data', (chunk) => {
      if (ws.closed || ws.closing) return;
      ws.buf = Buffer.concat([ws.buf, chunk]);
      parseWsBuffer(ws);
    });
    socket.on('error', (err) => {
      stats.errors.push({ code: err && err.code ? err.code : null, message: err && err.message ? err.message : String(err) });
    });
    socket.on('close', () => cleanupWs(ws));
    socket.on('end', () => {
      if (!ws.closed) cleanupWs(ws);
    });

    ws.sendText(JSON.stringify({ type: 'hello', result: status() }));
    startHeartbeat(ws);
    if (head && head.length > 0) {
      ws.buf = Buffer.concat([ws.buf, head]);
      parseWsBuffer(ws);
    }
  }

  function handleUpgrade(req, socket, head) {
    if (failedSockets.has(socket)) {
      try { socket.destroy(); } catch (e) { /* ignore */ }
      return;
    }
    let url;
    try {
      url = new URL(req.url || '/', 'http://127.0.0.1');
    } catch (e) {
      sendRawHttp(socket, 400, { ok: false, error: 'bad request' });
      return;
    }
    if (url.pathname !== '/ws') {
      sendRawHttp(socket, 404, { ok: false, error: 'not found' });
      return;
    }
    if (url.searchParams.has('token')) {
      sendRawHttp(socket, 400, { ok: false, error: 'query token is not allowed; use Authorization header' });
      return;
    }
    const ip = socket.remoteAddress || '';
    if (!rateAllow(`ws:${ip}`, wsRateLimitPerSecond, wsRateLimitBurst)) {
      stats.rateLimited++;
      sendRawHttp(socket, 429, { ok: false, error: 'rate limit exceeded' });
      return;
    }
    if (!checkAuth(req, ip)) {
      sendRawHttp(socket, 401, { ok: false, error: 'unauthorized' });
      return;
    }
    if (String(req.headers.upgrade || '').toLowerCase() !== 'websocket') {
      sendRawHttp(socket, 400, { ok: false, error: 'websocket upgrade required' });
      return;
    }
    const key = req.headers['sec-websocket-key'];
    if (!key) {
      sendRawHttp(socket, 400, { ok: false, error: 'bad handshake' });
      return;
    }

    const handshake = fault.handshake;
    if (handshake === 'drop-early') {
      resetSocket(socket);
      return;
    }
    if (handshake === 'silent') {
      // Accept TCP but never answer the upgrade; caller's handshake times out.
      socket.on('error', () => {});
      return;
    }

    const respond = () => {
      if (socket.destroyed) return;
      if (handshake === 'reject') {
        sendRawHttp(socket, 503, { ok: false, error: 'upgrade rejected' });
        return;
      }
      if (handshake === 'malformed') {
        try {
          socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\n\r\n');
        } catch (e) { /* ignore */ }
        resetSocket(socket);
        return;
      }
      try {
        socket.write(
          'HTTP/1.1 101 Switching Protocols\r\n' +
          'Upgrade: websocket\r\n' +
          'Connection: Upgrade\r\n' +
          `Sec-WebSocket-Accept: ${acceptKey(key)}\r\n\r\n`,
        );
      } catch (e) {
        resetSocket(socket);
        return;
      }
      setupWsConnection(req, socket, head, ip);
    };

    if (handshake === 'delay') {
      schedule(respond, fault.handshakeDelayMs);
    } else {
      respond();
    }
  }

  const httpServer = http.createServer(handleRequest);
  httpServer.on('upgrade', handleUpgrade);
  httpServer.on('connection', (socket) => {
    sockets.add(socket);
    stats.connections++;
    stats.activeConnections = sockets.size;
    try {
      if (readTimeoutMs > 0) {
        socket.setTimeout(readTimeoutMs, () => {
          try { socket.destroy(); } catch (e) { /* ignore */ }
        });
      }
      socket.setNoDelay(true);
    } catch (e) { /* ignore */ }
    socket.on('error', (err) => {
      stats.errors.push({ code: err && err.code ? err.code : null, message: err && err.message ? err.message : String(err) });
    });
    socket.on('close', () => {
      sockets.delete(socket);
      stats.activeConnections = sockets.size;
    });

    if (maxConnections > 0 && sockets.size > maxConnections) {
      failedSockets.add(socket);
      try {
        socket.end(
          'HTTP/1.1 503 Service Unavailable\r\n' +
          'Content-Length: 0\r\nConnection: close\r\n\r\n',
        );
      } catch (e) { resetSocket(socket); }
      const timer = setTimeout(() => {
        try { socket.destroy(); } catch (e) { /* ignore */ }
      }, 100);
      if (typeof timer.unref === 'function') timer.unref();
      return;
    }

    if (flap.failFirst > 0) {
      flap.failFirst--;
      stats.flakyFailures++;
      failedSockets.add(socket);
      if (flap.mode === 'rst') resetSocket(socket);
      else {
        try { socket.end(); } catch (e) { resetSocket(socket); }
        const timer = setTimeout(() => {
          try { socket.destroy(); } catch (e) { /* ignore */ }
        }, 200);
        if (typeof timer.unref === 'function') timer.unref();
      }
      return;
    }

    if (fault.rstOnConnect) {
      failedSockets.add(socket);
      resetSocket(socket);
    }
  });
  httpServer.on('clientError', (err, socket) => {
    try {
      if (socket.writable) socket.end('HTTP/1.1 400 Bad Request\r\n\r\n');
    } catch (e) {
      resetSocket(socket);
    }
  });

  await new Promise((resolve, reject) => {
    const onError = (err) => {
      httpServer.removeListener('listening', onListening);
      reject(err);
    };
    const onListening = () => {
      httpServer.removeListener('error', onError);
      port = httpServer.address().port;
      resolve();
    };
    httpServer.once('error', onError);
    httpServer.once('listening', onListening);
    httpServer.listen(Number.isInteger(options.port) ? options.port : 0, host);
  });

  const agent = {
    host,
    port,
    get url() { return `http://${host}:${port}`; },
    token,
    name,
    stats,
    fault,
    flap,
    profiles,
    sockets,
    clients,
    get session() { return serialSession; },
    dispatch,
    status,
    capabilities,
    setFault(patch = {}) {
      Object.assign(fault, patch);
      if (fault.writePaused === false) {
        for (const ws of clients) pumpWsOut(ws);
      }
    },
    setFlap(patch = {}) {
      Object.assign(flap, patch);
    },
    setProfile(devicePath, profileName, profileOptions) {
      const next = String(profileName || '').toLowerCase();
      if (!PROFILE_NAMES.includes(next)) throw new Error(`unknown serial profile: ${profileName}`);
      profiles[devicePath] = {
        profile: next,
        options: profileOptions || {},
        description: profiles[devicePath] ? profiles[devicePath].description : `mock ${next}`,
      };
    },
    pauseReading() {
      for (const socket of sockets) {
        try { socket.pause(); } catch (e) { /* ignore */ }
      }
    },
    resumeReading() {
      for (const socket of sockets) {
        try { socket.resume(); } catch (e) { /* ignore */ }
      }
    },
    halfOpen() {
      agent.pauseReading();
    },
    pauseWrites() {
      fault.writePaused = true;
    },
    resumeWrites() {
      fault.writePaused = false;
      for (const ws of clients) pumpWsOut(ws);
    },
    resetConnections(mode = 'rst') {
      for (const ws of [...clients]) {
        ws.closing = true;
        if (ws.heartbeatTimer) clearInterval(ws.heartbeatTimer);
        try { ws.socket.end(); } catch (e) { /* ignore */ }
      }
      for (const socket of [...sockets]) {
        if (mode === 'fin') {
          try { socket.end(); } catch (e) { resetSocket(socket); }
        } else {
          resetSocket(socket);
        }
      }
    },
    broadcast(message) {
      broadcast(message);
    },
    sendEvent(event) {
      broadcast(event);
    },
    sendSerialData(devicePath, buf) {
      broadcastSerialData(devicePath, buf);
    },
    sendLargeText(size = 1024) {
      const text = 'x'.repeat(Math.max(0, Number(size) || 0));
      broadcast({ type: 'test:data', data: text });
      return text.length;
    },
    activeWsCount() { return clients.size; },
    async close() {
      if (closePromise) return closePromise;
      closePromise = (async () => {
        closed = true;
        for (const timer of timers) clearTimeout(timer);
        timers.clear();
        for (const ws of [...clients]) {
          try { ws.close(1001, 'server shutdown', { echo: false }); } catch (e) { /* ignore */ }
        }
        if (serialSession) closeSerialSession();
        for (const socket of [...sockets]) {
          try { socket.destroy(); } catch (e) { /* ignore */ }
        }
        await new Promise((resolve) => {
          let done = false;
          const finish = () => {
            if (done) return;
            done = true;
            resolve();
          };
          const timer = setTimeout(finish, 300);
          if (typeof timer.unref === 'function') timer.unref();
          try { httpServer.close(finish); } catch (e) { finish(); }
        });
        await waitUntil(() => sockets.size === 0, 300);
        return {
          residualConnections: sockets.size,
          residualWsClients: clients.size,
          stats: { ...stats, protocolErrors: stats.protocolErrors.slice(), errors: stats.errors.slice(), commands: stats.commands.slice() },
        };
      })();
      return closePromise;
    },
  };

  return agent;
}

function parseCliArgs(argv) {
  const args = {
    host: '127.0.0.1',
    port: 0,
    token: '',
    profile: 'echo',
    name: 'mock-agent',
    maxConnections: 32,
    maxWsClients: 8,
    wsMaxFrameBytes: 1024 * 1024,
    httpMaxBody: 32 * 1024 * 1024,
    heartbeatIntervalMs: 0,
    heartbeatTimeoutMs: 0,
    help: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--help' || a === '-h') args.help = true;
    else if (a === '--host') args.host = argv[++i];
    else if (a === '--port') args.port = Number(argv[++i]);
    else if (a === '--token') args.token = argv[++i];
    else if (a === '--profile') args.profile = argv[++i];
    else if (a === '--name') args.name = argv[++i];
    else if (a === '--max-connections') args.maxConnections = Number(argv[++i]);
    else if (a === '--max-ws-clients') args.maxWsClients = Number(argv[++i]);
    else if (a === '--ws-max-frame-bytes') args.wsMaxFrameBytes = Number(argv[++i]);
    else if (a === '--http-max-body') args.httpMaxBody = Number(argv[++i]);
    else if (a === '--heartbeat-interval') args.heartbeatIntervalMs = Number(argv[++i]);
    else if (a === '--heartbeat-timeout') args.heartbeatTimeoutMs = Number(argv[++i]);
    else throw new Error(`unknown argument: ${a}`);
  }
  return args;
}

async function main() {
  const args = parseCliArgs(process.argv.slice(2));
  if (args.help) {
    process.stdout.write([
      'Usage: node tests/support/mock-device-agent.cjs [options]',
      '  --host 127.0.0.1        loopback only (default 127.0.0.1)',
      '  --port 0                HTTP/WS port (0 = auto-assign)',
      '  --token <token>         require Authorization: Bearer <token>',
      '  --profile echo          echo|line|silent|binary|flaky|modem',
      '  --name mock-agent',
      '  --max-connections 32 --max-ws-clients 8',
      '  --ws-max-frame-bytes 1048576 --http-max-body 33554432',
      '  --heartbeat-interval <ms> --heartbeat-timeout <ms>',
      '  --help',
      '',
    ].join('\n'));
    return 0;
  }
  const agent = await createMockDeviceAgent({
    host: args.host,
    port: args.port,
    token: args.token,
    profile: args.profile,
    name: args.name,
    maxConnections: args.maxConnections,
    maxWsClients: args.maxWsClients,
    wsMaxFrameBytes: args.wsMaxFrameBytes,
    httpMaxBody: args.httpMaxBody,
    heartbeatIntervalMs: args.heartbeatIntervalMs,
    heartbeatTimeoutMs: args.heartbeatTimeoutMs,
  });
  process.stdout.write(
    `[mock-device-agent] ${agent.url} profile=${args.profile} auth=${args.token ? 'bearer' : 'loopback-only'}\n`,
  );
  await new Promise((resolve) => {
    const stop = () => resolve();
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
  });
  const result = await agent.close();
  process.stdout.write(`[mock-device-agent] closed residual=${result.residualConnections}\n`);
  return 0;
}

if (require.main === module) {
  main().then((code) => {
    process.exitCode = code || 0;
  }).catch((err) => {
    process.stderr.write(`[mock-device-agent] error: ${err && err.message ? err.message : err}\n`);
    process.exitCode = 1;
  });
}

module.exports = {
  WS_GUID,
  OP_CONT,
  OP_TEXT,
  OP_BINARY,
  OP_CLOSE,
  OP_PING,
  OP_PONG,
  acceptKey,
  encodeFrame,
  createMockDeviceAgent,
  parseCliArgs,
};
