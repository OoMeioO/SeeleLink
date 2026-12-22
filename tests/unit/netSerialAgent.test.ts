/**
 * Device Agent network serial transport (phase 2 worker 1):
 * HTTP/WS protocol, Authorization header token, heartbeat, reconnect/backoff,
 * timeouts, binary frames, backpressure/limits, structured state machine.
 */
import { describe, it, expect } from 'vitest';
import { createRequire } from 'module';

const require = createRequire(import.meta.url);
const { makeMockDeviceAgent } = require('./helpers/mockDeviceAgent.cjs');
const {
  createDeviceAgentTransport,
  computeReconnectDelay,
  normalizeReconnectOptions,
  normalizeNetSerialLimits,
  normalizeRemoteSerialDevice,
  classifyNetSerialError,
  structuredError,
  buildAgentConnectionConfig,
  DEFAULT_AGENT_PORT,
  DEFAULT_RECONNECT,
} = require('../../electron/net-serial.cjs');
const { normalizeSerialConnectRequest, createAgentSerialTransport } = require('../../electron/serial-transport.cjs');

const ip = (...o: number[]) => o.join('.');
const TOKEN = 'sentinel-agent-token-12345';
const HOST = '100.77.89.56';

function waitFor(predicate: () => boolean, timeoutMs = 3000, intervalMs = 10): Promise<void> {
  return new Promise((resolve, reject) => {
    const start = Date.now();
    const tick = () => {
      let ok = false;
      try { ok = !!predicate(); } catch (e) { ok = false; }
      if (ok) return resolve();
      if (Date.now() - start > timeoutMs) return reject(new Error('waitFor timeout'));
      setTimeout(tick, intervalMs);
    };
    tick();
  });
}

async function setupMock(options: Record<string, unknown> = {}) {
  const mock = makeMockDeviceAgent({ token: TOKEN, ...options });
  const addr = await mock.listen();
  const resolveTarget = async () => ({
    allowed: true,
    host: HOST,
    connectHost: addr.host,
    port: addr.port,
    endpoint: `${HOST}:${DEFAULT_AGENT_PORT}`,
  });
  return { mock, addr, resolveTarget };
}

function makeTransport(mock: any, resolveTarget: any, extra: Record<string, unknown> = {}) {
  return createDeviceAgentTransport({
    host: HOST,
    port: DEFAULT_AGENT_PORT,
    token: TOKEN,
    resolveTarget,
    timeouts: { connectMs: 2000, requestMs: 1500, heartbeatIntervalMs: 0 },
    ...extra,
  });
}

describe('net-serial helpers', () => {
  it('computes exponential backoff with cap and bounded jitter', () => {
    const opts = { enabled: true, initialDelayMs: 500, maxDelayMs: 3000, factor: 2, jitter: 0.2, maxAttempts: 5 };
    expect(computeReconnectDelay(1, opts, () => 0.5)).toBe(500);
    expect(computeReconnectDelay(2, opts, () => 0.5)).toBe(1000);
    expect(computeReconnectDelay(3, opts, () => 0.5)).toBe(2000);
    expect(computeReconnectDelay(4, opts, () => 0.5)).toBe(3000); // capped
    expect(computeReconnectDelay(1, opts, () => 0)).toBe(400);
    expect(computeReconnectDelay(1, opts, () => 1)).toBe(600);
    expect(computeReconnectDelay(1, { ...opts, jitter: 0 }, () => 0.99)).toBe(500);
  });

  it('normalizes reconnect options (false disables, clamps values)', () => {
    expect(normalizeReconnectOptions(false).enabled).toBe(false);
    expect(normalizeReconnectOptions(true).enabled).toBe(true);
    expect(normalizeReconnectOptions(undefined).enabled).toBe(DEFAULT_RECONNECT.enabled);
    const r = normalizeReconnectOptions({ enabled: 'false', initialDelayMs: 1, maxDelayMs: 5, factor: 100, jitter: 9, maxAttempts: 0 });
    expect(r.enabled).toBe(false);
    expect(r.initialDelayMs).toBe(10);
    expect(r.maxDelayMs).toBe(10);
    expect(r.factor).toBe(10);
    expect(r.jitter).toBe(1);
    expect(r.maxAttempts).toBe(DEFAULT_RECONNECT.maxAttempts);
  });

  it('normalizes limits and remote device paths', () => {
    const l = normalizeNetSerialLimits({ maxFrameBytes: 10, maxWriteBytes: 999999999, maxPendingWrites: 0 });
    expect(l.maxFrameBytes).toBe(1024);
    expect(l.maxWriteBytes).toBe(16 * 1024 * 1024);
    expect(l.maxPendingWrites).toBe(1);

    expect(normalizeRemoteSerialDevice(undefined)).toEqual({ ok: true, device: null });
    expect(normalizeRemoteSerialDevice('/dev/ttyUSB0')).toEqual({ ok: true, device: '/dev/ttyUSB0' });
    expect(normalizeRemoteSerialDevice('/dev/serial/by-id/usb-1')).toEqual({ ok: true, device: '/dev/serial/by-id/usb-1' });
    for (const bad of ['ttyUSB0', '/etc/passwd', '/dev/../etc/passwd', '/dev/tty USB0', '/dev/ttyUSB0\r\n', 123]) {
      expect(normalizeRemoteSerialDevice(bad).ok, String(bad)).toBe(false);
    }
  });

  it('classifies errors and redacts secrets from messages', () => {
    const e1 = classifyNetSerialError(Object.assign(new Error(`boom ${TOKEN}`), { code: 'ECONNREFUSED' }), { secrets: [TOKEN] });
    expect(e1.code).toBe('CONNECT_REFUSED');
    expect(e1.retryable).toBe(true);
    expect(e1.message).not.toContain(TOKEN);

    const e2 = classifyNetSerialError(structuredError('AUTH_FAILED', `bad ${TOKEN}`, { retryable: false, statusCode: 401 }), { secrets: [TOKEN] });
    expect(e2.code).toBe('AUTH_FAILED');
    expect(e2.retryable).toBe(false);
    expect(e2.statusCode).toBe(401);
    expect(e2.message).not.toContain(TOKEN);

    const e3 = classifyNetSerialError({ statusCode: 503, message: 'busy' });
    expect(e3.code).toBe('HTTP_ERROR');
    expect(e3.retryable).toBe(true);
  });

  it('builds TLS connection config with verification on by default and SNI from hostname', () => {
    const plain = buildAgentConnectionConfig({ tls: false, host: HOST, connectHost: '100.89.207.62', port: 9400, path: '/api/status', headers: { Authorization: `Bearer ${TOKEN}` } });
    expect(plain.useTls).toBe(false);
    expect(plain.url).toBe(`http://100.89.207.62:9400/api/status`);
    expect(plain.requestOptions.headers.Authorization).toBe(`Bearer ${TOKEN}`);

    const secure = buildAgentConnectionConfig({ tls: true, host: 'tower.example-tailnet.ts.net', connectHost: '100.89.207.62', port: 9400, path: '/ws', headers: {} });
    expect(secure.useTls).toBe(true);
    expect(secure.requestOptions.rejectUnauthorized).toBe(true);
    expect(secure.requestOptions.servername).toBe('tower.example-tailnet.ts.net');
    expect(secure.wsOptions.rejectUnauthorized).toBe(true);
    expect(secure.wsOptions.servername).toBe('tower.example-tailnet.ts.net');
  });
});

describe('normalizeSerialConnectRequest — Device Agent transport', () => {
  it('defaults agent port to 9400 and keeps token out of endpoint/display fields', () => {
    const r = normalizeSerialConnectRequest({
      connId: 'a1', transport: 'agent', host: HOST, baudRate: 115200, token: TOKEN,
    });
    expect(r.ok).toBe(true);
    expect(r.transport).toBe('agent');
    expect(r.host).toBe(HOST);
    expect(r.tcpPort).toBe(9400);
    expect(r.port).toBe(`${HOST}:9400`);
    expect(r.displayPort).toBe(`${HOST}:9400`);
    expect(r.port).not.toContain(TOKEN);
    expect(r.displayPort).not.toContain(TOKEN);
    expect(r.hasToken).toBe(true);
    expect(r.token).toBe(TOKEN);
    expect(r.device).toBeNull();
  });

  it('accepts MagicDNS host, explicit device and port:"host:port" spelling', () => {
    const mdns = normalizeSerialConnectRequest({
      connId: 'a2', transport: 'agent', host: 'tower.example-tailnet.ts.net', tcpPort: 9401, device: '/dev/ttyUSB0',
    }, { policy: { requirePaired: true, peers: [{ dnsName: 'tower.example-tailnet.ts.net', ip: '100.89.207.62', addresses: ['100.89.207.62'] }] } });
    expect(mdns.ok).toBe(true);
    expect(mdns.tcpPort).toBe(9401);
    expect(mdns.device).toBe('/dev/ttyUSB0');

    const byPort = normalizeSerialConnectRequest({ connId: 'a3', transport: 'agent', port: `${HOST}:9400` });
    expect(byPort.ok).toBe(true);
    expect(byPort.host).toBe(HOST);
    expect(byPort.tcpPort).toBe(9400);

    const byDevice = normalizeSerialConnectRequest({ connId: 'a4', transport: 'agent', host: HOST, port: '/dev/ttyACM0' });
    expect(byDevice.ok).toBe(true);
    expect(byDevice.device).toBe('/dev/ttyACM0');
    expect(byDevice.tcpPort).toBe(9400);
  });

  it('rejects non-tailnet targets, invalid devices and invalid tokens', () => {
    for (const host of ['127.0.0.1', 'localhost', '169.254.169.254', ip(192, 168, 1, 5), '8.8.8.8', 'example.com']) {
      expect(normalizeSerialConnectRequest({ connId: 'a', transport: 'agent', host, tcpPort: 9400 }).ok, host).toBe(false);
    }
    expect(normalizeSerialConnectRequest({ connId: 'a', transport: 'agent', host: HOST, device: '/etc/passwd' }).ok).toBe(false);
    expect(normalizeSerialConnectRequest({ connId: 'a', transport: 'agent', host: HOST, device: '/dev/../etc/passwd' }).ok).toBe(false);
    expect(normalizeSerialConnectRequest({ connId: 'a', transport: 'agent', host: HOST, token: 'bad\r\nheader' }).ok).toBe(false);
    expect(normalizeSerialConnectRequest({ connId: 'a', transport: 'agent', host: HOST, token: 123 }).ok).toBe(false);
    expect(normalizeSerialConnectRequest({ connId: 'a', transport: 'agent', host: HOST, tcpPort: 0 }).ok).toBe(false);
    expect(normalizeSerialConnectRequest({ connId: 'a', transport: 'agent', host: HOST, tcpPort: 70000 }).ok).toBe(false);
  });

  it('exports the agent transport factory from serial-transport', () => {
    expect(createAgentSerialTransport).toBe(createDeviceAgentTransport);
  });
});

describe('createDeviceAgentTransport — protocol and lifecycle', () => {
  it('connects with Authorization header, opens serial, streams data, writes base64 and closes cleanly', async () => {
    const { mock, resolveTarget } = await setupMock();
    const states: string[] = [];
    const data: Buffer[] = [];
    const closed: boolean[] = [];
    const transport = makeTransport(mock, resolveTarget);
    transport.on('state', (s: any) => states.push(s.state));
    transport.on('data', (d: Buffer) => data.push(d));
    transport.on('close', (h: boolean) => closed.push(h));

    expect(transport.state).toBe('idle');
    await transport.open();
    expect(transport.state).toBe('ready');
    expect(transport.isOpen).toBe(true);
    expect(states).toEqual(['connecting', 'ready']);

    // HTTP status + WS upgrade both carry Authorization header, never query token.
    expect(mock.counts.httpStatus).toBe(1);
    expect(mock.counts.wsConnections).toBe(1);
    for (const req of mock.requests) {
      expect(req.search).not.toContain('token');
      expect(req.headers.authorization).toBe(`Bearer ${TOKEN}`);
      expect(req.headers.host).not.toContain(TOKEN);
    }
    expect(mock.counts.openCommands).toBe(1);
    const status = transport.getStatus();
    expect(status.transport).toBe('agent');
    expect(status.device).toBe('/dev/ttyUSB0');
    expect(status.baudRate).toBe(115200);
    expect(JSON.stringify(status)).not.toContain(TOKEN);

    // Incoming base64 serial:data -> Buffer.
    mock.sendSerialData(Buffer.from([0x00, 0xff, 0x41, 0x0d, 0x0a]));
    await waitFor(() => data.length === 1);
    expect([...data[0]]).toEqual([0x00, 0xff, 0x41, 0x0d, 0x0a]);

    // Inbound binary WS frame is also raw serial data.
    mock.sendBinary(Buffer.from([0xde, 0xad, 0xbe, 0xef]));
    await waitFor(() => data.length === 2);
    expect([...data[1]]).toEqual([0xde, 0xad, 0xbe, 0xef]);

    // Write -> base64 command; mock echoes back serial:data.
    const wrote = transport.write(Buffer.from('hello'));
    expect(wrote).toBe(true);
    await waitFor(() => mock.writes.length === 1 && data.length === 3);
    expect(mock.writes[0].toString()).toBe('hello');
    expect(data[2].toString()).toBe('hello');
    await waitFor(() => mock.counts.writeCommands === 1);

    await transport.close();
    expect(transport.state).toBe('closed');
    expect(transport.isOpen).toBe(false);
    expect(closed).toEqual([false]);
    expect(states).toEqual(['connecting', 'ready', 'closed']);
    // close is idempotent
    await transport.close();
    expect(closed).toEqual([false]);
    await mock.close();
  });

  it('uses an explicit remote device path and baud rate for device:serial:open', async () => {
    const { mock, resolveTarget } = await setupMock();
    const transport = makeTransport(mock, resolveTarget, { device: '/dev/ttyACM0', baudRate: 9600 });
    await transport.open();
    expect(transport.getStatus().device).toBe('/dev/ttyACM0');
    expect(mock.sessions.size).toBe(1);
    expect(Array.from(mock.sessions.values())[0]).toEqual({ device: '/dev/ttyACM0', baud: 9600 });
    await transport.close();
    await mock.close();
  });

  it('rejects forbidden targets before creating any HTTP/WS request', () => {
    let httpCalls = 0;
    let wsCalls = 0;
    expect(() => createDeviceAgentTransport({
      host: '127.0.0.1',
      port: 9400,
      httpRequest: () => { httpCalls++; throw new Error('no'); },
      wsFactory: () => { wsCalls++; throw new Error('no'); },
    })).toThrow(/rejected|not in|only|target/i);
    expect(httpCalls).toBe(0);
    expect(wsCalls).toBe(0);
  });

  it('fails closed on DNS-rebinding / rejected resolved targets without network calls', async () => {
    let httpCalls = 0;
    let wsCalls = 0;
    const transport = createDeviceAgentTransport({
      host: 'tower.example-tailnet.ts.net',
      port: 9400,
      token: TOKEN,
      resolveTarget: async () => ({ allowed: false, reason: 'resolved-address-rejected', error: 'resolved address rejected' }),
      httpRequest: () => { httpCalls++; throw new Error('no'); },
      wsFactory: () => { wsCalls++; throw new Error('no'); },
    });
    await expect(transport.open()).rejects.toMatchObject({ code: 'TARGET_REJECTED' });
    expect(httpCalls).toBe(0);
    expect(wsCalls).toBe(0);
    expect(transport.state).toBe('error');
  });

  it('maps 401 authentication failure to structured AUTH_FAILED without leaking the token', async () => {
    const { mock, resolveTarget } = await setupMock();
    const errors: any[] = [];
    const closed: boolean[] = [];
    const transport = makeTransport(mock, resolveTarget, { token: 'wrong-token-value-xyz' });
    transport.on('error', (e: any) => errors.push(e));
    transport.on('close', (h: boolean) => closed.push(h));
    await expect(transport.open()).rejects.toMatchObject({ code: 'AUTH_FAILED' });
    expect(transport.state).toBe('error');
    expect(mock.counts.wsConnections).toBe(0);
    expect(errors.length).toBe(1);
    expect(errors[0].message).not.toContain('wrong-token-value-xyz');
    expect(JSON.stringify(transport.getStatus())).not.toContain('wrong-token-value-xyz');
    expect(closed).toEqual([true]);
    await transport.close();
    await mock.close();
  });

  it('reports missing serial backend and empty port list as structured errors', async () => {
    const a = await setupMock({ backendMissing: true });
    const t1 = makeTransport(a.mock, a.resolveTarget);
    await expect(t1.open()).rejects.toMatchObject({ code: 'CAPABILITY_UNAVAILABLE' });
    await t1.close();
    await a.mock.close();

    const b = await setupMock({ ports: [] });
    const t2 = makeTransport(b.mock, b.resolveTarget);
    await expect(t2.open()).rejects.toMatchObject({ code: 'NO_SERIAL_PORT' });
    await t2.close();
    await b.mock.close();
  });

  it('rejects malformed frames as PROTOCOL_ERROR and does not leak pending data', async () => {
    const { mock, resolveTarget } = await setupMock();
    const errors: any[] = [];
    const closed: boolean[] = [];
    const transport = makeTransport(mock, resolveTarget, { reconnect: false });
    transport.on('error', (e: any) => errors.push(e));
    transport.on('close', (h: boolean) => closed.push(h));
    await transport.open();
    mock.sendRaw('{not valid json');
    await waitFor(() => errors.length === 1);
    expect(errors[0].code).toBe('PROTOCOL_ERROR');
    expect(transport.state).toBe('error');
    expect(closed).toEqual([true]);
    await transport.close();
    await mock.close();
  });

  it('enforces write payload size and pending-write backpressure limits', async () => {
    const { mock, resolveTarget } = await setupMock({ withholdWrites: true });
    const transport = makeTransport(mock, resolveTarget, {
      limits: { maxWriteBytes: 8, maxPendingWrites: 2, maxBufferedBytes: 1024 * 1024 },
    });
    await transport.open();
    expect(() => transport.write(Buffer.from('123456789'))).toThrow(/exceeds/i);
    try { transport.write(Buffer.from('123456789')); } catch (e: any) { expect(e.code).toBe('PAYLOAD_TOO_LARGE'); }
    expect(transport.write(Buffer.from('a'))).toBe(true);
    expect(transport.write(Buffer.from('b'))).toBe(true);
    let err: any = null;
    try { transport.write(Buffer.from('c')); } catch (e) { err = e; }
    expect(err && err.code).toBe('BACKPRESSURE');
    await transport.close();
    expect(() => transport.write(Buffer.from('x'))).toThrow(/not ready/i);
    await mock.close();
  });

  it('emits structured error when the agent rejects a write', async () => {
    const { mock, resolveTarget } = await setupMock({ writeError: 'serial port not open' });
    const errors: any[] = [];
    const transport = makeTransport(mock, resolveTarget);
    transport.on('error', (e: any) => errors.push(e));
    await transport.open();
    transport.write(Buffer.from('abc'));
    await waitFor(() => errors.length === 1);
    expect(errors[0].code).toBe('AGENT_ERROR');
    expect(errors[0].message).toContain('serial port not open');
    await transport.close();
    await mock.close();
  });

  it('heartbeat timeout detects half-open connections and reconnects', async () => {
    const { mock, resolveTarget } = await setupMock({ autoPong: false });
    const states: string[] = [];
    const transport = makeTransport(mock, resolveTarget, {
      timeouts: { connectMs: 2000, requestMs: 1500, heartbeatIntervalMs: 40, heartbeatTimeoutMs: 80 },
      reconnect: { initialDelayMs: 20, maxDelayMs: 40, factor: 1.2, jitter: 0, maxAttempts: 3 },
    });
    transport.on('state', (s: any) => states.push(s.state));
    await transport.open();
    await waitFor(() => states.includes('reconnecting'), 2000);
    await waitFor(() => mock.counts.wsConnections >= 2, 3000);
    expect(mock.counts.pings).toBeGreaterThanOrEqual(1);
    expect(states).toContain('ready');
    await transport.close();
    await mock.close();
  });

  it('reconnects after server drop and resumes serial data with re-open', async () => {
    const { mock, resolveTarget } = await setupMock();
    const states: string[] = [];
    const data: Buffer[] = [];
    const transport = makeTransport(mock, resolveTarget, {
      reconnect: { initialDelayMs: 20, maxDelayMs: 60, factor: 1.5, jitter: 0, maxAttempts: 5 },
    });
    transport.on('state', (s: any) => states.push(s.state));
    transport.on('data', (d: Buffer) => data.push(d));
    await transport.open();
    mock.dropAllClients();
    await waitFor(() => states.includes('reconnecting'), 2000);
    await waitFor(() => mock.counts.wsConnections >= 2 && transport.state === 'ready', 3000);
    expect(mock.counts.openCommands).toBeGreaterThanOrEqual(2);
    mock.sendSerialData(Buffer.from('after-reconnect'));
    await waitFor(() => data.length >= 1);
    expect(data[0].toString()).toBe('after-reconnect');
    await transport.close();
    await mock.close();
  });

  it('retries transient serial:open busy errors during reconnect', async () => {
    const { mock, resolveTarget } = await setupMock();
    const states: string[] = [];
    const transport = makeTransport(mock, resolveTarget, {
      reconnect: { initialDelayMs: 20, maxDelayMs: 50, factor: 1.5, jitter: 0, maxAttempts: 5 },
    });
    transport.on('state', (s: any) => states.push(s.state + (s.attempt ? ':' + s.attempt : '')));
    await transport.open();
    mock.state.openFailures = 1;
    mock.dropAllClients();
    await waitFor(() => states.includes('reconnecting:2'), 3000);
    await waitFor(() => transport.state === 'ready' && states.filter((s) => s === 'ready').length >= 2, 3000);
    expect(mock.counts.openCommands).toBeGreaterThanOrEqual(3);
    await transport.close();
    await mock.close();
  });

  it('manual close during reconnect cancels further attempts', async () => {
    const { mock, resolveTarget } = await setupMock();
    const states: string[] = [];
    const transport = makeTransport(mock, resolveTarget, {
      reconnect: { initialDelayMs: 300, maxDelayMs: 500, factor: 2, jitter: 0, maxAttempts: 5 },
    });
    transport.on('state', (s: any) => states.push(s.state));
    await transport.open();
    const before = mock.counts.wsConnections;
    mock.dropAllClients();
    await waitFor(() => transport.state === 'reconnecting', 2000);
    await transport.close();
    await new Promise((r) => setTimeout(r, 450));
    expect(transport.state).toBe('closed');
    expect(mock.counts.wsConnections).toBe(before);
    expect(states).not.toContain('error');
    await mock.close();
  });

  it('stops reconnecting after maxAttempts and emits error + close', async () => {
    const { mock, resolveTarget } = await setupMock();
    const errors: any[] = [];
    const closed: boolean[] = [];
    const transport = makeTransport(mock, resolveTarget, {
      reconnect: { initialDelayMs: 15, maxDelayMs: 25, factor: 1.2, jitter: 0, maxAttempts: 2 },
    });
    transport.on('error', (e: any) => errors.push(e));
    transport.on('close', (h: boolean) => closed.push(h));
    await transport.open();
    // Close the mock server and drop the live socket: reconnect attempts fail.
    await mock.close();
    mock.dropAllClients();
    await waitFor(() => transport.state === 'error', 4000);
    expect(errors.length).toBeGreaterThanOrEqual(1);
    expect(errors[errors.length - 1].code).toBe('MAX_RETRIES');
    expect(closed).toEqual([true]);
    await transport.close();
  });

  it('close during in-flight connect aborts cleanly without error state', async () => {
    const { mock, resolveTarget } = await setupMock();
    const errors: any[] = [];
    let resolveHttp: any = null;
    const t = createDeviceAgentTransport({
      host: HOST,
      port: DEFAULT_AGENT_PORT,
      token: TOKEN,
      resolveTarget,
      httpRequest: () => new Promise((resolve) => { resolveHttp = resolve; }),
      timeouts: { connectMs: 1000, requestMs: 1000, heartbeatIntervalMs: 0 },
    });
    t.on('error', (e: any) => errors.push(e));
    const opening = t.open();
    await waitFor(() => typeof resolveHttp === 'function');
    await t.close();
    resolveHttp({ statusCode: 200, json: { ok: true, result: { caps: { serial: { ports: [{ path: '/dev/ttyUSB0' }] } } } } });
    await expect(opening).rejects.toMatchObject({ code: 'CLOSED' });
    expect(t.state).toBe('closed');
    expect(errors).toEqual([]);
    expect(mock.counts.wsConnections).toBe(0);
    await mock.close();
  });

  it('filters RX by the Agent-reported realpath, not only the requested alias (P2-BLK-01)', async () => {
    const alias = '/dev/serial/by-id/usb-seele-test-1';
    const real = '/dev/ttyUSB7';
    const { mock, resolveTarget } = await setupMock({ deviceAliases: { [alias]: real }, ports: [alias] });
    const data: Buffer[] = [];
    const transport = makeTransport(mock, resolveTarget, { device: alias });
    transport.on('data', (d: Buffer) => data.push(d));
    await transport.open();
    const status = transport.getStatus();
    expect(status.device).toBe(real);
    expect(status.requestedDevice).toBe(alias);
    expect(mock.sessions.get(Array.from(mock.clients)[0])).toEqual({ device: real, baud: 115200 });

    mock.sendSerialData(Buffer.from('rx-through-alias'));
    await waitFor(() => data.length === 1);
    expect(data[0].toString()).toBe('rx-through-alias');

    // Stale data for an unrelated device is still filtered out.
    mock.sendSerialData(Buffer.from('wrong-device'), '/dev/ttyUSB9');
    await new Promise((r) => setTimeout(r, 50));
    expect(data.length).toBe(1);
    await transport.close();
    await mock.close();
  });

  it('buffers serial:data that races ahead of the open reply until realpath is known', async () => {
    const alias = '/dev/serial/by-id/usb-seele-test-race';
    const real = '/dev/ttyUSB6';
    const { mock, resolveTarget } = await setupMock({
      deviceAliases: { [alias]: real },
      ports: [alias],
      earlyDataOnOpen: 'early-before-open-reply',
    });
    const data: Buffer[] = [];
    const transport = makeTransport(mock, resolveTarget, { device: alias });
    transport.on('data', (d: Buffer) => data.push(d));
    await transport.open();
    expect(transport.getStatus().device).toBe(real);
    await waitFor(() => data.length === 1);
    expect(data[0].toString()).toBe('early-before-open-reply');
    mock.sendSerialData(Buffer.from('after-open'));
    await waitFor(() => data.length === 2);
    expect(data[1].toString()).toBe('after-open');
    await transport.close();
    await mock.close();
  });

  it('reconnects and re-opens the serial port on Agent serial:closed (P2-BLK-02)', async () => {
    const alias = '/dev/serial/by-id/usb-seele-test-2';
    const real = '/dev/ttyUSB8';
    const { mock, resolveTarget } = await setupMock({ deviceAliases: { [alias]: real }, ports: [alias] });
    const states: string[] = [];
    const data: Buffer[] = [];
    const transport = makeTransport(mock, resolveTarget, {
      device: alias,
      reconnect: { initialDelayMs: 20, maxDelayMs: 50, factor: 1.5, jitter: 0, maxAttempts: 5 },
    });
    transport.on('state', (s: any) => states.push(s.state));
    transport.on('data', (d: Buffer) => data.push(d));
    await transport.open();
    expect(mock.counts.openCommands).toBe(1);

    mock.sendSerialClosed(real, 'idle timeout');
    await waitFor(() => states.includes('reconnecting'), 2000);
    await waitFor(() => transport.state === 'ready' && mock.counts.openCommands >= 2, 3000);
    expect(transport.getStatus().device).toBe(real);
    mock.sendSerialData(Buffer.from('after-idle-reopen'));
    await waitFor(() => data.length === 1);
    expect(data[0].toString()).toBe('after-idle-reopen');
    await transport.close();
    await mock.close();
  });

  it('writeAsync resolves on Agent ack and surfaces failures; session-lost triggers reconnect (P2-MED-04)', async () => {
    const { mock, resolveTarget } = await setupMock();
    const states: string[] = [];
    const transport = makeTransport(mock, resolveTarget, {
      reconnect: { initialDelayMs: 20, maxDelayMs: 50, factor: 1.5, jitter: 0, maxAttempts: 5 },
    });
    transport.on('state', (s: any) => states.push(s.state));
    await transport.open();
    await expect(transport.writeAsync(Buffer.from('acked'))).resolves.toBe(true);
    await waitFor(() => mock.writes.length === 1);
    expect(mock.writes[0].toString()).toBe('acked');

    mock.state.writeError = 'serial port not open';
    await expect(transport.writeAsync(Buffer.from('lost'))).rejects.toMatchObject({ code: 'AGENT_ERROR' });
    await waitFor(() => states.includes('reconnecting'), 2000);
    mock.state.writeError = null;
    await waitFor(() => transport.state === 'ready' && mock.counts.openCommands >= 2, 3000);
    await expect(transport.writeAsync(Buffer.from('again'))).resolves.toBe(true);
    await transport.close();
    await mock.close();
  });

  it('writeAsync rejects size/backpressure errors asynchronously', async () => {
    const { mock, resolveTarget } = await setupMock({ withholdWrites: true });
    const transport = makeTransport(mock, resolveTarget, {
      limits: { maxWriteBytes: 4, maxPendingWrites: 1, maxBufferedBytes: 1024 * 1024 },
    });
    await transport.open();
    await expect(transport.writeAsync(Buffer.from('12345'))).rejects.toMatchObject({ code: 'PAYLOAD_TOO_LARGE' });
    const pendingWrite = transport.writeAsync(Buffer.from('ab')).then(() => null, (e: any) => e);
    await expect(transport.writeAsync(Buffer.from('cd'))).rejects.toMatchObject({ code: 'BACKPRESSURE' });
    await transport.close();
    const pendingErr = await pendingWrite;
    expect(['DISCONNECTED', 'CLOSED']).toContain(pendingErr && pendingErr.code);
    await mock.close();
  });

  it('reports REQUEST_TIMEOUT when the agent never answers status', async () => {
    const { mock, resolveTarget } = await setupMock();
    const t = createDeviceAgentTransport({
      host: HOST,
      port: DEFAULT_AGENT_PORT,
      token: TOKEN,
      resolveTarget,
      httpRequest: () => new Promise((_, reject) => {
        setTimeout(() => reject(structuredError('REQUEST_TIMEOUT', 'agent request timeout', { retryable: true })), 20);
      }),
      timeouts: { connectMs: 1000, requestMs: 500, heartbeatIntervalMs: 0 },
    });
    await expect(t.open()).rejects.toMatchObject({ code: 'REQUEST_TIMEOUT' });
    expect(t.state).toBe('error');
    await t.close();
    await mock.close();
  });
});

describe('P2 regression: Agent realpath, serial:closed lifecycle, hot unplug, hello race', () => {
  it('P2-BLK-01: adopts the realpath returned by device:serial:open and receives alias RX data', async () => {
    const alias = '/dev/serial/by-id/usb-test';
    const real = '/dev/ttyUSB0';
    const { mock, resolveTarget } = await setupMock({
      ports: [real],
      aliases: { [alias]: real },
    });
    const transport = makeTransport(mock, resolveTarget, { device: alias, reconnect: false });
    const data: Buffer[] = [];
    transport.on('data', (d: Buffer) => data.push(d));
    await transport.open();
    expect(mock.activeSession.device).toBe(real);
    expect(mock.activeSession.requestedDevice).toBe(alias);
    // The Agent reports/publishes the realpath; the client may either adopt it
    // or canonicalize the comparison. RX bytes must not be dropped either way.
    expect([alias, real]).toContain(transport.getStatus().device);

    mock.sendSerialData(Buffer.from('rx-alias'), real);
    await waitFor(() => data.length >= 1);
    expect(data[0].toString()).toBe('rx-alias');

    // Echo path publishes serial:data with the realpath as well.
    transport.write(Buffer.from('tx-alias'));
    await waitFor(() => data.some((d) => d.toString() === 'tx-alias'));
    await transport.close();
    await mock.close();
  });

  it('P2-BLK-02: reconnects and reopens after serial_idle_timeout emits serial:closed', async () => {
    const { mock, resolveTarget } = await setupMock({ serialIdleTimeoutMs: 150 });
    const states: string[] = [];
    const data: Buffer[] = [];
    const transport = makeTransport(mock, resolveTarget, {
      timeouts: { connectMs: 2000, requestMs: 1500, heartbeatIntervalMs: 30, heartbeatTimeoutMs: 1000 },
      reconnect: { initialDelayMs: 20, maxDelayMs: 40, factor: 1.2, jitter: 0, maxAttempts: 5 },
    });
    transport.on('state', (s: any) => states.push(s.state));
    transport.on('data', (d: Buffer) => data.push(d));
    await transport.open();
    await waitFor(() => mock.counts.idleExpirations >= 1, 2500);
    expect(mock.closedEvents.some((e: any) => (
      e.type === 'serial:closed' && e.dev === '/dev/ttyUSB0' && e.reason === 'idle_timeout'
    ))).toBe(true);
    // The server increments the expiry counter before the WS frame reaches the
    // client; wait for the client to observe serial:closed and transition.
    await waitFor(() => states.some((s) => s === 'reconnecting' || s === 'error'), 2000);
    expect(states.some((s) => s === 'reconnecting' || s === 'error')).toBe(true);
    await waitFor(() => transport.state === 'ready' && mock.counts.openCommands >= 2, 3000);

    transport.write(Buffer.from('after-idle'));
    await waitFor(() => data.some((d) => d.toString() === 'after-idle'), 2000);
    await transport.close();
    await mock.close();
  });

  it('P2-BLK-02: reconnects and reopens after serial_session_ttl emits serial:closed', async () => {
    const { mock, resolveTarget } = await setupMock({ serialIdleTimeoutMs: 5000, serialSessionTtlMs: 150 });
    const states: string[] = [];
    const data: Buffer[] = [];
    const transport = makeTransport(mock, resolveTarget, {
      reconnect: { initialDelayMs: 20, maxDelayMs: 40, factor: 1.2, jitter: 0, maxAttempts: 5 },
    });
    transport.on('state', (s: any) => states.push(s.state));
    transport.on('data', (d: Buffer) => data.push(d));
    await transport.open();
    await waitFor(() => mock.counts.ttlExpirations >= 1, 2500);
    expect(mock.closedEvents.some((e: any) => e.reason === 'session_ttl')).toBe(true);
    await waitFor(() => transport.state === 'ready' && mock.counts.openCommands >= 2, 3000);
    transport.write(Buffer.from('after-ttl'));
    await waitFor(() => data.some((d) => d.toString() === 'after-ttl'), 2000);
    await transport.close();
    await mock.close();
  });

  it('P2-MED-02: reconnects and reopens after an Agent reader error serial:closed', async () => {
    const { mock, resolveTarget } = await setupMock();
    const data: Buffer[] = [];
    const transport = makeTransport(mock, resolveTarget, {
      reconnect: { initialDelayMs: 20, maxDelayMs: 40, factor: 1.2, jitter: 0, maxAttempts: 5 },
    });
    transport.on('data', (d: Buffer) => data.push(d));
    await transport.open();
    expect(mock.injectReadError()).toBe(true);
    await waitFor(() => mock.closedEvents.some((e: any) => e.reason === 'read_error'), 1500);
    await waitFor(() => transport.state === 'ready' && mock.counts.openCommands >= 2, 3000);
    transport.write(Buffer.from('after-read-error'));
    await waitFor(() => data.some((d) => d.toString() === 'after-read-error'), 2000);
    await transport.close();
    await mock.close();
  });

  it('P2-MED-02: hot unplug emits serial:closed, fails reopen while unplugged, recovers after replug', async () => {
    const { mock, resolveTarget } = await setupMock();
    const data: Buffer[] = [];
    const transport = makeTransport(mock, resolveTarget, {
      reconnect: { initialDelayMs: 15, maxDelayMs: 25, factor: 1.2, jitter: 0, maxAttempts: 2 },
    });
    transport.on('data', (d: Buffer) => data.push(d));
    await transport.open();
    expect(mock.hotUnplug()).toBe('/dev/ttyUSB0');
    await waitFor(() => mock.closedEvents.some((e: any) => e.reason === 'hot_unplug'), 1500);
    await waitFor(() => transport.state === 'reconnecting' || transport.state === 'error', 2000);
    expect(transport.isOpen).toBe(false);

    mock.replug();
    if (transport.state !== 'ready') {
      try { await transport.open(); } catch (e) { /* retry via reconnect timer */ }
    }
    await waitFor(() => transport.state === 'ready', 3000);
    transport.write(Buffer.from('after-replug'));
    await waitFor(() => data.some((d) => d.toString() === 'after-replug'), 2000);
    await transport.close();
    await mock.close();
  });

  it('P2-MED-01: rejects a pre-hello serial:data frame as PROTOCOL_ERROR', async () => {
    const { mock, resolveTarget } = await setupMock({ helloRace: true });
    const errors: any[] = [];
    const transport = makeTransport(mock, resolveTarget, { reconnect: false });
    transport.on('error', (e: any) => errors.push(e));
    await expect(transport.open()).rejects.toMatchObject({ code: 'PROTOCOL_ERROR' });
    expect(mock.counts.helloRaceFrames).toBe(1);
    expect(transport.state).toBe('error');
    expect(errors.length).toBeGreaterThanOrEqual(1);
    await transport.close();
    await mock.close();
  });
});
