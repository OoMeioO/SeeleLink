/**
 * Minimal mock SeeleLink Device Agent (HTTP/WS 9400 protocol) for transport tests.
 *
 * Implements the fixed A-02 protocol surface used by electron/net-serial.cjs:
 *   GET /api/status (Authorization: Bearer <token> only; query token rejected)
 *   GET /ws          (WS upgrade with Authorization header; hello + commands)
 *   device:serial:open / write / close, serial:data events, WS ping/pong.
 *
 * Test-only: lives under tests/unit/helpers and is never imported by production.
 */
'use strict';

const http = require('http');
const { WebSocketServer } = require('ws');

function makeMockDeviceAgent(options = {}) {
  const state = {
    token: options.token || '',
    ports: Array.isArray(options.ports) ? options.ports.slice() : ['/dev/ttyUSB0'],
    echo: options.echo !== false,
    autoPong: options.autoPong !== false,
    openFailures: Number(options.openFailures) || 0,
    writeDelayMs: Number(options.writeDelayMs) || 0,
    withholdWrites: !!options.withholdWrites,
    writeError: options.writeError || null,
    serialOpenError: options.serialOpenError || null,
    requireToken: options.requireToken === true,
    backendMissing: !!options.backendMissing,
    deviceAliases: options.deviceAliases && typeof options.deviceAliases === 'object' ? { ...options.deviceAliases } : {},
    earlyDataOnOpen: typeof options.earlyDataOnOpen === 'string' ? options.earlyDataOnOpen : null,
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
  };
  const requests = [];
  const writes = [];
  const clients = new Set();
  const sessions = new Map(); // ws -> {device, baud}
  const pendingTimers = new Set();

  function authorized(req) {
    const header = req.headers && req.headers.authorization;
    if (!state.token) return !state.requireToken;
    return typeof header === 'string' && header === `Bearer ${state.token}`;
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
      const caps = state.backendMissing
        ? {}
        : { serial: { ports: state.ports.map((p) => ({ path: p, description: '' })), open: null, actions: ['status', 'list', 'open', 'close', 'write'] } };
      sendJson(200, {
        ok: true,
        result: { name: 'mock-agent', version: '0.1', host: 'mock', port: server.address().port, caps },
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

  wss.on('connection', (ws) => {
    counts.wsConnections += 1;
    clients.add(ws);
    ws.on('ping', () => { counts.pings += 1; });
    ws.on('close', () => {
      clients.delete(ws);
      sessions.delete(ws);
    });
    ws.on('error', () => { /* ignore */ });
    const caps = state.backendMissing
      ? {}
      : { serial: { ports: state.ports.map((p) => ({ path: p, description: '' })), open: null, actions: ['status', 'list', 'open', 'close', 'write'] } };
    ws.send(JSON.stringify({ type: 'hello', result: { name: 'mock-agent', version: '0.1', caps } }));

    ws.on('message', (data, isBinary) => {
      if (isBinary) return;
      let msg;
      try { msg = JSON.parse(data.toString('utf8')); } catch (e) { return; }
      if (!msg || typeof msg !== 'object') return;
      const id = msg.id;
      const reply = (payload) => {
        if (ws.readyState === 1) ws.send(JSON.stringify({ ...payload, id }));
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
        const reported = state.deviceAliases[requested] || requested;
        sessions.set(ws, { device: reported, baud: args.baud });
        if (state.earlyDataOnOpen) {
          // Simulate serial:data racing ahead of the open reply.
          ws.send(JSON.stringify({
            type: 'serial:data',
            dev: reported,
            data: Buffer.from(state.earlyDataOnOpen).toString('base64'),
          }));
        }
        reply({ ok: true, device: reported, baud: args.baud, refs: 1 });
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
        const session = sessions.get(ws);
        const respond = () => {
          if (state.withholdWrites) return;
          reply({ ok: true, bytes: buf.length });
          if (state.echo && session && buf.length > 0) {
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
        sessions.delete(ws);
        reply({ ok: true });
        return;
      }
      if (msg.cmd === 'ping') {
        reply({ ok: true, result: 'pong' });
        return;
      }
      reply({ ok: false, error: 'unknown command: ' + msg.cmd });
    });
  });

  function sendSerialData(buf, dev) {
    const sessionDev = dev || (Array.from(sessions.values())[0] && Array.from(sessions.values())[0].device) || state.ports[0];
    const frame = JSON.stringify({ type: 'serial:data', dev: sessionDev, data: Buffer.from(buf).toString('base64') });
    for (const ws of clients) {
      if (ws.readyState === 1) ws.send(frame);
    }
  }

  function sendSerialClosed(dev, reason) {
    const frame = JSON.stringify({ type: 'serial:closed', dev: dev || state.ports[0], reason: reason || 'idle timeout' });
    for (const ws of clients) {
      if (ws.readyState === 1) ws.send(frame);
    }
  }

  function sendBinary(buf) {
    for (const ws of clients) {
      if (ws.readyState === 1) ws.send(Buffer.from(buf), { binary: true });
    }
  }

  function sendRaw(text) {
    for (const ws of clients) {
      if (ws.readyState === 1) ws.send(String(text));
    }
  }

  function dropAllClients() {
    for (const ws of Array.from(clients)) {
      try { ws.terminate(); } catch (e) { /* ignore */ }
    }
  }

  function closeClient(ws) {
    try { ws.close(); } catch (e) { /* ignore */ }
  }

  return {
    state,
    counts,
    requests,
    writes,
    clients,
    sessions,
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
    close() {
      for (const timer of pendingTimers) clearTimeout(timer);
      pendingTimers.clear();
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
