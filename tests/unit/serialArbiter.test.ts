/**
 * Serial arbitration + canonical alias keys (0.5 / B-01, B-02).
 */
import { describe, it, expect } from 'vitest';
import { createRequire } from 'module';
import fs from 'fs';
import os from 'os';
import path from 'path';

const require = createRequire(import.meta.url);
const {
  createSerialArbiter,
  canonicalSerialPortKey,
  normalizeBaud,
} = require('../../electron/serial-arbiter.cjs');

describe('canonicalSerialPortKey (aliases)', () => {
  it('normalizes Windows COM case', () => {
    expect(canonicalSerialPortKey('COM3')).toBe('COM3');
    expect(canonicalSerialPortKey('com3')).toBe('COM3');
    expect(canonicalSerialPortKey('Com12')).toBe('COM12');
    expect(canonicalSerialPortKey(' COM3 ')).toBe('COM3');
  });

  it('maps macOS /dev/tty.X and /dev/cu.X to the same physical port key', () => {
    expect(canonicalSerialPortKey('/dev/tty.usbserial-1')).toBe('/dev/cu.usbserial-1');
    expect(canonicalSerialPortKey('/dev/cu.usbserial-1')).toBe('/dev/cu.usbserial-1');
    // Linux ttyUSB0 is distinct from tty.xxx (not rewritten)
    expect(canonicalSerialPortKey('/dev/ttyUSB0')).toBe('/dev/ttyUSB0');
    expect(canonicalSerialPortKey('/dev/ttyACM0')).toBe('/dev/ttyACM0');
  });

  it('normalizeBaud parses positive integers only', () => {
    expect(normalizeBaud(115200)).toBe(115200);
    expect(normalizeBaud('9600')).toBe(9600);
    expect(normalizeBaud('auto')).toBe(0);
    expect(normalizeBaud(0)).toBe(0);
  });
});

describe('createSerialArbiter', () => {
  it('allows shared serial tabs at the same baud and rejects different baud explicitly', () => {
    const arb = createSerialArbiter();
    const a1 = arb.acquire('COM3', { owner: 'c1', kind: 'serial', baudRate: 115200, share: true });
    expect(a1.ok).toBe(true);
    expect(a1.shared).toBe(false);
    const a2 = arb.acquire('com3', { owner: 'c2', kind: 'serial', baudRate: 115200, share: true });
    expect(a2.ok).toBe(true);
    expect(a2.shared).toBe(true);
    expect(a2.generation).toBe(a1.generation);

    const conflict = arb.acquire('COM3', { owner: 'c3', kind: 'serial', baudRate: 9600, share: true });
    expect(conflict.ok).toBe(false);
    expect(conflict.code).toBe('BAUD_CONFLICT');
    expect(conflict.error).toMatch(/already open at 115200 baud \(requested 9600\)/);

    // shared alias: /dev/cu.X and /dev/tty.X
    const m1 = arb.acquire('/dev/cu.usbserial-1', { owner: 'm1', kind: 'serial', baudRate: 57600, share: true });
    expect(m1.ok).toBe(true);
    const m2 = arb.acquire('/dev/tty.usbserial-1', { owner: 'm2', kind: 'serial', baudRate: 57600, share: true });
    expect(m2.ok).toBe(true);
    expect(m2.shared).toBe(true);
  });

  it('rejects exclusive serial leases and releases when the last owner disconnects', () => {
    const arb = createSerialArbiter();
    expect(arb.acquire('COM4', { owner: 'c1', kind: 'serial', baudRate: 115200, share: false }).ok).toBe(true);
    const busy = arb.acquire('COM4', { owner: 'c2', kind: 'serial', baudRate: 115200, share: true });
    expect(busy.ok).toBe(false);
    expect(busy.code).toBe('PORT_BUSY');
    expect(arb.release('COM4', 'c2').released).toBe(false);
    expect(arb.isBusy('COM4')).toBe(true);
    expect(arb.release('COM4', 'c1').released).toBe(true);
    expect(arb.isBusy('COM4')).toBe(false);
  });

  it('shared lease stays until all owners release', () => {
    const arb = createSerialArbiter();
    arb.acquire('COM5', { owner: 'c1', kind: 'serial', baudRate: 115200, share: true });
    arb.acquire('COM5', { owner: 'c2', kind: 'serial', baudRate: 115200, share: true });
    expect(arb.release('COM5', 'c1').released).toBe(false);
    expect(arb.isBusy('COM5')).toBe(true);
    expect(arb.release('COM5', 'c2').released).toBe(true);
    expect(arb.isBusy('COM5')).toBe(false);
  });

  it('probe and IR leases are exclusive against serial and each other', () => {
    const arb = createSerialArbiter();
    expect(arb.acquire('COM6', { owner: 'probe1', kind: 'probe', baudRate: 0 }).ok).toBe(true);
    const serialBusy = arb.acquire('COM6', { owner: 'c1', kind: 'serial', baudRate: 115200, share: true });
    expect(serialBusy.ok).toBe(false);
    expect(serialBusy.code).toBe('PORT_BUSY');
    const probeBusy = arb.acquire('COM6', { owner: 'probe2', kind: 'probe', baudRate: 0 });
    expect(probeBusy.ok).toBe(false);
    expect(probeBusy.code).toBe('PORT_BUSY');
    arb.release('COM6', 'probe1');

    expect(arb.acquire('COM6', { owner: 'ir1', kind: 'ir', baudRate: 9600 }).ok).toBe(true);
    const serialBusy2 = arb.acquire('COM6', { owner: 'c1', kind: 'serial', baudRate: 115200, share: true });
    expect(serialBusy2.ok).toBe(false);
    expect(arb.release('COM6', 'ir1').released).toBe(true);

    expect(arb.acquire('COM6', { owner: 'c1', kind: 'serial', baudRate: 115200, share: true }).ok).toBe(true);
    const probeBusy2 = arb.acquire('COM6', { owner: 'probe3', kind: 'probe', baudRate: 0 });
    expect(probeBusy2.ok).toBe(false);
  });

  it('releaseAll releases every owner for local admin serial:release', () => {
    const arb = createSerialArbiter();
    arb.acquire('COM7', { owner: 'c1', kind: 'serial', baudRate: 115200, share: true });
    arb.acquire('COM7', { owner: 'c2', kind: 'serial', baudRate: 115200, share: true });
    const res = arb.releaseAll('COM7');
    expect(res.released).toBe(true);
    expect(res.owners.sort()).toEqual(['c1', 'c2']);
    expect(arb.isBusy('COM7')).toBe(false);
  });

  it('rejects invalid port/owner', () => {
    const arb = createSerialArbiter();
    expect(arb.acquire('', { owner: 'c1', kind: 'serial', baudRate: 115200 }).ok).toBe(false);
    expect(arb.acquire('COM3', { owner: '', kind: 'serial', baudRate: 115200 }).ok).toBe(false);
  });

  it('same owner string with a different kind cannot bypass arbitration (R2-08)', () => {
    const arb = createSerialArbiter();
    expect(arb.acquire('COM9', { owner: 'baud-probe:COM9', kind: 'probe', baudRate: 0 }).ok).toBe(true);
    const serial = arb.acquire('COM9', { owner: 'baud-probe:COM9', kind: 'serial', baudRate: 115200, share: true });
    expect(serial.ok).toBe(false);
    expect(serial.code).toBe('PORT_BUSY');
    arb.release('COM9', 'baud-probe:COM9');

    expect(arb.acquire('COM9', { owner: 'ir:1', kind: 'ir', baudRate: 9600 }).ok).toBe(true);
    const probe = arb.acquire('COM9', { owner: 'ir:1', kind: 'probe', baudRate: 0 });
    expect(probe.ok).toBe(false);
    expect(probe.code).toBe('PORT_BUSY');
  });

  it('resolves symlink aliases to the same canonical port key (R2-08)', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sl-arbiter-'));
    try {
      const target = path.join(tmp, 'ttyUSB9');
      const link = path.join(tmp, 'serial-by-id-link');
      fs.writeFileSync(target, '');
      fs.symlinkSync(target, link);
      expect(canonicalSerialPortKey(link)).toBe(canonicalSerialPortKey(target));
      const arb = createSerialArbiter();
      expect(arb.acquire(link, { owner: 'c1', kind: 'serial', baudRate: 115200, share: true }).ok).toBe(true);
      const conflict = arb.acquire(target, { owner: 'c2', kind: 'serial', baudRate: 9600, share: true });
      expect(conflict.ok).toBe(false);
      expect(conflict.code).toBe('BAUD_CONFLICT');
    } finally {
      try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* ignore */ }
    }
  });
});
