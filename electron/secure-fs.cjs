/**
 * Private file/directory helpers (A-03 / D-01).
 *
 * Sensitive files (config.yaml, logs, session transcripts) must be created
 * with owner-only permissions: directories 0700, files 0600. Permissions are
 * applied on create AND on existing files so upgrades from older versions
 * tighten existing installs as well.
 *
 * Pure CJS (no Electron imports) for unit tests.
 */
'use strict';

const fs = require('fs');
const path = require('path');

const DIR_MODE = 0o700;
const FILE_MODE = 0o600;

function chmodSafe(target, mode) {
  try { fs.chmodSync(target, mode); } catch (e) { /* best effort (e.g. Windows) */ }
}

/** mkdir -p with 0700, then enforce 0700 on the directory itself. */
function ensurePrivateDir(dir) {
  if (!dir) return;
  fs.mkdirSync(dir, { recursive: true, mode: DIR_MODE });
  chmodSafe(dir, DIR_MODE);
}

/** Write a file with 0600 (atomic-ish truncate+write) and enforce 0600. */
function writePrivateFile(filePath, data, encoding) {
  const dir = path.dirname(filePath);
  ensurePrivateDir(dir);
  const opts = encoding ? { encoding, mode: FILE_MODE } : { mode: FILE_MODE };
  fs.writeFileSync(filePath, data, opts);
  chmodSafe(filePath, FILE_MODE);
}

/** Append to a file, creating it 0600 if needed and enforcing 0600. */
function appendPrivateFile(filePath, data, encoding = 'utf8') {
  const dir = path.dirname(filePath);
  ensurePrivateDir(dir);
  let existed = false;
  try { existed = fs.existsSync(filePath); } catch (e) { /* ignore */ }
  if (!existed) {
    // Create with 0600 atomically via open flag 'a' + mode.
    const fd = fs.openSync(filePath, 'a', FILE_MODE);
    try { fs.writeSync(fd, data, undefined, encoding); } finally { fs.closeSync(fd); }
  } else {
    fs.appendFileSync(filePath, data, { encoding });
  }
  chmodSafe(filePath, FILE_MODE);
}

/** Ensure an existing file (if present) is 0600. */
function hardenFile(filePath) {
  try {
    if (filePath && fs.existsSync(filePath)) chmodSafe(filePath, FILE_MODE);
  } catch (e) { /* ignore */ }
}

/** Recursively enforce 0700 on dirs and 0600 on files (best effort). */
function hardenTree(root) {
  try {
    if (!root || !fs.existsSync(root)) return;
    const stat = fs.statSync(root);
    if (stat.isDirectory()) {
      chmodSafe(root, DIR_MODE);
      for (const ent of fs.readdirSync(root, { withFileTypes: true })) {
        const full = path.join(root, ent.name);
        if (ent.isDirectory()) hardenTree(full);
        else if (ent.isFile()) hardenFile(full);
      }
    } else if (stat.isFile()) {
      hardenFile(root);
    }
  } catch (e) { /* best effort */ }
}

/** Open a write stream with 0600 permissions. */
function createPrivateWriteStream(filePath, options = {}) {
  ensurePrivateDir(path.dirname(filePath));
  const stream = fs.createWriteStream(filePath, { flags: options.flags || 'a', encoding: options.encoding || 'utf8', mode: FILE_MODE });
  hardenFile(filePath);
  return stream;
}

function modeOf(target) {
  try { return fs.statSync(target).mode & 0o777; } catch (e) { return null; }
}

module.exports = {
  DIR_MODE,
  FILE_MODE,
  ensurePrivateDir,
  writePrivateFile,
  appendPrivateFile,
  hardenFile,
  hardenTree,
  createPrivateWriteStream,
  modeOf,
};
