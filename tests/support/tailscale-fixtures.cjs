/**
 * Test fixtures for tailnet discovery: mock `tailscale status --json`
 * documents, peer normalization helpers, injectable DNS lookup and a fake
 * `execFile`-style tailscale runner.
 *
 * Test-only support code: production modules must never require this file.
 * Pure Node built-ins, no network access, no real Tailscale dependency.
 */
'use strict';

const net = require('net');

const DEFAULT_SUFFIX = 'example-tailnet.ts.net';

function stripTrailingDot(value) {
  return String(value || '').replace(/\.$/, '');
}

function normalizeDnsName(value) {
  return stripTrailingDot(String(value || '').trim()).toLowerCase();
}

function isTailnetIp(address) {
  if (typeof address !== 'string') return false;
  const family = net.isIP(address);
  if (family === 4) {
    const parts = address.split('.').map(Number);
    return parts[0] === 100 && parts[1] >= 64 && parts[1] <= 127;
  }
  if (family === 6) {
    return address.toLowerCase().startsWith('fd7a:115c:a1e0:');
  }
  return false;
}

function makeNodeKey(seed) {
  const text = String(seed);
  return `nodekey:${text.padStart(64, '0').slice(0, 64)}`;
}

function buildSelf(overrides = {}, suffix = DEFAULT_SUFFIX) {
  const hostname = overrides.HostName || overrides.hostname || 'studio';
  return {
    ID: overrides.ID || 'self-node',
    PublicKey: overrides.PublicKey || makeNodeKey('self'),
    HostName: hostname,
    DNSName: overrides.DNSName || overrides.dnsName || `${hostname}${suffix ? `.${suffix}` : ''}.`,
    OS: overrides.OS || 'macOS',
    TailscaleIPs: overrides.TailscaleIPs || overrides.ips || ['100.64.0.10', 'fd7a:115c:a1e0::10'],
    Online: overrides.Online !== undefined ? overrides.Online : true,
    Tags: overrides.Tags || [],
    KeyExpiry: overrides.KeyExpiry || '2027-01-01T00:00:00Z',
    ...overrides,
  };
}

function buildPeer(def = {}, index = 0, suffix = DEFAULT_SUFFIX) {
  const hostname = def.HostName || def.hostname || `peer-${index + 1}`;
  const ips = def.TailscaleIPs || def.ips || [];
  return {
    ID: def.ID || `peer-${index + 1}`,
    PublicKey: def.PublicKey || makeNodeKey(`peer-${index + 1}`),
    HostName: hostname,
    DNSName: def.DNSName || def.dnsName || `${hostname}${suffix ? `.${suffix}` : ''}.`,
    OS: def.OS || def.os || 'linux',
    TailscaleIPs: ips,
    Online: def.Online !== undefined ? def.Online : (def.online !== undefined ? def.online : true),
    Tags: def.Tags || def.tags || [],
    KeyExpiry: def.KeyExpiry || def.keyExpiry || '2027-01-01T00:00:00Z',
    LastSeen: def.LastSeen || def.lastSeen || '2026-12-22T00:00:00Z',
    ...(def.extra || {}),
  };
}

/**
 * Build a realistic `tailscale status --json` document.
 */
function buildTailscaleStatus(options = {}) {
  const suffix = options.magicDnsSuffix !== undefined ? options.magicDnsSuffix : DEFAULT_SUFFIX;
  const magicDnsEnabled = options.magicDnsEnabled !== undefined ? options.magicDnsEnabled : true;
  const backendState = options.backendState || 'Running';
  const self = buildSelf(options.self || {}, suffix);
  const Peer = {};
  const peerDefs = Array.isArray(options.peers) ? options.peers : [];
  peerDefs.forEach((def, index) => {
    const key = (def && (def.nodeKey || def.PublicKey)) || makeNodeKey(`peer-key-${index + 1}`);
    Peer[key] = buildPeer(def || {}, index, suffix);
  });
  return {
    Version: options.version || '1.106.7',
    TUN: true,
    BackendState: backendState,
    AuthURL: options.authUrl || '',
    TailscaleIPs: self.TailscaleIPs,
    Self: self,
    Health: options.health || [],
    MagicDNSSuffix: suffix,
    MagicDNSEnabled: magicDnsEnabled,
    Peer,
    ...(options.extra || {}),
  };
}

function peerDefs() {
  return [
    {
      hostname: 'tower',
      dnsName: 'tower.example-tailnet.ts.net.',
      ips: ['100.64.0.20', 'fd7a:115c:a1e0::20'],
      online: true,
      os: 'linux',
      tags: ['tag:serial'],
    },
    {
      hostname: 'laptop',
      dnsName: 'laptop.example-tailnet.ts.net.',
      ips: ['100.64.0.30'],
      online: false,
      os: 'windows',
      tags: [],
    },
    {
      hostname: 'relay',
      dnsName: 'relay.example-tailnet.ts.net.',
      ips: ['100.64.1.5', 'fd7a:115c:a1e0::15'],
      online: true,
      os: 'linux',
      tags: ['tag:bridge'],
    },
  ];
}

const FIXTURES = {
  runningStatus() {
    return buildTailscaleStatus({ peers: peerDefs() });
  },
  emptyPeersStatus() {
    return buildTailscaleStatus({ peers: [] });
  },
  stoppedStatus() {
    return buildTailscaleStatus({
      backendState: 'Stopped',
      magicDnsEnabled: false,
      magicDnsSuffix: '',
      peers: [],
    });
  },
  needsLoginStatus() {
    return buildTailscaleStatus({
      backendState: 'NeedsLogin',
      authUrl: 'https://login.tailscale.com/a/example',
      peers: [],
    });
  },
  noMagicDnsStatus() {
    return buildTailscaleStatus({
      magicDnsEnabled: false,
      magicDnsSuffix: '',
      peers: [{ hostname: 'tower', ips: ['100.64.0.20'], online: true, os: 'linux', tags: ['tag:serial'] }],
    });
  },
  malformedStatusJson() {
    return '{"Version":"1.106.7","BackendState":';
  },
  runningStatusJson() {
    return JSON.stringify(FIXTURES.runningStatus());
  },
  stoppedStatusJson() {
    return JSON.stringify(FIXTURES.stoppedStatus());
  },
  needsLoginStatusJson() {
    return JSON.stringify(FIXTURES.needsLoginStatus());
  },
};

function isRunningStatus(status) {
  return !!status && typeof status === 'object' && status.BackendState === 'Running';
}

/**
 * Normalize the `Peer` map of a `tailscale status --json` document into
 * records usable by `electron/tailnet-policy.cjs` ({ip, addresses, dnsName,
 * hostname, online, ...}). Peer DNS names are lowercased and trailing dots
 * stripped; IP addresses are filtered to tailnet ranges.
 */
function tailscalePeers(status, options = {}) {
  if (!status || typeof status !== 'object' || !status.Peer || typeof status.Peer !== 'object') {
    return [];
  }
  const out = [];
  for (const [key, raw] of Object.entries(status.Peer)) {
    if (!raw || typeof raw !== 'object') continue;
    const ips = Array.isArray(raw.TailscaleIPs)
      ? raw.TailscaleIPs.filter((ip) => typeof ip === 'string' && ip.trim())
      : [];
    const addresses = ips.filter(isTailnetIp);
    const online = raw.Online === true;
    if (options.onlineOnly && !online) continue;
    if (options.requireAddress !== false && addresses.length === 0) continue;
    out.push({
      id: raw.ID || key,
      nodeKey: key,
      hostname: typeof raw.HostName === 'string' ? raw.HostName.toLowerCase() : '',
      dnsName: normalizeDnsName(raw.DNSName),
      ip: addresses.find((ip) => net.isIP(ip) === 4) || addresses[0] || null,
      addresses,
      ips,
      online,
      os: typeof raw.OS === 'string' ? raw.OS : '',
      tags: Array.isArray(raw.Tags) ? raw.Tags.filter((t) => typeof t === 'string') : [],
      keyExpiry: raw.KeyExpiry || null,
      lastSeen: raw.LastSeen || null,
      raw,
    });
  }
  return out;
}

function onlinePeers(status) {
  if (!isRunningStatus(status)) return [];
  return tailscalePeers(status, { onlineOnly: true });
}

/**
 * Create an injectable `dns.promises.lookup(host, opts)`-compatible function.
 *
 * records: object map host -> spec, or a function (host, opts) -> spec.
 * spec forms:
 *   - string / array of strings or {address, family}
 *   - { addresses: [...] }
 *   - { error: Error | string, code?: 'ENOTFOUND' | 'ETIMEOUT' }
 *   - { timeout: true } -> rejects ETIMEOUT
 *   - { delayMs, addresses: [...] }
 *   - { sequence: [spec, spec, ...] } -> successive calls consume entries
 * The returned function exposes `calls: [{host, opts}]`.
 */
function createMockLookup(records = {}) {
  const calls = [];
  const counters = new Map();

  function specFor(host) {
    if (typeof records === 'function') return records(host);
    if (records && Object.prototype.hasOwnProperty.call(records, host)) return records[host];
    const lower = String(host || '').toLowerCase();
    if (records && Object.prototype.hasOwnProperty.call(records, lower)) return records[lower];
    return undefined;
  }

  function normalizeSpec(spec, host) {
    if (spec === undefined || spec === null) {
      const err = new Error(`getaddrinfo ENOTFOUND ${host}`);
      err.code = 'ENOTFOUND';
      throw err;
    }
    if (typeof spec === 'string') return { addresses: [spec] };
    if (Array.isArray(spec)) return { addresses: spec };
    if (spec && typeof spec === 'object') return spec;
    return { addresses: [spec] };
  }

  async function lookup(host, opts) {
    calls.push({ host, opts: opts || null });
    const record = specFor(host);
    let spec = typeof record === 'function' ? await record(host, opts) : record;
    spec = normalizeSpec(spec, host);
    if (Array.isArray(spec.sequence)) {
      const index = counters.get(host) || 0;
      counters.set(host, index + 1);
      const next = spec.sequence[Math.min(index, spec.sequence.length - 1)];
      spec = normalizeSpec(next, host);
    }
    if (Number(spec.delayMs) > 0) {
      await new Promise((resolve) => setTimeout(resolve, Number(spec.delayMs)));
    }
    if (spec.timeout) {
      const err = new Error(`DNS lookup timed out for ${host}`);
      err.code = 'ETIMEOUT';
      throw err;
    }
    if (spec.error || spec.code) {
      const err = spec.error instanceof Error
        ? spec.error
        : new Error(spec.message || `getaddrinfo ${spec.code || 'ENOTFOUND'} ${host}`);
      if (spec.code && !err.code) err.code = spec.code;
      throw err;
    }
    const addresses = Array.isArray(spec.addresses)
      ? spec.addresses
      : spec.address ? [spec.address] : [];
    if (addresses.length === 0) {
      const err = new Error(`getaddrinfo ENOTFOUND ${host}`);
      err.code = 'ENOTFOUND';
      throw err;
    }
    return addresses.map((entry) => {
      if (typeof entry === 'string') {
        const family = net.isIP(entry);
        if (!family) throw new Error(`mock lookup: invalid address ${entry}`);
        return { address: entry, family };
      }
      const family = entry.family || net.isIP(entry.address);
      return { address: entry.address, family };
    });
  }

  lookup.calls = calls;
  return lookup;
}

/**
 * Fake `child_process.execFile`-compatible runner for `tailscale status --json`.
 *
 * spec:
 *   { stdout, stderr, code, error, delayMs }
 *   or { sequence: [ {stdout, code, error, delayMs}, ... ] } for repeated calls.
 * The returned function supports both callback style (execFile / promisify)
 * and promise style, and records `calls: [{file, args, options}]`.
 */
function createFakeTailscaleExec(spec = {}) {
  const calls = [];

  function compute(entry) {
    const s = entry || {};
    if (s.error) {
      return { err: s.error, stdout: s.stdout || '', stderr: s.stderr || '' };
    }
    if (s.code && s.code !== 0) {
      const err = new Error(s.message || `tailscale exited with code ${s.code}`);
      err.code = s.code;
      err.stderr = s.stderr || '';
      return { err, stdout: s.stdout || '', stderr: s.stderr || '' };
    }
    return { err: null, stdout: s.stdout !== undefined ? s.stdout : '', stderr: s.stderr || '' };
  }

  function run(file, args, options, callback) {
    let cb = callback;
    let opts = options;
    if (typeof options === 'function') {
      cb = options;
      opts = null;
    }
    const argv = Array.isArray(args) ? args : (args === undefined || args === null ? [] : [args]);
    const callIndex = calls.length;
    calls.push({ file, args: argv, options: opts || null });
    const entry = Array.isArray(spec.sequence)
      ? spec.sequence[Math.min(callIndex, spec.sequence.length - 1)]
      : spec;
    const delay = Math.max(0, Number(entry && entry.delayMs) || 0);
    const finish = () => {
      const result = compute(entry);
      if (typeof cb === 'function') {
        cb(result.err, result.stdout, result.stderr);
        return;
      }
      if (result.err) {
        result.err.stdout = result.stdout;
        result.err.stderr = result.stderr;
        throw result.err;
      }
    };
    if (typeof cb === 'function') {
      if (delay > 0) setTimeout(finish, delay);
      else queueMicrotask(finish);
      return undefined;
    }
    return new Promise((resolve, reject) => {
      const done = () => {
        const result = compute(entry);
        if (result.err) {
          result.err.stdout = result.stdout;
          result.err.stderr = result.stderr;
          reject(result.err);
        } else {
          resolve({ stdout: result.stdout, stderr: result.stderr });
        }
      };
      if (delay > 0) setTimeout(done, delay);
      else queueMicrotask(done);
    });
  }

  run.calls = calls;
  return run;
}

module.exports = {
  DEFAULT_SUFFIX,
  FIXTURES,
  normalizeDnsName,
  isTailnetIp,
  buildTailscaleStatus,
  buildPeer,
  isRunningStatus,
  tailscalePeers,
  onlinePeers,
  createMockLookup,
  createFakeTailscaleExec,
};
