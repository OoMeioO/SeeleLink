/**
 * Minimal mock SeeleLink Device Agent (HTTP/WS 9400 protocol) for transport tests.
 *
 * Implements the fixed A-02 protocol surface used by electron/net-serial.cjs:
 *   GET /api/status (Authorization: Bearer <token> only; query token rejected)
 *   GET /ws          (WS upgrade with Authorization header; hello + commands)
 *   device:serial:open / write / close, serial:data events, WS ping/pong.
 *
 * Also models real Agent serial lifecycle behavior that the client must handle:
 *   - realpath publication: aliases (e.g. /dev/serial/by-id/... -> /dev/ttyUSBx)
 *     are resolved on open; open replies and serial:data use the realpath
 *   - serial_idle_timeout / serial_session_ttl expiry with a structured
 *     {"type":"serial:closed","dev":<realpath>,"reason":"idle_timeout"|"session_ttl"}
 *     event (also hot_unplug / read_error)
 *   - hot unplug / reader error simulation
 *   - optional pre-hello serial:data race (helloRace) for handshake tests
 *   - bounded per-client outbound queue (maxOutboundBytes) that drops slow
 *     clients without blocking healthy ones
 *
 * Test-only: lives under tests/unit/helpers and is never imported by production.
 */
'use strict';

const http = require('http');
const { WebSocketServer } = require('ws');

function secondsToMs(value) {
  if (value === undefined || value === null || value === '') return 0;
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.round(n * 1000) : 0;
}

function makeMockDeviceAgent(options = {}) {
  const aliases = {
    ...(options.aliases || options.realpaths || {}),
    ...(options.deviceAliases && typeof options.deviceAliases === 'object' ? options.deviceAliases : {}),
  };
  const state = {
    token: options.token || '',
    ports: Array.isArray(options.ports) ? options.ports.slice() : ['/dev/ttyUSB0'],
    aliases,
    deviceAliases: aliases,
    earlyDataOnOpen: typeof options.earlyDataOnOpen === 'string' ? options.earlyDataOnOpen : null,
    echo: options.echo !== false,
    autoPong: options.autoPong !== false,
    openFailures: Number(options.openFailures) || 0,
    writeDelayMs: Number(options.writeDelayMs) || 0,
    withholdWrites: !!options.withholdWrites,
    writeError: options.writeError || null,
    serialOpenError: options.serialOpenError || null,
    requireToken: options.requireToken === true,
    backendMissing: !!options.backendMissing,
    serialIdleTimeoutMs: options.serialIdleTimeoutMs !== undefined
      ? Number(options.serialIdleTimeoutMs)
      : secondsToMs(options.serial_idle_timeout),
    serialSessionTtlMs: options.serialSessionTtlMs !== undefined
      ? Number(options.serialSessionTtlMs)
      : secondsToMs(options.serial_session_ttl),
    readErrorAfterMs: Number(options.readErrorAfterMs) || 0,
    maxOutboundBytes: Number(options.maxOutboundBytes) || 0,
    helloRace: !!options.helloRace,
    helloDelayMs: Number(options.helloDelayMs) || 0,
    unplugged: new Set(),
  };
  const counts = {
    httpStatus: 0,
    wsUpgrades: 0,
    wsConnections: 0,
    authFailures: 0,
    openCommands: 0,
    writeCommands: 0,
    closeCommands: 0,
    pings: 0,
    closedEvents: 0,
    idleExpirations: 0,
    ttlExpirations: 0,
    slowClientDrops: 0,
    helloRaceFrames: 0,
  };
  const requests = [];
  const writes = [];
  const closedEvents = [];
  const clients = new Set();
  const sessions = new Map(); // ws -> {device, baud} (compatibility view)
  const pendingTimers = new Set();
  let activeSession = null;

  function resolveDevice(device) {
    if (typeof device !== 'string') return device;
    if (Object.prototype.hasOwnProperty.call(state.aliases, device)) {
      return state.aliases[device];
    }
    return device;
  }

  function authorized(req) {
    const header = req.headers && req.headers.authorization;
    if (!state.token) return !state.requireToken;
    return typeof header === 'string' && header === `Bearer ${state.token}`;
  }

  function serialPorts() {
    return state.ports
      .map((p) => resolveDevice(p))
      .filter((p) => !state.unplugged.has(p))
      .map((p) => ({ path: p, description: '' }));
  }

  function caps() {
    if (state.backendMissing) return {};
    return {
      serial: {
        ports: serialPorts(),
        open: activeSession
          ? {
            device: activeSession.device,
            baud: activeSession.baud,
            refs: activeSession.refs,
            clients: activeSession.owners.size,
          }
          : null,
        actions: ['status', 'list', 'open', 'close', 'write'],
      },
    };
  }

  const server = http.createServer((req, res) => {
    const parsed = new URL(req.url, 'http://127.0.0.1');
    requests.push({ method: req.method, path: parsed.pathname, search: parsed.search, headers: { ...req.headers } });
    const sendJson = (code, payload) => {
      const body = JSON.stringify(payload);
      res.writeHead(code, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) });
      res.end(body);
    };
    if (parsed.searchParams.has('token')) {
      sendJson(400, { ok: false, error: 'query token is not allowed; use Authorization header' });
      return;
    }
    if (!authorized(req)) {
      counts.authFailures += 1;
      sendJson(401, { ok: false, error: 'unauthorized' });
      return;
    }
    if (req.method === 'GET' && parsed.pathname === '/api/status') {
      counts.httpStatus += 1;
      sendJson(200, {
        ok: true,
        result: { name: 'mock-agent', version: '0.1', host: 'mock', port: server.address().port, caps: caps() },
      });
      return;
    }
    if (req.method === 'GET' && parsed.pathname === '/api/ping') {
      sendJson(200, { ok: true, result: 'pong' });
      return;
    }
    sendJson(404, { ok: false, error: 'not found' });
  });

  const wss = new WebSocketServer({ noServer: true, autoPong: state.autoPong });

  server.on('upgrade', (req, socket, head) => {
    const parsed = new URL(req.url, 'http://127.0.0.1');
    requests.push({ method: 'UPGRADE', path: parsed.pathname, search: parsed.search, headers: { ...req.headers } });
    counts.wsUpgrades += 1;
    if (parsed.searchParams.has('token')) {
      socket.write('HTTP/1.1 400 Bad Request\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }
    if (parsed.pathname !== '/ws') {
      socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }
    if (!authorized(req)) {
      counts.authFailures += 1;
      socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
  });

  // -- session lifecycle / expiry -----------------------------------------
  function clearTimer(timer) {
    if (!timer) return;
    clearTimeout(timer);
    pendingTimers.delete(timer);
  }

  function clearSessionTimers(session) {
    if (!session) return;
    clearTimer(session.idleTimer);
    clearTimer(session.ttlTimer);
    clearTimer(session.readErrorTimer);
    session.idleTimer = null;
    session.ttlTimer = null;
    session.readErrorTimer = null;
  }

  function scheduleSessionTimer(session, ms, fn) {
    const delay = Number(ms) || 0;
    if (!(delay > 0)) return null;
    const timer = setTimeout(() => {
      pendingTimers.delete(timer);
      if (activeSession === session) fn();
    }, delay);
    pendingTimers.add(timer);
    return timer;
  }

  function armIdleTimer(session) {
    if (!session) return;
    clearTimer(session.idleTimer);
    session.idleTimer = null;
    const ms = Number(state.serialIdleTimeoutMs) || 0;
    if (ms > 0 && activeSession === session) {
      session.idleTimer = scheduleSessionTimer(session, ms, () => {
        expireSession(session, 'idle_timeout');
      });
    }
  }

  function armTtlTimer(session) {
    if (!session) return;
    clearTimer(session.ttlTimer);
    session.ttlTimer = null;
    const ms = Number(state.serialSessionTtlMs) || 0;
    if (ms > 0 && activeSession === session) {
      session.ttlTimer = scheduleSessionTimer(session, ms, () => {
        expireSession(session, 'session_ttl');
      });
    }
  }

  function touchSession(session) {
    if (!session || activeSession !== session || !session.active) return;
    session.lastActivityAt = Date.now();
    armIdleTimer(session);
  }

  function disposeSession(session) {
    if (!session) return;
    clearSessionTimers(session);
    session.active = false;
    activeSession = null;
    sessions.clear();
  }

  function expireSession(session, reason) {
    if (!session || activeSession !== session) return false;
    clearSessionTimers(session);
    session.active = false;
    activeSession = null;
    sessions.clear();
    counts.closedEvents += 1;
    if (reason === 'idle_timeout') counts.idleExpirations += 1;
    if (reason === 'session_ttl') counts.ttlExpirations += 1;
    const event = { type: 'serial:closed', dev: session.device, reason };
    closedEvents.push({ ...event, at: Date.now() });
    broadcastJson(event);
    return true;
  }

  function openSession(ws, requestedDevice, realDevice, baud) {
    if (activeSession) {
      if (activeSession.device !== realDevice) {
        return { error: `serial port busy: ${activeSession.device} is already open` };
      }
      if (activeSession.baud !== baud) {
        return { error: `serial port ${realDevice} is already open at ${activeSession.baud} baud` };
      }
      activeSession.refs += 1;
      activeSession.owners.set(ws, (activeSession.owners.get(ws) || 0) + 1);
      sessions.set(ws, { device: realDevice, baud });
      touchSession(activeSession);
      return { ok: true, device: realDevice, baud, refs: activeSession.refs };
    }
    const session = {
      device: realDevice,
      requestedDevice,
      baud,
      refs: 1,
      owners: new Map([[ws, 1]]),
      openedAt: Date.now(),
      lastActivityAt: Date.now(),
      active: true,
      idleTimer: null,
      ttlTimer: null,
      readErrorTimer: null,
    };
    activeSession = session;
    sessions.set(ws, { device: realDevice, baud });
    armIdleTimer(session);
    armTtlTimer(session);
    if (Number(state.readErrorAfterMs) > 0) {
      session.readErrorTimer = scheduleSessionTimer(session, state.readErrorAfterMs, () => {
        expireSession(session, 'read_error');
      });
    }
    return { ok: true, device: realDevice, baud, refs: 1 };
  }

  function closeSessionForClient(ws, force = false) {
    const session = activeSession;
    if (!session) return { ok: true };
    const owned = session.owners.get(ws) || 0;
    if (!force && owned <= 0) return { error: 'serial session is owned by another client' };
    if (owned > 0) {
      if (owned > 1) session.owners.set(ws, owned - 1);
      else session.owners.delete(ws);
      session.refs -= 1;
    }
    sessions.delete(ws);
    if (session.refs > 0) {
      touchSession(session);
      return { ok: true, refs: session.refs };
    }
    disposeSession(session);
    return { ok: true };
  }

  function releaseClient(ws) {
    if (!activeSession) {
      sessions.delete(ws);
      return;
    }
    closeSessionForClient(ws, true);
  }

  // -- outbound helpers / slow-client backpressure -----------------------
  function dropSlowClient(ws) {
    counts.slowClientDrops += 1;
    ws._mockSlowDropped = true;
    try { ws.terminate(); } catch (e) { /* ignore */ }
  }

  function safeSend(ws, payload, options) {
    if (!ws || ws.readyState !== 1) return false;
    const len = Buffer.isBuffer(payload) ? payload.length : Buffer.byteLength(String(payload));
    if (ws._mockPaused) {
      ws._mockPausedBytes = (ws._mockPausedBytes || 0) + len;
      if (state.maxOutboundBytes > 0 && ws._mockPausedBytes > state.maxOutboundBytes) {
        dropSlowClient(ws);
        return false;
      }
    } else {
      const buffered = (typeof ws.bufferedAmount === 'number' ? ws.bufferedAmount : 0)
        + ((ws._socket && typeof ws._socket.writableLength === 'number') ? ws._socket.writableLength : 0);
      if (state.maxOutboundBytes > 0 && buffered + len > state.maxOutboundBytes) {
        dropSlowClient(ws);
        return false;
      }
    }
    try {
      if (options) ws.send(payload, options);
      else ws.send(payload);
      return true;
    } catch (e) {
      return false;
    }
  }

  function broadcastJson(obj) {
    const frame = JSON.stringify(obj);
    for (const ws of [...clients]) {
      safeSend(ws, frame);
    }
  }

  function sendSerialData(buf, dev) {
    const session = activeSession;
    if (session) touchSession(session);
    const sessionDev = dev
      ? resolveDevice(dev)
      : ((session && session.device) || state.ports[0]);
    broadcastJson({ type: 'serial:data', dev: sessionDev, data: Buffer.from(buf).toString('base64') });
  }

  function sendSerialClosed(dev, reason) {
    const session = activeSession;
    const target = dev
      ? resolveDevice(dev)
      : ((session && session.device) || state.ports[0]);
    if (session && session.device === target) {
      clearSessionTimers(session);
      session.active = false;
      activeSession = null;
      sessions.clear();
    }
    counts.closedEvents += 1;
    const event = { type: 'serial:closed', dev: target, reason: reason || 'idle timeout' };
    closedEvents.push({ ...event, at: Date.now() });
    broadcastJson(event);
  }

  function sendBinary(buf) {
    const data = Buffer.from(buf);
    for (const ws of [...clients]) safeSend(ws, data, { binary: true });
  }

  function sendRaw(text) {
    const frame = String(text);
    for (const ws of [...clients]) safeSend(ws, frame);
  }

  function sendHello(ws) {
    if (ws.readyState !== 1) return;
    if (state.helloRace) {
      counts.helloRaceFrames += 1;
      const dev = (activeSession && activeSession.device) || state.ports[0];
      safeSend(ws, JSON.stringify({
        type: 'serial:data',
        dev,
        data: Buffer.from('pre-hello').toString('base64'),
      }));
    }
    safeSend(ws, JSON.stringify({
      type: 'hello',
      result: { name: 'mock-agent', version: '0.1', caps: caps() },
    }));
  }

  wss.on('connection', (ws) => {
    counts.wsConnections += 1;
    clients.add(ws);
    ws._mockPaused = false;
    ws._mockPausedBytes = 0;
    ws.on('ping', () => { counts.pings += 1; });
    ws.on('close', () => {
      clients.delete(ws);
      releaseClient(ws);
    });
    ws.on('error', () => { /* ignore */ });

    if (state.helloDelayMs > 0) {
      const timer = setTimeout(() => {
        pendingTimers.delete(timer);
        sendHello(ws);
      }, state.helloDelayMs);
      pendingTimers.add(timer);
    } else {
      sendHello(ws);
    }

    ws.on('message', (data, isBinary) => {
      if (isBinary) return;
      let msg;
      try { msg = JSON.parse(data.toString('utf8')); } catch (e) { return; }
      if (!msg || typeof msg !== 'object') return;
      const id = msg.id;
      const reply = (payload) => {
        safeSend(ws, JSON.stringify({ ...payload, id }));
      };
      if (msg.cmd === 'device:serial:open') {
        counts.openCommands += 1;
        if (state.serialOpenError) {
          reply({ ok: false, error: state.serialOpenError });
          return;
        }
        if (state.openFailures > 0) {
          state.openFailures -= 1;
          reply({ ok: false, error: 'serial port busy: ' + (msg.args && msg.args.device) + ' is already open' });
          return;
        }
        const args = msg.args || {};
        const requested = args.device;
        const real = resolveDevice(requested);
        if (state.unplugged.has(real) || state.unplugged.has(requested)) {
          reply({ ok: false, error: 'serial device not found: ' + real });
          return;
        }
        const result = openSession(ws, requested, real, args.baud);
        if (result.error) {
          reply({ ok: false, error: result.error });
          return;
        }
        if (state.earlyDataOnOpen) {
          // Simulate serial:data racing ahead of the open reply.
          safeSend(ws, JSON.stringify({
            type: 'serial:data',
            dev: real,
            data: Buffer.from(state.earlyDataOnOpen).toString('base64'),
          }));
        }
        reply(result);
        return;
      }
      if (msg.cmd === 'device:serial:write') {
        counts.writeCommands += 1;
        const b64 = msg.args && msg.args.data;
        let buf;
        try { buf = Buffer.from(String(b64 || ''), 'base64'); } catch (e) { buf = Buffer.alloc(0); }
        writes.push(buf);
        if (state.writeError) {
          reply({ ok: false, error: state.writeError });
          return;
        }
        const session = activeSession;
        if (!session) {
          reply({ ok: false, error: 'serial port not open' });
          return;
        }
        if (!session.owners.has(ws)) {
          reply({ ok: false, error: 'serial port is owned by another client' });
          return;
        }
        touchSession(session);
        const respond = () => {
          if (state.withholdWrites) return;
          reply({ ok: true, bytes: buf.length });
          if (state.echo && buf.length > 0) {
            sendSerialData(buf, session.device);
          }
        };
        if (state.writeDelayMs > 0) {
          const timer = setTimeout(() => { pendingTimers.delete(timer); respond(); }, state.writeDelayMs);
          pendingTimers.add(timer);
        } else {
          respond();
        }
        return;
      }
      if (msg.cmd === 'device:serial:close') {
        counts.closeCommands += 1;
        const result = closeSessionForClient(ws);
        if (result.error) reply({ ok: false, error: result.error });
        else reply(result);
        return;
      }
      if (msg.cmd === 'ping') {
        reply({ ok: true, result: 'pong' });
        return;
      }
      reply({ ok: false, error: 'unknown command: ' + msg.cmd });
    });
  });

  function dropAllClients() {
    for (const ws of Array.from(clients)) {
      try { ws.terminate(); } catch (e) { /* ignore */ }
    }
  }

  function closeClient(ws) {
    try { ws.close(); } catch (e) { /* ignore */ }
  }

  function resolveClient(target) {
    if (target && typeof target === 'object') return target;
    const list = Array.from(clients);
    if (typeof target === 'number') return list[target] || null;
    return list[0] || null;
  }

  function pauseClient(target) {
    const ws = resolveClient(target);
    if (!ws) return false;
    ws._mockPaused = true;
    ws._mockPausedBytes = 0;
    try { if (ws._socket) ws._socket.pause(); } catch (e) { /* ignore */ }
    return true;
  }

  function resumeClient(target) {
    const ws = resolveClient(target);
    if (!ws) return false;
    ws._mockPaused = false;
    ws._mockPausedBytes = 0;
    try { if (ws._socket) ws._socket.resume(); } catch (e) { /* ignore */ }
    return true;
  }

  function hotUnplug(device) {
    const session = activeSession;
    const target = device
      ? resolveDevice(device)
      : ((session && session.device) || state.ports[0]);
    state.unplugged.add(target);
    if (session && session.device === target) expireSession(session, 'hot_unplug');
    return target;
  }

  function replug(device) {
    if (device === undefined || device === null) {
      state.unplugged.clear();
      return;
    }
    state.unplugged.delete(resolveDevice(device));
    state.unplugged.delete(device);
  }

  function injectReadError(reason = 'read_error') {
    if (!activeSession) return false;
    return expireSession(activeSession, reason);
  }

  return {
    state,
    counts,
    requests,
    writes,
    closedEvents,
    clients,
    sessions,
    get activeSession() { return activeSession; },
    listen() {
      return new Promise((resolve) => {
        server.listen(0, '127.0.0.1', () => resolve({ host: '127.0.0.1', port: server.address().port }));
      });
    },
    get port() { return server.address() ? server.address().port : 0; },
    sendSerialData,
    sendSerialClosed,
    sendBinary,
    sendRaw,
    dropAllClients,
    closeClient,
    pauseClient,
    resumeClient,
    hotUnplug,
    replug,
    injectReadError,
    expireSession(reason = 'manual') {
      return activeSession ? expireSession(activeSession, reason) : false;
    },
    close() {
      for (const timer of pendingTimers) clearTimeout(timer);
      pendingTimers.clear();
      if (activeSession) clearSessionTimers(activeSession);
      activeSession = null;
      sessions.clear();
      for (const ws of Array.from(clients)) {
        try { ws.terminate(); } catch (e) { /* ignore */ }
      }
      clients.clear();
      return new Promise((resolve) => {
        wss.close(() => {
          server.close(() => resolve({ residualClients: clients.size }));
        });
      });
    },
  };
}

module.exports = { makeMockDeviceAgent };
