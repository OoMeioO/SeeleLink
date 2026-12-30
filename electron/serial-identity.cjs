/**
 * Serial port identity / binding helpers (USB locationID + adapter label).
 *
 * Saved serial connections used to be bound only to a device path such as
 * `/dev/tty.usbserial-11410`. That path follows the physical USB port, so
 * swapping two identical Prolific adapters silently points a saved connection
 * at the wrong board. We persist a USB physical-port identity (locationID) and
 * adapter label with the connection, then detect path drift / port swaps
 * before connecting.
 *
 * Pure CJS (no Electron / native imports) for unit tests.
 */
'use strict';

const { canonicalSerialPortKey } = require('./serial-arbiter.cjs');

const SERIAL_BAUD_OPTIONS = [115200, 921600, 460800, 230400, 57600, 38400, 19200, 9600, 1500000];

/** Parse a baud input: explicit positive integer or legacy auto/empty. */
function parseBaudRate(raw) {
  if (raw === undefined || raw === null || raw === '') return { auto: true, baud: null };
  if (typeof raw === 'string') {
    const s = raw.trim();
    if (s === '' || /^auto$/i.test(s) || s === '自动') return { auto: true, baud: null };
  }
  const n = parseInt(raw, 10);
  return Number.isFinite(n) && n > 0 ? { auto: false, baud: n } : { auto: true, baud: null };
}

function isAutoBaud(raw) {
  return parseBaudRate(raw).auto;
}

/** Canonical USB locationID string (lowercase hex with 0x prefix), or ''. */
function normalizeLocationId(value) {
  if (value === undefined || value === null || value === '') return '';
  const s = String(value).trim().toLowerCase();
  if (!s) return '';
  try {
    if (/^0x[0-9a-f]+$/.test(s)) return '0x' + BigInt(s).toString(16);
    if (/^[0-9]+$/.test(s)) return '0x' + BigInt(s).toString(16);
    if (/^[0-9a-f]+$/.test(s)) return '0x' + BigInt('0x' + s).toString(16);
  } catch (e) { /* fall through */ }
  return s;
}

/** Normalize one SerialPort.list() record into a stable shape. */
function normalizeSerialPortInfo(raw) {
  if (!raw || typeof raw !== 'object' || !raw.path) return null;
  return {
    path: String(raw.path),
    manufacturer: String(raw.manufacturer || ''),
    serialNumber: String(raw.serialNumber || ''),
    pnpId: String(raw.pnpId || ''),
    vendorId: String(raw.vendorId || ''),
    productId: String(raw.productId || ''),
    locationId: normalizeLocationId(raw.locationId),
  };
}

/** Stable adapter label independent of the OS device path. */
function serialAdapterLabel(info) {
  if (!info) return '';
  const parts = [];
  if (info.manufacturer) parts.push(String(info.manufacturer).trim());
  if (info.serialNumber) parts.push('#' + String(info.serialNumber).trim());
  if (info.vendorId || info.productId) {
    parts.push(`${info.vendorId || '?'}:${info.productId || '?'}`);
  }
  return parts.filter(Boolean).join(' ').trim();
}

/** Human-readable label including path, adapter and USB physical port. */
function serialPortDisplayLabel(info) {
  if (!info) return '';
  const parts = [info.path];
  const adapter = serialAdapterLabel(info);
  if (adapter) parts.push(adapter);
  if (info.locationId) parts.push('@' + info.locationId);
  return parts.join(' · ');
}

function findSerialPortInfo(ports, portPath) {
  if (!portPath) return null;
  const key = canonicalSerialPortKey(portPath);
  for (const raw of Array.isArray(ports) ? ports : []) {
    const info = raw && raw.path && raw.locationId !== undefined ? raw : normalizeSerialPortInfo(raw);
    if (!info) continue;
    if (info.path === portPath || canonicalSerialPortKey(info.path) === key) return info;
  }
  return null;
}

/** Persisted binding fields for a saved connection from a port info record. */
function serialBindingFields(portInfo) {
  const info = portInfo && portInfo.path ? portInfo : normalizeSerialPortInfo(portInfo);
  if (!info) return {};
  const fields = {};
  if (info.locationId) fields.serialLocationId = info.locationId;
  const label = serialAdapterLabel(info);
  if (label) fields.serialAdapterLabel = label;
  return fields;
}

/** Extract the expected USB identity from a saved connection / connect request. */
function serialBindingFromConn(conn) {
  if (!conn || typeof conn !== 'object') return { locationId: '', adapterLabel: '' };
  const locationId = normalizeLocationId(
    conn.serialLocationId !== undefined ? conn.serialLocationId
      : (conn.serialUsbLocationId !== undefined ? conn.serialUsbLocationId : conn.locationId),
  );
  const adapterLabel = typeof conn.serialAdapterLabel === 'string'
    ? conn.serialAdapterLabel.trim()
    : (typeof conn.adapterLabel === 'string' ? conn.adapterLabel.trim() : '');
  return { locationId, adapterLabel };
}

function bindingStatusMessage(expected, current, portPath) {
  const exp = [expected.locationId, expected.adapterLabel].filter(Boolean).join(' / ') || '未记录';
  const cur = current
    ? [current.locationId, serialAdapterLabel(current)].filter(Boolean).join(' / ') || current.path
    : '不存在';
  return `USB 串口绑定漂移：保存连接绑定 ${exp}，但 ${portPath} 当前是 ${cur}（可能 USB 口对调）；请确认端口或编辑连接重新绑定`;
}

/**
 * Evaluate a saved connection's USB binding against the current port list.
 *
 * status:
 *   unbound    no stored USB identity (legacy saved connection)
 *   match      saved path exists and identity matches
 *   moved      saved path is gone, but the bound USB port is now at another path
 *   drift      saved path exists but now belongs to a different USB port/adapter
 *   missing    saved path is gone and bound identity is not present
 *   unverified identity could not be checked on this platform/driver
 */
function evaluateSerialBinding(input = {}) {
  const portPath = typeof input.portPath === 'string' ? input.portPath : '';
  const ports = Array.isArray(input.ports) ? input.ports.map(normalizeSerialPortInfo).filter(Boolean) : [];
  const expected = {
    locationId: normalizeLocationId(input.serialLocationId),
    adapterLabel: typeof input.serialAdapterLabel === 'string' ? input.serialAdapterLabel.trim() : '',
  };
  const current = findSerialPortInfo(ports, portPath);
  const base = {
    portPath,
    expected,
    current: current || null,
    suggestedPath: null,
    effectivePort: portPath,
    message: '',
  };

  if (!expected.locationId && !expected.adapterLabel) {
    return { ...base, status: 'unbound' };
  }

  const currentLabel = current ? serialAdapterLabel(current) : '';
  if (current) {
    if (expected.locationId && current.locationId && expected.locationId !== current.locationId) {
      const message = bindingStatusMessage(expected, current, portPath);
      return { ...base, status: 'drift', reason: 'location-mismatch', message };
    }
    if (expected.adapterLabel && currentLabel && expected.adapterLabel !== currentLabel) {
      const message = bindingStatusMessage(expected, current, portPath);
      return { ...base, status: 'drift', reason: 'adapter-mismatch', message };
    }
    if (expected.locationId && !current.locationId && !expected.adapterLabel) {
      return { ...base, status: 'unverified', reason: 'location-unavailable' };
    }
    return { ...base, status: 'match' };
  }

  // Saved path is gone: try to locate the same USB physical port elsewhere.
  if (expected.locationId) {
    const byLocation = ports.find(p => p.locationId && p.locationId === expected.locationId);
    if (byLocation) {
      const message = `串口路径漂移：${portPath} 不存在，绑定的 USB 物理口 ${expected.locationId} 当前为 ${byLocation.path}，已改用该端口`;
      return {
        ...base,
        status: 'moved',
        reason: 'path-moved',
        current: byLocation,
        suggestedPath: byLocation.path,
        effectivePort: byLocation.path,
        message,
      };
    }
  }
  if (expected.adapterLabel) {
    const byLabel = ports.filter(p => serialAdapterLabel(p) && serialAdapterLabel(p) === expected.adapterLabel);
    if (byLabel.length === 1) {
      const message = `串口路径漂移：${portPath} 不存在，绑定的适配器 ${expected.adapterLabel} 当前为 ${byLabel[0].path}，已改用该端口`;
      return {
        ...base,
        status: 'moved',
        reason: 'path-moved',
        current: byLabel[0],
        suggestedPath: byLabel[0].path,
        effectivePort: byLabel[0].path,
        message,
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

module.exports = {
  SERIAL_BAUD_OPTIONS,
  parseBaudRate,
  isAutoBaud,
  normalizeLocationId,
  normalizeSerialPortInfo,
  serialAdapterLabel,
  serialPortDisplayLabel,
  findSerialPortInfo,
  serialBindingFields,
  serialBindingFromConn,
  evaluateSerialBinding,
};
