/**
 * Probe arbitration + explicit opt-in + endpoint validation tests (0.5 / B-02).
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { EventEmitter } from 'events';
import { readFileSync } from 'fs';
import { join } from 'path';
import { createRequire } from 'module';

const require = createRequire(import.meta.url);
const { detectBaud, clearCache } = require('../../electron/serial-baud.cjs');
const { createSerialArbiter } = require('../../electron/serial-arbiter.cjs');
const { registerIrBoard } = require('../../electron/ir-board.cjs');

const MAIN_SRC = readFileSync(join(__dirname, '..', '..', 'electron', 'main.cjs'), 'utf8');

const FAST = { initialWait: 5, responseWait: 30, openTimeout: 300 };

function makeBaudFake(responses: Record<number, string> = { 115200: 'ready\r\n' }) {
  const instances: any[] = [];
  class FakeSerialPort extends EventEmitter {
    config: any;
    isOpen = false;
    writes: unknown[] = [];
    constructor(config: any) {
      super();
      this.config = config;
      instances.push(this);
    }
    open(cb: (err?: Error | null) => void) {
      this.isOpen = true;
      cb(null);
      const resp = responses[this.config.baudRate];
      if (resp) setTimeout(() => this.emit('data', Buffer.from(resp)), 2);
    }
    write(d: unknown, cb?: (err?: Error | null) => void) { this.writes.push(d); if (cb) cb(null); return true; }
    close(cb?: (err?: Error | null) => void) { this.isOpen = false; setTimeout(() => cb && cb(null), 1); }
  }
  return { FakeSerialPort, instances };
}

beforeEach(() => clearCache());

describe('serial-baud probe (B-02)', () => {
  it('validates the endpoint before constructing/opening a SerialPort', async () => {
    const { FakeSerialPort, instances } = makeBaudFake();
    const r = await detectBaud('/dev/not-a-serial', {
      ...FAST, SerialPortCtor: FakeSerialPort, validatePort: () => false,
    });
    expect(r.reason).toBe('invalid-port');
    expect(instances.length).toBe(0);
  });

  it('does not open/write when the arbiter reports the port busy', async () => {
    const { FakeSerialPort, instances } = makeBaudFake();
    const arbiter = createSerialArbiter();
    arbiter.acquire('COM3', { owner: 'serial-c1', kind: 'serial', baudRate: 115200, share: true });
    const r = await detectBaud('COM3', {
      ...FAST, SerialPortCtor: FakeSerialPort, validatePort: () => true,
      arbiter, owner: 'probe:COM3',
    });
    expect(r.reason).toBe('busy');
    expect(instances.length).toBe(0);
    expect(arbiter.isBusy('COM3')).toBe(true); // existing serial lease untouched
    arbiter.release('COM3', 'serial-c1');
    expect(arbiter.isBusy('COM3')).toBe(false);
  });

  it('takes an exclusive probe lease and releases it afterwards; opens only the target with lock:true', async () => {
    const { FakeSerialPort, instances } = makeBaudFake();
    const arbiter = createSerialArbiter();
    const r = await detectBaud('COM7', {
      ...FAST, SerialPortCtor: FakeSerialPort, validatePort: () => true,
      arbiter, owner: 'probe:COM7',
    });
    expect(r.reason).toBe('detected');
    expect(r.baud).toBe(115200);
    expect(instances.length).toBeGreaterThan(0);
    expect(instances.every((sp) => sp.config.path === 'COM7')).toBe(true);
    expect(instances.every((sp) => sp.config.lock === true)).toBe(true);
    expect(instances[0].writes[0]).toBe('\r\n');
    expect(arbiter.isBusy('COM7')).toBe(false);
  });

  it('main resolves auto baud only with explicit opt-in (request allowProbe or settings.serial.autoProbe)', () => {
    expect(MAIN_SRC).toContain('serial: { autoProbe: false, irProbe: false }');
    expect(MAIN_SRC).toMatch(/const allowProbe = opts\.allowProbe === true[\s\S]{0,160}serial\.autoProbe === true/);
    expect(MAIN_SRC).toContain("'baud probe requires explicit opt-in");
    expect(MAIN_SRC).toContain('validatePort: isValidSerialPort');
    expect(MAIN_SRC).toContain('arbiter: serialArbiter');
  });

  it('rejects auto baud when autoProbe is disabled instead of silently falling back to 115200', () => {
    expect(MAIN_SRC).toContain("err.code = 'AUTO_BAUD_DISABLED'");
    expect(MAIN_SRC).toContain('auto baud disabled (settings.serial.autoProbe=false)');
    expect(MAIN_SRC).not.toContain("'[Auto-detect disabled; using 115200]\\r\\n'");
  });

  it('records actual effective baud, port and USB locationID in serial log headers', () => {
    expect(MAIN_SRC).toContain('function serialLogMeta(port, baud, portInfo, extra = {})');
    expect(MAIN_SRC).toContain('meta.LocationID =');
    expect(MAIN_SRC).toContain('BaudRate: String(baud)');
    expect(MAIN_SRC).toContain('serialLogMeta(port, requestedBaud, portInfo)');
  });

  it('enriches serial:list with locationId and checks USB binding drift before connecting', () => {
    expect(MAIN_SRC).toContain('normalizeSerialPortInfo');
    expect(MAIN_SRC).toContain('evaluateSerialBinding');
    expect(MAIN_SRC).toContain("err.code = 'PORT_DRIFT'");
    expect(MAIN_SRC).toContain('locationId: result.locationId || null');
  });
});

describe('IR board probe (B-02)', () => {
  function makeIrFake(opts: { ack?: boolean } = {}) {
    const instances: any[] = [];
    class FakeSerialPort extends EventEmitter {
      config: any;
      isOpen = false;
      writes: unknown[] = [];
      constructor(config: any) {
        super();
        this.config = config;
        instances.push(this);
      }
      open(cb: (err?: Error | null) => void) {
        this.isOpen = true;
        cb(null);
      }
      write(d: unknown, cb?: (err?: Error | null) => void) {
        this.writes.push(d);
        if (cb) cb(null);
        if (opts.ack !== false) setTimeout(() => this.emit('data', Buffer.from([0xF1])), 2);
        return true;
      }
      close(cb?: (err?: Error | null) => void) { this.isOpen = false; setTimeout(() => cb && cb(null), 1); }
    }
    return { FakeSerialPort, instances };
  }

  it('does not open or write ports on passive list (probe opt-in required)', async () => {
    const { FakeSerialPort, instances } = makeIrFake();
    const ops = registerIrBoard({
      SerialPortCtor: FakeSerialPort,
      listPorts: () => [{ path: 'COM3', manufacturer: 'Prolific' }],
      validatePort: (p: string) => p === 'COM3',
    });
    const r = await ops.list({ force: true });
    expect(r[0].reason).toBe('probe-disabled');
    expect(instances.length).toBe(0);
    ops.cleanupAll();
  });

  it('probes only validated/likely target ports and writes the probe frame only there', async () => {
    const { FakeSerialPort, instances } = makeIrFake();
    const arbiter = createSerialArbiter();
    const ops = registerIrBoard({
      SerialPortCtor: FakeSerialPort,
      listPorts: () => [
        { path: 'COM3', manufacturer: 'Prolific' },
        { path: 'COM4', manufacturer: 'Generic' },
        { path: 'BADPORT', manufacturer: 'Prolific' },
      ],
      validatePort: (p: string) => p === 'COM3' || p === 'COM4',
      arbiter,
    });
    const r = await ops.list({ force: true, probe: true });
    const byPath = Object.fromEntries(r.map((x: any) => [x.path, x]));
    expect(byPath.COM3.isBoard).toBe(true);
    expect(byPath.COM3.reason).toBe('ack');
    expect(byPath.COM4.reason).toBe('not usb-serial');
    expect(byPath.BADPORT.reason).toBe('invalid-port');
    expect(instances.length).toBe(1);
    expect(instances[0].config.path).toBe('COM3');
    expect(instances[0].config.lock).toBe(true);
    expect(instances[0].writes[0].toString('hex')).toBe('a1f100ff00');
    expect(arbiter.isBusy('COM3')).toBe(false);
    ops.cleanupAll();
  });

  it('skips probing a port already leased by a serial session', async () => {
    const { FakeSerialPort, instances } = makeIrFake();
    const arbiter = createSerialArbiter();
    arbiter.acquire('COM3', { owner: 'c1', kind: 'serial', baudRate: 115200, share: true });
    const ops = registerIrBoard({
      SerialPortCtor: FakeSerialPort,
      listPorts: () => [{ path: 'COM3', manufacturer: 'Prolific' }],
      validatePort: () => true,
      arbiter,
    });
    const r = await ops.list({ force: true, probe: true });
    expect(r[0].reason).toBe('busy');
    expect(instances.length).toBe(0);
    arbiter.release('COM3', 'c1');
    ops.cleanupAll();
  });

  it('connect validates the endpoint and shares the arbiter with serial/probe', async () => {
    const { FakeSerialPort, instances } = makeIrFake();
    const arbiter = createSerialArbiter();
    const ops = registerIrBoard({
      SerialPortCtor: FakeSerialPort,
      validatePort: (p: string) => p === 'COM8',
      arbiter,
    });
    const bad = await ops.connect('ir1', 'bad-port');
    expect(bad.ok).toBe(false);
    expect(instances.length).toBe(0);

    arbiter.acquire('COM8', { owner: 'c1', kind: 'serial', baudRate: 115200, share: true });
    const busy = await ops.connect('ir1', 'COM8');
    expect(busy.ok).toBe(false);
    expect(instances.length).toBe(0);
    arbiter.release('COM8', 'c1');

    const ok = await ops.connect('ir1', 'COM8');
    expect(ok.ok).toBe(true);
    expect(instances[0].config.lock).toBe(true);
    expect(arbiter.isBusy('COM8')).toBe(true);
    const serialBlocked = arbiter.acquire('COM8', { owner: 'c2', kind: 'serial', baudRate: 115200, share: true });
    expect(serialBlocked.ok).toBe(false);

    ops.disconnect('ir1');
    expect(arbiter.isBusy('COM8')).toBe(false);
    ops.cleanupAll();
  });
});
