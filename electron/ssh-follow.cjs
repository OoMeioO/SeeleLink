// SeeleLink SSH 路径跟随纯函数（不依赖 Electron，可被主进程与单元测试直接引用）
// 负责把文件面板点击的相对目录名/`..`/`~` 解析为远端绝对路径，并生成安全转义的 cd 命令。
'use strict';

function getRemoteHome(username) {
  const u = String(username || '').trim();
  if (!u) return '/';
  if (u === 'root') return '/root';
  return '/home/' + u;
}

function normalizeRemotePath(input) {
  const parts = [];
  for (const seg of String(input || '').split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') parts.pop();
    else parts.push(seg);
  }
  return '/' + parts.join('/');
}

/**
 * Resolve `target` against `cwd0` into a normalized absolute remote POSIX path.
 * - empty target keeps cwd0 (normalized, default `/`)
 * - `~` / `~/...` expand to the connection user's home directory
 * - `~user` / `~user/...` expand to that user's home directory
 * - relative targets join onto cwd0; `.`/`..` collapse and never escape `/`
 */
function resolveRemotePath(cwd0, target, username) {
  let t = String(target == null ? '' : target).trim();
  const base = normalizeRemotePath(cwd0 || '/');
  if (!t) return base;
  if (t === '~') {
    t = getRemoteHome(username);
  } else if (t.startsWith('~/')) {
    t = getRemoteHome(username) + t.slice(1);
  } else if (t.startsWith('~')) {
    const m = t.match(/^~([^/]+)(\/.*)?$/);
    if (m) t = getRemoteHome(m[1]) + (m[2] || '');
  }
  const abs = t.startsWith('/') ? t : (base === '/' ? '/' + t : base + '/' + t);
  return normalizeRemotePath(abs);
}

/** POSIX shell single-quote escaping: `'` becomes `'\''`; everything else stays literal. */
function quoteRemotePath(p) {
  return "'" + String(p).replace(/'/g, "'\\''") + "'";
}

/** Build a `cd -- '<abs>'` command (safe for spaces, quotes, globs, `;`, `$`, leading `-`, CJK...). */
function buildFollowCdCommand(absPath) {
  return 'cd -- ' + quoteRemotePath(absPath);
}

/**
 * Resolve a followCd request and produce the exact line to write to the SSH stream.
 * Throws on NUL bytes (invalid in POSIX paths / shell input).
 */
function planFollowCd(cwd, target, username) {
  const raw = String(target == null ? '' : target);
  if (raw.includes('\0')) throw new Error('invalid path');
  const path = resolveRemotePath(cwd, raw, username);
  if (path.includes('\0')) throw new Error('invalid path');
  return { path, command: buildFollowCdCommand(path), line: buildFollowCdCommand(path) + '\r' };
}

/** Parse one shell word (single/double quotes, backslash escapes, adjacent segments). */
function parseShellWord(input) {
  const s = String(input || '');
  let out = '';
  let i = 0;
  while (i < s.length) {
    const ch = s[i];
    if (ch === ' ' || ch === '\t') break;
    if (ch === ';' || ch === '&' || ch === '|' || ch === '<' || ch === '>') break;
    if (ch === "'") {
      i++;
      const end = s.indexOf("'", i);
      if (end === -1) return null;
      out += s.slice(i, end);
      i = end + 1;
    } else if (ch === '"') {
      i++;
      let closed = false;
      while (i < s.length) {
        if (s[i] === '"') { i++; closed = true; break; }
        if (s[i] === '\\' && i + 1 < s.length && '"\\$`'.includes(s[i + 1])) {
          out += s[i + 1];
          i += 2;
        } else {
          out += s[i++];
        }
      }
      if (!closed) return null;
    } else if (ch === '\\') {
      if (i + 1 >= s.length) return null;
      out += s[i + 1];
      i += 2;
    } else {
      out += ch;
      i++;
    }
  }
  return { word: out, rest: s.slice(i) };
}

/**
 * Extract the target from a single echoed `cd ...` line.
 * Supports `cd /abs`, `cd -- '/a b'`, `cd "it's"`, `cd 'it'\''s'`, and bare `cd` (home).
 * Returns null when the line is not a cd command.
 */
function parseCdTargetFromLine(line) {
  let s = String(line == null ? '' : line).trim();
  if (!s) return null;
  if (!/^cd(?:\s|$)/.test(s)) return null;
  let rest = s.slice(2).trimStart();
  if (rest === '') return '~';
  if (/^--(?:\s|$)/.test(rest)) {
    rest = rest.slice(2).trimStart();
    if (rest === '') return '~';
  }
  const parsed = parseShellWord(rest);
  if (!parsed || !parsed.word) return null;
  const tail = parsed.rest.trimStart();
  // Allow trailing shell operators/comments (e.g. `cd /tmp && ls`), reject prose like `cd is a builtin`.
  if (tail && !/^(?:[;&|#<>])/.test(tail)) return null;
  return parsed.word;
}

/** Scan terminal output chunk for the last echoed cd command and return its target. */
function parseCdTargetFromOutput(text) {
  const clean = String(text || '').replace(/\x1b\[[0-9;]*[A-Za-z]/g, '');
  const lines = clean.split(/\r?\n/);
  let target = null;
  for (const line of lines) {
    const t = parseCdTargetFromLine(line);
    if (t != null) target = t;
  }
  return target;
}

module.exports = {
  getRemoteHome,
  normalizeRemotePath,
  resolveRemotePath,
  quoteRemotePath,
  buildFollowCdCommand,
  planFollowCd,
  parseShellWord,
  parseCdTargetFromLine,
  parseCdTargetFromOutput,
};
