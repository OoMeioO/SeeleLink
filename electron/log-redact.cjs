/**
 * Redaction helpers for MCP tool-call logging.
 *
 * MCP tools such as `mcp_api_set_config` and `web_bridge_set_token` accept a
 * token argument. The tool-call logger must never write that value to
 * electron.log/debug.log or stdout. This module is pure (no Electron imports)
 * so the redaction can be unit-tested with a capturing logger.
 */

const SENSITIVE_KEY_RE = /^(token|password|passwd|secret|authorization|api[_-]?key|access[_-]?token|refresh[_-]?token|private[_-]?key)$/i;

function redact(value, seen = new WeakSet()) {
  if (Array.isArray(value)) {
    if (seen.has(value)) return '[Circular]';
    seen.add(value);
    return value.map((v) => redact(v, seen));
  }
  if (value && typeof value === 'object') {
    if (seen.has(value)) return '[Circular]';
    seen.add(value);
    const out = {};
    for (const [key, val] of Object.entries(value)) {
      out[key] = SENSITIVE_KEY_RE.test(key) ? '***' : redact(val, seen);
    }
    return out;
  }
  return value;
}

/** Deep-redact token/password-like keys in MCP tool arguments. */
function redactMcpArgs(args) {
  return redact(args);
}

/** JSON string suitable for the tool-call log line (never contains secrets). */
function formatMcpToolCall(name, args) {
  try {
    return JSON.stringify(redactMcpArgs(args));
  } catch (e) {
    return '[unserializable args]';
  }
}

/**
 * Log an MCP tool call through the provided logger. The logger is injectable
 * so tests can capture the exact output and assert no token appears.
 */
function logMcpToolCall(logger, name, args) {
  logger('MCP tool call:', name, formatMcpToolCall(name, args));
}

module.exports = {
  SENSITIVE_KEY_RE,
  redactMcpArgs,
  formatMcpToolCall,
  logMcpToolCall,
};