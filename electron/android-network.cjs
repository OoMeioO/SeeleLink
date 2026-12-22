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

module.exports = { findLocalIpForTarget };
