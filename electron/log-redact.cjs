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
const MAX_JSON_DEPTH = 64;
const MAX_JSON_LAYERS = 16;

const SENSITIVE_KEY_ALT = [
  'token', 'password', 'passwd', 'passphrase', 'secret',
  'api[_-]?key', 'apikey', 'access[_-]?token', 'refresh[_-]?token',
  'private[_-]?key', 'privatekey', 'authorization', 'proxy[_-]?authorization',
  'cookie', 'set[_-]?cookie', 'credential', 'credentials',
  'devicetoken', 'device[_-]?token',
  'data', 'payload', 'transcript',
  'command', 'cmd', 'text', 'script', 'query', 'input', 'stdin', 'args',
  'body', 'content', 'message',
].join('|');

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
      const keyName = typeof key === 'string' ? key.trim() : key;
      out[key] = SENSITIVE_KEY_RE.test(keyName) ? REDACTED : redact(val, seen, depth);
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

/** Find the matching close brace/bracket for a raw JSON fragment. */
function findRawJsonEnd(s, start) {
  const stack = [];
  let inStr = false;
  let quote = '';
  let escaped = false;
  for (let i = start; i < s.length; i++) {
    const ch = s[i];
    if (inStr) {
      if (escaped) { escaped = false; continue; }
      if (ch === '\\') { escaped = true; continue; }
      if (ch === quote) { inStr = false; }
      continue;
    }
    if (ch === '"') { inStr = true; quote = '"'; continue; }
    if (ch === '{') stack.push('}');
    else if (ch === '[') stack.push(']');
    else if (ch === '}' || ch === ']') {
      if (stack.pop() !== ch) return -1;
      if (stack.length === 0) return i;
    }
  }
  return -1;
}

/** Simple brace/bracket depth matching for escaped JSON fragments. */
function findSimpleJsonEnd(s, start) {
  let depth = 0;
  for (let i = start; i < s.length; i++) {
    const ch = s[i];
    if (ch === '{' || ch === '[') depth++;
    else if (ch === '}' || ch === ']') {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/**
 * Decode one layer of JSON string escaping from a candidate fragment.
 * `{\"data\":\"x\"}` -> `{"data":"x"}`; raw quotes are escaped safely.
 */
function unescapeJsonStringContent(text) {
  let out = '"';
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '\\') {
      const next = text[i + 1];
      if (next === undefined) { out += '\\\\'; break; }
      if (next === 'u') {
        const hex = text.slice(i + 2, i + 6);
        if (/^[0-9a-fA-F]{4}$/.test(hex)) { out += '\\u' + hex; i += 5; }
        else out += '\\\\';
      } else if ('"\\/bfnrt'.includes(next)) {
        out += '\\' + next;
        i++;
      } else {
        out += '\\\\';
      }
    } else if (ch === '"') {
      out += '\\"';
    } else if (ch === '\n') {
      out += '\\n';
    } else if (ch === '\r') {
      out += '\\r';
    } else if (ch === '\t') {
      out += '\\t';
    } else if (ch.charCodeAt(0) < 0x20) {
      out += '\\u' + ch.charCodeAt(0).toString(16).padStart(4, '0');
    } else {
      out += ch;
    }
  }
  out += '"';
  try {
    const decoded = JSON.parse(out);
    return typeof decoded === 'string' ? decoded : null;
  } catch (e) {
    return null;
  }
}

/** Parse a JSON fragment, peeling multiple escaping layers when needed. */
function parseJsonCandidate(candidate) {
  let cand = candidate;
  for (let layer = 0; layer < MAX_JSON_LAYERS; layer++) {
    try {
      const parsed = JSON.parse(cand);
      if (parsed && typeof parsed === 'object') return parsed;
      return null;
    } catch (e) { /* try unescaping one layer */ }
    const unescaped = unescapeJsonStringContent(cand);
    if (typeof unescaped !== 'string' || unescaped === cand) return null;
    cand = unescaped;
  }
  return null;
}

function tryRedactJsonAt(s, start, depth) {
  if (depth >= MAX_JSON_DEPTH) return null;
  // Raw JSON fragment first (correct string/escape handling).
  const rawEnd = findRawJsonEnd(s, start);
  if (rawEnd > start) {
    const candidate = s.slice(start, rawEnd + 1);
    let parsed = null;
    try {
      parsed = JSON.parse(candidate);
    } catch (e) { /* may be escaped JSON */ }
    if (parsed && typeof parsed === 'object') {
      return { text: JSON.stringify(redact(parsed, new WeakSet(), depth + 1)), end: rawEnd };
    }
  }
  // Escaped / multi-layer-escaped JSON fragment. This must also run when the
  // raw brace scanner found an end (double-escaped quotes like {\\"data\\":...}
  // are not valid raw JSON but decode cleanly after peeling layers).
  const simpleEnd = findSimpleJsonEnd(s, start);
  if (simpleEnd > start) {
    const candidate = s.slice(start, simpleEnd + 1);
    const parsed = parseJsonCandidate(candidate);
    if (parsed) {
      return { text: JSON.stringify(redact(parsed, new WeakSet(), depth + 1)), end: simpleEnd };
    }
  }
  return null;
}

/** Redact JSON/JSON-in-string fragments embedded anywhere in a log line. */
function redactJsonFragments(s, depth) {
  if (depth >= MAX_JSON_DEPTH) return s;
  let out = '';
  let i = 0;
  while (i < s.length) {
    const ch = s[i];
    if (ch === '{' || ch === '[') {
      const res = tryRedactJsonAt(s, i, depth);
      if (res) {
        out += res.text;
        i = res.end + 1;
        continue;
      }
    }
    out += ch;
    i++;
  }
  return out;
}

/**
 * Redact secrets from free-form text (log lines, error messages, session
 * transcripts). Handles:
 *   - pure JSON and embedded/prefixed JSON fragments (recursively, including
 *     escaped/nested JSON and Unicode-escaped keys)
 *   - PEM private key blocks
 *   - URL userinfo (scheme://user:pass@host) and ALL query/fragment values
 *   - Authorization / Cookie / Set-Cookie / credential headers
 *   - key=value / key: value pairs for token/password/secret/payload keys
 */
function redactText(input, depth = 0) {
  if (input === undefined || input === null) return input;
  let s = typeof input === 'string' ? input : String(input);

  // 0) JSON-aware parsing (pure JSON and embedded fragments, R2-01).
  if (depth < MAX_JSON_DEPTH) {
    const trimmed = s.trim();
    if (trimmed.length > 1 && ((trimmed.startsWith('{') && trimmed.endsWith('}')) || (trimmed.startsWith('[') && trimmed.endsWith(']')))) {
      try {
        const parsed = JSON.parse(trimmed);
        if (parsed && typeof parsed === 'object') {
          return JSON.stringify(redact(parsed, new WeakSet(), depth + 1));
        }
      } catch (e) { /* not pure JSON: fall through */ }
    }
    s = redactJsonFragments(s, depth);
  }

  // 1) PEM private key blocks (RSA/EC/OPENSSH/PKCS8/etc.)
  s = s.replace(/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g, '[REDACTED_PRIVATE_KEY]');

  // 2) URL userinfo: scheme://user:pass@host -> scheme://***:***@host
  s = s.replace(/(\b[a-z][a-z0-9+.-]*:\/\/)([^\s/@:]+):([^\s/@]+)@/gi, '$1***:***@');
  // scheme://token@host -> scheme://***@host (avoid matching already-redacted)
  s = s.replace(/(\b[a-z][a-z0-9+.-]*:\/\/)([^\s/@]+)@/gi, (m, scheme, userinfo) => (
    userinfo === '***' || userinfo === '***:***' ? m : `$1${REDACTED}@`
  ));

  // 3) URL query/fragment parameters: redact ALL values (F0-05).
  s = s.replace(/([?&#][^=\s&#]+=)([^&#\s'"]*)/g, `$1${REDACTED}`);

  // 4) Authorization / Cookie / Set-Cookie / credential headers
  s = s.replace(/((?:proxy-)?authorization\s*[:=]\s*)(?:bearer\s+|basic\s+)?[^\s,;'"]+/gi, `$1${REDACTED}`);
  s = s.replace(/\b(Bearer\s+)[A-Za-z0-9._~+/=-]{4,}/gi, `$1${REDACTED}`);
  s = s.replace(/\b(Basic\s+)[A-Za-z0-9+/=]{4,}/gi, `$1${REDACTED}`);
  s = s.replace(/\b((?:set[_-]?)?cookie\s*[:=]\s*)[^\r\n]+/gi, `$1${REDACTED}`);
  s = s.replace(/\b((?:proxy-)?credentials?\s*[:=]\s*)[^\r\n]+/gi, `$1${REDACTED}`);

  // 5) Quoted key-value pairs (JSON-like): escaped quotes are recognized.
  s = s.replace(
    new RegExp(`(["']?(?:${SENSITIVE_KEY_ALT})["']?\\s*[:=]\\s*)"((?:\\\\.|[^"\\\\])*)"`, 'gi'),
    `$1"${REDACTED}"`,
  );
  s = s.replace(
    new RegExp(`(["']?(?:${SENSITIVE_KEY_ALT})["']?\\s*[:=]\\s*)'((?:\\\\.|[^'\\\\])*)'`, 'gi'),
    `$1'${REDACTED}'`,
  );
  // 5a) Escaped-JSON fragments inside a larger string: \"data\":\"secret\"
  s = s.replace(
    new RegExp(`(\\\\"(?:${SENSITIVE_KEY_ALT})\\\\"\\s*[:=]\\s*)\\\\"((?:\\\\.|[^"\\\\])*?)\\\\"`, 'gi'),
    `$1\\"${REDACTED}\\"`,
  );
  // 5b) Unquoted values after a sensitive key (no whitespace in value)
  s = s.replace(
    new RegExp(`(["']?(?:${SENSITIVE_KEY_ALT})["']?\\s*[:=]\\s*)(?!["'])(?!\\*\\*\\*)([^\\s,;'"&#}]+)`, 'gi'),
    `$1${REDACTED}`,
  );

  // 6) Unquoted key=value / key: value pairs
  s = s.replace(
    new RegExp(`(\\b(?:${SENSITIVE_KEY_ALT})\\s*[:=]\\s*)(?!\\*\\*\\*)([^\\s,;'"&]+)`, 'gi'),
    `$1${REDACTED}`,
  );
  // 6b) Free-form payload/command/header values may contain spaces: redact the
  // rest of the line (e.g. `command=echo SENTINEL`, `payload: ...`).
  s = s.replace(
    /(\b(?:command|cmd|text|script|payload|transcript|cookie|set[_-]?cookie|credentials?)\s*[:=]\s*)[^\r\n]+/gi,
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
    if (typeof a === 'string') return redactText(a);
    if (a instanceof Error) return redactText(a.message);
    if (a === undefined) return 'undefined';
    if (a === null) return 'null';
    if (typeof a === 'object') {
      try { return JSON.stringify(redact(a)); } catch (e) { return redactText(String(a)); }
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
