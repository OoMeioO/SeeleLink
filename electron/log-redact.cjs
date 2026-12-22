/**
 * Log redaction helpers (D-01 / D-02).
 *
 * The log sink (main.cjs `log()`), MCP tool-call logger, session transcript
 * formatter and managed log capture all use this module so secrets never
 * reach electron.log / debug.log / session logs / stdout.
 *
 * Pure CJS (no Electron imports) for unit tests.
 */

// Key names whose values must never be logged. Payload-like keys cover serial/
// terminal/command payloads (F0-05: command/cmd/text/script/query included).
const SENSITIVE_KEY_RE = /^(token|password|passwd|passphrase|secret|authorization|proxy[_-]?authorization|api[_-]?key|apikey|access[_-]?token|refresh[_-]?token|private[_-]?key|privatekey|cookie|set[_-]?cookie|credential|credentials|devicetoken|device[_-]?token|data|payload|transcript|command|cmd|text|script|query|input|stdin|args|body|content|message)$/i;

const REDACTED = '***';

function redact(value, seen = new WeakSet(), depth = 0) {
  if (Array.isArray(value)) {
    if (seen.has(value)) return '[Circular]';
    seen.add(value);
    return value.map((v) => redact(v, seen, depth));
  }
  if (value && typeof value === 'object') {
    if (seen.has(value)) return '[Circular]';
    seen.add(value);
    const out = {};
    for (const [key, val] of Object.entries(value)) {
      out[key] = SENSITIVE_KEY_RE.test(key) ? REDACTED : redact(val, seen, depth);
    }
    return out;
  }
  if (typeof value === 'string') return redactText(value, depth + 1);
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
 * Redact secrets from free-form text (log lines, error messages, session
 * transcripts). Handles:
 *   - PEM private key blocks
 *   - URL userinfo (scheme://user:pass@host)
 *   - sensitive URL query/fragment params (?token=...&, #token=...)
 *   - Authorization: Bearer/Basic headers and bare Bearer tokens
 *   - JSON / key=value / key: value pairs for token/password/secret/etc.
 */
function redactText(input, depth = 0) {
  if (input === undefined || input === null) return input;
  let s = typeof input === 'string' ? input : String(input);

  // 0) Structured JSON: parse and recursively redact keys/values. This is
  //    immune to escaped quotes and nested JSON strings (R2-01).
  if (depth < 8) {
    const trimmed = s.trim();
    if (trimmed.length > 1 && ((trimmed.startsWith('{') && trimmed.endsWith('}')) || (trimmed.startsWith('[') && trimmed.endsWith(']')))) {
      try {
        const parsed = JSON.parse(trimmed);
        if (parsed && typeof parsed === 'object') {
          return JSON.stringify(redact(parsed, new WeakSet(), depth + 1));
        }
      } catch (e) { /* not pure JSON: fall through to text patterns */ }
    }
  }

  // 1) PEM private key blocks (RSA/EC/OPENSSH/PKCS8/etc.)
  s = s.replace(/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g, '[REDACTED_PRIVATE_KEY]');

  // 2) URL userinfo: scheme://user:pass@host -> scheme://***:***@host
  s = s.replace(/(\b[a-z][a-z0-9+.-]*:\/\/)([^\s/@:]+):([^\s/@]+)@/gi, '$1***:***@');
  // scheme://token@host -> scheme://***@host (avoid matching already-redacted)
  s = s.replace(/(\b[a-z][a-z0-9+.-]*:\/\/)([^\s/@]+)@/gi, (m, scheme, userinfo) => (
    userinfo === '***' || userinfo === '***:***' ? m : `$1${REDACTED}@`
  ));

  // 3) URL query/fragment parameters: redact ALL values (F0-05: arbitrary
  //    non-sensitive-looking query names can still carry sentinel secrets).
  s = s.replace(/([?&#][^=\s&#]+=)([^&#\s'"]*)/g, `$1${REDACTED}`);

  // 4) Authorization headers / bearer/basic tokens
  s = s.replace(/((?:proxy-)?authorization\s*[:=]\s*)(?:bearer\s+|basic\s+)?[^\s,;'"]+/gi, `$1${REDACTED}`);
  s = s.replace(/\b(Bearer\s+)[A-Za-z0-9._~+/=-]{4,}/gi, `$1${REDACTED}`);
  s = s.replace(/\b(Basic\s+)[A-Za-z0-9+/=]{4,}/gi, `$1${REDACTED}`);

  // 5) Quoted key-value pairs (JSON-like): escaped quotes are recognized so
  //    `"command":"echo \"SENTINEL\""` is fully redacted.
  const sensitiveKey = 'token|password|passwd|passphrase|secret|api[_-]?key|apikey|access[_-]?token|refresh[_-]?token|private[_-]?key|privatekey|authorization|devicetoken|device[_-]?token|data|payload|transcript|command|cmd|text|script|query|input|stdin|args|body|content|message';
  s = s.replace(
    new RegExp(`(["']?(?:${sensitiveKey})["']?\\s*[:=]\\s*)"((?:\\\\.|[^"\\\\])*)"`, 'gi'),
    `$1"${REDACTED}"`,
  );
  s = s.replace(
    new RegExp(`(["']?(?:${sensitiveKey})["']?\\s*[:=]\\s*)'((?:\\\\.|[^'\\\\])*)'`, 'gi'),
    `$1'${REDACTED}'`,
  );
  // 5a) Escaped-JSON fragments inside a larger string: \"data\":\"secret\"
  s = s.replace(
    new RegExp(`(\\\\"(?:${sensitiveKey})\\\\"\\s*[:=]\\s*)\\\\"((?:\\\\.|[^"\\\\])*?)\\\\"`, 'gi'),
    `$1\\"${REDACTED}\\"`,
  );
  // 5b) Unquoted values after a sensitive key (no whitespace in value)
  s = s.replace(
    new RegExp(`(["']?(?:${sensitiveKey})["']?\\s*[:=]\\s*)(?!["'])(?!\\*\\*\\*)([^\\s,;'"&#}]+)`, 'gi'),
    `$1${REDACTED}`,
  );

  // 6) Unquoted key=value / key: value pairs
  s = s.replace(
    new RegExp(`(\\b(?:${sensitiveKey})\\s*[:=]\\s*)(?!\\*\\*\\*)([^\\s,;'"&]+)`, 'gi'),
    `$1${REDACTED}`,
  );
  // 6b) Free-form payload/command values may contain spaces: redact the rest
  // of the line (e.g. `command=echo SENTINEL`, `payload: ...`).
  s = s.replace(
    /(\b(?:command|cmd|text|script|payload|transcript)\s*[:=]\s*)[^\r\n]+/gi,
    `$1${REDACTED}`,
  );

  // 7) Common secret token formats (AWS keys, GitHub tokens, etc.)
  s = s.replace(/\bAKIA[0-9A-Z]{16}\b/g, REDACTED);
  s = s.replace(/\bgh[pousr]_[A-Za-z0-9]{20,}\b/g, REDACTED);
  s = s.replace(/\bsk-[A-Za-z0-9_-]{16,}\b/g, REDACTED);

  return s;
}

/** Format arbitrary log() arguments to a single redacted string. */
function formatLogArgs(args) {
  const parts = (Array.isArray(args) ? args : [args]).map((a) => {
    if (typeof a === 'string') return a;
    if (a instanceof Error) return a.message;
    if (a === undefined) return 'undefined';
    if (a === null) return 'null';
    if (typeof a === 'object') {
      try { return JSON.stringify(redact(a)); } catch (e) { return String(a); }
    }
    return String(a);
  });
  return redactText(parts.join(' '));
}

/**
 * Log an MCP tool call through the provided logger. The logger is injectable
 * so tests can capture the exact output and assert no token appears.
 */
function logMcpToolCall(logger, name, args) {
  logger('MCP tool call:', name, formatMcpToolCall(name, args));
}

module.exports = {
  REDACTED,
  SENSITIVE_KEY_RE,
  redact,
  redactMcpArgs,
  redactText,
  formatLogArgs,
  formatMcpToolCall,
  logMcpToolCall,
};
