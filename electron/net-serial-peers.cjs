/**
 * Tailnet network-serial peer pairing helpers (manual MagicDNS/IP:port).
 *
 * Pure CJS, side-effect free; main.cjs persists the result into
 * settings.netSerial.peers / allowlist. Pairing is an explicit user action
 * (local IPC/Control API only), never automatic on connect and never a scan.
 */
'use strict';

const {
  validateTailnetTarget,
  resolveTailnetTarget,
  canonicalizeHost,
} = require('./tailnet-policy.cjs');

function sanitizePeerName(name) {
  if (typeof name !== 'string') return null;
  const cleaned = name.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 128);
  return cleaned || null;
}

function peerMatchesTarget(peer, host) {
  if (!peer || typeof peer !== 'object') return false;
  const target = canonicalizeHost(host);
  if (!target) return false;
  const fields = [peer.ip, peer.dnsName, peer.hostname, peer.name];
  for (const field of fields) {
    if (typeof field === 'string' && field.trim() && canonicalizeHost(field.trim()) === target) return true;
  }
  if (Array.isArray(peer.addresses)) {
    return peer.addresses.some((a) => typeof a === 'string' && a.trim() && canonicalizeHost(a.trim()) === target);
  }
  return false;
}

function dedupePeers(peers) {
  const out = [];
  for (const peer of Array.isArray(peers) ? peers : []) {
    if (!peer || typeof peer !== 'object') continue;
    const dup = out.some((existing) => {
      if (peer.ip && existing.ip && canonicalizeHost(peer.ip) === canonicalizeHost(existing.ip)) return true;
      if (peer.dnsName && existing.dnsName && canonicalizeHost(peer.dnsName) === canonicalizeHost(existing.dnsName)) return true;
      return false;
    });
    if (!dup) out.push(peer);
  }
  return out;
}

/** Public-safe view of a peer record (no secrets exist here, but whitelist fields). */
function sanitizePeerRecord(peer) {
  if (!peer || typeof peer !== 'object') return null;
  const out = {};
  for (const key of ['ip', 'dnsName', 'hostname', 'name']) {
    if (typeof peer[key] === 'string' && peer[key].trim()) out[key] = peer[key];
  }
  if (Array.isArray(peer.addresses)) {
    const addrs = peer.addresses.filter((a) => typeof a === 'string' && a.trim());
    if (addrs.length) out.addresses = addrs.slice(0, 16);
  }
  const port = Number(peer.port);
  if (Number.isInteger(port) && port >= 1 && port <= 65535) out.port = port;
  return Object.keys(out).length ? out : null;
}

/**
 * Validate and build a peer record for manual pairing.
 *   - tailnet IP literal -> { ip }
 *   - MagicDNS name -> resolve once (injectable lookup), verify every address
 *     is a tailnet address, store { dnsName, ip, addresses } for DNS pinning.
 */
async function pairNetSerialTarget({ host, port = 9400, name, peers = [], allowlist = [], lookup } = {}) {
  const base = validateTailnetTarget(host, port, { allowlist: [], requirePaired: false });
  if (!base.allowed) return { ok: false, error: base.error || 'target not allowed', reason: base.reason };
  let record;
  if (base.kind === 'magicdns') {
    const resolved = await resolveTailnetTarget(base.host, base.port, {
      allowlist: [],
      requirePaired: false,
      ...(typeof lookup === 'function' ? { lookup } : {}),
    });
    if (!resolved.allowed) {
      return { ok: false, error: resolved.error || 'DNS resolution failed', reason: resolved.reason };
    }
    const addresses = Array.isArray(resolved.resolvedAddresses) ? resolved.resolvedAddresses.slice() : [];
    record = { dnsName: base.host, ip: resolved.connectHost, addresses, port: base.port };
  } else {
    record = { ip: base.host, port: base.port };
  }
  const label = sanitizePeerName(name);
  if (label) record.name = label;

  const existing = Array.isArray(peers) ? peers.slice() : [];
  const matchIndex = existing.findIndex((p) => peerMatchesTarget(p, base.host)
    || (record.ip && p && typeof p.ip === 'string' && canonicalizeHost(p.ip) === canonicalizeHost(record.ip)));
  let already = false;
  let nextPeers;
  if (matchIndex >= 0) {
    // Merge new fields (e.g. pairing by IP first, then by MagicDNS name) so
    // requirePaired matching works for both spellings.
    already = true;
    const prev = existing[matchIndex] || {};
    const merged = { ...prev, ...record };
    if (prev.name && !record.name) merged.name = prev.name;
    nextPeers = existing.map((p, i) => (i === matchIndex ? merged : p));
  } else {
    nextPeers = dedupePeers([...existing, record]);
  }

  let nextAllowlist = Array.isArray(allowlist) ? allowlist.slice() : [];
  if (nextAllowlist.length > 0) {
    const canon = canonicalizeHost(base.host);
    if (!nextAllowlist.some((x) => canonicalizeHost(String(x || '').trim()) === canon)) {
      nextAllowlist.push(base.host);
    }
  }
  return {
    ok: true,
    added: !already,
    peer: sanitizePeerRecord(record),
    peers: nextPeers.map(sanitizePeerRecord).filter(Boolean),
    allowlist: nextAllowlist,
  };
}

/** Remove a paired peer by host/IP/MagicDNS name. */
function unpairNetSerialTarget({ host, peers = [], allowlist = [] } = {}) {
  if (typeof host !== 'string' || !host.trim()) return { ok: false, error: 'host required' };
  const target = host.trim();
  const existing = Array.isArray(peers) ? peers.slice() : [];
  const nextPeers = existing.filter((p) => !peerMatchesTarget(p, target));
  const removed = nextPeers.length !== existing.length;
  let nextAllowlist = Array.isArray(allowlist) ? allowlist.slice() : [];
  if (nextAllowlist.length > 0) {
    const canon = canonicalizeHost(target);
    nextAllowlist = nextAllowlist.filter((x) => canonicalizeHost(String(x || '').trim()) !== canon);
  }
  return {
    ok: true,
    removed,
    peers: nextPeers.map(sanitizePeerRecord).filter(Boolean),
    allowlist: nextAllowlist,
  };
}

module.exports = {
  pairNetSerialTarget,
  unpairNetSerialTarget,
  sanitizePeerRecord,
  sanitizePeerName,
  peerMatchesTarget,
  dedupePeers,
};
