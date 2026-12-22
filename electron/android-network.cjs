/**
 * Pure Android network helpers shared by IPC and Control API (F-01).
 *
 * Extracted so the previously-broken Control API paths
 * (android:scanNetwork / android:getLocalIpForTarget) can be regression-tested
 * without launching Electron.
 */
'use strict';

const os = require('os');

/**
 * Find the local IPv4 address that can reach targetIp (same /24 first, then
 * the first non-internal IPv4 as a fallback).
 */
function findLocalIpForTarget(targetIp, interfaces) {
  if (typeof targetIp !== 'string' || !targetIp.trim()) {
    return { ok: false, error: 'targetIp required' };
  }
  const parts = targetIp.trim().split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return { ok: false, error: 'invalid target IP' };
  }
  const nets = interfaces || os.networkInterfaces();
  const targetSubnet = parts.slice(0, 3).join('.');

  for (const [name, addrs] of Object.entries(nets || {})) {
    if (!addrs) continue;
    for (const addr of addrs) {
      if (addr.family === 'IPv4' && !addr.internal) {
        const localSubnet = addr.address.split('.').slice(0, 3).join('.');
        if (localSubnet === targetSubnet) {
          return { ok: true, localIp: addr.address, interface: name };
        }
      }
    }
  }
  for (const [, addrs] of Object.entries(nets || {})) {
    if (!addrs) continue;
    for (const addr of addrs) {
      if (addr.family === 'IPv4' && !addr.internal) {
        return { ok: true, localIp: addr.address, interface: 'fallback' };
      }
    }
  }
  return { ok: false, error: 'No suitable network interface found' };
}

/**
 * Validate a single explicit Android scan target (F0-07).
 * Rejects invalid/loopback/link-local/cloud-metadata/multicast/broadcast/
 * unspecified addresses; implicit /24 scanning is gated separately in main.
 */
function validateAndroidScanTarget(targetIp) {
  if (typeof targetIp !== 'string' || !targetIp.trim()) return { ok: false, error: 'targetIp required' };
  const parts = targetIp.trim().split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return { ok: false, error: 'invalid target IP' };
  }
  const [a, b] = parts;
  if (a === 0) return { ok: false, error: 'target address rejected (unspecified)' };
  if (a === 127) return { ok: false, error: 'target address rejected (loopback)' };
  if (targetIp.trim() === '169.254.169.254') return { ok: false, error: 'target address rejected (cloud-metadata)' };
  if (a === 169 && b === 254) return { ok: false, error: 'target address rejected (link-local)' };
  if (a >= 224 && a <= 239) return { ok: false, error: 'target address rejected (multicast)' };
  if (a >= 240) return { ok: false, error: 'target address rejected (reserved/broadcast)' };
  return { ok: true, ip: targetIp.trim() };
}

module.exports = { findLocalIpForTarget, validateAndroidScanTarget };
