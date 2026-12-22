/**
 * Mock Device Agent (HTTP/WS equivalent of the 9400 protocol) tests.
 *
 * Uses only built-in http/net for HTTP assertions and the existing `ws`
 * dependency as the client (the mock server itself is zero-dependency).
 */
import { describe, it, expect, afterEach } from 'vitest';
import http from 'http';
import net from 'net';
import { createRequire } from 'module';

const require = createRequire(import.meta.url);
const { createMockDeviceAgent } = require('../support/mock-device-agent.cjs');
const { WebSocket } = require('ws');

const TOKEN = 'sim-token-1';
const agents: any[] = [];

afterEach(async () => {
  while (agents.length > 0) {
    const agent = agents.pop();
    try { await agent.close(); } catch (e) { /* ignore */ }
  }
});

async function makeAgent(options: any = {}) {
  const agent = await createMockDeviceAgent(options);
  agents.push(agent);
  return agent;
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(predicate: () => boolean, timeoutMs = 1500, label = 'condition') {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await sleep(5);
  }
  if (!predicate()) throw new Error(`timed out waiting for ${label}`);
}

function b64(text: string | Buffer) {
  return Buffer.from(text).toString('base64');
}

function httpReq(agent: any, opts: any = {}) {
  return new Promise<any>((resolve, reject) => {
    const body = opts.body === undefined
      ? null
      : (typeof opts.body === 'string' ? opts.body : JSON.stringify(opts.body));
    const headers: any = { ...(opts.headers || {}) };
    if (opts.token !== undefined) headers.Authorization = `Bearer ${opts.token}`;
    if (body !== null) {
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = Buffer.byteLength(body);
    }
    const req = http.request({
      hostname: agent.host,
      port: agent.port,
      path: opts.path || '/',
      method: opts.method || 'GET',
      headers,
      timeout: opts.timeout || 2000,
    }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json: any = null;
        try { json = JSON.parse(text); } catch (e) { /* not json */ }
        resolve({ status: res.statusCode, headers: res.headers, body: text, json });
      });
    });
    req.on('timeout', () => req.destroy(new Error('request timeout')));
    req.on('error', reject);
    if (body !== null) req.write(body);
    req.end();
  });
}

function wsConnect(agent: any, opts: any = {}) {
  return new Promise<any>((resolve, reject) => {
    const headers: any = opts.headers !== undefined
      ? opts.headers
      : (opts.token !== undefined ? { Authorization: `Bearer ${opts.token}` } : {});
    const path = opts.path || '/ws';
    const ws = new WebSocket(`ws://${agent.host}:${agent.port}${path}`, { headers });
    const state: any = {
      ws,
      messages: [] as any[],
      rawMessages: [] as string[],
      opened: false,
      closed: false,
      closeCode: null,
      closeReason: '',
      errors: [] as any[],
      unexpected: null as any,
      pongs: 0,
      pings: 0,
    };
    let settled = false;
    const settle = (err?: any) => {
      if (settled) return;
      settled = true;
      if (err) reject(err);
      else resolve(state);
    };
    ws.on('open', () => { state.opened = true; settle(); });
    ws.on('message', (data: any) => {
      const text = data.toString();
      state.rawMessages.push(text);
      try { state.messages.push(JSON.parse(text)); } catch (e) { state.messages.push(text); }
    });
    ws.on('ping', () => { state.pings += 1; });
    ws.on('pong', () => { state.pongs += 1; });
    ws.on('close', (code: number, reason: Buffer) => {
      state.closed = true;
      state.closeCode = code;
      state.closeReason = reason.toString();
      if (!settled) settle(new Error(`websocket closed before open (${code})`));
    });
    ws.on('unexpected-response', (_req: any, res: any) => {
      state.unexpected = { statusCode: res.statusCode };
      res.resume();
      settle();
    });
    ws.on('error', (err: any) => {
      state.errors.push(err);
      if (!settled) settle(err);
    });
  });
}

async function wsWaitMessage(state: any, predicate: (msg: any) => boolean, timeoutMs = 1500, label = 'ws message') {
  await waitFor(() => state.messages.some(predicate), timeoutMs, label);
  return state.messages.find(predicate);
}

function wsSendCommand(state: any, id: number, cmd: string, args: any = {}) {
  state.ws.send(JSON.stringify({ id, cmd, args }));
}

async function rawHttp(agent: any, raw: string, timeoutMs = 1500) {
  return new Promise<any>((resolve, reject) => {
    const socket = net.connect({ host: agent.host, port: agent.port });
    const chunks: Buffer[] = [];
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      try { socket.destroy(); } catch (e) { /* ignore */ }
      resolve(Buffer.concat(chunks).toString('utf8'));
    };
    const timer = setTimeout(finish, timeoutMs);
    socket.on('connect', () => socket.write(raw));
    socket.on('data', (c) => chunks.push(Buffer.from(c)));
    socket.on('close', () => { clearTimeout(timer); finish(); });
    socket.on('error', (err) => { clearTimeout(timer); reject(err); });
  });
}

describe('mock Device Agent HTTP', () => {
  it('enforces Bearer header auth, rejects query tokens and serves status/caps/ping', async () => {
    const agent = await makeAgent({ token: TOKEN });

    const ping = await httpReq(agent, { path: '/api/ping' });
    expect(ping.status).toBe(200);
    expect(ping.json).toEqual({ ok: true, result: 'pong' });

    const noAuth = await httpReq(agent, { path: '/api/status' });
    expect(noAuth.status).toBe(401);
    expect(noAuth.json.ok).toBe(false);

    const wrong = await httpReq(agent, { path: '/api/status', token: 'wrong-token' });
    expect(wrong.status).toBe(401);

    const status = await httpReq(agent, { path: '/api/status', token: TOKEN });
    expect(status.status).toBe(200);
    expect(status.json.ok).toBe(true);
    expect(status.json.result.name).toBe('mock-agent');
    expect(status.json.result.port).toBe(agent.port);
    expect(status.json.result.caps.serial.ports.map((p: any) => p.path)).toContain('/dev/ttySIM0');

    const caps = await httpReq(agent, { path: '/api/caps', token: TOKEN });
    expect(caps.status).toBe(200);
    expect(caps.json.result.serial.actions).toEqual(['status', 'list', 'open', 'close', 'write']);

    // Query-string token is rejected even when a valid header is present.
    const queryToken = await httpReq(agent, { path: `/api/status?token=${TOKEN}`, token: TOKEN });
    expect(queryToken.status).toBe(400);
    expect(queryToken.json.error).toMatch(/query token/i);

    const pingQuery = await httpReq(agent, { path: `/api/ping?token=${TOKEN}` });
    expect(pingQuery.status).toBe(400);

    const notFound = await httpReq(agent, { path: '/nope', token: TOKEN });
    expect(notFound.status).toBe(404);
  });

  it('allows loopback without token only when configured as the fixed agent does', async () => {
    const loopbackAgent = await makeAgent({ token: '' });
    const status = await httpReq(loopbackAgent, { path: '/api/status' });
    expect(status.status).toBe(200);
    expect(status.json.ok).toBe(true);
  });

  it('handles commands and validates payloads', async () => {
    const agent = await makeAgent({ token: TOKEN });
    const ping = await httpReq(agent, {
      method: 'POST', path: '/api/command', token: TOKEN, body: { cmd: 'ping' },
    });
    expect(ping.status).toBe(200);
    expect(ping.json).toEqual({ ok: true, result: 'pong' });

    const list = await httpReq(agent, {
      method: 'POST', path: '/api/command', token: TOKEN, body: { cmd: 'device:serial:list' },
    });
    expect(list.json.ok).toBe(true);
    expect(list.json.result.ports.map((p: any) => p.path)).toContain('/dev/ttySIM0');

    const unknown = await httpReq(agent, {
      method: 'POST', path: '/api/command', token: TOKEN, body: { cmd: 'nope' },
    });
    expect(unknown.json).toEqual({ ok: false, error: 'unknown command: nope' });

    const malformed = await httpReq(agent, {
      method: 'POST', path: '/api/command', token: TOKEN, body: { cmd: 'device:serial' },
    });
    expect(malformed.json.ok).toBe(false);
    expect(malformed.json.error).toMatch(/malformed command/);

    const noCap = await httpReq(agent, {
      method: 'POST', path: '/api/command', token: TOKEN, body: { cmd: 'device:display:image' },
    });
    expect(noCap.json.ok).toBe(false);
    expect(noCap.json.error).toMatch(/not available/);

    const noAuth = await httpReq(agent, {
      method: 'POST', path: '/api/command', body: { cmd: 'ping' },
    });
    expect(noAuth.status).toBe(401);

    const badRoute = await httpReq(agent, {
      method: 'POST', path: '/api/other', token: TOKEN, body: { cmd: 'ping' },
    });
    expect(badRoute.status).toBe(404);
  });

  it('enforces HTTP body limits and rejects chunked bodies / invalid JSON', async () => {
    const agent = await makeAgent({ token: TOKEN, httpMaxBody: 64 });
    const tooLarge = await httpReq(agent, {
      method: 'POST',
      path: '/api/command',
      token: TOKEN,
      body: { cmd: 'ping', args: { pad: 'x'.repeat(200) } },
    });
    expect(tooLarge.status).toBe(413);
    expect(tooLarge.json.error).toMatch(/too large/);

    const invalidJson = await httpReq(agent, {
      method: 'POST', path: '/api/command', token: TOKEN, body: '{bad',
    });
    expect(invalidJson.status).toBe(400);
    expect(invalidJson.json.error).toMatch(/invalid json/);

    const notObject = await httpReq(agent, {
      method: 'POST', path: '/api/command', token: TOKEN, body: '[]',
    });
    expect(notObject.status).toBe(400);

    const chunked = await rawHttp(agent, [
      'POST /api/command HTTP/1.1',
      `Host: ${agent.host}:${agent.port}`,
      `Authorization: Bearer ${TOKEN}`,
      'Transfer-Encoding: chunked',
      'Connection: close',
      '',
      '2',
      '{}',
      '0',
      '',
      '',
    ].join('\r\n'));
    expect(chunked).toContain('400');
    expect(chunked).toMatch(/chunked request bodies are not supported/i);
  });

  it('caps concurrent connections with 503', async () => {
    const agent = await makeAgent({ token: TOKEN, maxConnections: 1 });
    const first = await new Promise<any>((resolve, reject) => {
      const socket = net.connect({ host: agent.host, port: agent.port });
      socket.once('connect', () => resolve(socket));
      socket.once('error', reject);
    });
    await waitFor(() => agent.stats.activeConnections === 1, 500, 'first socket active');
    const second = await rawHttp(agent, [
      'GET /api/ping HTTP/1.1',
      `Host: ${agent.host}:${agent.port}`,
      'Connection: close',
      '',
      '',
    ].join('\r\n'));
    expect(second).toContain('503');
    first.destroy();
    await waitFor(() => agent.stats.activeConnections === 0, 500, 'first socket closed');
    const ok = await httpReq(agent, { path: '/api/ping' });
    expect(ok.status).toBe(200);
  });

  it('supports response delay and slow request reads', async () => {
    const agent = await makeAgent({
      token: TOKEN,
      fault: { responseDelayMs: 40, slowReadDelayMs: 30 },
    });
    const t0 = Date.now();
    const res = await httpReq(agent, { path: '/api/ping' });
    expect(res.status).toBe(200);
    expect(Date.now() - t0).toBeGreaterThanOrEqual(25);

    const t1 = Date.now();
    const cmd = await httpReq(agent, {
      method: 'POST', path: '/api/command', token: TOKEN, body: { cmd: 'ping' },
    });
    expect(cmd.status).toBe(200);
    expect(Date.now() - t1).toBeGreaterThanOrEqual(40);
  });

  it('applies flap (first K connections fail) and RST', async () => {
    const agent = await makeAgent({ token: TOKEN });
    agent.setFlap({ failFirst: 1, mode: 'rst' });
    let firstFailed = false;
    try {
      await httpReq(agent, { path: '/api/ping' });
    } catch (e) {
      firstFailed = true;
    }
    expect(firstFailed).toBe(true);
    await sleep(20);
    const second = await httpReq(agent, { path: '/api/ping' });
    expect(second.status).toBe(200);
    expect(agent.stats.flakyFailures).toBe(1);
  });
});

describe('mock Device Agent WebSocket', () => {
  it('authenticates upgrades and rejects query tokens', async () => {
    const agent = await makeAgent({ token: TOKEN });

    const noAuth = await wsConnect(agent, {});
    expect(noAuth.unexpected).toEqual({ statusCode: 401 });

    const wrong = await wsConnect(agent, { token: 'wrong-token' });
    expect(wrong.unexpected).toEqual({ statusCode: 401 });

    const queryToken = await wsConnect(agent, {
      path: `/ws?token=${TOKEN}`,
      headers: { Authorization: `Bearer ${TOKEN}` },
    });
    expect(queryToken.unexpected).toEqual({ statusCode: 400 });

    const ok = await wsConnect(agent, { token: TOKEN });
    expect(ok.opened).toBe(true);
    const hello = await wsWaitMessage(ok, (m) => m.type === 'hello', 1000, 'hello');
    expect(hello.result.name).toBe('mock-agent');
    ok.ws.close();
  });

  it('bridges serial open/write/close over HTTP and WS with serial:data events', async () => {
    const agent = await makeAgent({
      token: TOKEN,
      profiles: {
        '/dev/ttySIM0': { profile: 'echo' },
        '/dev/ttySIM1': { profile: 'line' },
      },
    });
    const ws = await wsConnect(agent, { token: TOKEN });
    await wsWaitMessage(ws, (m) => m.type === 'hello', 1000, 'hello');

    const open = await httpReq(agent, {
      method: 'POST',
      path: '/api/command',
      token: TOKEN,
      body: { cmd: 'device:serial:open', args: { device: '/dev/ttySIM0', baud: 115200 } },
    });
    expect(open.json).toMatchObject({ ok: true, device: '/dev/ttySIM0', baud: 115200, refs: 1 });

    const write = await httpReq(agent, {
      method: 'POST',
      path: '/api/command',
      token: TOKEN,
      body: { cmd: 'device:serial:write', args: { data: b64('hello') } },
    });
    expect(write.json).toEqual({ ok: true, bytes: 5 });
    const data1 = await wsWaitMessage(
      ws,
      (m) => m.type === 'serial:data' && Buffer.from(m.data, 'base64').toString() === 'hello',
      1000,
      'serial hello',
    );
    expect(data1.dev).toBe('/dev/ttySIM0');

    // Second owner via WS, same device/baud.
    wsSendCommand(ws, 1, 'device:serial:open', { device: '/dev/ttySIM0', baud: 115200 });
    const openReply = await wsWaitMessage(ws, (m) => m.id === 1, 1000, 'ws open reply');
    expect(openReply).toMatchObject({ ok: true, refs: 2 });

    // Different baud / different device are rejected while open.
    wsSendCommand(ws, 2, 'device:serial:open', { device: '/dev/ttySIM0', baud: 9600 });
    const baudErr = await wsWaitMessage(ws, (m) => m.id === 2, 1000, 'baud error');
    expect(baudErr.ok).toBe(false);
    expect(baudErr.error).toMatch(/already open at 115200/);

    wsSendCommand(ws, 3, 'device:serial:open', { device: '/dev/ttySIM1', baud: 115200 });
    const busyErr = await wsWaitMessage(ws, (m) => m.id === 3, 1000, 'busy error');
    expect(busyErr.ok).toBe(false);
    expect(busyErr.error).toMatch(/busy/);

    wsSendCommand(ws, 4, 'device:serial:write', { data: b64('world') });
    const writeReply = await wsWaitMessage(ws, (m) => m.id === 4, 1000, 'ws write reply');
    expect(writeReply).toEqual({ ok: true, bytes: 5, id: 4 });
    await wsWaitMessage(
      ws,
      (m) => m.type === 'serial:data' && Buffer.from(m.data, 'base64').toString() === 'world',
      1000,
      'serial world',
    );

    // HTTP client cannot close a session it does not own.
    const foreignClose = await httpReq(agent, {
      method: 'POST',
      path: '/api/command',
      token: TOKEN,
      body: { cmd: 'device:serial:close' },
    });
    // HTTP client also owns a ref from the initial open, so close decrements its ref.
    expect(foreignClose.json).toMatchObject({ ok: true, refs: 1 });

    wsSendCommand(ws, 5, 'device:serial:close');
    const closeReply = await wsWaitMessage(ws, (m) => m.id === 5, 1000, 'ws close reply');
    expect(closeReply).toEqual({ ok: true, id: 5 });
    expect(agent.session).toBe(null);

    // Invalid payloads.
    wsSendCommand(ws, 6, 'device:serial:open', { device: '/dev/ttyNOPE', baud: 115200 });
    const badDev = await wsWaitMessage(ws, (m) => m.id === 6, 1000, 'bad device');
    expect(badDev.error).toMatch(/allowlist/);

    wsSendCommand(ws, 7, 'device:serial:write', { data: b64('x') });
    const notOpen = await wsWaitMessage(ws, (m) => m.id === 7, 1000, 'not open');
    expect(notOpen.error).toMatch(/not open/);

    // Line profile over WS.
    wsSendCommand(ws, 8, 'device:serial:open', { device: '/dev/ttySIM1', baud: 9600 });
    const lineOpen = await wsWaitMessage(ws, (m) => m.id === 8, 1000, 'line open');
    expect(lineOpen).toMatchObject({ ok: true, device: '/dev/ttySIM1', baud: 9600 });
    wsSendCommand(ws, 9, 'device:serial:write', { data: b64('ping\n') });
    await wsWaitMessage(
      ws,
      (m) => m.type === 'serial:data' && Buffer.from(m.data, 'base64').toString() === 'PONG\r\n',
      1000,
      'line PONG',
    );
    wsSendCommand(ws, 10, 'device:serial:close');
    await wsWaitMessage(ws, (m) => m.id === 10, 1000, 'line close');

    wsSendCommand(ws, 11, 'device:serial:open', { device: '/dev/ttySIM0', baud: 115200 });
    await wsWaitMessage(ws, (m) => m.id === 11, 1000, 'reopen');
    wsSendCommand(ws, 12, 'device:serial:write', { data: '!!!not-base64!!!' });
    const badB64 = await wsWaitMessage(ws, (m) => m.id === 12, 1000, 'bad base64');
    expect(badB64.error).toMatch(/invalid base64/);

    // Closing the WS releases its ownership ref.
    ws.ws.close();
    await waitFor(() => agent.session === null, 1000, 'session released on ws close');
  });

  it('handles ping/pong, binary frames and invalid JSON', async () => {
    const agent = await makeAgent({ token: TOKEN });
    const ws = await wsConnect(agent, { token: TOKEN });
    await wsWaitMessage(ws, (m) => m.type === 'hello', 1000, 'hello');

    wsSendCommand(ws, 1, 'ping');
    const pong = await wsWaitMessage(ws, (m) => m.id === 1, 1000, 'ping reply');
    expect(pong).toEqual({ ok: true, result: 'pong', id: 1 });

    ws.ws.send('{bad json');
    const badJson = await wsWaitMessage(ws, (m) => m.error === 'bad json', 1000, 'bad json reply');
    expect(badJson.ok).toBe(false);

    ws.ws.send('[]');
    await waitFor(
      () => ws.messages.filter((m) => m && m.error === 'bad json').length >= 2,
      1000,
      'array bad json reply',
    );

    ws.ws.send(Buffer.from([0x00, 0xff, 0x01]));
    await waitFor(() => agent.stats.binaryFrames === 1, 1000, 'binary frame');

    ws.ws.ping(Buffer.from('hi'));
    await waitFor(() => ws.pongs >= 1, 1000, 'client ping pong');
    expect(agent.stats.wsPingsReceived).toBeGreaterThanOrEqual(1);

    ws.ws.close();
    await waitFor(() => ws.closed, 1000, 'ws closed');
  });

  it('enforces the WebSocket frame size limit with close code 1009', async () => {
    const agent = await makeAgent({ token: TOKEN, wsMaxFrameBytes: 64 });
    const ws = await wsConnect(agent, { token: TOKEN });
    await wsWaitMessage(ws, (m) => m.type === 'hello', 1000, 'hello');
    ws.ws.send(JSON.stringify({ id: 1, cmd: 'ping', args: { pad: 'x'.repeat(200) } }));
    await waitFor(() => ws.closed, 1500, 'frame-limit close');
    expect(ws.closeCode).toBe(1009);
    expect(agent.stats.protocolErrors.some((e: any) => e.type === 'frame-too-large')).toBe(true);
  });

  it('limits WebSocket clients with close code 1013', async () => {
    const agent = await makeAgent({ token: TOKEN, maxWsClients: 1 });
    const first = await wsConnect(agent, { token: TOKEN });
    await wsWaitMessage(first, (m) => m.type === 'hello', 1000, 'hello');
    const second = await wsConnect(agent, { token: TOKEN });
    await waitFor(() => second.closed || second.errors.length > 0, 1500, 'second client rejected');
    if (!second.closed) {
      await waitFor(() => second.closed, 1000, 'second closed');
    }
    expect(second.closeCode).toBe(1013);
    expect(first.closed).toBe(false);
    first.ws.close();
  });

  it('sends heartbeat pings and closes on missing pong', async () => {
    const agent = await makeAgent({
      token: TOKEN,
      heartbeatIntervalMs: 20,
      heartbeatTimeoutMs: 120,
    });
    const ws = await wsConnect(agent, { token: TOKEN });
    await wsWaitMessage(ws, (m) => m.type === 'hello', 1000, 'hello');
    await waitFor(() => agent.stats.pingsSent >= 2 && agent.stats.pongsReceived >= 2, 1500, 'heartbeats');
    expect(ws.closed).toBe(false);
    expect(ws.pings).toBeGreaterThanOrEqual(1);
    ws.ws.close();
    await waitFor(() => ws.closed, 1000, 'ws closed');

    const timeoutAgent = await makeAgent({
      token: TOKEN,
      heartbeatIntervalMs: 20,
      heartbeatTimeoutMs: 60,
    });
    const paused = await wsConnect(timeoutAgent, { token: TOKEN });
    await wsWaitMessage(paused, (m) => m.type === 'hello', 1000, 'timeout hello');
    timeoutAgent.pauseReading();
    await waitFor(() => timeoutAgent.stats.heartbeatTimeouts >= 1, 1500, 'heartbeat timeout');
    timeoutAgent.resumeReading();
    await waitFor(() => paused.closed, 1500, 'paused ws closed');
  });

  it('supports half-open, paused/chunked writes, large events and RST', async () => {
    const agent = await makeAgent({ token: TOKEN });
    const ws = await wsConnect(agent, { token: TOKEN });
    await wsWaitMessage(ws, (m) => m.type === 'hello', 1000, 'hello');

    // Half-open: reading paused, commands are not processed until resume.
    agent.halfOpen();
    wsSendCommand(ws, 1, 'ping');
    await sleep(50);
    expect(ws.messages.some((m) => m.id === 1)).toBe(false);
    agent.resumeReading();
    const resumed = await wsWaitMessage(ws, (m) => m.id === 1, 1000, 'resumed ping');
    expect(resumed.result).toBe('pong');

    // Paused writes hold outbound frames until resumed.
    agent.pauseWrites();
    agent.sendEvent({ type: 'test:paused', seq: 1 });
    await sleep(40);
    expect(ws.messages.some((m) => m.type === 'test:paused')).toBe(false);
    agent.resumeWrites();
    await wsWaitMessage(ws, (m) => m.type === 'test:paused', 1000, 'resumed event');

    // Chunked/slow writes preserve complete WS messages.
    agent.setFault({ writeChunkSize: 7, writeDelayMs: 2 });
    agent.sendLargeText(200);
    const large = await wsWaitMessage(ws, (m) => m.type === 'test:data', 1500, 'large event');
    expect(large.data.length).toBe(200);
    agent.setFault({ writeChunkSize: 0, writeDelayMs: 0 });

    // RST closes the connection.
    agent.resetConnections('rst');
    await waitFor(() => ws.closed || ws.errors.length > 0, 1500, 'rst close');
    await waitFor(() => ws.closed, 1500, 'rst closed');
  });

  it('cleans up sockets, clients and timers on close()', async () => {
    const agent = await makeAgent({ token: TOKEN, heartbeatIntervalMs: 50 });
    const ws = await wsConnect(agent, { token: TOKEN });
    await wsWaitMessage(ws, (m) => m.type === 'hello', 1000, 'hello');
    await httpReq(agent, { path: '/api/ping' });
    const result = await agent.close();
    expect(result.residualConnections).toBe(0);
    expect(result.residualWsClients).toBe(0);
    await waitFor(() => ws.closed, 1000, 'ws closed on agent close');
    const again = await agent.close();
    expect(again).toBe(result);
  });
});

describe('mock Device Agent realism (realpath, lifecycle events, races, slow clients)', () => {
  it('resolves /dev/serial/by-id aliases to realpaths on open and in serial:data', async () => {
    const agent = await makeAgent({
      token: TOKEN,
      aliases: { '/dev/serial/by-id/usb-test': '/dev/ttySIM0' },
    });
    const ws = await wsConnect(agent, { token: TOKEN });
    await wsWaitMessage(ws, (m) => m.type === 'hello', 1000, 'hello');

    wsSendCommand(ws, 1, 'device:serial:open', { device: '/dev/serial/by-id/usb-test', baud: 115200 });
    const openReply = await wsWaitMessage(ws, (m) => m.id === 1, 1000, 'alias open');
    expect(openReply).toMatchObject({ ok: true, device: '/dev/ttySIM0', baud: 115200, refs: 1 });
    expect(agent.session.device).toBe('/dev/ttySIM0');
    expect(agent.session.requestedDevice).toBe('/dev/serial/by-id/usb-test');
    expect(agent.capabilities().serial.open.device).toBe('/dev/ttySIM0');
    expect(agent.capabilities().serial.ports.map((p: any) => p.path)).toContain('/dev/ttySIM0');

    wsSendCommand(ws, 2, 'device:serial:write', { data: b64('alias-rx') });
    const dataMsg = await wsWaitMessage(
      ws,
      (m) => m.type === 'serial:data' && Buffer.from(m.data, 'base64').toString() === 'alias-rx',
      1000,
      'alias rx',
    );
    expect(dataMsg.dev).toBe('/dev/ttySIM0');
    ws.ws.close();
  });

  it('expires idle sessions, publishes serial:closed and allows reopen', async () => {
    const agent = await makeAgent({ token: TOKEN, serialIdleTimeoutMs: 80 });
    const ws = await wsConnect(agent, { token: TOKEN });
    await wsWaitMessage(ws, (m) => m.type === 'hello', 1000, 'hello');
    wsSendCommand(ws, 1, 'device:serial:open', { device: '/dev/ttySIM0', baud: 115200 });
    await wsWaitMessage(ws, (m) => m.id === 1, 1000, 'open');

    const closed = await wsWaitMessage(ws, (m) => m.type === 'serial:closed', 1500, 'idle serial:closed');
    expect(closed).toMatchObject({ dev: '/dev/ttySIM0', reason: 'idle_timeout' });
    expect(agent.session).toBe(null);
    expect(agent.stats.idleExpirations).toBe(1);
    expect(agent.stats.serialClosedEvents.length).toBe(1);

    wsSendCommand(ws, 2, 'device:serial:write', { data: b64('x') });
    const writeErr = await wsWaitMessage(ws, (m) => m.id === 2, 1000, 'write after expiry');
    expect(writeErr.ok).toBe(false);
    expect(writeErr.error).toMatch(/not open/);

    wsSendCommand(ws, 3, 'device:serial:open', { device: '/dev/ttySIM0', baud: 115200 });
    const reopened = await wsWaitMessage(ws, (m) => m.id === 3, 1000, 'reopen');
    expect(reopened.ok).toBe(true);
    ws.ws.close();
  });

  it('extends idle timeout on activity while session TTL expires regardless of activity', async () => {
    const agent = await makeAgent({ token: TOKEN, serialIdleTimeoutMs: 120, serialSessionTtlMs: 5000 });
    const ws = await wsConnect(agent, { token: TOKEN });
    await wsWaitMessage(ws, (m) => m.type === 'hello', 1000, 'hello');
    wsSendCommand(ws, 1, 'device:serial:open', { device: '/dev/ttySIM0', baud: 115200 });
    await wsWaitMessage(ws, (m) => m.id === 1, 1000, 'open');
    for (let i = 0; i < 4; i++) {
      await sleep(50);
      wsSendCommand(ws, 10 + i, 'device:serial:write', { data: b64('a') });
      const reply = await wsWaitMessage(ws, (m) => m.id === 10 + i, 1000, `write ${i}`);
      expect(reply.ok).toBe(true);
      expect(agent.session).not.toBe(null);
    }
    const idleClosed = await wsWaitMessage(ws, (m) => m.type === 'serial:closed', 1500, 'idle after activity');
    expect(idleClosed.reason).toBe('idle_timeout');
    ws.ws.close();

    const ttlAgent = await makeAgent({ token: TOKEN, serialIdleTimeoutMs: 5000, serialSessionTtlMs: 120 });
    const wsTtl = await wsConnect(ttlAgent, { token: TOKEN });
    await wsWaitMessage(wsTtl, (m) => m.type === 'hello', 1000, 'ttl hello');
    wsSendCommand(wsTtl, 1, 'device:serial:open', { device: '/dev/ttySIM0', baud: 115200 });
    await wsWaitMessage(wsTtl, (m) => m.id === 1, 1000, 'ttl open');
    await sleep(50);
    wsSendCommand(wsTtl, 2, 'device:serial:write', { data: b64('b') });
    await wsWaitMessage(wsTtl, (m) => m.id === 2, 1000, 'ttl write');
    const ttlClosed = await wsWaitMessage(wsTtl, (m) => m.type === 'serial:closed', 1500, 'ttl closed');
    expect(ttlClosed).toMatchObject({ dev: '/dev/ttySIM0', reason: 'session_ttl' });
    expect(ttlAgent.stats.ttlExpirations).toBe(1);
    wsTtl.ws.close();
  });

  it('simulates reader errors and hot unplug with serial:closed; reopen is blocked until replug', async () => {
    const agent = await makeAgent({ token: TOKEN });
    const ws = await wsConnect(agent, { token: TOKEN });
    await wsWaitMessage(ws, (m) => m.type === 'hello', 1000, 'hello');
    wsSendCommand(ws, 1, 'device:serial:open', { device: '/dev/ttySIM0', baud: 115200 });
    await wsWaitMessage(ws, (m) => m.id === 1, 1000, 'open');

    expect(agent.injectReadError()).toBe(true);
    const readClosed = await wsWaitMessage(
      ws,
      (m) => m.type === 'serial:closed' && m.reason === 'read_error',
      1000,
      'read_error serial:closed',
    );
    expect(readClosed.dev).toBe('/dev/ttySIM0');
    expect(agent.session).toBe(null);

    wsSendCommand(ws, 2, 'device:serial:open', { device: '/dev/ttySIM0', baud: 115200 });
    expect((await wsWaitMessage(ws, (m) => m.id === 2, 1000, 'reopen after read error')).ok).toBe(true);

    expect(agent.hotUnplug()).toBe('/dev/ttySIM0');
    const unplugClosed = await wsWaitMessage(
      ws,
      (m) => m.type === 'serial:closed' && m.reason === 'hot_unplug',
      1000,
      'hot_unplug serial:closed',
    );
    expect(unplugClosed.dev).toBe('/dev/ttySIM0');
    expect(agent.session).toBe(null);
    expect(agent.capabilities().serial.ports.some((p: any) => p.path === '/dev/ttySIM0')).toBe(false);

    wsSendCommand(ws, 3, 'device:serial:open', { device: '/dev/ttySIM0', baud: 115200 });
    const failed = await wsWaitMessage(ws, (m) => m.id === 3, 1000, 'open while unplugged');
    expect(failed.ok).toBe(false);
    expect(failed.error).toMatch(/not found/);

    agent.replug();
    wsSendCommand(ws, 4, 'device:serial:open', { device: '/dev/ttySIM0', baud: 115200 });
    expect((await wsWaitMessage(ws, (m) => m.id === 4, 1000, 'open after replug')).ok).toBe(true);
    ws.ws.close();
  });

  it('sends hello first by default and can simulate a pre-hello serial:data race', async () => {
    const normal = await makeAgent({ token: TOKEN });
    const wsNormal = await wsConnect(normal, { token: TOKEN });
    await wsWaitMessage(wsNormal, (m) => m.type === 'hello', 1000, 'hello');
    expect(wsNormal.messages[0].type).toBe('hello');
    wsNormal.ws.close();

    const racy = await makeAgent({ token: TOKEN, helloRace: true });
    const wsRacy = await wsConnect(racy, { token: TOKEN });
    await waitFor(() => wsRacy.messages.length >= 2, 1000, 'hello race frames');
    expect(wsRacy.messages[0].type).toBe('serial:data');
    expect(Buffer.from(wsRacy.messages[0].data, 'base64').toString()).toBe('pre-hello');
    expect(wsRacy.messages[1].type).toBe('hello');
    expect(racy.stats.helloRaceFrames).toBe(1);
    wsRacy.ws.close();
  });

  it('drops slow clients when the bounded outbound queue overflows without affecting fast clients', async () => {
    const agent = await makeAgent({ token: TOKEN, maxOutboundBytes: 2048 });
    const slow = await wsConnect(agent, { token: TOKEN });
    await wsWaitMessage(slow, (m) => m.type === 'hello', 1000, 'slow hello');
    const fast = await wsConnect(agent, { token: TOKEN });
    await wsWaitMessage(fast, (m) => m.type === 'hello', 1000, 'fast hello');

    expect(agent.pauseClient(0)).toBe(true);
    const chunk = 'x'.repeat(600);
    for (let i = 0; i < 10; i++) {
      agent.sendEvent({ type: 'chunk', seq: i, data: chunk });
      await sleep(5);
    }
    await waitFor(() => slow.closed || slow.errors.length > 0, 1500, 'slow client dropped');
    await waitFor(
      () => fast.messages.filter((m) => m.type === 'chunk').length >= 10,
      1500,
      'fast client received all chunks',
    );
    expect(agent.stats.slowClientDrops).toBeGreaterThanOrEqual(1);
    expect(slow.closed).toBe(true);
    if (slow.closeCode !== null) expect(slow.closeCode).toBe(1008);
    expect(fast.closed).toBe(false);
    fast.ws.close();
  });
});
