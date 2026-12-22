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
 * Precompute matching close positions for `{`/`[` in one linear pass.
 * R4-NEW-01: no rescanning the tail for unmatched openers.
 * R5: allocate only when brackets actually exist and store sparse matches
 * (Map) instead of 8 bytes per input character for every string.
 * `raw` is quote/escape-aware for valid JSON; `simple` ignores quotes so
 * escaped JSON fragments like {\"data\":\"x\"} still get a candidate range.
 */
function computeJsonMatches(s) {
  const n = s.length;
  let firstOpen = -1;
  for (let i = 0; i < n; i++) {
    const c = s.charCodeAt(i);
    if (c === 123 || c === 91) { firstOpen = i; break; }
  }
  if (firstOpen === -1) return null;
  const raw = new Map();
  const simple = new Map();
  const wantFor = (ch) => (ch === '{' ? '}' : ']');

  let stack = [];
  for (let i = firstOpen; i < n; i++) {
    const ch = s[i];
    if (ch === '{' || ch === '[') stack.push(i);
    else if (ch === '}' || ch === ']') {
      if (stack.length && wantFor(s[stack[stack.length - 1]]) === ch) {
        const open = stack.pop();
        simple.set(open, i);
      }
    }
  }

  stack = [];
  let inStr = false;
  let quote = '';
  let escaped = false;
  for (let i = 0; i < n; i++) {
    const ch = s[i];
    if (inStr) {
      if (escaped) { escaped = false; continue; }
      if (ch === '\\') { escaped = true; continue; }
      if (ch === quote) inStr = false;
      continue;
    }
    if (ch === '"' || ch === "'") { inStr = true; quote = ch; continue; }
    // JS literal comments may contain braces; skip them outside strings.
    if (ch === '/' && s[i + 1] === '/') {
      i += 2;
      while (i < n && s[i] !== '\n') i++;
      continue;
    }
    if (ch === '/' && s[i + 1] === '*') {
      i += 2;
      while (i < n && !(s[i] === '*' && s[i + 1] === '/')) i++;
      if (i < n) i++;
      continue;
    }
    if (ch === '{' || ch === '[') stack.push(i);
    else if (ch === '}' || ch === ']') {
      if (stack.length && wantFor(s[stack[stack.length - 1]]) === ch) {
        const open = stack.pop();
        raw.set(open, i);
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

const PRIMITIVE_LITERAL_RE = /^(?:true|false|null|undefined|NaN|Infinity|-Infinity|-?(?:0[xX][0-9a-fA-F]+|0[bB][01]+|0[oO][0-7]+|\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|\.\d+(?:[eE][+-]?\d+)?))(?![\w$])/;

/**
 * R6: normalize a computed property expression (contents inside `[...]`) for
 * sensitive-key detection: decodes Unicode escapes, unwraps String("..."),
 * and concatenates pure string/template literal expressions (`["da"+"ta"]`).
 * Unknown dynamic expressions are marked unresolved so callers can mask the
 * value fail-closed.
 */
function decodeUnicodeKeyEscapes(text) {
  return text
    .replace(/\\+u\{([0-9a-fA-F]{1,6})\}/g, (m, h) => {
      const cp = parseInt(h, 16);
      return cp <= 0x10FFFF ? String.fromCodePoint(cp) : m;
    })
    .replace(/\\+u([0-9a-fA-F]{4})/g, (_, h) => String.fromCharCode(parseInt(h, 16)))
    .replace(/\\+x([0-9a-fA-F]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16)));
}

function normalizeComputedKeyExpression(expr) {
  let s = decodeUnicodeKeyEscapes(expr);
  s = s.replace(/\\+/g, '');
  s = s.replace(/\bString\s*\(\s*(["'`])([\s\S]*?)\1\s*\)/gi, '$1$2$1');
  const n = s.length;
  let pos = 0;
  let out = '';
  let saw = false;
  const skipWsLocal = () => { while (pos < n && /\s/.test(s[pos])) pos++; };
  while (pos < n) {
    skipWsLocal();
    if (pos >= n) break;
    const q = s[pos];
    if (q !== '"' && q !== "'" && q !== '`') {
      const fallback = s.trim();
      return { value: fallback, resolved: /^[A-Za-z_$][\w$]*$/.test(fallback) };
    }
    pos++;
    let lit = '';
    let closed = false;
    while (pos < n) {
      const ch = s[pos++];
      if (ch === '\\') { if (pos < n) lit += s[pos++]; continue; }
      if (ch === q) { closed = true; break; }
      lit += ch;
    }
    if (!closed) return { value: s.trim(), resolved: false };
    out += lit;
    saw = true;
    skipWsLocal();
    if (pos < n) {
      if (s[pos] === '+') { pos++; continue; }
      return { value: s.trim(), resolved: false };
    }
    break;
  }
  if (saw) return { value: out, resolved: true };
  return { value: s.trim(), resolved: false };
}

/**
 * Relaxed, depth-bounded parser for JS-object-like fragments (R4/R5):
 * single-quoted strings, unquoted keys, trailing commas, comments, spread,
 * undefined/NaN/Infinity, hex/binary/octal numbers, arrow/function values and
 * arbitrary opaque JS expressions. Values under sensitive keys are skipped
 * and replaced wholesale. Throws TOO_DEEP beyond MAX_JSON_DEPTH; callers also
 * fail closed when parsing still fails on a fragment with sensitive keys.
 */
function parseRelaxed(candidate) {
  const n = candidate.length;
  let i = 0;
  const isWs = (ch) => ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r';
  function skipWs() {
    while (i < n) {
      const ch = candidate[i];
      if (isWs(ch)) { i++; continue; }
      if (ch === '/' && candidate[i + 1] === '/') {
        i += 2;
        while (i < n && candidate[i] !== '\n') i++;
        continue;
      }
      if (ch === '/' && candidate[i + 1] === '*') {
        i += 2;
        while (i < n && !(candidate[i] === '*' && candidate[i + 1] === '/')) i++;
        if (i < n) i += 2;
        continue;
      }
      break;
    }
  }
  function skipQuotedRaw(quote) {
    i++; // opening quote
    while (i < n) {
      const ch = candidate[i++];
      if (ch === '\\') { if (i < n) i++; continue; }
      if (ch === quote) return;
    }
    throw new Error('unterminated string');
  }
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
  function skipExpression(depth) {
    if (depth > MAX_JSON_DEPTH) throw TOO_DEEP;
    const start = i;
    let paren = 0;
    let bracket = 0;
    let brace = 0;
    let topLevelColon = false;
    while (i < n) {
      const ch = candidate[i];
      if (ch === '"' || ch === "'" || ch === '`') { skipQuotedRaw(ch); continue; }
      if (ch === '/' && candidate[i + 1] === '/') {
        i += 2; while (i < n && candidate[i] !== '\n') i++; continue;
      }
      if (ch === '/' && candidate[i + 1] === '*') {
        i += 2; while (i < n && !(candidate[i] === '*' && candidate[i + 1] === '/')) i++; if (i < n) i += 2; continue;
      }
      if (ch === '(') { paren++; i++; continue; }
      if (ch === ')') {
        if (paren === 0) break;
        paren--; i++; continue;
      }
      if (ch === '[') { bracket++; i++; continue; }
      if (ch === ']') {
        if (bracket === 0) break;
        bracket--; i++; continue;
      }
      if (ch === '{') { brace++; i++; continue; }
      if (ch === '}') {
        if (brace === 0) break;
        brace--; i++; continue;
      }
      if (paren === 0 && bracket === 0 && brace === 0) {
        if (ch === ',') break;
        if (ch === ':') topLevelColon = true;
      }
      i++;
    }
    const raw = candidate.slice(start, i).trim();
    if (!raw) throw new Error('empty expression');
    // Plain log prefixes such as [exec:adb] contain a top-level colon that is
    // not valid in a JS expression; leave them untouched instead of rewriting.
    if (topLevelColon) throw new Error('invalid expression');
    return raw;
  }
  function parseValue(depth) {
    if (depth > MAX_JSON_DEPTH) throw TOO_DEEP;
    skipWs();
    if (i >= n) throw new Error('unexpected eof');
    const ch = candidate[i];
    if (ch === '{') return parseObject(depth);
    if (ch === '[') return parseArray(depth);
    if (ch === '"' || ch === "'") return parseString();
    const prim = PRIMITIVE_LITERAL_RE.exec(candidate.slice(i, Math.min(n, i + 64)));
    if (prim) {
      i += prim[0].length;
      const tok = prim[0];
      if (tok === 'true') return true;
      if (tok === 'false') return false;
      if (tok === 'null' || tok === 'undefined') return null;
      if (tok === 'NaN' || tok === 'Infinity' || tok === '-Infinity') return null;
      const num = Number(tok);
      return Number.isFinite(num) ? num : tok;
    }
    // Opaque JS expression (arrow function, spread target, template literal,
    // call expression, etc.). Recursively redact any nested objects in it.
    const raw = skipExpression(depth);
    return redactText(raw, depth + 1);
  }
  function parseObject(depth) {
    if (depth > MAX_JSON_DEPTH) throw TOO_DEEP;
    i++; // {
    const out = {};
    skipWs();
    if (candidate[i] === '}') { i++; return out; }
    const consumeAfterMember = () => {
      skipWs();
      if (candidate[i] === ',') {
        i++;
        skipWs();
        if (candidate[i] === '}') { i++; return 'end'; }
        return 'next';
      }
      if (candidate[i] === '}') { i++; return 'end'; }
      throw new Error('malformed object');
    };
    while (i < n) {
      skipWs();
      if (i >= n) break;
      if (candidate.startsWith('...', i)) {
        i += 3;
        skipExpression(depth + 1);
        if (consumeAfterMember() === 'end') return out;
        continue;
      }
      // `get data() {}` / `set data(v) {}` / `async foo() {}`
      const accessor = /^(?:get|set|async)\s+/.exec(candidate.slice(i, Math.min(n, i + 16)));
      if (accessor) i += accessor[0].length;
      let key;
      let computed = false;
      let computedUnresolved = false;
      let computedKey = '';
      if (candidate[i] === '"' || candidate[i] === "'") key = parseString();
      else if (candidate[i] === '[') {
        const start = i;
        let bracketDepth = 0;
        while (i < n) {
          const ch = candidate[i];
          if (ch === '"' || ch === "'" || ch === '`') { skipQuotedRaw(ch); continue; }
          if (ch === '[') { bracketDepth++; i++; continue; }
          if (ch === ']') {
            bracketDepth--;
            i++;
            if (bracketDepth === 0) break;
            continue;
          }
          i++;
        }
        key = candidate.slice(start, i);
        computed = true;
        const inner = key.replace(/^\[|\]$/g, '').trim();
        const norm = normalizeComputedKeyExpression(inner);
        computedKey = norm.value;
        computedUnresolved = !norm.resolved;
      } else {
        const start = i;
        while (i < n && !/[\s:,}(]/.test(candidate[i])) i++;
        key = candidate.slice(start, i);
      }
      if (!key) throw new Error('missing key');
      const keyName = key.trim();
      const normalizedKeyName = decodeUnicodeKeyEscapes(keyName).replace(/\\+/g, '').trim();
      const sensitive = SENSITIVE_KEY_RE.test(keyName)
        || SENSITIVE_KEY_RE.test(normalizedKeyName)
        || (computed && (SENSITIVE_KEY_RE.test(computedKey.trim()) || computedUnresolved));
      skipWs();
      if (candidate[i] === ':') {
        i++;
        if (sensitive) {
          skipWs();
          if (i < n) skipExpression(depth + 1);
          out[key] = REDACTED;
        } else {
          out[key] = parseValue(depth + 1);
        }
        if (consumeAfterMember() === 'end') return out;
        continue;
      }
      if (candidate[i] === '(') {
        // Method shorthand / getter / setter body: consume it; sensitive
        // method names keep only the redacted marker.
        skipExpression(depth + 1);
        if (sensitive) out[key] = REDACTED;
        if (consumeAfterMember() === 'end') return out;
        continue;
      }
      if (candidate[i] === ',' || candidate[i] === '}') {
        // Shorthand property: { data, x: 1 }
        out[key] = sensitive ? REDACTED : key;
        if (consumeAfterMember() === 'end') return out;
        continue;
      }
      throw new Error('missing colon');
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
      skipWs();
      if (candidate.startsWith('...', i)) {
        i += 3;
        skipExpression(depth + 1);
      } else {
        out.push(parseValue(depth + 1));
      }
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

const SENSITIVE_KEY_DETECT_RE = new RegExp(
  `(?:^|[^A-Za-z0-9_])["']?\\s*(?:${SENSITIVE_KEY_ALT})\\s*["']?\\s*\\]?\\s*(?:[:=]|\\()`, 'i',
);

/** Normalize a raw/escaped fragment for sensitive-key detection (R6). */
function normalizeForSensitiveDetection(candidate) {
  let flat = decodeUnicodeKeyEscapes(candidate);
  flat = flat.replace(/\\+/g, '');
  flat = flat.replace(/\bString\s*\(\s*(["'`])([\s\S]*?)\1\s*\)/gi, '$1$2$1');
  flat = flat.replace(/`/g, '"');
  for (let k = 0; k < 4; k++) {
    flat = flat.replace(/(["'])\s*\+\s*(["'])/g, '');
  }
  return flat;
}

/** True if a raw/escaped fragment contains a sensitive key pattern
 *  (quoted/whitespace/Unicode-escaped/computed/accessor forms included). */
function fragmentHasSensitiveKey(candidate) {
  return SENSITIVE_KEY_DETECT_RE.test(normalizeForSensitiveDetection(candidate));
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
  const rawEnd = matches.raw.get(start);
  const simpleEnd = matches.simple.get(start);
  const ends = [];
  if (rawEnd !== undefined && rawEnd > start) ends.push(rawEnd);
  if (simpleEnd !== undefined && simpleEnd > start && simpleEnd !== rawEnd) ends.push(simpleEnd);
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
    // R5 fail-closed: an unparseable object/array fragment that mentions a
    // sensitive key must not fall through to partial regex redaction (JS
    // literals with undefined/NaN/arrow/spread/comments/hex etc.).
    if (fragmentHasSensitiveKey(candidate)) {
      return { text: REDACTED, end };
    }
  }
  return null;
}

/** Redact JSON/JSON-like/escaped fragments embedded anywhere in a log line. */
function redactJsonFragments(s, depth) {
  if (depth >= MAX_JSON_DEPTH) return s;
  const matches = computeJsonMatches(s);
  if (!matches) return s;
  const budget = { remaining: Math.max(MIN_PARSE_BUDGET, s.length * MAX_PARSE_WORK_FACTOR) };
  let out = '';
  let i = 0;
  let tailChecked = false;
  while (i < s.length) {
    const ch = s[i];
    if (ch === '{' || ch === '[') {
      const rawEnd = matches.raw.get(i);
      const simpleEnd = matches.simple.get(i);
      const hasMatch = (rawEnd !== undefined && rawEnd > i)
        || (simpleEnd !== undefined && simpleEnd > i);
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
      // R6: an opener without a matching close (truncated/partial write or
      // unbalanced tail) must fail closed when the tail mentions a sensitive
      // key. Checked once per string so unmatched-brace inputs stay linear.
      if (!hasMatch && !tailChecked) {
        tailChecked = true;
        if (fragmentHasSensitiveKey(s.slice(i))) {
          return out + REDACTED;
        }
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
