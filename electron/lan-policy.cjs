/**
 * Explicit LAN Device Agent policy (R2-02).
 *
 * Existing DevicePage/LAN agents use private LAN addresses (192.168/10/
 * 172.16-31). The default remains deny-all; LAN access requires BOTH:
 *   - device.allowLocalNetwork = true (explicit opt-in / user trust action)
 *   - target host present in device.lanAllowlist
 * Loopback, link-local, cloud-metadata, multicast/broadcast and public
 * addresses are always rejected. Hostnames are resolved once, every resolved
 * address must be a private LAN IPv4 address, and the validated IP is pinned.
 *
 * Pure CJS (no Electron imports) for unit tests.
 */
'use strict';

const net = require('net');
const dns = require('dns');

function parseBool(value, defaultValue = false) {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'string') {
    const v = value.trim().toLowerCase();
    if (v === 'true') return true;
    if (v === 'false') return false;
  }
  return defaultValue;
}

function isPrivateLanIPv4(ip) {
  if (net.isIP(ip) !== 4) return false;
  const [a, b] = ip.split('.').map(Number);
  if (a === 10) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  return false;
}

function classifyLanForbiddenIPv4(ip) {
  if (net.isIP(ip) !== 4) return null;
  const [a, b] = ip.split('.').map(Number);
  if (ip === '255.255.255.255') return 'broadcast';
  if (ip === '0.0.0.0' || a === 0) return 'unspecified';
  if (a === 127) return 'loopback';
  if (ip === '169.254.169.254' || ip === '169.254.170.2') return 'cloud-metadata';
  if (a === 169 && b === 254) return 'link-local';
  if (a >= 224 && a <= 239) return 'multicast';
  if (a >= 240) return 'reserved';
  if (!isPrivateLanIPv4(ip)) return 'non-private-lan';
  return null;
}

const FORBIDDEN_LAN_HOSTNAMES = new Set(['metadata', 'metadata.google.internal', 'metadata.azure.internal']);

function isForbiddenLanHostname(lower) {
  return lower === 'localhost' || lower.endsWith('.localhost') || FORBIDDEN_LAN_HOSTNAMES.has(lower);
}

function isValidHostname(host) {
  if (typeof host !== 'string' || !host || host.length > 253) return false;
  if (host.includes('://') || /[/\\?#@\s\u0000-\u001f\u007f]/.test(host)) return false;
  if (/^[0-9.]+$/.test(host)) return false;
  return host.split('.').every((l) => /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/.test(l));
}

function normalizeLanHostInput(host) {
  if (typeof host !== 'string') return { ok: false, error: 'host must be a string' };
  const h = host.trim();
  if (!h) return { ok: false, error: 'host required' };
  if (h.length > 253) return { ok: false, error: 'host too long' };
  if (h.includes('://') || /[/\\?#@\s\u0000-\u001f\u007f]/.test(h)) {
    return { ok: false, error: 'host must be a bare hostname or IP address' };
  }
  return { ok: true, host: h };
}

/**
 * Validate an entry the user wants to add to device.lanAllowlist (manual
 * pairing UI / config path). Accepts private LAN IPv4 literals or valid
 * hostnames (resolved/validated at connect time); rejects loopback/link-local/
 * cloud-metadata/public IPs and malformed values.
 */
function validateLanAllowlistEntry(host) {
  const norm = normalizeLanHostInput(host);
  if (!norm.ok) return norm;
  const h = norm.host;
  const bare = h.replace(/^\[|\]$/g, '');
  const family = net.isIP(bare);
  if (family === 4) {
    const forbidden = classifyLanForbiddenIPv4(bare);
    if (forbidden) return { ok: false, error: `target address rejected (${forbidden}): ${h}` };
    if (!isPrivateLanIPv4(bare)) return { ok: false, error: `target address is not a private LAN address: ${h}` };
    return { ok: true, host: bare, normalized: bare.toLowerCase() };
  }
  if (family === 6) return { ok: false, error: `IPv6 LAN targets are not supported: ${h}` };
  if (!isValidHostname(h)) return { ok: false, error: `invalid host: ${h}` };
  if (isForbiddenLanHostname(h.toLowerCase())) {
    return { ok: false, error: `target host rejected: ${h}` };
  }
  return { ok: true, host: h, normalized: h.toLowerCase() };
}

function isValidPort(port) {
  const n = Number(port);
  return Number.isInteger(n) && n >= 1 && n <= 65535;
}

/**
 * Resolve + validate a LAN Device Agent target.
 * options: { allowLocalNetwork, lanAllowlist, lookup }
 */
async function resolveLanDeviceTarget(host, port, options = {}) {
  if (!parseBool(options.allowLocalNetwork, false)) {
    return {
      allowed: false,
      reason: 'local-network-disabled',
      error: 'LAN Device Agent targets require explicit opt-in (device.allowLocalNetwork=true)',
      host: null, port: Number(port), connectHost: null,
    };
  }
  if (!isValidPort(port)) {
    return { allowed: false, reason: 'invalid-port', error: 'port must be an integer 1-65535', host: null, port: null, connectHost: null };
  }
  const norm = normalizeLanHostInput(host);
  if (!norm.ok) return { allowed: false, reason: 'invalid-host', error: norm.error, host: null, port: Number(port), connectHost: null };
  const h = norm.host;
  const lower = h.toLowerCase();
  const allowlist = Array.isArray(options.lanAllowlist)
    ? options.lanAllowlist.map((x) => String(x || '').trim().toLowerCase()).filter(Boolean)
    : [];
  if (!allowlist.includes(lower)) {
    return {
      allowed: false,
      reason: 'not-in-allowlist',
      error: `target is not in device.lanAllowlist (explicitly trust this LAN device first): ${h}`,
      host: null, port: Number(port), connectHost: null,
    };
  }

  const bare = h.replace(/^\[|\]$/g, '');
  const family = net.isIP(bare);
  if (family === 4) {
    const forbidden = classifyLanForbiddenIPv4(bare);
    if (forbidden) {
      return { allowed: false, reason: forbidden, error: `target address rejected (${forbidden}): ${h}`, host: null, port: Number(port), connectHost: null };
    }
    if (!isPrivateLanIPv4(bare)) {
      return { allowed: false, reason: 'non-private-lan', error: `target address is not a private LAN address: ${h}`, host: null, port: Number(port), connectHost: null };
    }
    return {
      allowed: true, reason: null, error: null, host: bare, port: Number(port),
      kind: 'lan-ipv4', connectHost: bare, endpoint: `${bare}:${Number(port)}`,
    };
  }
  if (family === 6) {
    return { allowed: false, reason: 'unsupported-address-family', error: `IPv6 LAN targets are not supported: ${h}`, host: null, port: Number(port), connectHost: null };
  }
  if (!isValidHostname(h)) {
    return { allowed: false, reason: 'invalid-host', error: `invalid host: ${h}`, host: null, port: Number(port), connectHost: null };
  }
  if (isForbiddenLanHostname(lower)) {
    const reason = lower === 'localhost' || lower.endsWith('.localhost') ? 'loopback' : 'cloud-metadata';
    return { allowed: false, reason, error: `target host rejected (${reason}): ${h}`, host: null, port: Number(port), connectHost: null };
  }

  // Hostname: resolve once and require every resolved address to be private LAN.
  let addrs;
  try {
    const lookup = typeof options.lookup === 'function'
      ? options.lookup
      : (name) => dns.promises.lookup(name, { all: true, verbatim: true });
    addrs = await lookup(lower);
  } catch (e) {
    return { allowed: false, reason: 'dns-error', error: `DNS resolution failed for ${h}: ${e && e.message ? e.message : e}`, host: null, port: Number(port), connectHost: null };
  }
  if (!Array.isArray(addrs)) addrs = addrs && addrs.address ? [addrs] : [];
  if (addrs.length === 0) {
    return { allowed: false, reason: 'dns-error', error: `DNS resolution failed for ${h}: no addresses`, host: null, port: Number(port), connectHost: null };
  }
  const resolved = [];
  for (const entry of addrs) {
    const addr = typeof entry === 'string' ? entry : entry && entry.address;
    const forbidden = classifyLanForbiddenIPv4(addr);
    if (forbidden || !isPrivateLanIPv4(addr)) {
      const reason = forbidden || 'non-private-lan';
      return { allowed: false, reason, error: `resolved address rejected for ${h}: ${addr} (${reason})`, host: null, port: Number(port), connectHost: null };
    }
    resolved.push(addr);
  }
  const pinned = resolved[0];
  return {
    allowed: true, reason: null, error: null, host: lower, port: Number(port),
    kind: 'lan-hostname', connectHost: pinned, resolvedAddresses: resolved,
    endpoint: `${lower}:${Number(port)}`,
  };
}

module.exports = {
  parseBool,
  isPrivateLanIPv4,
  classifyLanForbiddenIPv4,
  validateLanAllowlistEntry,
  resolveLanDeviceTarget,
};
