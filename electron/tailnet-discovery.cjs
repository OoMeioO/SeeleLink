/**
 * Tailnet discovery provider (manual + optional local `tailscale status --json`).
 *
 * Never scans the network and never auto-connects: it only returns candidate
 * peer metadata for a user to pick and pair explicitly. UDP/mDNS broadcast is
 * intentionally not used (tailnet does not forward multicast/broadcast).
 *
 * `tailscale status --json` is executed with execFile (argv, no shell), a
 * bounded timeout and output size. CLI missing / not logged in / malformed JSON
 * all return { ok:false, reason, peers:[] } so callers fall back to manual input.
 *
 * Pure CJS (injectable execFile) for unit tests.
 */
'use strict';

const { execFile: defaultExecFile } = require('child_process');
const { validateTailnetTarget } = require('./tailnet-policy.cjs');
const { redactText } = require('./log-redact.cjs');

const DEFAULT_TIMEOUT_MS = 3000;
const MAX_STATUS_BYTES = 1024 * 1024;

function cleanString(value, maxLen = 256) {
  if (typeof value !== 'string') return '';
  return value.replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, maxLen);
}

function normalizeDnsName(value) {
  const raw = cleanString(value, 253).replace(/\.$/, '').toLowerCase();
  if (!raw) return '';
  const check = validateTailnetTarget(raw, 9400, { allowlist: [], requirePaired: false });
  return check.allowed && check.kind === 'magicdns' ? check.host : '';
}

function collectTailscaleIps(entry) {
  const out = [];
  const raw = Array.isArray(entry && entry.TailscaleIPs) ? entry.TailscaleIPs : [];
  for (const ip of raw) {
    if (typeof ip !== 'string') continue;
    const trimmed = ip.trim();
    if (!trimmed) continue;
    const check = validateTailnetTarget(trimmed, 9400, { allowlist: [], requirePaired: false });
    if (check.allowed && (check.kind === 'tailnet-ipv4' || check.kind === 'tailnet-ipv6')) {
      if (!out.includes(check.host)) out.push(check.host);
    }
  }
  return out.slice(0, 8);
}

function parsePeerEntry(key, entry) {
  if (!entry || typeof entry !== 'object') return null;
  const hostname = cleanString(entry.HostName || entry.Hostname || '', 128);
  const dnsName = normalizeDnsName(entry.DNSName || '');
  const ips = collectTailscaleIps(entry);
  if (!hostname && !dnsName && ips.length === 0) return null;
  const hosts = [];
  if (dnsName) hosts.push(dnsName);
  for (const ip of ips) if (!hosts.includes(ip)) hosts.push(ip);
  if (hosts.length === 0) return null;
  const tags = Array.isArray(entry.Tags)
    ? entry.Tags.map((t) => cleanString(String(t || ''), 128)).filter(Boolean).slice(0, 16)
    : [];
  return {
    id: cleanString(String(key || ''), 128) || dnsName || ips[0] || hostname,
    hostname,
    dnsName,
    ips,
    hosts,
    online: entry.Online === true,
    os: cleanString(entry.OS || '', 64),
    tags,
  };
}

/**
 * Parse `tailscale status --json` output. No side effects.
 * Returns { ok:true, backendState, running, magicDnsSuffix, self, peers } or
 * { ok:false, reason, peers:[] }.
 */
function parseTailscaleStatus(input) {
  let doc = input;
  if (typeof input === 'string') {
    try {
      doc = JSON.parse(input);
    } catch (e) {
      return { ok: false, reason: 'invalid-json', error: 'tailscale status output is not valid JSON', peers: [] };
    }
  }
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) {
    return { ok: false, reason: 'invalid-status', error: 'tailscale status payload is invalid', peers: [] };
  }
  const backendState = cleanString(doc.BackendState || '', 64);
  const running = backendState === 'Running';
  const magicDnsSuffix = normalizeDnsName(doc.MagicDNSSuffix || '');
  const self = parsePeerEntry('self', doc.Self);
  if (self) self.self = true;
  const rawPeers = doc.Peer && typeof doc.Peer === 'object' ? doc.Peer : {};
  const peers = [];
  for (const [key, entry] of Object.entries(rawPeers)) {
    const parsed = parsePeerEntry(key, entry);
    if (parsed) peers.push(parsed);
  }
  // Online peers first; stable order by hostname.
  peers.sort((a, b) => {
    if (a.online !== b.online) return a.online ? -1 : 1;
    return (a.hostname || a.dnsName || '').localeCompare(b.hostname || b.dnsName || '');
  });
  return {
    ok: true,
    source: 'tailscale-status',
    backendState: backendState || 'Unknown',
    running,
    magicDnsSuffix: magicDnsSuffix || null,
    self: self || null,
    peers,
  };
}

/**
 * Run local `tailscale status --json` read-only. Injectable execFile for tests.
 */
function discoverTailnetPeers(options = {}) {
  const execFileFn = typeof options.execFile === 'function' ? options.execFile : defaultExecFile;
  const command = typeof options.command === 'string' && options.command ? options.command : 'tailscale';
  const timeoutMs = Number(options.timeoutMs) > 0 ? Number(options.timeoutMs) : DEFAULT_TIMEOUT_MS;
  const maxBuffer = Number(options.maxBuffer) > 0 ? Math.min(Number(options.maxBuffer), MAX_STATUS_BYTES) : MAX_STATUS_BYTES;
  return new Promise((resolve) => {
    let settled = false;
    const finish = (result) => {
      if (settled) return;
      settled = true;
      resolve(result);
    };
    try {
      execFileFn(command, ['status', '--json'], { timeout: timeoutMs, maxBuffer, windowsHide: true }, (err, stdout) => {
        if (err) {
          const code = err.code || '';
          if (code === 'ENOENT' || code === 'EACCES') {
            finish({ ok: false, reason: 'tailscale-unavailable', error: 'tailscale CLI not available', peers: [] });
            return;
          }
          if (err.killed || code === 'ETIMEDOUT') {
            finish({ ok: false, reason: 'tailscale-timeout', error: 'tailscale status timed out', peers: [] });
            return;
          }
          const msg = redactText(String(err.message || 'tailscale status failed'));
          finish({ ok: false, reason: 'tailscale-error', error: msg, peers: [] });
          return;
        }
        if (Buffer.byteLength(String(stdout || ''), 'utf8') > maxBuffer) {
          finish({ ok: false, reason: 'output-too-large', error: 'tailscale status output too large', peers: [] });
          return;
        }
        finish(parseTailscaleStatus(String(stdout || '')));
      });
    } catch (e) {
      finish({
        ok: false,
        reason: 'tailscale-error',
        error: redactText(String((e && e.message) || 'tailscale status failed')),
        peers: [],
      });
    }
  });
}

module.exports = {
  DEFAULT_TIMEOUT_MS,
  MAX_STATUS_BYTES,
  parseTailscaleStatus,
  discoverTailnetPeers,
};
