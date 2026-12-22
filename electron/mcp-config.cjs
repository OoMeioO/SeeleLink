/**
 * MCP server config validation and Copy Config snippet builder.
 *
 * Shared by the main-process IPC/WebBridge handlers so Copy Config mirrors the
 * exact preconditions `startMcpServer()` enforces. Kept in a standalone CJS
 * module (no Electron imports) so it can be unit-tested without launching the
 * app. The token is only embedded in the returned JSON on explicit user action;
 * callers must never log the result.
 */
const net = require('net');

const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost', '::1', '[::1]']);

function isLoopbackMcpHost(host) {
  return LOOPBACK_HOSTS.has(String(host || '').trim().toLowerCase());
}

/** Validate a hostname / IPv4 / IPv6 literal without scheme or path. */
function isValidMcpHost(host) {
  const h = String(host || '').trim();
  if (!h) return false;
  if (h.includes('://') || /[\/\\?#@\s]/.test(h)) return false;
  if (h.startsWith('[') && h.endsWith(']')) {
    return net.isIP(h.slice(1, -1)) === 6;
  }
  if (net.isIP(h)) return true;
  // Dotted-numeric hosts must be valid IPv4; do not fall back to a DNS lookup
  // for values like 01.2.3.4 or 256.1.1.1 that net.isIP rejects.
  if (/^[0-9.]+$/.test(h) && h.includes('.')) return false;
  // DNS hostname (labels 1-63 chars, total <= 253).
  return /^(?=.{1,253}$)([A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)(\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*$/.test(h);
}

function isValidMcpPort(port) {
  const n = Number(port);
  return Number.isInteger(n) && n >= 1 && n <= 65535;
}

/** Mirror the preconditions enforced by startMcpServer(). */
function validateMcpServerConfig(cfg) {
  if (!cfg || !cfg.enabled) return { ok: false, error: 'MCP Server 未启用' };
  if (!isValidMcpHost(cfg.host)) return { ok: false, error: 'Host 无效' };
  if (!isValidMcpPort(cfg.port)) return { ok: false, error: 'Port 必须是 1-65535 的整数' };
  if (!isLoopbackMcpHost(cfg.host) && !cfg.token) {
    return { ok: false, error: '非回环 Host 必须配置 token' };
  }
  return { ok: true, error: null };
}

/**
 * CORS / browser Origin policy for the MCP HTTP server.
 *
 * Non-browser clients (no Origin header) are allowed. Browser origins are
 * restricted to explicit allowedOrigins, or — when allowedOrigins is empty —
 * loopback origins ONLY while the server itself is bound to a loopback host.
 * (Previously main.cjs referenced an undefined `isLoopbackHost` here, throwing
 * ReferenceError on browser requests with an Origin header.)
 */
function isMcpOriginAllowed(cfg, origin) {
  const originStr = origin || '';
  if (!originStr) return true;
  const allowedOrigins = Array.isArray(cfg && cfg.allowedOrigins) ? cfg.allowedOrigins : [];
  if (allowedOrigins.includes('*')) return true;
  if (allowedOrigins.includes(originStr)) return true;
  const loopbackOrigin = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(originStr);
  return allowedOrigins.length === 0 && isLoopbackMcpHost(cfg && cfg.host) && loopbackOrigin;
}

function buildMcpCopyConfig(cfg) {
  const host = String(cfg.host || '').trim();
  const urlHost = host.includes(':') && !host.startsWith('[') ? `[${host}]` : host;
  const url = `http://${urlHost}:${Number(cfg.port)}/mcp`;
  const server = { url };
  if (cfg.token) server.headers = { Authorization: `Bearer ${cfg.token}` };
  return {
    json: JSON.stringify({ mcpServers: { SeeleLink: server } }, null, 2),
    url,
    server,
  };
}

module.exports = {
  isLoopbackMcpHost,
  isValidMcpHost,
  isValidMcpPort,
  validateMcpServerConfig,
  isMcpOriginAllowed,
  buildMcpCopyConfig,
};