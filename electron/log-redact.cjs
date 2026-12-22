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
// R4: peel more JSON-stringify escaping layers than the previous 16 (17+ was
// a blind spot); bounded so malicious input still terminates quickly.
const MAX_JSON_LAYERS = 64;
const MAX_PARSE_WORK_FACTOR = 8;
const MIN_PARSE_BUDGET = 65536;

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

/**
 * Deep-redact a JS value without recursion (R4-NEW-01: deep JSON must not
 * throw RangeError). Depth is capped and deeper values fail closed to `***`.
 */
function redactValue(value, maxDepth = MAX_JSON_DEPTH) {
  const seen = new WeakSet();
  const root = { value: undefined };
  const stack = [{ parent: root, key: 'value', val: value, depth: 0 }];
  while (stack.length) {
    const { parent, key, val, depth } = stack.pop();
    if (val === null || typeof val !== 'object') {
      if (typeof val === 'string') parent[key] = redactText(val, depth + 1);
      else parent[key] = val;
      continue;
    }
    if (seen.has(val)) { parent[key] = '[Circular]'; continue; }
    seen.add(val);
    if (depth >= maxDepth) { parent[key] = REDACTED; continue; }
    if (Array.isArray(val)) {
      const out = new Array(val.length);
      parent[key] = out;
      for (let i = val.length - 1; i >= 0; i--) {
        stack.push({ parent: out, key: i, val: val[i], depth: depth + 1 });
      }
    } else {
      const out = {};
      parent[key] = out;
      const entries = Object.entries(val);
      for (let i = entries.length - 1; i >= 0; i--) {
        const [k, v] = entries[i];
        const keyName = typeof k === 'string' ? k.trim() : k;
        if (SENSITIVE_KEY_RE.test(keyName)) out[k] = REDACTED;
        else stack.push({ parent: out, key: k, val: v, depth: depth + 1 });
      }
    }
  }
  return root.value;
}

function redact(value) {
  try {
    return redactValue(value);
  } catch (e) {
    return REDACTED;
  }
}

/** Deep-redact token/password-like keys in MCP tool arguments. */
function redactMcpArgs(args) {
  return redact(args);
}

/** JSON string suitable for the tool-call log line (never contains secrets). */
function formatMcpToolCall(name, args) {
  try {
    const red = redactMcpArgs(args);
    const out = JSON.stringify(red);
    return typeof out === 'string' ? out : '[unserializable args]';
  } catch (e) {
    return '[unserializable args]';
  }
}

/**
 * Precompute matching close positions for every `{`/`[` in one linear pass
 * (R4-NEW-01: avoids rescanning the tail for every unmatched opener).
 * `raw` is quote/escape-aware for valid JSON; `simple` ignores quotes so
 * escaped JSON fragments like {\"data\":\"x\"} still get a candidate range.
 */
function computeJsonMatches(s) {
  const n = s.length;
  const raw = new Int32Array(n).fill(-1);
  const simple = new Int32Array(n).fill(-1);
  const wantFor = (ch) => (ch === '{' ? '}' : ']');

  let stack = [];
  for (let i = 0; i < n; i++) {
    const ch = s[i];
    if (ch === '{' || ch === '[') stack.push(i);
    else if (ch === '}' || ch === ']') {
      if (stack.length && wantFor(s[stack[stack.length - 1]]) === ch) {
        const open = stack.pop();
        simple[open] = i;
      }
    }
  }

  stack = [];
  let inStr = false;
  let escaped = false;
  for (let i = 0; i < n; i++) {
    const ch = s[i];
    if (inStr) {
      if (escaped) { escaped = false; continue; }
      if (ch === '\\') { escaped = true; continue; }
      if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') { inStr = true; continue; }
    if (ch === '{' || ch === '[') stack.push(i);
    else if (ch === '}' || ch === ']') {
      if (stack.length && wantFor(s[stack[stack.length - 1]]) === ch) {
        const open = stack.pop();
        raw[open] = i;
      }
    }
  }
  return { raw, simple };
}

/**
 * Decode one layer of JSON string escaping from a candidate fragment.
 * `{\"data\":\"x\"}` -> `{"data":"x"}`; raw quotes are escaped safely.
 */
function unescapeJsonStringContent(text) {
  const parts = ['"'];
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (ch === '\\') {
      const next = text[i + 1];
      if (next === undefined) { parts.push('\\\\'); break; }
      if (next === 'u') {
        const hex = text.slice(i + 2, i + 6);
        if (/^[0-9a-fA-F]{4}$/.test(hex)) { parts.push('\\u' + hex); i += 5; }
        else parts.push('\\\\');
      } else if ('"\\/bfnrt'.includes(next)) {
        parts.push('\\' + next);
        i++;
      } else {
        parts.push('\\\\');
      }
    } else if (ch === '"') {
      parts.push('\\"');
    } else if (ch === '\n') {
      parts.push('\\n');
    } else if (ch === '\r') {
      parts.push('\\r');
    } else if (ch === '\t') {
      parts.push('\\t');
    } else if (ch.charCodeAt(0) < 0x20) {
      parts.push('\\u' + ch.charCodeAt(0).toString(16).padStart(4, '0'));
    } else {
      parts.push(ch);
    }
  }
  parts.push('"');
  try {
    const decoded = JSON.parse(parts.join(''));
    return typeof decoded === 'string' ? decoded : null;
  } catch (e) {
    return null;
  }
}

const TOO_DEEP = new Error('json fragment too deep');
TOO_DEEP.code = 'TOO_DEEP';

/**
 * Relaxed, depth-bounded parser for JS-object-like fragments: single-quoted
 * keys/strings, unquoted keys and trailing commas (R4 blind spots). Only
 * returns object/array values; throws TOO_DEEP beyond MAX_JSON_DEPTH so the
 * caller can fail closed instead of recursing into a stack overflow.
 */
function parseRelaxed(candidate) {
  const n = candidate.length;
  let i = 0;
  const isWs = (ch) => ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r';
  function skipWs() { while (i < n && isWs(candidate[i])) i++; }
  function parseString() {
    const quote = candidate[i++];
    let out = '';
    while (i < n) {
      const ch = candidate[i++];
      if (ch === quote) return out;
      if (ch === '\\') {
        if (i >= n) break;
        const esc = candidate[i++];
        if (esc === 'n') out += '\n';
        else if (esc === 'r') out += '\r';
        else if (esc === 't') out += '\t';
        else if (esc === 'b') out += '\b';
        else if (esc === 'f') out += '\f';
        else if (esc === 'u') {
          const hex = candidate.slice(i, i + 4);
          if (/^[0-9a-fA-F]{4}$/.test(hex)) { out += String.fromCharCode(parseInt(hex, 16)); i += 4; }
          else out += 'u';
        } else out += esc;
      } else out += ch;
    }
    throw new Error('unterminated string');
  }
  function parseValue(depth) {
    if (depth > MAX_JSON_DEPTH) throw TOO_DEEP;
    skipWs();
    if (i >= n) throw new Error('unexpected eof');
    const ch = candidate[i];
    if (ch === '{') return parseObject(depth);
    if (ch === '[') return parseArray(depth);
    if (ch === '"' || ch === "'") return parseString();
    const start = i;
    while (i < n && !/[\s,}\]]/.test(candidate[i])) i++;
    const tok = candidate.slice(start, i);
    if (!tok) throw new Error('empty token');
    if (tok === 'true') return true;
    if (tok === 'false') return false;
    if (tok === 'null') return null;
    if (/^-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?$/.test(tok)) return Number(tok);
    // Bare non-literal tokens are not JSON/JS-literal values; fail the relaxed
    // parse so plain log text like `[exec:adb]` is left untouched.
    throw new Error('unsupported bare token');
  }
  function parseObject(depth) {
    if (depth > MAX_JSON_DEPTH) throw TOO_DEEP;
    i++; // {
    const out = {};
    skipWs();
    if (candidate[i] === '}') { i++; return out; }
    while (i < n) {
      skipWs();
      let key;
      if (candidate[i] === '"' || candidate[i] === "'") key = parseString();
      else {
        const start = i;
        while (i < n && !/[\s:,}]/.test(candidate[i])) i++;
        key = candidate.slice(start, i);
      }
      if (!key) throw new Error('missing key');
      skipWs();
      if (candidate[i] !== ':') throw new Error('missing colon');
      i++;
      const val = parseValue(depth + 1);
      const keyName = key.trim();
      out[key] = SENSITIVE_KEY_RE.test(keyName) ? REDACTED : val;
      skipWs();
      if (candidate[i] === ',') {
        i++;
        skipWs();
        if (candidate[i] === '}') { i++; return out; }
        continue;
      }
      if (candidate[i] === '}') { i++; return out; }
      throw new Error('malformed object');
    }
    throw new Error('unterminated object');
  }
  function parseArray(depth) {
    if (depth > MAX_JSON_DEPTH) throw TOO_DEEP;
    i++; // [
    const out = [];
    skipWs();
    if (candidate[i] === ']') { i++; return out; }
    while (i < n) {
      out.push(parseValue(depth + 1));
      skipWs();
      if (candidate[i] === ',') {
        i++;
        skipWs();
        if (candidate[i] === ']') { i++; return out; }
        continue;
      }
      if (candidate[i] === ']') { i++; return out; }
      throw new Error('malformed array');
    }
    throw new Error('unterminated array');
  }
  const value = parseValue(0);
  skipWs();
  if (i !== n) throw new Error('trailing content');
  if (!value || typeof value !== 'object') throw new Error('not object/array');
  return value;
}

function tryRelaxedParse(candidate) {
  try {
    return parseRelaxed(candidate);
  } catch (e) {
    if (e && e.code === 'TOO_DEEP') throw e;
    return null;
  }
}

/** True when a `{`/`[` candidate starts with backslash-escaped quotes. */
function looksEscapedJson(candidate) {
  let j = 0;
  const n = candidate.length;
  while (j < n && /\s/.test(candidate[j])) j++;
  j++; // skip { or [
  while (j < n && /\s/.test(candidate[j])) j++;
  return candidate[j] === '\\';
}

/** Parse a candidate fragment as JSON or relaxed JS literal, peeling escaping layers. */
function parseJsonCandidate(candidate) {
  let cand = candidate;
  for (let layer = 0; layer <= MAX_JSON_LAYERS; layer++) {
    try {
      const parsed = JSON.parse(cand);
      if (parsed && typeof parsed === 'object') return parsed;
      return null;
    } catch (e) {
      if (e instanceof RangeError) throw TOO_DEEP;
    }
    // Escaped JSON must be peeled BEFORE relaxed parsing: the relaxed parser
    // would otherwise accept `{\"data\":...}` as a bare-key object and leak
    // the quoted value.
    if (looksEscapedJson(cand)) {
      if (layer === MAX_JSON_LAYERS) return null;
      const unescaped = unescapeJsonStringContent(cand);
      if (typeof unescaped !== 'string' || unescaped === cand) return null;
      cand = unescaped;
      continue;
    }
    const relaxed = tryRelaxedParse(cand);
    if (relaxed) return relaxed;
    return null;
  }
  return null;
}

function tryRedactJsonAt(s, start, depth, matches, budget) {
  if (depth >= MAX_JSON_DEPTH) return null;
  const rawEnd = matches.raw[start];
  const simpleEnd = matches.simple[start];
  const ends = [];
  if (rawEnd > start) ends.push(rawEnd);
  if (simpleEnd > start && simpleEnd !== rawEnd) ends.push(simpleEnd);
  for (const end of ends) {
    const len = end - start + 1;
    if (len > budget.remaining) return { exhausted: true };
    budget.remaining -= len;
    const candidate = s.slice(start, end + 1);
    let parsed = null;
    try {
      parsed = parseJsonCandidate(candidate);
    } catch (e) {
      // Too deep / stack exhaustion: fail closed for the whole fragment.
      return { text: REDACTED, end };
    }
    if (parsed) {
      try {
        const red = redactValue(parsed, MAX_JSON_DEPTH);
        const text = JSON.stringify(red);
        if (typeof text === 'string') return { text, end };
        return { text: REDACTED, end };
      } catch (e) {
        return { text: REDACTED, end };
      }
    }
  }
  return null;
}

/** Redact JSON/JSON-like/escaped fragments embedded anywhere in a log line. */
function redactJsonFragments(s, depth) {
  if (depth >= MAX_JSON_DEPTH) return s;
  const matches = computeJsonMatches(s);
  const budget = { remaining: Math.max(MIN_PARSE_BUDGET, s.length * MAX_PARSE_WORK_FACTOR) };
  let out = '';
  let i = 0;
  while (i < s.length) {
    const ch = s[i];
    if (ch === '{' || ch === '[') {
      const res = tryRedactJsonAt(s, i, depth, matches, budget);
      if (res && res.exhausted) {
        // Pathological malformed bracket-dense input: stop scanning and fail
        // closed instead of burning CPU on nested candidates.
        return out + REDACTED;
      }
      if (res && res.text !== undefined) {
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
 *   - pure JSON and embedded/prefixed JSON/JS-like fragments (recursively,
 *     including escaped/nested JSON and Unicode-escaped keys)
 *   - PEM private key blocks
 *   - URL userinfo (scheme://user:pass@host) and ALL query/fragment values
 *   - Authorization / Cookie / Set-Cookie / credential headers
 *   - key=value / key: value pairs for token/password/secret/payload keys
 * Never throws: any unexpected error fails closed to `***`.
 */
function redactText(input, depth = 0) {
  if (input === undefined || input === null) return input;
  try {
    return redactTextInner(input, depth);
  } catch (e) {
    return REDACTED;
  }
}

function redactTextInner(input, depth = 0) {
  let s = typeof input === 'string' ? input : String(input);
  if (depth >= MAX_JSON_DEPTH) return REDACTED;

  // 0) JSON-aware parsing (pure JSON and embedded fragments, R2-01 / R4).
  const trimmed = s.trim();
  if (trimmed.length > 1 && ((trimmed.startsWith('{') && trimmed.endsWith('}')) || (trimmed.startsWith('[') && trimmed.endsWith(']')))) {
    try {
      const parsed = JSON.parse(trimmed);
      if (parsed && typeof parsed === 'object') {
        const red = redactValue(parsed, MAX_JSON_DEPTH);
        const out = JSON.stringify(red);
        if (typeof out === 'string') return out;
      }
    } catch (e) { /* not pure JSON / too deep: fall through */ }
  }
  s = redactJsonFragments(s, depth);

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
      try {
        const red = redact(a);
        const out = JSON.stringify(red);
        return typeof out === 'string' ? out : redactText(String(a));
      } catch (e) { return redactText(String(a)); }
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
