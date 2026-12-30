/**
 * USB physical-port binding + path-drift detection + explicit baud helpers.
 */
import { describe, it, expect } from 'vitest';
import { createRequire } from 'module';

const require = createRequire(import.meta.url);
const {
  parseBaudRate,
  normalizeLocationId,
  normalizeSerialPortInfo,
  serialAdapterLabel,
  serialBindingFields,
  serialBindingFromConn,
  evaluateSerialBinding,
} = require('../../electron/serial-identity.cjs');

import {
  DEFAULT_SERIAL_BAUD,
  explicitSerialBaud,
  isAutoSerialBaud,
  serialPortOptionLabel,
  serialPortSubtitle,
  serialBindingFieldsForPort,
  serialBaudOptions,
  evaluateSerialPortBinding,
} from '../../src/ui/serialIdentity';

const PROLIFIC_A = {
  path: '/dev/tty.usbserial-11410',
  manufacturer: 'Prolific',
  serialNumber: '',
  pnpId: '',
  vendorId: '067b',
  productId: '2303',
  locationId: '0x1141000',
};
const PROLIFIC_B = {
  path: '/dev/tty.usbserial-11440',
  manufacturer: 'Prolific',
  serialNumber: '',
  pnpId: '',
  vendorId: '067b',
  productId: '2303',
  locationId: '0x1144000',
};

describe('serial-identity helpers (main)', () => {
  it('normalizes USB locationID variants to canonical lowercase hex', () => {
    expect(normalizeLocationId('0x1141000')).toBe('0x1141000');
    expect(normalizeLocationId('0x001141000')).toBe('0x1141000');
    expect(normalizeLocationId('0X1141000')).toBe('0x1141000');
    expect(normalizeLocationId(0x1141000)).toBe('0x1141000');
    expect(normalizeLocationId('')).toBe('');
    expect(normalizeLocationId(undefined)).toBe('');
  });

  it('normalizes SerialPort.list() records and keeps locationId', () => {
    const info = normalizeSerialPortInfo(PROLIFIC_A);
    expect(info).toMatchObject({
      path: '/dev/tty.usbserial-11410',
      manufacturer: 'Prolific',
      vendorId: '067b',
      productId: '2303',
      locationId: '0x1141000',
    });
    expect(normalizeSerialPortInfo(null)).toBeNull();
  });

  it('builds a stable adapter label independent of the device path', () => {
    expect(serialAdapterLabel(PROLIFIC_A)).toBe('Prolific 067b:2303');
    expect(serialAdapterLabel({ ...PROLIFIC_A, serialNumber: 'ABC' })).toBe('Prolific #ABC 067b:2303');
    const fields = serialBindingFields(PROLIFIC_A);
    expect(fields).toEqual({
      serialLocationId: '0x1141000',
      serialAdapterLabel: 'Prolific 067b:2303',
    });
    expect(serialBindingFromConn(fields)).toEqual({
      locationId: '0x1141000',
      adapterLabel: 'Prolific 067b:2303',
    });
  });

  it('parses explicit baud vs legacy auto', () => {
    expect(parseBaudRate('115200')).toEqual({ auto: false, baud: 115200 });
    expect(parseBaudRate(921600)).toEqual({ auto: false, baud: 921600 });
    expect(parseBaudRate('auto')).toEqual({ auto: true, baud: null });
    expect(parseBaudRate('自动')).toEqual({ auto: true, baud: null });
    expect(parseBaudRate('')).toEqual({ auto: true, baud: null });
    expect(parseBaudRate(undefined)).toEqual({ auto: true, baud: null });
    expect(parseBaudRate('bogus')).toEqual({ auto: true, baud: null });
  });

  it('matches when saved path + USB locationID still agree', () => {
    const r = evaluateSerialBinding({
      portPath: PROLIFIC_A.path,
      serialLocationId: '0x1141000',
      serialAdapterLabel: 'Prolific 067b:2303',
      ports: [PROLIFIC_A, PROLIFIC_B],
    });
    expect(r.status).toBe('match');
    expect(r.effectivePort).toBe(PROLIFIC_A.path);
  });

  it('detects USB port swap (drift) when the same path now has another locationID', () => {
    // Saved connection bound to 0x1141000, but adapters were swapped: 11410 now has 0x1144000.
    const r = evaluateSerialBinding({
      portPath: PROLIFIC_A.path,
      serialLocationId: '0x1141000',
      serialAdapterLabel: 'Prolific 067b:2303',
      ports: [{ ...PROLIFIC_A, locationId: '0x1144000' }, { ...PROLIFIC_B, locationId: '0x1141000' }],
    });
    expect(r.status).toBe('drift');
    expect(r.reason).toBe('location-mismatch');
    expect(r.message).toContain('USB 串口绑定漂移');
    expect(r.message).toContain('0x1141000');
    expect(r.message).toContain('0x1144000');
  });

  it('detects adapter label mismatch even when locationID is unavailable', () => {
    const r = evaluateSerialBinding({
      portPath: PROLIFIC_A.path,
      serialAdapterLabel: 'Prolific 067b:2303',
      ports: [{ ...PROLIFIC_A, locationId: '', manufacturer: 'FTDI', vendorId: '0403', productId: '6001' }],
    });
    expect(r.status).toBe('drift');
    expect(r.reason).toBe('adapter-mismatch');
  });

  it('follows a moved path by USB locationID when the saved path is gone', () => {
    const r = evaluateSerialBinding({
      portPath: '/dev/tty.usbserial-99999',
      serialLocationId: '0x1144000',
      serialAdapterLabel: 'Prolific 067b:2303',
      ports: [PROLIFIC_A, PROLIFIC_B],
    });
    expect(r.status).toBe('moved');
    expect(r.suggestedPath).toBe(PROLIFIC_B.path);
    expect(r.effectivePort).toBe(PROLIFIC_B.path);
    expect(r.message).toContain('串口路径漂移');
  });

  it('reports missing when neither saved path nor bound USB port is present', () => {
    const r = evaluateSerialBinding({
      portPath: PROLIFIC_A.path,
      serialLocationId: '0x9999000',
      serialAdapterLabel: 'Prolific 067b:2303',
      ports: [{ ...PROLIFIC_B, manufacturer: 'FTDI', vendorId: '0403', productId: '6001' }],
    });
    expect(r.status).toBe('missing');
    expect(r.message).toContain('串口不存在');
  });

  it('returns unbound for legacy connections without USB identity and unverified if driver hides locationID', () => {
    expect(evaluateSerialBinding({ portPath: PROLIFIC_A.path, ports: [PROLIFIC_A] }).status).toBe('unbound');
    const r = evaluateSerialBinding({
      portPath: PROLIFIC_A.path,
      serialLocationId: '0x1141000',
      ports: [{ ...PROLIFIC_A, locationId: '' }],
    });
    expect(r.status).toBe('unverified');
  });
});

describe('serialIdentity helpers (renderer)', () => {
  it('explicit baud helpers remove the auto disguise', () => {
    expect(DEFAULT_SERIAL_BAUD).toBe('115200');
    expect(isAutoSerialBaud('auto')).toBe(true);
    expect(isAutoSerialBaud('115200')).toBe(false);
    expect(explicitSerialBaud('auto')).toBe('115200');
    expect(explicitSerialBaud('921600')).toBe('921600');
    expect(serialBaudOptions('921600')).toContain('921600');
    expect(serialBaudOptions('250000')).toContain('250000');
    expect(serialBaudOptions('auto')).not.toContain('auto');
  });

  it('formats port labels with adapter and USB physical port', () => {
    expect(serialPortOptionLabel(PROLIFIC_A)).toBe('/dev/tty.usbserial-11410 · Prolific 067b:2303 · @0x1141000');
    expect(serialPortSubtitle(PROLIFIC_A)).toBe('Prolific 067b:2303 · USB 0x1141000');
    expect(serialBindingFieldsForPort(PROLIFIC_A)).toEqual({
      serialLocationId: '0x1141000',
      serialAdapterLabel: 'Prolific 067b:2303',
    });
  });

  it('evaluates drift/moved for saved connections in the Serial page', () => {
    const saved = {
      id: 'c1', name: '8195', type: 'serial' as const,
      serialPort: PROLIFIC_A.path, baudRate: '921600',
      serialLocationId: '0x1141000', serialAdapterLabel: 'Prolific 067b:2303',
    };
    expect(evaluateSerialPortBinding(saved, [PROLIFIC_A, PROLIFIC_B]).status).toBe('match');
    const drifted = evaluateSerialPortBinding(saved, [
      { ...PROLIFIC_A, locationId: '0x1144000' },
      { ...PROLIFIC_B, locationId: '0x1141000' },
    ]);
    expect(drifted.status).toBe('drift');
    expect(drifted.message).toContain('0x1144000');
    const moved = evaluateSerialPortBinding({ ...saved, serialPort: '/dev/tty.usbserial-99999' }, [PROLIFIC_B]);
    expect(moved.status).toBe('moved');
    expect(moved.suggestedPath).toBe(PROLIFIC_B.path);
  });
});
