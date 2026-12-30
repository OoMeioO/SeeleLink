/**
 * serialIdentity.ts — pure UI helpers for serial baud selection and USB
 * physical-port (locationID / adapter label) binding + path-drift display.
 *
 * Mirrors electron/serial-identity.cjs so the Serial page can show drift
 * warnings and explicit baud choices without calling the main process.
 */
import type { ComPortInfo, SavedConn } from './types';

export const DEFAULT_SERIAL_BAUD = '115200';
export const SERIAL_BAUD_OPTIONS = [115200, 921600, 460800, 230400, 57600, 38400, 19200, 9600, 1500000];

export type SerialBindingStatus = 'unbound' | 'match' | 'moved' | 'drift' | 'missing' | 'unverified';

export interface SerialBindingEvaluation {
  status: SerialBindingStatus;
  reason?: string;
  message: string;
  portPath: string;
  current: ComPortInfo | null;
  suggestedPath: string | null;
  effectivePort: string;
}

export function parseSerialBaudInput(value: string | number | null | undefined): { auto: boolean; baud: number | null } {
  if (value === undefined || value === null || value === '') return { auto: true, baud: null };
  if (typeof value === 'string') {
    const s = value.trim();
    if (s === '' || /^auto$/i.test(s) || s === '自动') return { auto: true, baud: null };
  }
  const n = parseInt(String(value), 10);
  return Number.isFinite(n) && n > 0 ? { auto: false, baud: n } : { auto: true, baud: null };
}

export function isAutoSerialBaud(value: string | number | null | undefined): boolean {
  return parseSerialBaudInput(value).auto;
}

/** Resolve a saved/legacy baud to an explicit dropdown value. */
export function explicitSerialBaud(value: string | number | null | undefined, fallback = DEFAULT_SERIAL_BAUD): string {
  const parsed = parseSerialBaudInput(value);
  return parsed.auto || !parsed.baud ? fallback : String(parsed.baud);
}

export function normalizeSerialLocationId(value: unknown): string {
  if (value === undefined || value === null || value === '') return '';
  const s = String(value).trim().toLowerCase();
  if (!s) return '';
  try {
    if (/^0x[0-9a-f]+$/.test(s)) return '0x' + BigInt(s).toString(16);
    if (/^[0-9]+$/.test(s)) return '0x' + BigInt(s).toString(16);
    if (/^[0-9a-f]+$/.test(s)) return '0x' + BigInt('0x' + s).toString(16);
  } catch { /* fall through */ }
  return s;
}

export function serialAdapterLabel(info: Partial<ComPortInfo> | null | undefined): string {
  if (!info) return '';
  const parts: string[] = [];
  if (info.manufacturer) parts.push(String(info.manufacturer).trim());
  if (info.serialNumber) parts.push('#' + String(info.serialNumber).trim());
  if (info.vendorId || info.productId) parts.push(`${info.vendorId || '?'}:${info.productId || '?'}`);
  return parts.filter(Boolean).join(' ').trim();
}

/** Compact label for serial port dropdowns / lists: path + adapter + USB port. */
export function serialPortOptionLabel(info: ComPortInfo): string {
  const parts = [info.path];
  const adapter = serialAdapterLabel(info);
  if (adapter) parts.push(adapter);
  const loc = normalizeSerialLocationId(info.locationId);
  if (loc) parts.push('@' + loc);
  return parts.join(' · ');
}

export function serialPortSubtitle(info: ComPortInfo | null | undefined): string {
  if (!info) return '';
  const parts: string[] = [];
  const adapter = serialAdapterLabel(info);
  if (adapter) parts.push(adapter);
  const loc = normalizeSerialLocationId(info.locationId);
  if (loc) parts.push('USB ' + loc);
  return parts.join(' · ') || 'USB 串口';
}

export function serialBindingFieldsForPort(info: Partial<ComPortInfo> | null | undefined): {
  serialLocationId?: string;
  serialAdapterLabel?: string;
} {
  if (!info) return {};
  const fields: { serialLocationId?: string; serialAdapterLabel?: string } = {};
  const loc = normalizeSerialLocationId(info.locationId);
  if (loc) fields.serialLocationId = loc;
  const label = serialAdapterLabel(info);
  if (label) fields.serialAdapterLabel = label;
  return fields;
}

function canonicalSerialKey(portPath: string): string {
  const p = String(portPath || '').trim();
  if (/^COM\d+$/i.test(p)) return p.toUpperCase();
  if (p.startsWith('/dev/tty.')) return '/dev/cu.' + p.slice('/dev/tty.'.length);
  return p;
}

export function findSerialPortInfo(ports: ComPortInfo[], portPath: string): ComPortInfo | null {
  if (!portPath) return null;
  const key = canonicalSerialKey(portPath);
  return (ports || []).find(p => p && (p.path === portPath || canonicalSerialKey(p.path) === key)) || null;
}

/** Evaluate a saved serial connection's USB binding against current ports. */
export function evaluateSerialPortBinding(
  conn: Partial<SavedConn> | null | undefined,
  ports: ComPortInfo[],
): SerialBindingEvaluation {
  const portPath = conn?.serialPort || '';
  const expected = {
    locationId: normalizeSerialLocationId(conn?.serialLocationId),
    adapterLabel: (conn?.serialAdapterLabel || '').trim(),
  };
  const current = findSerialPortInfo(ports, portPath);
  const base: SerialBindingEvaluation = {
    status: 'unbound',
    message: '',
    portPath,
    current,
    suggestedPath: null,
    effectivePort: portPath,
  };
  if (!expected.locationId && !expected.adapterLabel) return base;
  if (current) {
    const curLoc = normalizeSerialLocationId(current.locationId);
    const curLabel = serialAdapterLabel(current);
    if (expected.locationId && curLoc && expected.locationId !== curLoc) {
      return {
        ...base,
        status: 'drift',
        reason: 'location-mismatch',
        message: `USB 串口绑定漂移：保存连接绑定 ${expected.locationId}${expected.adapterLabel ? '（' + expected.adapterLabel + '）' : ''}，但 ${portPath} 当前是 ${curLoc}${curLabel ? '（' + curLabel + '）' : ''}（可能 USB 口对调）；请确认端口或编辑连接重新绑定`,
      };
    }
    if (expected.adapterLabel && curLabel && expected.adapterLabel !== curLabel) {
      return {
        ...base,
        status: 'drift',
        reason: 'adapter-mismatch',
        message: `USB 串口绑定漂移：保存连接绑定适配器 ${expected.adapterLabel}，但 ${portPath} 当前是 ${curLabel}；请确认端口或编辑连接重新绑定`,
      };
    }
    if (expected.locationId && !curLoc && !expected.adapterLabel) {
      return { ...base, status: 'unverified', reason: 'location-unavailable' };
    }
    return { ...base, status: 'match' };
  }
  if (expected.locationId) {
    const byLocation = (ports || []).find(p => normalizeSerialLocationId(p.locationId) === expected.locationId);
    if (byLocation) {
      return {
        ...base,
        status: 'moved',
        reason: 'path-moved',
        current: byLocation,
        suggestedPath: byLocation.path,
        effectivePort: byLocation.path,
        message: `串口路径漂移：${portPath} 不存在，绑定的 USB 物理口 ${expected.locationId} 当前为 ${byLocation.path}，已改用该端口`,
      };
    }
  }
  if (expected.adapterLabel) {
    const byLabel = (ports || []).filter(p => serialAdapterLabel(p) && serialAdapterLabel(p) === expected.adapterLabel);
    if (byLabel.length === 1) {
      return {
        ...base,
        status: 'moved',
        reason: 'path-moved',
        current: byLabel[0],
        suggestedPath: byLabel[0].path,
        effectivePort: byLabel[0].path,
        message: `串口路径漂移：${portPath} 不存在，绑定的适配器 ${expected.adapterLabel} 当前为 ${byLabel[0].path}，已改用该端口`,
      };
    }
  }
  const exp = [expected.locationId, expected.adapterLabel].filter(Boolean).join(' / ');
  return {
    ...base,
    status: 'missing',
    reason: 'port-missing',
    message: `串口不存在：${portPath}（绑定的 USB 物理口 ${exp || '—'} 未找到）`,
  };
}

/** Baud options for an explicit dropdown; keeps unknown/custom current values selectable. */
export function serialBaudOptions(current?: string | number | null): string[] {
  const values = SERIAL_BAUD_OPTIONS.map(String);
  const explicit = explicitSerialBaud(current, '');
  if (explicit && !values.includes(explicit)) values.unshift(explicit);
  return values;
}
