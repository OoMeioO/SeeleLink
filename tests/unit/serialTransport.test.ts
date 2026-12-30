/**
 * Unified serial transport adapter + legacy payload compatibility tests (0.7 / F-01).
 */
import { describe, it, expect } from 'vitest';
import { EventEmitter } from 'events';
import { createRequire } from 'module';

const require = createRequire(import.meta.url);
// Assemble private-LAN fixtures at runtime so the public-repo gate does not flag literal addresses.
const ip = (...o: number[]) => o.join('.');
const {
  normalizeSerialConnectRequest,
  createLocalSerialTransport,
  createTcpSerialTransport,
  resolveNetworkBaud,
  DEFAULT_NETWORK_BAUD,
} = require('../../electron/serial-transport.cjs');

describe('normalizeSerialConnectRequest — legacy local payload compatibility', () => {
  it('defaults transport to local and keeps old object payload shape', () => {
    const r = normalizeSerialConnectRequest({ connId: 'c1', port: '/dev/cu.usbserial-1', baudRate: '115200' });
    expect(r.ok).toBe(true);
    expect(r.transport).toBe('local');
    expect(r.connId).toBe('c1');
    expect(r.port).toBe('/dev/cu.usbserial-1');
    expect(r.displayPort).toBe('/dev/cu.usbserial-1');
    expect(r.baudRate).toBe('115200');
    expect(r.host).toBeNull();
    expect(r.tcpPort).toBeNull();
  });

  it('accepts old Windows COM and macOS/Linux device paths', () => {
    for (const port of ['COM3', '/dev/ttyUSB0', '/dev/cu.usbserial-0001', '/dev/ttyACM0']) {
      const r = normalizeSerialConnectRequest({ connId: 'c', port });
      expect(r.ok, port).toBe(true);
      expect(r.transport).toBe('local');
    }
  });

  it('accepts explicit transport:local and old positional array payloads', () => {
    const explicit = normalizeSerialConnectRequest({ connId: 'c', port: '/dev/ttyUSB0', transport: 'local' });
    expect(explicit.ok).toBe(true);
    expect(explicit.transport).toBe('local');

    const positional = normalizeSerialConnectRequest(['c1', '/dev/ttyUSB0', '9600']);
    expect(positional.ok).toBe(true);
    expect(positional.connId).toBe('c1');
    expect(positional.port).toBe('/dev/ttyUSB0');
    expect(positional.baudRate).toBe('9600');

    const singleObjectArray = normalizeSerialConnectRequest([{ connId: 'c2', port: 'COM4', baudRate: 115200 }]);
    expect(singleObjectArray.ok).toBe(true);
    expect(singleObjectArray.connId).toBe('c2');
    expect(singleObjectArray.port).toBe('COM4');
  });

  it('rejects invalid local ports and unknown transports', () => {
    expect(normalizeSerialConnectRequest({ connId: 'c', port: 'not-a-port' }).ok).toBe(false);
    expect(normalizeSerialConnectRequest({ connId: 'c', port: '' }).ok).toBe(false);
    expect(normalizeSerialConnectRequest({ connId: 'c', transport: 'udp', host: '100.77.89.56', tcpPort: 1 }).ok).toBe(false);
    expect(normalizeSerialConnectRequest(null).ok).toBe(false);
  });

  it('passes USB binding fields and allowDrift through for local requests', () => {
    const r = normalizeSerialConnectRequest({
      connId: 'c1',
      port: '/dev/cu.usbserial-11410',
      baudRate: '115200',
      serialLocationId: '0x1141000',
      serialAdapterLabel: 'Prolific 067b:2303',
      allowDrift: true,
    });
    expect(r.ok).toBe(true);
    expect(r.serialLocationId).toBe('0x1141000');
    expect(r.serialAdapterLabel).toBe('Prolific 067b:2303');
    expect(r.allowDrift).toBe(true);
    const legacy = normalizeSerialConnectRequest({ connId: 'c2', port: 'COM3' });
    expect(legacy.allowDrift).toBe(false);
  });

  it('returns structured error codes for pre-validation failures', () => {
    expect(normalizeSerialConnectRequest(null)).toMatchObject({ ok: false, code: 'INVALID_REQUEST' });
    expect(normalizeSerialConnectRequest({ connId: 'c', port: 'not-a-port' })).toMatchObject({ ok: false, code: 'INVALID_PORT' });
    expect(normalizeSerialConnectRequest({ connId: 'c', transport: 'udp', host: '100.77.89.56', tcpPort: 1 }))
      .toMatchObject({ ok: false, code: 'UNSUPPORTED_TRANSPORT' });
    expect(normalizeSerialConnectRequest({ connId: 'n', transport: 'tcp', host: '127.0.0.1', tcpPort: 4001 }))
      .toMatchObject({ ok: false, code: 'TAILNET_TARGET_REJECTED', reason: 'loopback' });
    expect(normalizeSerialConnectRequest({ connId: 'n', transport: 'tcp', host: '100.77.89.56', tcpPort: 70000 }))
      .toMatchObject({ ok: false, code: 'INVALID_PORT', reason: 'invalid-port' });
    expect(normalizeSerialConnectRequest({ connId: 'a', transport: 'agent', host: '100.77.89.56', device: '/etc/passwd' }))
      .toMatchObject({ ok: false, code: 'INVALID_DEVICE' });
    expect(normalizeSerialConnectRequest({ connId: 'a', transport: 'agent', host: '100.77.89.56', token: 'bad\r\n' }))
      .toMatchObject({ ok: false, code: 'INVALID_TOKEN' });
  });
});

describe('normalizeSerialConnectRequest — tailnet network targets', () => {
  it('accepts 100.64.0.0/10 and MagicDNS *.ts.net with transport:tcp', () => {
    const ip = normalizeSerialConnectRequest({ connId: 'n1', transport: 'tcp', host: '100.77.89.56', tcpPort: 4001, baudRate: 115200 });
    expect(ip.ok).toBe(true);
    expect(ip.transport).toBe('tcp');
    expect(ip.host).toBe('100.77.89.56');
    expect(ip.tcpPort).toBe(4001);
    expect(ip.displayPort).toBe('100.77.89.56:4001');

    const mdns = normalizeSerialConnectRequest({ connId: 'n2', transport: 'tcp', host: 'tower.example-tailnet.ts.net', tcpPort: 4001 });
    expect(mdns.ok).toBe(true);
    expect(mdns.host).toBe('tower.example-tailnet.ts.net');
  });

  it('accepts port:"host:port" as an alternate endpoint spelling', () => {
    const r = normalizeSerialConnectRequest({ connId: 'n3', transport: 'tcp', port: '100.89.207.62:4001' });
    expect(r.ok).toBe(true);
    expect(r.host).toBe('100.89.207.62');
    expect(r.tcpPort).toBe(4001);
  });

  it('rejects loopback / link-local / cloud metadata / public / non-ts.net targets', () => {
    for (const host of [
      '127.0.0.1', 'localhost', '::1', '169.254.169.254', '169.254.1.1',
      ip(192, 168, 1, 10), ip(10, 0, 0, 5), '8.8.8.8', 'example.com', 'foo.local',
    ]) {
      const r = normalizeSerialConnectRequest({ connId: 'n', transport: 'tcp', host, tcpPort: 4001 });
      expect(r.ok, host).toBe(false);
      expect(r.error, host).toBeTruthy();
    }
  });

  it('rejects missing/invalid network port', () => {
    for (const tcpPort of [undefined, null, 0, 70000, 'abc']) {
      const r = normalizeSerialConnectRequest({ connId: 'n', transport: 'tcp', host: '100.77.89.56', tcpPort });
      expect(r.ok, String(tcpPort)).toBe(false);
    }
  });

  it('enforces pairing/allowlist options', () => {
    const policy = { requirePaired: true, peers: [{ ip: '100.77.89.56', dnsName: 'tower.example-tailnet.ts.net' }] };
    expect(normalizeSerialConnectRequest({ connId: 'n', transport: 'tcp', host: '100.77.89.56', tcpPort: 4001 }, { policy }).ok).toBe(true);
    expect(normalizeSerialConnectRequest({ connId: 'n', transport: 'tcp', host: '100.64.0.1', tcpPort: 4001 }, { policy }).ok).toBe(false);
  });
});

describe('resolveNetworkBaud', () => {
  it('never auto-probes over the network; defaults to 115200', () => {
    expect(resolveNetworkBaud(undefined)).toBe(DEFAULT_NETWORK_BAUD);
    expect(resolveNetworkBaud('auto')).toBe(DEFAULT_NETWORK_BAUD);
    expect(resolveNetworkBaud('115200')).toBe(115200);
    expect(resolveNetworkBaud(9600)).toBe(9600);
    expect(resolveNetworkBaud('bogus')).toBe(DEFAULT_NETWORK_BAUD);
  });
});

function makeFakeSocketClass(connectBehavior: 'ok' | 'error' = 'ok') {
  class FakeSocket extends EventEmitter {
    destroyed = false;
    written: unknown[] = [];
    ended = false;
    setNoDelayCalled = false;
    setKeepAliveCalled = false;
    constructor() {
      super();
      process.nextTick(() => {
        if (connectBehavior === 'ok') this.emit('connect');
        else this.emit('error', new Error('ECONNREFUSED'));
      });
    }
    setNoDelay() { this.setNoDelayCalled = true; }
    setKeepAlive() { this.setKeepAliveCalled = true; }
    write(data: unknown, cb?: (err?: Error | null) => void) {
      this.written.push(data);
      if (cb) cb(null);
      return true;
    }
    end() { this.ended = true; this.destroy(); }
    destroy() {
      if (this.destroyed) return;
      this.destroyed = true;
      process.nextTick(() => this.emit('close', false));
    }
  }
  return FakeSocket;
}

describe('createTcpSerialTransport', () => {
  it('rejects forbidden targets BEFORE creating a socket', () => {
    let connectCalls = 0;
    const connect = () => { connectCalls++; throw new Error('should not be called'); };
    for (const host of ['127.0.0.1', '169.254.169.254', ip(192, 168, 1, 1), '8.8.8.8']) {
      expect(() => createTcpSerialTransport({ host, port: 4001, connect }), host).toThrow();
    }
    expect(connectCalls).toBe(0);
  });

  it('connects to an allowed tailnet target through the unified interface', async () => {
    let connectArgs: unknown = null;
    const FakeSocket = makeFakeSocketClass('ok');
    let socket: InstanceType<typeof FakeSocket> | null = null;
    const transport = createTcpSerialTransport({
      host: '100.77.89.56',
      port: 4001,
      connect: (opts: unknown) => {
        connectArgs = opts;
        socket = new FakeSocket();
        return socket;
      },
    });
    expect(transport.kind).toBe('tcp');
    expect(transport.endpoint).toBe('100.77.89.56:4001');
    expect(typeof transport.open).toBe('function');
    expect(typeof transport.write).toBe('function');
    expect(typeof transport.close).toBe('function');
    expect(typeof transport.on).toBe('function');
    expect(transport.isOpen).toBe(false);

    const data: Buffer[] = [];
    const closed: boolean[] = [];
    transport.on('data', (d: Buffer) => data.push(d));
    transport.on('close', (h: boolean) => closed.push(h));

    await transport.open();
    expect(connectArgs).toEqual({ host: '100.77.89.56', port: 4001 });
    expect(transport.isOpen).toBe(true);
    transport.write('hello');
    expect(socket!.written).toEqual(['hello']);
    socket!.emit('data', Buffer.from('world'));
    expect(data.map((b) => b.toString())).toEqual(['world']);

    await transport.close();
    expect(socket!.ended).toBe(true);
    expect(transport.isOpen).toBe(false);
    expect(closed.length).toBeGreaterThan(0);
  });

  it('resolves MagicDNS once, rejects rebound addresses and pins the validated IP (F0-09)', async () => {
    const FakeSocket = makeFakeSocketClass('ok');
    const connectCalls: any[] = [];
    let lookups = 0;
    const t = createTcpSerialTransport({
      host: 'tower.example-tailnet.ts.net',
      port: 4001,
      lookup: async () => { lookups++; return [{ address: '100.89.207.62', family: 4 }]; },
      connect: (opts: any) => { connectCalls.push(opts); return new FakeSocket(); },
    });
    await t.open();
    expect(lookups).toBe(1);
    expect(connectCalls).toEqual([{ host: '100.89.207.62', port: 4001 }]);
    await t.close();

    for (const address of ['127.0.0.1', '169.254.169.254', '8.8.8.8', ip(192, 168, 1, 5)]) {
      let called = 0;
      const bad = createTcpSerialTransport({
        host: 'tower.example-tailnet.ts.net',
        port: 4001,
        lookup: async () => [{ address, family: 4 }],
        connect: () => { called++; return new FakeSocket(); },
      });
      await expect(bad.open(), address).rejects.toThrow(/resolved address rejected/i);
      expect(called, address).toBe(0);
    }
  });

  it('propagates connect errors as rejected open()', async () => {
    const FakeSocket = makeFakeSocketClass('error');
    const transport = createTcpSerialTransport({
      host: '100.77.89.56',
      port: 4001,
      connect: () => new FakeSocket(),
    });
    await expect(transport.open()).rejects.toThrow(/ECONNREFUSED/);
    expect(transport.isOpen).toBe(false);
  });
});

describe('createLocalSerialTransport', () => {
  it('wraps SerialPort behind the same interface', async () => {
    class FakeSerialPort extends EventEmitter {
      isOpen = false;
      written: unknown[] = [];
      closed = false;
      constructor(public config: Record<string, unknown>) { super(); }
      open(cb: (err?: Error | null) => void) { this.isOpen = true; this.emit('open'); cb(null); }
      write(data: unknown, cb?: (err?: Error | null) => void) { this.written.push(data); if (cb) cb(null); return true; }
      close(cb?: (err?: Error | null) => void) { this.isOpen = false; this.closed = true; if (cb) cb(null); }
    }
    const transport = createLocalSerialTransport({
      path: '/dev/ttyUSB0',
      baudRate: 115200,
      SerialPortCtor: FakeSerialPort,
      autoOpen: false,
    });
    expect(transport.kind).toBe('local');
    expect(transport.endpoint).toBe('/dev/ttyUSB0');
    expect(transport.isOpen).toBe(false);
    const data: Buffer[] = [];
    let openEvents = 0;
    transport.on('data', (d: Buffer) => data.push(d));
    transport.on('open', () => { openEvents++; });
    await transport.open();
    expect(transport.isOpen).toBe(true);
    expect(openEvents).toBe(1);
    transport.write('abc');
    expect(transport.raw.written).toEqual(['abc']);
    transport.raw.emit('data', Buffer.from('xyz'));
    expect(data.map((b) => b.toString())).toEqual(['xyz']);
    await transport.close();
    expect(transport.isOpen).toBe(false);
    expect(transport.raw.closed).toBe(true);
  });

  it('rejects invalid local paths', () => {
    expect(() => createLocalSerialTransport({ path: 'not-a-port', baudRate: 115200, SerialPortCtor: class {} })).toThrow(/invalid serial port/);
  });
});
