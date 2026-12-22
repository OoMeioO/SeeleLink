/**
 * tests/unit/helpers/mockDeviceAgent.cjs behavior tests: realpath aliases,
 * serial_idle_timeout / serial_session_ttl expiry + serial:closed, hot unplug
 * / reader errors, hello race, and slow-client backpressure.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { createRequire } from 'module';

const require = createRequire(import.meta.url);
const { makeMockDeviceAgent } = require('./helpers/mockDeviceAgent.cjs');
const { WebSocket } = require('ws');

const TOKEN = 'sentinel-agent-token-12345';
const mocks: any[] = [];

afterEach(async () => {
  while (mocks.length > 0) {
    const mock = mocks.pop();
    try { await mock.close(); } catch (e) { /* ignore */ }
  }
});

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(predicate: () => boolean, timeoutMs = 2000, label = 'condition') {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await sleep(5);
  }
  if (!predicate()) throw new Error(`timed out waiting for ${label}`);
}

function b64(value: string | Buffer) {
  return Buffer.from(value).toString('base64');
}

async function startMock(options: any = {}) {
  const mock = makeMockDeviceAgent({ token: TOKEN, ...options });
  mocks.push(mock);
  const addr = await mock.listen();
  return { mock, addr };
}

async function connectWs(addr: any, options: any = {}) {
  const headers: any = options.headers !== undefined
    ? options.headers
    : { Authorization: `Bearer ${TOKEN}` };
  const ws = new WebSocket(`ws://${addr.host}:${addr.port}/ws`, { headers });
  const state: any = {
    ws,
    messages: [] as any[],
    raw: [] as string[],
    opened: false,
    closed: false,
    closeCode: null,
    errors: [] as any[],
  };
  ws.on('message', (data: any) => {
    const text = data.toString();
    state.raw.push(text);
    try { state.messages.push(JSON.parse(text)); } catch (e) { state.messages.push(text); }
  });
  ws.on('close', (code: number) => { state.closed = true; state.closeCode = code; });
  ws.on('error', (e: any) => { state.errors.push(e); });
  await new Promise<void>((resolve, reject) => {
    ws.once('open', () => { state.opened = true; resolve(); });
    ws.once('error', reject);
  });
  return state;
}

async function waitMessage(state: any, predicate: (m: any) => boolean, timeoutMs = 1500, label = 'message') {
  await waitFor(() => state.messages.some(predicate), timeoutMs, label);
  return state.messages.find(predicate);
}

function sendCmd(state: any, id: number, cmd: string, args: any = {}) {
  state.ws.send(JSON.stringify({ id, cmd, args }));
}

describe('helpers/mockDeviceAgent.cjs realism', () => {
  it('resolves aliases to realpaths on open and publishes the realpath in serial:data', async () => {
    const { mock, addr } = await startMock({
      ports: ['/dev/ttyUSB0'],
      aliases: { '/dev/serial/by-id/usb-test': '/dev/ttyUSB0' },
    });
    const ws = await connectWs(addr);
    await waitMessage(ws, (m) => m.type === 'hello', 1000, 'hello');
    sendCmd(ws, 1, 'device:serial:open', { device: '/dev/serial/by-id/usb-test', baud: 115200 });
    const openReply = await waitMessage(ws, (m) => m.id === 1, 1000, 'open reply');
    expect(openReply).toMatchObject({ ok: true, device: '/dev/ttyUSB0', baud: 115200, refs: 1 });
    expect(mock.activeSession.device).toBe('/dev/ttyUSB0');
    expect(mock.activeSession.requestedDevice).toBe('/dev/serial/by-id/usb-test');
    expect(Array.from(mock.sessions.values())[0]).toEqual({ device: '/dev/ttyUSB0', baud: 115200 });

    sendCmd(ws, 2, 'device:serial:write', { data: b64('alias-rx') });
    const dataMsg = await waitMessage(
      ws,
      (m) => m.type === 'serial:data' && Buffer.from(m.data, 'base64').toString() === 'alias-rx',
      1000,
      'serial:data',
    );
    expect(dataMsg.dev).toBe('/dev/ttyUSB0');
    ws.ws.close();
  });

  it('expires idle sessions, publishes serial:closed, rejects writes and allows reopen', async () => {
    const { mock, addr } = await startMock({ serialIdleTimeoutMs: 80 });
    const ws = await connectWs(addr);
    await waitMessage(ws, (m) => m.type === 'hello', 1000, 'hello');
    sendCmd(ws, 1, 'device:serial:open', { device: '/dev/ttyUSB0', baud: 115200 });
    await waitMessage(ws, (m) => m.id === 1, 1000, 'open');

    const closed = await waitMessage(ws, (m) => m.type === 'serial:closed', 1500, 'serial:closed');
    expect(closed).toMatchObject({ dev: '/dev/ttyUSB0', reason: 'idle_timeout' });
    expect(mock.activeSession).toBe(null);
    expect(mock.counts.idleExpirations).toBe(1);
    expect(mock.closedEvents.length).toBe(1);
    expect(mock.closedEvents[0]).toMatchObject({ dev: '/dev/ttyUSB0', reason: 'idle_timeout' });

    sendCmd(ws, 2, 'device:serial:write', { data: b64('x') });
    const writeErr = await waitMessage(ws, (m) => m.id === 2, 1000, 'write error');
    expect(writeErr.ok).toBe(false);
    expect(writeErr.error).toMatch(/not open/);

    sendCmd(ws, 3, 'device:serial:open', { device: '/dev/ttyUSB0', baud: 115200 });
    const reopened = await waitMessage(ws, (m) => m.id === 3, 1000, 'reopen');
    expect(reopened.ok).toBe(true);
    ws.ws.close();
  });

  it('extends idle timeout on serial activity while session TTL expires regardless', async () => {
    const { mock, addr } = await startMock({ serialIdleTimeoutMs: 120, serialSessionTtlMs: 5000 });
    const ws = await connectWs(addr);
    await waitMessage(ws, (m) => m.type === 'hello', 1000, 'hello');
    sendCmd(ws, 1, 'device:serial:open', { device: '/dev/ttyUSB0', baud: 115200 });
    await waitMessage(ws, (m) => m.id === 1, 1000, 'open');
    for (let i = 0; i < 4; i++) {
      await sleep(50);
      sendCmd(ws, 10 + i, 'device:serial:write', { data: b64('a') });
      const reply = await waitMessage(ws, (m) => m.id === 10 + i, 1000, `write ${i}`);
      expect(reply.ok).toBe(true);
      expect(mock.activeSession).not.toBe(null);
    }
    const closed = await waitMessage(ws, (m) => m.type === 'serial:closed', 1500, 'idle close');
    expect(closed.reason).toBe('idle_timeout');
    ws.ws.close();

    const ttl = await startMock({ serialIdleTimeoutMs: 5000, serialSessionTtlMs: 120 });
    const wsTtl = await connectWs(ttl.addr);
    await waitMessage(wsTtl, (m) => m.type === 'hello', 1000, 'ttl hello');
    sendCmd(wsTtl, 1, 'device:serial:open', { device: '/dev/ttyUSB0', baud: 115200 });
    await waitMessage(wsTtl, (m) => m.id === 1, 1000, 'ttl open');
    await sleep(50);
    sendCmd(wsTtl, 2, 'device:serial:write', { data: b64('b') });
    await waitMessage(wsTtl, (m) => m.id === 2, 1000, 'ttl write');
    const ttlClosed = await waitMessage(wsTtl, (m) => m.type === 'serial:closed', 1500, 'ttl close');
    expect(ttlClosed).toMatchObject({ dev: '/dev/ttyUSB0', reason: 'session_ttl' });
    expect(ttl.mock.counts.ttlExpirations).toBe(1);
    wsTtl.ws.close();
  });

  it('emits serial:closed for reader errors and hot unplug; blocks reopen until replug', async () => {
    const { mock, addr } = await startMock();
    const ws = await connectWs(addr);
    await waitMessage(ws, (m) => m.type === 'hello', 1000, 'hello');
    sendCmd(ws, 1, 'device:serial:open', { device: '/dev/ttyUSB0', baud: 115200 });
    await waitMessage(ws, (m) => m.id === 1, 1000, 'open');

    expect(mock.injectReadError()).toBe(true);
    const readClosed = await waitMessage(
      ws,
      (m) => m.type === 'serial:closed' && m.reason === 'read_error',
      1000,
      'read_error close',
    );
    expect(readClosed.dev).toBe('/dev/ttyUSB0');
    expect(mock.activeSession).toBe(null);

    sendCmd(ws, 2, 'device:serial:open', { device: '/dev/ttyUSB0', baud: 115200 });
    expect((await waitMessage(ws, (m) => m.id === 2, 1000, 'reopen after error')).ok).toBe(true);

    expect(mock.hotUnplug()).toBe('/dev/ttyUSB0');
    const unplugClosed = await waitMessage(
      ws,
      (m) => m.type === 'serial:closed' && m.reason === 'hot_unplug',
      1000,
      'hot_unplug close',
    );
    expect(unplugClosed.dev).toBe('/dev/ttyUSB0');
    expect(mock.activeSession).toBe(null);

    sendCmd(ws, 3, 'device:serial:open', { device: '/dev/ttyUSB0', baud: 115200 });
    const failed = await waitMessage(ws, (m) => m.id === 3, 1000, 'open unplugged');
    expect(failed.ok).toBe(false);
    expect(failed.error).toMatch(/not found/);

    mock.replug();
    sendCmd(ws, 4, 'device:serial:open', { device: '/dev/ttyUSB0', baud: 115200 });
    expect((await waitMessage(ws, (m) => m.id === 4, 1000, 'open replugged')).ok).toBe(true);
    ws.ws.close();
  });

  it('sends hello first by default and can emit a pre-hello serial:data race', async () => {
    const normal = await startMock();
    const wsNormal = await connectWs(normal.addr);
    await waitMessage(wsNormal, (m) => m.type === 'hello', 1000, 'hello');
    expect(wsNormal.messages[0].type).toBe('hello');
    wsNormal.ws.close();

    const racy = await startMock({ helloRace: true });
    const wsRacy = await connectWs(racy.addr);
    await waitFor(() => wsRacy.messages.length >= 2, 1000, 'race frames');
    expect(wsRacy.messages[0].type).toBe('serial:data');
    expect(Buffer.from(wsRacy.messages[0].data, 'base64').toString()).toBe('pre-hello');
    expect(wsRacy.messages[1].type).toBe('hello');
    expect(racy.mock.counts.helloRaceFrames).toBe(1);
    wsRacy.ws.close();
  });

  it('drops slow clients at maxOutboundBytes without blocking fast clients', async () => {
    const { mock, addr } = await startMock({ maxOutboundBytes: 2048 });
    const slow = await connectWs(addr);
    await waitMessage(slow, (m) => m.type === 'hello', 1000, 'slow hello');
    const fast = await connectWs(addr);
    await waitMessage(fast, (m) => m.type === 'hello', 1000, 'fast hello');

    expect(mock.pauseClient(0)).toBe(true);
    for (let i = 0; i < 12; i++) {
      mock.sendSerialData(Buffer.alloc(600, 0x61));
      await sleep(5);
    }
    await waitFor(() => slow.closed || slow.errors.length > 0, 1500, 'slow client dropped');
    await waitFor(
      () => fast.messages.filter((m) => m.type === 'serial:data').length >= 12,
      1500,
      'fast client received all',
    );
    expect(mock.counts.slowClientDrops).toBeGreaterThanOrEqual(1);
    expect(slow.closed).toBe(true);
    expect(fast.closed).toBe(false);
    fast.ws.close();
  });
});
