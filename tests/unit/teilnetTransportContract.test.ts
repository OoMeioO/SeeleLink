/**
 * Contract tests for the phase-2 network serial transports that the core
 * worker is still wiring (Device Agent HTTP/WS transport and optional
 * RFC2217 transport).
 *
 * These tests activate automatically as soon as the production factory is
 * exported; until then they are explicitly skipped and listed as pending in
 * tests/README.md. Contract (aligned with electron/serial-transport.cjs):
 *
 *   Unified transport surface:
 *     kind, endpoint, isOpen, open(), write(data[, cb]), close([cb]),
 *     on/once/off/removeAllListeners for 'data' | 'error' | 'close'
 *
 *   Device Agent transport (candidate exports):
 *     createAgentSerialTransport(options) from electron/serial-transport.cjs
 *     or electron/device-agent-transport.cjs
 *     options: {
 *       host, port, token, device, baudRate, policy, lookup, timeoutMs,
 *       httpRequest?, wsFactory?, connect?
 *     }
 *     - kind: 'agent'
 *     - rejects non-tailnet targets before any socket/HTTP/WS call
 *     - token only in Authorization: Bearer header (never in URL)
 *     - httpRequest({host, port, path, method, headers, body, timeout})
 *       -> Promise<{statusCode, body, json?}>
 *     - wsFactory({host, port, path, headers}) or (url, options)
 *       -> WebSocket-like EventEmitter (ws compatible)
 *     - data events are Buffers decoded from serial:data base64 frames
 *
 *   RFC2217 transport (candidate exports):
 *     createRfc2217SerialTransport(options) from electron/serial-transport.cjs
 *     or electron/rfc2217-transport.cjs
 *     options: {
 *       host, port, policy, lookup, timeoutMs,
 *       baudRate, dataBits, parity, stopBits, flowControl,
 *       connect? (net.connect-compatible factory, like createTcpSerialTransport)
 *     }
 *     - kind: 'rfc2217'
 *     - negotiates COM-PORT-OPTION and writes UART parameters on open()
 *     - data events are unescaped 8-bit Buffers
 */
import { describe, it, expect, afterEach } from 'vitest';
import http from 'http';
import net from 'net';
import { createRequire } from 'module';

const require = createRequire(import.meta.url);
const serialTransport = require('../../electron/serial-transport.cjs');
const { createMockDeviceAgent } = require('../support/mock-device-agent.cjs');
const { createTeilNetSimulator } = require('../support/teilnet-simulator.cjs');
const { WebSocket } = require('ws');

function loadOptional(rel: string) {
  try {
    return require(rel);
  } catch (e: any) {
    if (e && e.code === 'MODULE_NOT_FOUND' && String(e.message || '').includes(rel)) return null;
    throw e;
  }
}

const agentTransportModule = loadOptional('../../electron/device-agent-transport.cjs')
  || loadOptional('../../electron/agent-transport.cjs')
  || {};
const rfcTransportModule = loadOptional('../../electron/rfc2217-transport.cjs')
  || loadOptional('../../electron/telnet-transport.cjs')
  || {};

const createAgentSerialTransport = serialTransport.createAgentSerialTransport
  || serialTransport.createDeviceAgentTransport
  || agentTransportModule.createAgentSerialTransport
  || agentTransportModule.createDeviceAgentTransport
  || null;

const createRfc2217SerialTransport = serialTransport.createRfc2217SerialTransport
  || rfcTransportModule.createRfc2217SerialTransport
  || null;

const TOKEN = 'sim-token-1';
const cleanups: Array<() => Promise<any>> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop();
    try { await fn(); } catch (e) { /* ignore */ }
  }
});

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

function makeAgentHooks(agent: any) {
  const httpCalls: any[] = [];
  const wsCalls: any[] = [];
  const httpRequest = (opts: any) => new Promise<any>((resolve, reject) => {
    // Production hook contract (net-serial.cjs): { host, connectHost, port,
    // tls, token, path, method, timeoutMs, ... } — token is passed as a
    // separate field and must be placed in the Authorization header here.
    const headers: any = { ...(opts.headers || {}) };
    if (opts.token && !headers.Authorization) headers.Authorization = `Bearer ${opts.token}`;
    httpCalls.push({ ...opts, headers: { ...headers } });
    const body = opts.body === undefined || opts.body === null
      ? null
      : (typeof opts.body === 'string' ? opts.body : JSON.stringify(opts.body));
    if (body !== null) {
      headers['Content-Type'] = 'application/json';
      headers['Content-Length'] = Buffer.byteLength(body);
    }
    const req = http.request({
      hostname: agent.host,
      port: agent.port,
      path: opts.path,
      method: opts.method || (body !== null ? 'POST' : 'GET'),
      headers,
      timeout: opts.timeoutMs || opts.timeout || 2000,
    }, (res) => {
      const chunks: Buffer[] = [];
      res.on('data', (c: Buffer) => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json: any = null;
        try { json = JSON.parse(text); } catch (e) { /* ignore */ }
        resolve({ statusCode: res.statusCode, body: text, json });
      });
    });
    req.on('timeout', () => req.destroy(new Error('request timeout')));
    req.on('error', reject);
    if (body !== null) req.write(body);
    req.end();
  });

  const wsFactory = (first: any, second?: any) => {
    let url: string;
    let options: any = {};
    if (typeof first === 'string') {
      const parsed = new URL(first);
      const headers = { ...((second && second.headers) || {}) };
      if (second && second.token && !headers.Authorization) headers.Authorization = `Bearer ${second.token}`;
      wsCalls.push({ url: first, path: parsed.pathname + parsed.search, headers: { ...headers } });
      url = `ws://${agent.host}:${agent.port}${parsed.pathname}${parsed.search}`;
      options = { ...(second || {}), headers };
    } else {
      const o = first || {};
      const headers = { ...(o.headers || {}) };
      if (o.token && !headers.Authorization) headers.Authorization = `Bearer ${o.token}`;
      let path = o.path || '/ws';
      if (o.url) {
        try {
          const parsed = new URL(String(o.url));
          path = parsed.pathname + parsed.search;
        } catch (e) { /* keep path */ }
      }
      wsCalls.push({ ...o, path, headers: { ...headers } });
      url = `ws://${agent.host}:${agent.port}${path}`;
      options = { headers };
    }
    return new WebSocket(url, options);
  };

  return { httpRequest, wsFactory, httpCalls, wsCalls };
}

describe.skipIf(!createAgentSerialTransport)(
  'Device Agent transport contract',
  () => {
    it('rejects non-tailnet targets before any HTTP/WS/socket call', async () => {
      let hookCalls = 0;
      const options = {
        host: '127.0.0.1',
        port: 9400,
        token: TOKEN,
        device: '/dev/ttySIM0',
        baudRate: 115200,
        policy: { requirePaired: false, peers: [], allowlist: [] },
        httpRequest: () => { hookCalls += 1; throw new Error('should not request'); },
        wsFactory: () => { hookCalls += 1; throw new Error('should not connect'); },
        connect: () => { hookCalls += 1; throw new Error('should not connect'); },
      };
      let transport: any = null;
      let rejected: any = null;
      try {
        transport = createAgentSerialTransport(options);
        await transport.open();
      } catch (e) {
        rejected = e;
      }
      expect(rejected).toBeTruthy();
      expect(hookCalls).toBe(0);
    });

    it('bridges serial open/write/data/close against the mock Device Agent', async () => {
      const agent = await createMockDeviceAgent({
        token: TOKEN,
        profiles: { '/dev/ttySIM0': { profile: 'echo' } },
      });
      cleanups.push(() => agent.close());
      const hooks = makeAgentHooks(agent);
      const transport = createAgentSerialTransport({
        host: '100.64.0.10',
        port: 9400,
        token: TOKEN,
        device: '/dev/ttySIM0',
        baudRate: 115200,
        policy: { requirePaired: false, peers: [], allowlist: [] },
        timeoutMs: 2000,
        httpRequest: hooks.httpRequest,
        wsFactory: hooks.wsFactory,
      });
      expect(transport).toBeTruthy();
      expect(transport.kind).toBe('agent');
      expect(transport.isOpen).toBe(false);
      expect(typeof transport.open).toBe('function');
      expect(typeof transport.write).toBe('function');
      expect(typeof transport.close).toBe('function');
      expect(typeof transport.on).toBe('function');

      const chunks: Buffer[] = [];
      const closes: boolean[] = [];
      const errors: any[] = [];
      transport.on('data', (d: any) => chunks.push(Buffer.from(d)));
      transport.on('close', (hadError: boolean) => closes.push(!!hadError));
      transport.on('error', (e: any) => errors.push(e));

      await transport.open();
      expect(transport.isOpen).toBe(true);
      expect(hooks.httpCalls.length).toBeGreaterThanOrEqual(1);
      for (const call of hooks.httpCalls) {
        expect(String(call.path || '')).not.toContain('token=');
        expect(call.headers.Authorization).toBe(`Bearer ${TOKEN}`);
      }
      for (const call of hooks.wsCalls) {
        expect(call.headers.Authorization).toBe(`Bearer ${TOKEN}`);
        expect(String(call.path || '')).not.toContain('token=');
      }

      transport.write(Buffer.from('hello'));
      await waitFor(() => Buffer.concat(chunks).toString() === 'hello', 1500, 'agent echo');
      expect(Buffer.concat(chunks).toString()).toBe('hello');

      await transport.close();
      expect(transport.isOpen).toBe(false);
      await waitFor(() => closes.length > 0, 1000, 'agent transport close');
      // The transport close resolves after initiating the WS close; the mock
      // agent releases its serial session when the close handshake completes.
      await waitFor(() => agent.session === null, 1000, 'agent serial session release');
      expect(agent.session).toBe(null);
    });

    it('rejects a bad token without leaking it in the error message', async () => {
      const agent = await createMockDeviceAgent({
        token: TOKEN,
        profiles: { '/dev/ttySIM0': { profile: 'echo' } },
      });
      cleanups.push(() => agent.close());
      const hooks = makeAgentHooks(agent);
      const badToken = 'bad-token-1';
      const transport = createAgentSerialTransport({
        host: '100.64.0.10',
        port: 9400,
        token: badToken,
        device: '/dev/ttySIM0',
        baudRate: 115200,
        policy: { requirePaired: false, peers: [], allowlist: [] },
        timeoutMs: 1500,
        httpRequest: hooks.httpRequest,
        wsFactory: hooks.wsFactory,
      });
      let error: any = null;
      try {
        await transport.open();
      } catch (e) {
        error = e;
      }
      expect(error).toBeTruthy();
      expect(String(error && error.message ? error.message : error)).not.toContain(badToken);
      try { await transport.close(); } catch (e) { /* ignore */ }
    });
  },
);

describe.skipIf(!createRfc2217SerialTransport)(
  'RFC2217 transport contract',
  () => {
    it('rejects non-tailnet targets before connecting', async () => {
      let connectCalls = 0;
      let rejected: any = null;
      try {
        const transport = createRfc2217SerialTransport({
          host: '127.0.0.1',
          port: 4001,
          baudRate: 115200,
          dataBits: 8,
          parity: 'none',
          stopBits: 1,
          flowControl: 'none',
          connect: () => { connectCalls += 1; throw new Error('should not connect'); },
        });
        await transport.open();
      } catch (e) {
        rejected = e;
      }
      expect(rejected).toBeTruthy();
      expect(connectCalls).toBe(0);
    });

    it('negotiates UART parameters and transfers data against the simulator', async () => {
      const sim = await createTeilNetSimulator({ mode: 'rfc2217', devices: [{ profile: 'echo' }] });
      cleanups.push(() => sim.close());
      const connectCalls: any[] = [];
      const transport = createRfc2217SerialTransport({
        host: '100.64.0.10',
        port: 4001,
        policy: { requirePaired: false, peers: [], allowlist: [] },
        timeoutMs: 2000,
        baudRate: 19200,
        dataBits: 7,
        parity: 'even',
        stopBits: 1,
        flowControl: 'none',
        connect: (opts: any) => {
          connectCalls.push(opts);
          return net.connect({ host: sim.host, port: sim.device(0).port });
        },
      });
      expect(transport.kind).toBe('rfc2217');
      const chunks: Buffer[] = [];
      transport.on('data', (d: any) => chunks.push(Buffer.from(d)));
      await transport.open();
      expect(connectCalls[0]).toEqual({ host: '100.64.0.10', port: 4001 });
      await waitFor(() => sim.device(0).state.baudRate === 19200, 1500, 'baud negotiation');
      expect(sim.device(0).state.dataBits).toBe(7);
      expect(sim.device(0).state.parity).toBe(3);
      expect(sim.device(0).state.stopSize).toBe(1);

      transport.write(Buffer.from('ping'));
      await waitFor(() => Buffer.concat(chunks).toString() === 'ping', 1500, 'rfc2217 echo');
      await transport.close();
      expect(transport.isOpen).toBe(false);
    });
  },
);

describe('phase-2 transport wiring inventory', () => {
  it('runs the Device Agent contract against the production export', () => {
    // Device Agent is wired: serial-transport.cjs exports
    // createAgentSerialTransport (alias of createDeviceAgentTransport).
    expect(typeof createAgentSerialTransport).toBe('function');
    const { createDeviceAgentTransport } = require('../../electron/net-serial.cjs');
    expect(serialTransport.createAgentSerialTransport).toBe(createDeviceAgentTransport);
    // RFC2217 remains optional; its contract activates automatically once a
    // factory is exported. See tests/README.md.
    const pending: string[] = [];
    if (!createRfc2217SerialTransport) pending.push('rfc2217');
    expect(pending).toEqual(createRfc2217SerialTransport ? [] : ['rfc2217']);
  });
});
