/**
 * Serial port arbitration layer (B-01 / B-02).
 *
 * Shared by Serial sessions, baud-rate probing and IR board probing so only
 * one owner can open a physical port at a time (except explicit shared
 * Serial tabs at the same baud rate). OS-level exclusivity is additionally
 * requested from the serialport binding via `lock: true` (flock on POSIX,
 * exclusive open on Windows).
 *
 * Pure CJS (no Electron / native imports) for unit tests.
 */
'use strict';

const fs = require('fs');

let generationCounter = 0;

/**
 * Canonical in-process key for a local port path.
 *   - Windows COM names are case-insensitive (COM3 == com3)
 *   - macOS exposes the same USB serial device as /dev/cu.X and /dev/tty.X;
 *     treat them as the same physical port.
 */
function canonicalSerialPortKey(portPath) {
  if (typeof portPath !== 'string') return '';
  let p = portPath.trim();
  if (!p) return '';
  // Resolve symlinks (e.g. /dev/serial/by-id/... or /dev/tty.X -> /dev/cu.X)
  // when the path exists; fall back to the literal path for tests/unknown paths.
  try {
    if (fs.existsSync(p)) {
      const real = typeof fs.realpathSync.native === 'function' ? fs.realpathSync.native(p) : fs.realpathSync(p);
      if (real) p = real;
    }
  } catch (e) { /* keep literal */ }
  if (/^COM\d+$/i.test(p)) return p.toUpperCase();
  if (p.startsWith('/dev/tty.')) return '/dev/cu.' + p.slice('/dev/tty.'.length);
  return p;
}

function normalizeBaud(baudRate) {
  const n = parseInt(baudRate, 10);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

function createSerialArbiter() {
  const leases = new Map(); // key -> { key, portPath, kind, baudRate, owners:Set, generation }

  function getLease(portPath) {
    return leases.get(canonicalSerialPortKey(portPath)) || null;
  }

  function isBusy(portPath, owner) {
    const lease = getLease(portPath);
    if (!lease) return false;
    if (owner && lease.owners.has(owner)) return false;
    return true;
  }

  /**
   * Acquire a lease.
   * options: { owner, kind: 'serial'|'ir'|'probe', baudRate, share }
   * Serial connections may share an existing serial lease only at the same
   * baud rate; any mismatch or probe/IR conflict is rejected explicitly.
   */
  function acquire(portPath, options = {}) {
    const key = canonicalSerialPortKey(portPath);
    if (!key) return { ok: false, code: 'INVALID_PORT', error: 'invalid serial port' };
    const owner = options.owner ? String(options.owner) : '';
    if (!owner) return { ok: false, code: 'INVALID_OWNER', error: 'owner required' };
    const kind = options.kind || 'serial';
    const baudRate = normalizeBaud(options.baudRate);
    const share = options.share === true;
    const existing = leases.get(key);

    if (existing) {
      if (existing.owners.has(owner)) {
        // R2-08: same owner string with a different kind (e.g. a user-chosen
        // connId colliding with a probe/IR owner) must NOT bypass arbitration.
        if (existing.kind !== kind) {
          return {
            ok: false,
            code: 'PORT_BUSY',
            error: `serial port ${portPath} is busy (${existing.kind} lease owned by another kind: ${kind})`,
          };
        }
        if (kind === 'serial' && existing.kind === 'serial'
            && baudRate && existing.baudRate && baudRate !== existing.baudRate) {
          return {
            ok: false,
            code: 'BAUD_CONFLICT',
            error: `serial port ${portPath} is already open at ${existing.baudRate} baud (requested ${baudRate})`,
          };
        }
        return { ok: true, shared: existing.shared, generation: existing.generation, lease: existing };
      }
      if (kind === 'serial' && existing.kind === 'serial' && share && existing.shared) {
        if (baudRate && existing.baudRate && baudRate !== existing.baudRate) {
          return {
            ok: false,
            code: 'BAUD_CONFLICT',
            error: `serial port ${portPath} is already open at ${existing.baudRate} baud (requested ${baudRate})`,
          };
        }
        existing.owners.add(owner);
        return { ok: true, shared: true, generation: existing.generation, lease: existing };
      }
      if (kind === 'serial' && existing.kind === 'serial') {
        return {
          ok: false,
          code: 'PORT_BUSY',
          error: `serial port ${portPath} is already open by another session`,
        };
      }
      if (kind === 'serial') {
        return {
          ok: false,
          code: 'PORT_BUSY',
          error: `serial port ${portPath} is in use by ${existing.kind} (wait for it to finish or close it first)`,
        };
      }
      if (kind === 'probe' || kind === 'ir') {
        return {
          ok: false,
          code: 'PORT_BUSY',
          error: `serial port ${portPath} is busy (${existing.kind})`,
        };
      }
      return {
        ok: false,
        code: 'PORT_BUSY',
        error: `serial port ${portPath} is already in use`,
      };
    }

    const lease = {
      key,
      portPath,
      kind,
      baudRate: baudRate || null,
      shared: kind === 'serial' && share,
      owners: new Set([owner]),
      generation: ++generationCounter,
    };
    leases.set(key, lease);
    return { ok: true, shared: false, generation: lease.generation, lease };
  }

  /** Release one owner; deletes the lease when no owners remain. */
  function release(portPath, owner) {
    const key = canonicalSerialPortKey(portPath);
    const lease = leases.get(key);
    if (!lease) return { ok: true, released: false };
    lease.owners.delete(String(owner));
    if (lease.owners.size === 0) {
      leases.delete(key);
      return { ok: true, released: true };
    }
    return { ok: true, released: false };
  }

  /** Force-release every owner of a port (local admin serial:release). */
  function releaseAll(portPath) {
    const key = canonicalSerialPortKey(portPath);
    const lease = leases.get(key);
    if (!lease) return { ok: true, released: false };
    leases.delete(key);
    return { ok: true, released: true, owners: Array.from(lease.owners) };
  }

  function clear() { leases.clear(); }

  return {
    acquire,
    release,
    releaseAll,
    getLease,
    isBusy,
    clear,
    _leases: leases,
  };
}

module.exports = {
  canonicalSerialPortKey,
  normalizeBaud,
  createSerialArbiter,
};
