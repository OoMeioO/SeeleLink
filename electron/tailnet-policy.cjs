/**
 * Tailnet target allow/pairing policy for network serial endpoints (C-01).
 *
 * Allowed targets:
 *   - Tailscale CGNAT IPv4: 100.64.0.0/10 (100.64.0.0 - 100.127.255.255)
 *   - MagicDNS names: *.ts.net (valid DNS hostname)
 *   - optionally restricted to paired/verified peers or an explicit allowlist
 *
 * Rejected by default:
 *   - loopback (127.0.0.0/8, ::1, localhost)
 *   - link-local (169.254.0.0/16, fe80::/10)
 *   - cloud metadata (169.254.169.254, 169.254.170.2, fd00:ec2::254, metadata hosts)
 *   - multicast / broadcast / unspecified / private LAN / public addresses
 *   - any hostname that is not MagicDNS *.ts.net
 *   - scheme/userinfo/path/query/whitespace/control characters
 *
 * Pure CJS and side-effect free: this module never probes or scans the network.
 */
'use strict';

const net = require('net');
const dns = require('dns');

const CLOUD_METADATA_V4 = new Set(['169.254.169.254', '169.254.170.2']);
const CLOUD_METADATA_V6 = new Set(['fd00:ec2::254']);
const CLOUD_METADATA_HOSTNAMES = new Set(['metadata', 'metadata.google.internal', 'metadata.azure.internal']);

// Tailnet address ranges: IPv4 CGNAT 100.64.0.0/10 and IPv6 ULA
// fd7a:115c:a1e0::/48 (used by Tailscale dual-stack MagicDNS).
const tailnetV4Block = new net.BlockList();
tailnetV4Block.addSubnet('100.64.0.0', 10, 'ipv4');
const tailnetV6Block = new net.BlockList();
tailnetV6Block.addSubnet('fd7a:115c:a1e0::', 48, 'ipv6');

function stripBrackets(host) {
  const h = String(host || '').trim();
  if (h.startsWith('[') && h.endsWith(']')) return h.slice(1, -1);
  return h;
}

/** Canonical compressed lowercase IPv6 form (R2-06). */
function normalizeIPv6(host) {
  const bare = stripBrackets(host);
  if (net.isIP(bare) !== 6) return bare;
  try {
    return new URL(`http://[${bare}]/`).hostname.replace(/^\[|\]$/g, '');
  } catch (e) {
    return bare.toLowerCase();
  }
}

/** Canonical form for IP comparison: IPv6 compressed/lowercase, IPv4 as-is,
 *  hostnames lowercased. Used for allowlist/peer/DNS-pin comparisons. */
function canonicalizeHost(host) {
  const raw = stripBrackets(host);
  const family = net.isIP(raw);
  if (family === 6) return normalizeIPv6(raw);
  if (family === 4) return raw;
  return raw.toLowerCase();
}

function normalizeHostInput(host) {
  if (typeof host !== 'string') return { ok: false, reason: 'invalid-host', error: 'host must be a string' };
  if (host.length === 0) return { ok: false, reason: 'invalid-host', error: 'host required' };
  if (host.length > 253) return { ok: false, reason: 'invalid-host', error: 'host too long' };
  if (host !== host.trim()) return { ok: false, reason: 'invalid-host', error: 'host must not contain leading/trailing whitespace' };
  // Reject scheme, userinfo, path, query, fragment, backslash, whitespace, NUL/CR/LF/control.
  if (host.includes('://') || /[/\\?#@\s\u0000-\u001f\u007f]/.test(host)) {
    return { ok: false, reason: 'invalid-host', error: 'host must be a bare hostname or IP address' };
  }
  return { ok: true, host };
}

function parseIPv4(host) {
  return host.split('.').map((p) => Number(p));
}

function isIPv4(host) {
  return net.isIP(host) === 4;
}

function isTailnetIPv4(host) {
  if (!isIPv4(host)) return false;
  try { return tailnetV4Block.check(host, 'ipv4'); } catch (e) {
    const [a, b] = parseIPv4(host);
    return a === 100 && b >= 64 && b <= 127;
  }
}

function isTailnetIPv6(host) {
  const bare = normalizeIPv6(host);
  if (net.isIP(bare) !== 6) return false;
  try { return tailnetV6Block.check(bare, 'ipv6'); } catch (e) { return false; }
}

/** Valid DNS hostname (labels 1-63, total <=253), no scheme/path. */
function isValidHostname(host) {
  if (typeof host !== 'string' || !host || host.length > 253) return false;
  if (host.includes('://') || /[/\\?#@\s\u0000-\u001f\u007f]/.test(host)) return false;
  if (host.startsWith('[') || host.endsWith(']')) return false;
  if (/^[0-9.]+$/.test(host)) return isIPv4(host);
  const labels = host.split('.');
  return labels.every((label) => /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/.test(label));
}

/** MagicDNS name: at least <host>.<tailnet>.ts.net (or <host>.ts.net). */
function isMagicDnsHost(host) {
  if (typeof host !== 'string') return false;
  const h = host.toLowerCase();
  if (!h.endsWith('.ts.net')) return false;
  if (!isValidHostname(h)) return false;
  const labels = h.split('.');
  // Need at least one label before "ts.net" -> e.g. foo.ts.net is 3 labels.
  if (labels.length < 3) return false;
  return labels[labels.length - 2] === 'ts' && labels[labels.length - 1] === 'net';
}

function classifyForbiddenIPv4(host) {
  if (!isIPv4(host)) return null;
  const [a, b] = parseIPv4(host);
  if (host === '255.255.255.255') return 'broadcast';
  if (host === '0.0.0.0' || a === 0) return 'unspecified';
  if (a === 127) return 'loopback';
  if (CLOUD_METADATA_V4.has(host)) return 'cloud-metadata';
  if (a === 169 && b === 254) return 'link-local';
  if (a >= 224 && a <= 239) return 'multicast';
  if (a >= 240) return 'reserved';
  if (a === 10) return 'private-lan';
  if (a === 172 && b >= 16 && b <= 31) return 'private-lan';
  if (a === 192 && b === 168) return 'private-lan';
  return null;
}

function classifyForbiddenIPv6(host) {
  const bare = normalizeIPv6(host);
  if (net.isIP(bare) !== 6) return null;
  const lower = bare;
  if (lower === '::1') return 'loopback';
  if (lower === '::') return 'unspecified';
  if (CLOUD_METADATA_V6.has(lower)) return 'cloud-metadata';
  if (/^fe[89ab][0-9a-f]:/.test(lower)) return 'link-local';
  if (/^ff[0-9a-f]{2}:/.test(lower)) return 'multicast';
  if (isTailnetIPv6(bare)) return null;
  return 'non-tailnet-ipv6';
}

function peerMatchesAddress(peer, address) {
  const target = canonicalizeHost(address);
  if (!target) return false;
  if (typeof peer.ip === 'string' && peer.ip.trim() && canonicalizeHost(peer.ip) === target) return true;
  if (Array.isArray(peer.addresses)) {
    return peer.addresses.some((a) => typeof a === 'string' && a.trim() && canonicalizeHost(a) === target);
  }
  return false;
}

function isValidPort(port) {
  let n = port;
  if (typeof n === 'string') {
    if (!/^\d+$/.test(n)) return false;
    n = Number(n);
  }
  return Number.isInteger(n) && n >= 1 && n <= 65535;
}

/**
 * Validate a network serial target against the tailnet policy.
 *
 * options:
 *   - peers: array of paired/verified peer records ({ip, dnsName, hostname, addresses})
 *   - requirePaired: when true, target must match a record in peers
 *   - allowlist: optional explicit host allowlist; when non-empty, target must be listed
 */
function validateTailnetTarget(host, port, options = {}) {
  const norm = normalizeHostInput(host);
  if (!norm.ok) {
    return { allowed: false, reason: norm.reason, error: norm.error, host: null, port: null };
  }
  if (!isValidPort(port)) {
    return { allowed: false, reason: 'invalid-port', error: 'port must be an integer 1-65535', host: norm.host, port: null };
  }
  const portNum = Number(port);
  const h = norm.host;
  const lower = h.toLowerCase();
  const bareIp = h.startsWith('[') && h.endsWith(']') ? h.slice(1, -1) : h;

  const allowlist = Array.isArray(options.allowlist)
    ? options.allowlist.map((x) => canonicalizeHost(String(x || '').trim())).filter(Boolean)
    : [];
  const inAllowlist = (candidate) => allowlist.length === 0 || allowlist.includes(canonicalizeHost(candidate));
  const peers = Array.isArray(options.peers) ? options.peers.filter(Boolean) : [];
  const requirePaired = options.requirePaired === true || options.requirePeer === true;
  const findPeer = (predicate) => peers.find(predicate);

  const family = net.isIP(bareIp);
  if (family === 4) {
    const forbidden = classifyForbiddenIPv4(bareIp);
    if (forbidden) {
      return { allowed: false, reason: forbidden, error: `target address rejected (${forbidden}): ${h}`, host: null, port: portNum };
    }
    if (!isTailnetIPv4(bareIp)) {
      return { allowed: false, reason: 'non-tailnet-public', error: `target address is not in 100.64.0.0/10: ${h}`, host: null, port: portNum };
    }
    if (!inAllowlist(bareIp)) {
      return { allowed: false, reason: 'not-in-allowlist', error: `target is not in the allowlist: ${h}`, host: null, port: portNum };
    }
    if (requirePaired) {
      const peer = findPeer((p) => peerMatchesAddress(p, bareIp));
      if (!peer) {
        return { allowed: false, reason: 'unpaired-peer', error: `target is not a paired/verified tailnet peer: ${h}`, host: null, port: portNum };
      }
      return { allowed: true, reason: null, error: null, host: bareIp, port: portNum, kind: 'tailnet-ipv4', endpoint: `${bareIp}:${portNum}`, peer };
    }
    return { allowed: true, reason: null, error: null, host: bareIp, port: portNum, kind: 'tailnet-ipv4', endpoint: `${bareIp}:${portNum}` };
  }

  if (family === 6) {
    const ipv6 = normalizeIPv6(bareIp);
    const forbidden = classifyForbiddenIPv6(ipv6);
    if (forbidden) {
      return {
        allowed: false,
        reason: forbidden,
        error: `target address rejected (${forbidden}): ${h}`,
        host: null,
        port: portNum,
      };
    }
    if (!isTailnetIPv6(ipv6)) {
      return {
        allowed: false,
        reason: 'non-tailnet-ipv6',
        error: `target address is not a tailnet IPv6 peer (fd7a:115c:a1e0::/48): ${h}`,
        host: null,
        port: portNum,
      };
    }
    if (!inAllowlist(ipv6)) {
      return { allowed: false, reason: 'not-in-allowlist', error: `target is not in the allowlist: ${h}`, host: null, port: portNum };
    }
    if (requirePaired) {
      const peer = findPeer((p) => peerMatchesAddress(p, ipv6));
      if (!peer) {
        return { allowed: false, reason: 'unpaired-peer', error: `target is not a paired/verified tailnet peer: ${h}`, host: null, port: portNum };
      }
      return {
        allowed: true, reason: null, error: null, host: ipv6, port: portNum,
        kind: 'tailnet-ipv6', endpoint: `[${ipv6}]:${portNum}`, peer,
      };
    }
    return {
      allowed: true, reason: null, error: null, host: ipv6, port: portNum,
      kind: 'tailnet-ipv6', endpoint: `[${ipv6}]:${portNum}`,
    };
  }

  if (!isValidHostname(h)) {
    return { allowed: false, reason: 'invalid-host', error: `invalid target host: ${h}`, host: null, port: portNum };
  }
  if (CLOUD_METADATA_HOSTNAMES.has(lower)) {
    return { allowed: false, reason: 'cloud-metadata', error: `target address rejected (cloud-metadata): ${h}`, host: null, port: portNum };
  }
  if (lower === 'localhost' || lower.endsWith('.localhost')) {
    return { allowed: false, reason: 'loopback', error: `target address rejected (loopback): ${h}`, host: null, port: portNum };
  }
  if (!isMagicDnsHost(lower)) {
    return { allowed: false, reason: 'non-tailnet-hostname', error: `only MagicDNS *.ts.net hosts are allowed: ${h}`, host: null, port: portNum };
  }
  if (!inAllowlist(lower)) {
    return { allowed: false, reason: 'not-in-allowlist', error: `target is not in the allowlist: ${h}`, host: null, port: portNum };
  }
  if (requirePaired) {
    const peer = findPeer((p) => {
      const dns = p.dnsName ? String(p.dnsName).toLowerCase() : '';
      const hostname = p.hostname ? String(p.hostname).toLowerCase() : '';
      return dns === lower || hostname === lower;
    });
    if (!peer) {
      return { allowed: false, reason: 'unpaired-peer', error: `target is not a paired/verified tailnet peer: ${h}`, host: null, port: portNum };
    }
    return { allowed: true, reason: null, error: null, host: lower, port: portNum, kind: 'magicdns', endpoint: `${lower}:${portNum}`, peer };
  }
  return { allowed: true, reason: null, error: null, host: lower, port: portNum, kind: 'magicdns', endpoint: `${lower}:${portNum}` };
}

/**
 * Validate a resolved IP address against the tailnet-only policy (used after
 * DNS resolution to prevent MagicDNS rebinding to loopback/metadata/public).
 */
function validateResolvedTailnetAddress(address, port) {
  return validateTailnetTarget(address, port, { allowlist: [], requirePaired: false });
}

/**
 * Resolve + validate + pin a tailnet target (F0-09).
 *
 * MagicDNS hostnames are resolved once (injectable `lookup` for tests) and
 * EVERY returned address must be a tailnet 100.64.0.0/10 address; otherwise
 * the target is rejected. The caller must connect to the returned
 * `connectHost` (pinned IP) rather than re-resolving the hostname.
 */
async function resolveTailnetTarget(host, port, options = {}) {
  const base = validateTailnetTarget(host, port, options);
  if (!base.allowed) return { ...base, connectHost: null };
  const address = base.host;
  if (net.isIP(address) === 4 || net.isIP(address) === 6) {
    return { ...base, connectHost: address, resolvedAddresses: [address] };
  }
  let addrs;
  try {
    const lookup = typeof options.lookup === 'function'
      ? options.lookup
      : (h) => dns.promises.lookup(h, { all: true, verbatim: true });
    addrs = await lookup(address);
  } catch (e) {
    return {
      allowed: false,
      reason: 'dns-error',
      error: `DNS resolution failed for ${address}: ${e && e.message ? e.message : e}`,
      host: null,
      port: Number(port),
      connectHost: null,
    };
  }
  if (!Array.isArray(addrs)) addrs = addrs && addrs.address ? [addrs] : [];
  if (addrs.length === 0) {
    return {
      allowed: false,
      reason: 'dns-error',
      error: `DNS resolution failed for ${address}: no addresses`,
      host: null,
      port: Number(port),
      connectHost: null,
    };
  }
  const resolved = [];
  for (const entry of addrs) {
    const addr = typeof entry === 'string' ? entry : entry && entry.address;
    const check = validateResolvedTailnetAddress(addr, port);
    if (!check.allowed) {
      return {
        allowed: false,
        reason: 'resolved-address-rejected',
        error: `resolved address rejected for ${address}: ${addr} (${check.reason || check.error})`,
        host: null,
        port: Number(port),
        connectHost: null,
      };
    }
    // R2-06: store canonical form so expanded/uppercase DNS answers compare
    // equal to compressed peer/allowlist entries.
    resolved.push(check.host || canonicalizeHost(addr));
  }
  let pinned = resolved.find((addr) => net.isIP(addr) === 4) || resolved[0];
  if (base.peer) {
    // R2-06: bind the resolved address to the paired peer record. A peer with
    // only a dnsName/hostname (no ip/addresses) cannot pin the DNS result and
    // must be rejected rather than accepting any tailnet IP.
    const allowedPeerIps = [];
    if (typeof base.peer.ip === 'string' && base.peer.ip.trim()) {
      allowedPeerIps.push(canonicalizeHost(base.peer.ip));
    }
    if (Array.isArray(base.peer.addresses)) {
      for (const a of base.peer.addresses) {
        if (typeof a === 'string' && a.trim()) allowedPeerIps.push(canonicalizeHost(a));
      }
    }
    if (allowedPeerIps.length === 0) {
      return {
        allowed: false,
        reason: 'peer-address-missing',
        error: `paired peer for ${address} must include ip or addresses to pin DNS resolution`,
        host: null,
        port: Number(port),
        connectHost: null,
      };
    }
    const matched = allowedPeerIps.find((ip) => ip && resolved.includes(ip));
    if (!matched) {
      return {
        allowed: false,
        reason: 'peer-ip-mismatch',
        error: `resolved address for ${address} does not match paired peer address(es) ${allowedPeerIps.join(', ')}`,
        host: null,
        port: Number(port),
        connectHost: null,
      };
    }
    pinned = matched;
  }
  return { ...base, connectHost: pinned, resolvedAddresses: resolved };
}

module.exports = {
  CLOUD_METADATA_V4,
  CLOUD_METADATA_V6,
  normalizeIPv6,
  canonicalizeHost,
  isTailnetIPv4,
  isTailnetIPv6,
  isMagicDnsHost,
  isValidHostname,
  isValidPort,
  validateTailnetTarget,
  validateResolvedTailnetAddress,
  resolveTailnetTarget,
};
