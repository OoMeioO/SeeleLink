/**
 * Android LAN discovery helpers shared by IPC, Control API, MCP and tests.
 *
 * Extracted so the previously-broken Control API paths
 * (android:scanNetwork / android:getLocalIpForTarget) can be regression-tested
 * without launching Electron.
 *
 * Discovery covers both Android wireless-debugging transports:
 *   - legacy `adb tcpip 5555` devices listening on TCP 5555 in the local /24;
 *   - Android 11+ Wireless Debugging devices advertised through mDNS as
 *     `_adb-tls-connect._tcp` (random port), discovered via `adb mdns services`.
 */
'use strict';

const os = require('os');
const net = require('net');
const { execFile } = require('child_process');

// 254 = one full /24 in a single batch, so automatic discovery finishes in
// ~one probe timeout instead of two.
const SCAN_CONCURRENCY = 254;
const MAX_HOSTS_PER_SUBNET = 254;

function parseIPv4(value) {
  if (typeof value !== 'string') return null;
  const raw = value.trim();
  const parts = raw.split('.');
  if (parts.length !== 4) return null;
  if (parts.some((p) => !/^\d{1,3}$/.test(p))) return null;
  const nums = parts.map(Number);
  if (nums.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
  return nums;
}

function ipv4ToInt(ip) {
  const p = parseIPv4(ip);
  if (!p) return null;
  return (((p[0] << 24) | (p[1] << 16) | (p[2] << 8) | p[3]) >>> 0);
}

function intToIpv4(n) {
  const v = n >>> 0;
  return `${(v >>> 24) & 255}.${(v >>> 16) & 255}.${(v >>> 8) & 255}.${v & 255}`;
}

/** Prefix length of a contiguous IPv4 netmask (e.g. 255.255.255.0 -> 24). */
function netmaskToPrefix(mask) {
  const n = ipv4ToInt(mask);
  if (n == null) return null;
  let prefix = 0;
  for (let i = 31; i >= 0; i--) {
    if ((n >>> i) & 1) prefix++;
    else break;
  }
  if (prefix === 0) return n === 0 ? 0 : null;
  const expected = prefix === 32 ? 0xFFFFFFFF : ((0xFFFFFFFF << (32 - prefix)) >>> 0);
  return n === expected ? prefix : null;
}

/** RFC1918 private LAN IPv4 only (excludes loopback/link-local/CGNAT/public). */
function isPrivateLanIPv4(ip) {
  const p = parseIPv4(ip);
  if (!p) return false;
  const [a, b] = p;
  if (a === 10) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  return false;
}

/** macOS/Linux tunnel/virtual interfaces that are not physical LAN links. */
function shouldSkipInterface(name) {
  return /^(lo|utun|awdl|llw|gif|stf|ap|nan)\d*$/i.test(String(name || ''));
}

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

/**
 * Plan the exact IPv4 host list for a subnet scan.
 *
 * - Explicit targetIp: exactly that one address.
 * - Subnet scan (allowSubnetScan:true): only RFC1918 private LAN interfaces
 *   (Wi-Fi / Ethernet; macOS utun/VPN/awdl interfaces are ignored).
 * - Netmask is respected for /24 or smaller networks; larger networks are
 *   capped to the /24 containing the local address (<=254 hosts per subnet)
 *   so automatic discovery stays fast.
 */
function planAndroidScanTargets(interfaces, options = {}) {
  const targetIp = options.targetIp ? String(options.targetIp).trim() : null;
  if (targetIp) {
    const check = validateAndroidScanTarget(targetIp);
    if (!check.ok) return { ok: false, error: check.error, targets: [], subnets: [], interfaces: [] };
    return {
      ok: true,
      targets: [check.ip],
      subnets: [{ key: check.ip, single: true, start: check.ip, end: check.ip, hosts: 1 }],
      interfaces: [],
    };
  }
  if (options.allowSubnetScan !== true) {
    return {
      ok: false,
      error: 'implicit subnet scan disabled; provide targetIp or explicit allowSubnetScan:true',
      targets: [],
      subnets: [],
      interfaces: [],
    };
  }

  const nets = interfaces || os.networkInterfaces();
  const entries = [];
  for (const [name, addrs] of Object.entries(nets || {})) {
    if (!Array.isArray(addrs)) continue;
    for (const addr of addrs) {
      if (!addr) continue;
      const family = addr.family;
      if ((family !== 'IPv4' && family !== 4) || addr.internal) continue;
      if (!isPrivateLanIPv4(addr.address)) continue;
      if (shouldSkipInterface(name)) continue;
      entries.push({ name, address: addr.address, netmask: addr.netmask });
    }
  }

  const maxHosts = Math.max(1, Number(options.maxHostsPerSubnet) || MAX_HOSTS_PER_SUBNET);
  const targets = [];
  const seenTargets = new Set();
  const subnets = [];
  const seenSubnets = new Set();
  const usedInterfaces = [];

  for (const iface of entries) {
    const localInt = ipv4ToInt(iface.address);
    if (localInt == null) continue;
    const configuredPrefix = netmaskToPrefix(iface.netmask);
    const prefix = configuredPrefix == null ? 24 : configuredPrefix;
    if (prefix >= 31) continue; // point-to-point / host-only links have no scan range

    let networkInt;
    let subnetPrefix;
    let subnetKey;
    if (prefix >= 24) {
      const mask = (0xFFFFFFFF << (32 - prefix)) >>> 0;
      networkInt = (localInt & mask) >>> 0;
      subnetPrefix = prefix;
      subnetKey = `${intToIpv4(networkInt)}/${prefix}`;
    } else {
      // Large LAN (/16 etc.): cap to the /24 containing this host.
      networkInt = (localInt & 0xFFFFFF00) >>> 0;
      subnetPrefix = 24;
      subnetKey = `${intToIpv4(networkInt)}/24`;
    }
    if (seenSubnets.has(subnetKey)) continue;
    seenSubnets.add(subnetKey);

    const size = 2 ** (32 - subnetPrefix);
    const first = networkInt + 1;
    const last = networkInt + size - 2;
    let start = first;
    let end = last;
    const total = last - first + 1;
    if (total > maxHosts) {
      const half = Math.floor(maxHosts / 2);
      start = Math.max(first, localInt - half);
      end = Math.min(last, start + maxHosts - 1);
      start = Math.max(first, end - maxHosts + 1);
    }
    subnets.push({
      key: subnetKey,
      interface: iface.name,
      localIp: iface.address,
      netmask: iface.netmask,
      prefix: subnetPrefix,
      configuredPrefix: prefix,
      start: intToIpv4(start),
      end: intToIpv4(end),
      hosts: end - start + 1,
    });
    usedInterfaces.push({ name: iface.name, ip: iface.address, netmask: iface.netmask, prefix });
    for (let n = start; n <= end; n++) {
      const ip = intToIpv4(n);
      if (seenTargets.has(ip)) continue;
      seenTargets.add(ip);
      targets.push(ip);
    }
  }

  if (targets.length === 0) {
    return {
      ok: false,
      error: 'No private LAN IPv4 interface found (Wi-Fi/Ethernet)',
      targets: [],
      subnets: [],
      interfaces: usedInterfaces,
    };
  }
  return { ok: true, targets, subnets, interfaces: usedInterfaces };
}

/**
 * Parse `adb mdns services` output and keep only connectable Android
 * services advertised by adb's mDNS bridge:
 *   - `_adb._tcp` (legacy `adb tcpip 5555`, e.g. Android TV / VIDAA)
 *   - `_adb-tls-connect._tcp` (Android 11+ Wireless Debugging, random port)
 *
 * Modern adb prints:
 *   List of discovered mdns services
 *   adb-XXXX\t_adb-tls-connect._tcp\t192.168.1.50:41235
 * Some versions embed the service type in the instance name instead:
 *   adb-XXXX._adb-tls-connect._tcp\t192.168.1.50:41235
 */
function parseAdbMdnsServices(output) {
  const out = [];
  const seen = new Set();
  for (const raw of String(output || '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (/^List of discovered/i.test(line)) continue;
    if (!/_adb(?:-tls-connect)?\._tcp\b/i.test(line)) continue;
    const m4 = line.match(/(\d{1,3}(?:\.\d{1,3}){3}):(\d{1,5})/);
    if (!m4) continue;
    const ip = m4[1];
    const port = parseInt(m4[2], 10);
    if (!isPrivateLanIPv4(ip)) continue;
    if (!validateAndroidScanTarget(ip).ok) continue;
    if (!Number.isInteger(port) || port < 1 || port > 65535) continue;
    const id = `${ip}:${port}`;
    if (seen.has(id)) continue;
    seen.add(id);
    out.push({ id, ip, port });
  }
  return out;
}

/** Run an adb command with execFile (no shell interpolation). */
function runAdbCommand(adbPath, args, timeoutMs = 5000, execFileImpl = execFile) {
  return new Promise((resolve) => {
    let settled = false;
    const finish = (r) => {
      if (settled) return;
      settled = true;
      resolve(r);
    };
    try {
      execFileImpl(adbPath, args, { timeout: timeoutMs, windowsHide: true, maxBuffer: 1024 * 1024 }, (err, stdout, stderr) => {
        const out = Buffer.isBuffer(stdout) ? stdout.toString('utf8') : String(stdout || '');
        const errOut = Buffer.isBuffer(stderr) ? stderr.toString('utf8') : String(stderr || '');
        if (err) {
          finish({
            ok: false,
            stdout: out,
            stderr: errOut,
            error: err.message || String(err),
            code: typeof err.code === 'number' ? err.code : -1,
          });
        } else {
          finish({ ok: true, stdout: out, stderr: errOut, code: 0 });
        }
      });
    } catch (e) {
      finish({ ok: false, stdout: '', stderr: '', error: e && e.message ? e.message : String(e), code: -1 });
    }
  });
}

/** Query adb's mDNS bridge. Older adb builds without mDNS fail non-fatally. */
async function discoverAdbMdnsServices(adbPath, options = {}) {
  const timeoutMs = options.timeoutMs || 4000;
  const execFileImpl = options.execFile || execFile;
  const r = await runAdbCommand(adbPath, ['mdns', 'services'], timeoutMs, execFileImpl);
  if (!r.ok) {
    return { ok: false, services: [], error: (r.stderr || r.error || 'adb mdns services failed').trim() };
  }
  return { ok: true, services: parseAdbMdnsServices(r.stdout) };
}

/** TCP connect probe returning { open, timedOut, error? }. */
function probeTcpPort(host, port, timeoutMs = 2000, netImpl = net) {
  return new Promise((resolve) => {
    const SocketCtor = (netImpl && netImpl.Socket) || net.Socket;
    const socket = new SocketCtor();
    let settled = false;
    let timer = null;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      try { socket.destroy(); } catch (e) { /* ignore */ }
      resolve(result);
    };
    timer = setTimeout(() => finish({ open: false, timedOut: true, error: 'timeout' }), timeoutMs);
    socket.once('connect', () => finish({ open: true, timedOut: false }));
    socket.once('error', (e) => finish({
      open: false,
      timedOut: false,
      error: e && e.code ? e.code : String((e && e.message) || e),
    }));
    try {
      socket.connect(port, host);
    } catch (e) {
      finish({ open: false, timedOut: false, error: (e && e.code) || (e && e.message) || String(e) });
    }
  });
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function connectAdbEndpoint(adbPath, ip, port, timeoutMs, execFileImpl) {
  const addr = `${ip}:${port}`;
  const r = await runAdbCommand(adbPath, ['connect', addr], timeoutMs, execFileImpl);
  const out = `${r.stdout || ''}\n${r.stderr || ''}`.trim();
  const lower = out.toLowerCase();
  if (/failed to authenticate/i.test(lower) || /\bunauthorized\b/i.test(lower)) {
    return { connected: false, unauthorized: true, error: out || 'unauthorized' };
  }
  if (/failed to connect|cannot connect|unable to connect|connection refused|no route to host/i.test(lower)) {
    return { connected: false, skipped: true, error: out };
  }
  if (/already connected|connected to/i.test(lower)) {
    return { connected: true, output: out };
  }
  if (r.ok) return { connected: true, output: out };
  return { connected: false, skipped: true, error: out || r.error || 'adb connect failed' };
}

/** Ask adb for the real device state (device / unauthorized / offline). */
async function getAdbDeviceState(adbPath, deviceId, execFileImpl) {
  const r = await runAdbCommand(adbPath, ['-s', deviceId, 'get-state'], 3000, execFileImpl);
  const combined = `${r.stdout || ''}\n${r.stderr || ''}`.toLowerCase();
  if (combined.includes('unauthorized')) return 'unauthorized';
  if (combined.includes('offline')) return 'offline';
  if (combined.includes('not found')) return 'missing';
  const state = (r.stdout || '').trim().split(/\s+/)[0] || '';
  if (state === 'device') return 'device';
  if (state === 'unauthorized') return 'unauthorized';
  if (state === 'offline') return 'offline';
  if (r.ok && !state) return ''; // older adb / test double without get-state output
  return 'missing';
}

async function getAdbDeviceInfo(adbPath, deviceId, execFileImpl) {
  const prop = async (key) => {
    const r = await runAdbCommand(adbPath, ['-s', deviceId, 'shell', 'getprop', key], 4000, execFileImpl);
    if (!r.ok) return null;
    const v = (r.stdout || '').trim();
    return v || null;
  };
  const [model, manufacturer, version] = await Promise.all([
    prop('ro.product.model'),
    prop('ro.product.manufacturer'),
    prop('ro.build.version.release'),
  ]);
  return { model, manufacturer, version };
}

/**
 * Full Android LAN discovery implementation (pure Node, injectable for tests).
 *
 * Options:
 *   { timeout, targetIp, port, allowSubnetScan, adbPath, interfaces,
 *     log, execFile, net, probeTcpPort, concurrency }
 */
async function scanAndroidNetworkCore(options = {}) {
  const timeout = Number(options.timeout) > 0 ? Number(options.timeout) : 3000;
  const port = Number(options.port) > 0 ? Number(options.port) : 5555;
  const allowSubnetScan = options.allowSubnetScan === true;
  const targetIp = options.targetIp || null;
  const adbPath = options.adbPath || 'adb';
  const log = typeof options.log === 'function' ? options.log : () => {};
  const execFileImpl = options.execFile || execFile;
  const netImpl = options.net || net;
  const interfaces = options.interfaces || os.networkInterfaces();
  const concurrency = Math.max(1, Number(options.concurrency) || SCAN_CONCURRENCY);
  const probe = typeof options.probeTcpPort === 'function'
    ? options.probeTcpPort
    : (ip, portNum, ms) => probeTcpPort(ip, portNum, ms, netImpl);

  const plan = planAndroidScanTargets(interfaces, { targetIp, allowSubnetScan });
  if (!plan.ok) {
    log('[AndroidScan] ' + plan.error);
    return { ok: false, error: plan.error, devices: [], scanned: 0 };
  }

  const scanTimeout = timeout;
  const scanCount = plan.targets.length;
  log(`[AndroidScan] Scanning ${scanCount} IPs across ${Math.max(1, plan.subnets.length)} subnet(s), timeout=${scanTimeout}ms, port=${port}`);

  // Start mDNS discovery in parallel with the TCP sweep: `adb mdns services`
  // is a fast local query (~10-20ms) while the /24 TCP scan waits on timeouts.
  // Explicit single-target scans stay strictly single-target (no mDNS).
  const mdnsPromise = targetIp
    ? Promise.resolve({ ok: true, services: [] })
    : discoverAdbMdnsServices(adbPath, {
        timeoutMs: Math.min(Math.max(timeout, 1500), 5000),
        execFile: execFileImpl,
      });

  const open = [];
  let timeouts = 0;
  for (let batch = 0; batch < plan.targets.length; batch += concurrency) {
    const slice = plan.targets.slice(batch, batch + concurrency);
    const batchResults = await Promise.all(slice.map(async (ip) => {
      const raw = await probe(ip, port, scanTimeout);
      if (typeof raw === 'boolean') return { ip, open: raw, timedOut: false };
      return { ip, open: !!(raw && raw.open), timedOut: !!(raw && raw.timedOut) };
    }));
    for (const r of batchResults) {
      if (r.open) open.push(r.ip);
      else if (r.timedOut) timeouts++;
    }
  }
  log(`[AndroidScan] Found ${open.length} IPs with port ${port} open`);

  // Collect mDNS results (Android 11+ Wireless Debugging random ports and
  // legacy `_adb._tcp` services).
  let mdnsServices = [];
  if (!targetIp) {
    const mdns = await mdnsPromise;
    if (mdns.ok) mdnsServices = mdns.services;
    else log('[AndroidScan] mdns discovery unavailable: ' + mdns.error);
  }
  log(`[AndroidScan] mDNS discovered ${mdnsServices.length} adb service(s)`);

  const candidates = [];
  const seenCandidates = new Set();
  for (const ip of open) {
    const id = `${ip}:${port}`;
    if (seenCandidates.has(id)) continue;
    seenCandidates.add(id);
    candidates.push({ ip, port, source: 'tcp' });
  }
  for (const svc of mdnsServices) {
    if (seenCandidates.has(svc.id)) continue;
    seenCandidates.add(svc.id);
    candidates.push({ ip: svc.ip, port: svc.port, source: 'mdns' });
  }

  const results = [];
  const connectTimeout = Math.max(timeout, 4000);
  for (const c of candidates) {
    const addr = `${c.ip}:${c.port}`;
    const conn = await connectAdbEndpoint(adbPath, c.ip, c.port, connectTimeout, execFileImpl);
    if (conn.unauthorized) {
      results.push({
        id: addr,
        ip: c.ip,
        port: c.port,
        type: 'network',
        status: 'unauthorized',
        error: conn.error || '设备未授权：请在设备上允许调试',
        source: c.source,
      });
      continue;
    }
    if (!conn.connected) {
      log(`[AndroidScan] Skipped ${addr} - ${conn.error || 'connection failed'}`);
      continue;
    }
    let state = await getAdbDeviceState(adbPath, addr, execFileImpl);
    if (state === 'missing' || state === '') {
      await delay(200);
      state = await getAdbDeviceState(adbPath, addr, execFileImpl);
    }
    if (state === 'unauthorized') {
      results.push({
        id: addr,
        ip: c.ip,
        port: c.port,
        type: 'network',
        status: 'unauthorized',
        error: '设备未授权：请在设备上允许调试',
        source: c.source,
      });
      continue;
    }
    if (state === 'offline') {
      log(`[AndroidScan] Skipped ${addr} - device offline`);
      continue;
    }
    if (state === 'missing') {
      log(`[AndroidScan] Skipped ${addr} - device not listed after connect`);
      continue;
    }
    const info = await getAdbDeviceInfo(adbPath, addr, execFileImpl);
    results.push({
      id: addr,
      ip: c.ip,
      port: c.port,
      type: 'network',
      status: 'discovered',
      ...info,
      source: c.source,
    });
  }

  let hint = '';
  if (results.length === 0 && open.length === 0 && mdnsServices.length === 0 && scanCount > 0) {
    if (timeouts >= Math.ceil(scanCount * 0.9)) {
      hint = '局域网探测大量超时：若局域网确有设备，请检查 macOS 系统设置 → 隐私与安全性 → 本地网络 是否已允许 SeeleLink，并确认设备与电脑在同一网段、防火墙已放行。';
    }
  }

  log(`[AndroidScan] ${results.length} devices discovered`);
  return {
    ok: true,
    devices: results,
    scanned: scanCount,
    openPorts: open.length,
    mdnsServices: mdnsServices.length,
    timeouts,
    interfaces: plan.interfaces,
    hint,
  };
}

module.exports = {
  findLocalIpForTarget,
  validateAndroidScanTarget,
  isPrivateLanIPv4,
  netmaskToPrefix,
  planAndroidScanTargets,
  parseAdbMdnsServices,
  discoverAdbMdnsServices,
  probeTcpPort,
  scanAndroidNetworkCore,
};
