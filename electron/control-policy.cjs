/**
 * Control-plane exposure and per-action authorization policy (C-01 / F-01).
 *
 * Pure CJS (no Electron imports) so every rule can be unit-tested without
 * launching the app. main.cjs uses these helpers for:
 *   - default bind addresses (WebBridge / Control API / MCP)
 *   - explicit opt-in + strong-token requirements for non-loopback binds
 *   - per-action deny lists and connection ownership checks on WebBridge
 *   - local-only high-risk actions (serial:release) across channels
 */
'use strict';

const net = require('net');
const crypto = require('crypto');

const MIN_WEB_BRIDGE_TOKEN_LENGTH = 8;
const MIN_REMOTE_WEB_BRIDGE_TOKEN_LENGTH = 24;

// Defaults live here (not only inline in main.cjs) so tests can assert the
// security posture: WebBridge/Control API loopback-only, MCP disabled.
const DEFAULT_CONTROL_API_CONFIG = { enabled: true, host: '127.0.0.1', port: 9380 };
const DEFAULT_MCP_CONFIG = { enabled: false, host: '127.0.0.1', port: 9381, token: null };
const DEFAULT_WEB_BRIDGE_CONFIG = { enabled: true, host: '127.0.0.1', port: 9382, allowRemote: false };
// F0-09: default to paired/verified tailnet peers only; tailnet IP/MagicDNS
// without an explicit peer/allowlist entry is rejected until configured.
const DEFAULT_NET_SERIAL_CONFIG = { allowlist: [], requirePaired: true, peers: [] };

const LOOPBACK_NAMES = new Set(['localhost', 'ip6-localhost', 'localhost.localdomain']);

function stripBrackets(host) {
  const h = String(host || '').trim();
  if (h.startsWith('[') && h.endsWith(']')) return h.slice(1, -1);
  return h;
}

/** True for 127.0.0.0/8, ::1, localhost and bracketed [::1]. */
function isLoopbackHost(host) {
  const raw = String(host || '').trim().toLowerCase();
  if (!raw) return false;
  if (LOOPBACK_NAMES.has(raw)) return true;
  const bare = stripBrackets(raw);
  const family = net.isIP(bare);
  if (family === 4) return bare.split('.')[0] === '127';
  if (family === 6) {
    return bare === '::1' || bare === '0:0:0:0:0:0:0:1';
  }
  return false;
}

/** True for loopback socket remoteAddress values (including IPv4-mapped IPv6). */
function isLoopbackAddress(remoteAddress) {
  const raw = String(remoteAddress || '').trim().toLowerCase();
  if (!raw) return false;
  if (LOOPBACK_NAMES.has(raw)) return true;
  let addr = raw;
  if (addr.startsWith('::ffff:')) addr = addr.slice('::ffff:'.length);
  if (addr.startsWith('[') && addr.endsWith(']')) addr = addr.slice(1, -1);
  const family = net.isIP(addr);
  if (family === 4) return addr.split('.')[0] === '127';
  if (family === 6) return addr === '::1' || addr === '0:0:0:0:0:0:0:1';
  return false;
}

function isValidBindPort(port) {
  const n = Number(port);
  return Number.isInteger(n) && n >= 1 && n <= 65535;
}

/** Constant-time string comparison (R2-08) using SHA-256 digests. */
function timingSafeEqualString(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const ha = crypto.createHash('sha256').update(a, 'utf8').digest();
  const hb = crypto.createHash('sha256').update(b, 'utf8').digest();
  return crypto.timingSafeEqual(ha, hb) && a.length === b.length;
}

/**
 * Strict boolean option parser for YAML config values (R2-06): accepts real
 * booleans and explicit "true"/"false" strings; anything else falls back to
 * the safe default instead of silently treating a string as false.
 */
function parseBoolOption(value, defaultValue = false) {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'string') {
    const v = value.trim().toLowerCase();
    if (v === 'true') return true;
    if (v === 'false') return false;
  }
  return defaultValue;
}

function isStrongWebBridgeToken(token, minLength = MIN_REMOTE_WEB_BRIDGE_TOKEN_LENGTH) {
  if (typeof token !== 'string') return false;
  const trimmed = token.trim();
  if (trimmed.length < minLength) return false;
  if (token !== trimmed) return false;
  // Reject obvious placeholder/whitespace-only tokens.
  if (/^\s+$/.test(token)) return false;
  return true;
}

/**
 * Decide whether WebBridge may bind to cfg.host.
 * Loopback is always allowed. Non-loopback requires BOTH:
 *   - explicit opt-in: cfg.allowRemote === true or env SEELELINK_ALLOW_REMOTE_WEBBRIDGE=1
 *   - a strong token (>= 24 chars)
 * TLS is optional but recommended; cfg.tls {cert, key} enables wss://.
 */
function validateWebBridgeBindConfig(cfg = {}, env = process.env) {
  const host = (cfg.host === undefined || cfg.host === null || cfg.host === '')
    ? DEFAULT_WEB_BRIDGE_CONFIG.host
    : String(cfg.host).trim();
  const port = cfg.port === undefined || cfg.port === null ? DEFAULT_WEB_BRIDGE_CONFIG.port : cfg.port;
  if (!host) return { allowed: false, host, port, remote: false, error: 'WebBridge host is empty' };
  if (!isValidBindPort(port)) {
    return { allowed: false, host, port, remote: !isLoopbackHost(host), error: 'WebBridge port must be an integer 1-65535' };
  }
  const loopback = isLoopbackHost(host);
  const tls = !!(cfg.tls && typeof cfg.tls.cert === 'string' && typeof cfg.tls.key === 'string' && cfg.tls.cert && cfg.tls.key);
  if (loopback) {
    return { allowed: true, host, port: Number(port), remote: false, tls, error: null };
  }
  const envOptIn = !!(env && env.SEELELINK_ALLOW_REMOTE_WEBBRIDGE === '1');
  const cfgOptIn = cfg.allowRemote === true;
  if (!envOptIn && !cfgOptIn) {
    return {
      allowed: false,
      host,
      port: Number(port),
      remote: true,
      tls,
      error: 'WebBridge refuses non-loopback bind without explicit opt-in (set webBridge.allowRemote=true or SEELELINK_ALLOW_REMOTE_WEBBRIDGE=1)',
    };
  }
  if (!isStrongWebBridgeToken(cfg.token)) {
    return {
      allowed: false,
      host,
      port: Number(port),
      remote: true,
      tls,
      error: `WebBridge non-loopback bind requires a strong token (>= ${MIN_REMOTE_WEB_BRIDGE_TOKEN_LENGTH} chars)`,
    };
  }
  return { allowed: true, host, port: Number(port), remote: true, tls, error: null };
}

/**
 * Control API has no authentication. It stays loopback-only unless the
 * operator explicitly sets SEELELINK_ALLOW_REMOTE_CONTROL=1.
 */
function validateControlApiBindConfig(cfg = {}, env = process.env) {
  const host = (cfg.host === undefined || cfg.host === null || cfg.host === '')
    ? DEFAULT_CONTROL_API_CONFIG.host
    : String(cfg.host).trim();
  const port = cfg.port === undefined || cfg.port === null ? DEFAULT_CONTROL_API_CONFIG.port : cfg.port;
  if (!host) return { allowed: false, host, port, remote: false, error: 'Control API host is empty' };
  if (!isValidBindPort(port)) {
    return { allowed: false, host, port, remote: !isLoopbackHost(host), error: 'Control API port must be an integer 1-65535' };
  }
  const loopback = isLoopbackHost(host);
  if (loopback) {
    return { allowed: true, host, port: Number(port), remote: false, unauthenticated: true, error: null };
  }
  if (!(env && env.SEELELINK_ALLOW_REMOTE_CONTROL === '1')) {
    return {
      allowed: false,
      host,
      port: Number(port),
      remote: true,
      unauthenticated: true,
      error: 'Control API refuses non-loopback bind without SEELELINK_ALLOW_REMOTE_CONTROL=1 (Control API has no authentication)',
    };
  }
  return { allowed: true, host, port: Number(port), remote: true, unauthenticated: true, error: null };
}

// ── Per-action policy ──────────────────────────────────────────────────────

// High-risk actions that must never be reachable through the token-gated
// remote WebBridge path by default. They remain available to the local
// desktop/Control API/CLI.
const WEB_BRIDGE_DENIED_ACTIONS = new Set([
  'quit',
  'app:quit',
  'window:eval',
  'plugin:uninstall',
  'serial:release',
  'serial:detectBaud',
  // Tailnet peer pairing / local tailscale status are local-only trust ops.
  'netSerial:pair',
  'netSerial:unpair',
  'netSerial:discover',
  // F0-02 / R2-07: MCP secret reveal / config mutation / restart stay local-IPC
  // only. Read-only config queries (no token) are allowed for browser settings.
  'mcpApi:getCopyConfig',
  'mcpApi:setConfig',
  'mcpApi:restart',
]);

// Read-only, non-secret MCP config actions that browser settings may call.
const WEB_BRIDGE_ALLOWED_MCP_READONLY = new Set([
  'mcpApi:getConfig',
]);

// Actions restricted to local callers on every channel.
const LOCAL_ONLY_ACTIONS = new Set([
  'serial:release',
  'netSerial:pair',
  'netSerial:unpair',
  'netSerial:discover',
]);

// Actions that operate on an existing connection and therefore require the
// WebBridge client to own that connId.
const CONNECTION_SCOPED_ACTIONS = new Set([
  'serial:disconnect',
  'serial:execute',
  'serial:send',
  'terminal:output',
  'cmd:disconnect',
  'cmd:execute',
  'cmd:resize',
  'ps:disconnect',
  'ps:execute',
  'ps:resize',
  'ssh:disconnect',
  'ssh:execute',
  'ssh:resize',
  'ws:disconnect',
  'ws:send',
  // R2-05: FTP and Android connection-scoped actions also require ownership.
  'ftp:list',
  'ftp:pwd',
  'ftp:cwd',
  'ftp:mkdir',
  'ftp:delete',
  'ftp:upload',
  'ftp:download',
  'ftp:cancel',
  'ftp:disconnect',
  'android:disconnect',
  'android:screenshot',
  'android:hierarchy',
  'android:pageinfo',
  'android:tap',
  'android:swipe',
  'android:text',
  'android:key',
  'android:stream:start',
  'android:stream:stop',
  'android:stream:status',
  'android:stream:bootstrap',
  'android:stream:control',
]);

function isWebBridgeActionDenied(action) {
  const act = String(action || '');
  if (WEB_BRIDGE_DENIED_ACTIONS.has(act)) return true;
  // Deny future/unknown mcpApi:* actions over WebBridge except explicit
  // read-only, non-secret config queries.
  if (act.startsWith('mcpApi:')) return !WEB_BRIDGE_ALLOWED_MCP_READONLY.has(act);
  return false;
}

function isLocalOnlyAction(action) {
  return LOCAL_ONLY_ACTIONS.has(String(action || ''));
}

function actionRequiresOwnership(action) {
  return CONNECTION_SCOPED_ACTIONS.has(String(action || ''));
}

/** Extract the connId from either object payloads or positional control args. */
function extractConnId(action, payload) {
  if (Array.isArray(payload)) {
    const first = payload[0];
    if (first && typeof first === 'object') return first.connId || first.id || first.deviceId || null;
    if (typeof first === 'string') return first;
    return null;
  }
  if (payload && typeof payload === 'object') return payload.connId || payload.id || payload.deviceId || null;
  if (typeof payload === 'string') return payload;
  return null;
}

/**
 * Authorize a WebBridge invoke. Checks deny list (action or legacy data.cmd),
 * local-only rules, and per-connection ownership.
 */
/**
 * Check whether a WebBridge client may claim a connId for a new connection:
 * another client's connId is forbidden, and an already-active connId must not
 * be overwritten (F0-10).
 */
function canClaimConnection({ connId, clientId, ownedByClient, activeConnections } = {}) {
  if (!connId) return { allowed: false, error: 'connId required' };
  const owner = ownedByClient && typeof ownedByClient.get === 'function'
    ? ownedByClient.get(connId)
    : undefined;
  if (owner !== undefined && owner !== clientId) {
    return { allowed: false, error: 'connection already owned by another client: ' + connId };
  }
  if (activeConnections && typeof activeConnections.has === 'function' && activeConnections.has(connId)) {
    return { allowed: false, error: 'connection already exists: ' + connId };
  }
  return { allowed: true, error: null };
}

/**
 * Atomically reserve a connId for a WebBridge client (R2-05 / R4): the check
 * and the ownership write happen synchronously, so two concurrent async
 * connect attempts cannot both pass. `allowSameOwner` is false by default so
 * an in-flight reservation (owner already written) also rejects duplicate
 * connects by the same client. Callers must release/rollback the entry when
 * the async connect fails.
 */
function claimConnection({ connId, clientId, ownedByClient, activeConnections, allowSameOwner = false } = {}) {
  if (!connId) return { allowed: false, error: 'connId required' };
  if (!clientId) return { allowed: false, error: 'clientId required' };
  if (!ownedByClient || typeof ownedByClient.get !== 'function' || typeof ownedByClient.set !== 'function') {
    return { allowed: false, error: 'ownership map unavailable' };
  }
  const owner = ownedByClient.get(connId);
  if (owner !== undefined && (!allowSameOwner || owner !== clientId)) {
    return {
      allowed: false,
      error: owner === clientId
        ? 'connection already claimed: ' + connId
        : 'connection already owned by another client: ' + connId,
    };
  }
  if (activeConnections && typeof activeConnections.has === 'function' && activeConnections.has(connId)) {
    return { allowed: false, error: 'connection already exists: ' + connId };
  }
  ownedByClient.set(connId, clientId);
  return { allowed: true, error: null };
}

/**
 * R5: release a claimed connId only if this exact attempt token still owns it.
 * A stale async connect/rollback (old token or different owner) is a no-op, so
 * it cannot clear a newer client's ownership or attempt reservation.
 */
function releaseClaimIfCurrent({ connId, clientId, token, ownedByClient, attempts } = {}) {
  if (!connId || !ownedByClient
      || typeof ownedByClient.get !== 'function'
      || typeof ownedByClient.delete !== 'function') {
    return { released: false, reason: 'invalid' };
  }
  const attempt = attempts && typeof attempts.get === 'function' ? attempts.get(connId) : undefined;
  const ownsAttempt = !!attempt && attempt.token === token && attempt.clientId === clientId;
  if (ownsAttempt && attempts && typeof attempts.delete === 'function') attempts.delete(connId);
  const owner = ownedByClient.get(connId);
  if (owner !== clientId) return { released: false, reason: 'owner-changed' };
  if (attempt && !ownsAttempt) return { released: false, reason: 'stale-token' };
  ownedByClient.delete(connId);
  return { released: true, reason: null };
}

function authorizeWebBridgeInvoke({ action, cmd, data, clientId, ownedByClient } = {}) {
  const act = String(action || '');
  const legacyCmd = cmd === undefined || cmd === null ? '' : String(cmd);
  if (isWebBridgeActionDenied(act)) {
    return { allowed: false, error: 'command denied over WebBridge: ' + act };
  }
  if (legacyCmd && isWebBridgeActionDenied(legacyCmd)) {
    return { allowed: false, error: 'command denied over WebBridge: ' + legacyCmd };
  }
  if (isLocalOnlyAction(act) || (legacyCmd && isLocalOnlyAction(legacyCmd))) {
    return { allowed: false, error: 'command is local-only: ' + (isLocalOnlyAction(act) ? act : legacyCmd) };
  }
  if (actionRequiresOwnership(act)) {
    const connId = extractConnId(act, data);
    if (!connId) return { allowed: false, error: 'connId required for ' + act };
    const owner = ownedByClient && typeof ownedByClient.get === 'function'
      ? ownedByClient.get(connId)
      : undefined;
    if (!clientId || owner !== clientId) {
      return { allowed: false, error: 'connection not owned by this client: ' + connId };
    }
  }
  return { allowed: true, error: null };
}

/**
 * Authorize a handleControlCommand call. WebBridge uses the richer
 * authorizeWebBridgeInvoke above, but the shared handler also enforces the
 * local-only / ownership rules so direct callers cannot bypass them.
 */
function authorizeControlAction({ action, channel = 'tcp', remote = false, data, clientId, ownedByClient } = {}) {
  const act = String(action || '');
  if (channel === 'webbridge') {
    return authorizeWebBridgeInvoke({ action: act, data, clientId, ownedByClient });
  }
  if (isLocalOnlyAction(act)) {
    if (channel === 'mcp' || (channel === 'tcp' && remote)) {
      return { allowed: false, error: 'command is local-only: ' + act };
    }
  }
  return { allowed: true, error: null };
}

module.exports = {
  MIN_WEB_BRIDGE_TOKEN_LENGTH,
  MIN_REMOTE_WEB_BRIDGE_TOKEN_LENGTH,
  DEFAULT_CONTROL_API_CONFIG,
  DEFAULT_MCP_CONFIG,
  DEFAULT_WEB_BRIDGE_CONFIG,
  DEFAULT_NET_SERIAL_CONFIG,
  WEB_BRIDGE_DENIED_ACTIONS,
  WEB_BRIDGE_ALLOWED_MCP_READONLY,
  LOCAL_ONLY_ACTIONS,
  CONNECTION_SCOPED_ACTIONS,
  isLoopbackHost,
  isLoopbackAddress,
  isValidBindPort,
  isStrongWebBridgeToken,
  timingSafeEqualString,
  parseBoolOption,
  validateWebBridgeBindConfig,
  validateControlApiBindConfig,
  isWebBridgeActionDenied,
  isLocalOnlyAction,
  actionRequiresOwnership,
  extractConnId,
  canClaimConnection,
  claimConnection,
  releaseClaimIfCurrent,
  authorizeWebBridgeInvoke,
  authorizeControlAction,
};
