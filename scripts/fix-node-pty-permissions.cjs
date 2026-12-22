#!/usr/bin/env node
/**
 * fix-node-pty-permissions.cjs — postinstall hardening for node-pty
 *
 * Replaces the legacy scripts/patch-node-pty.cjs, which rewrote
 * node_modules/node-pty/lib/windowsPtyAgent.js in place.
 *
 * Facts verified against node-pty@1.1.0 (the version pinned in
 * package-lock.json):
 *   - The upstream package already uses `net.Socket`; there is no
 *     `stream.Socket` reference to patch. We only *assert* that the broken
 *     pattern is absent and fail loudly if a future/downgraded dependency
 *     reintroduces it (use a reviewed patch-package patch instead).
 *   - The published tarball stores `prebuilds/darwin-<arch>/spawn-helper` with
 *     mode 0644, so macOS needs the executable bit restored after install.
 *     This script only chmods known helper paths; it never rewrites JS.
 */

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const NODE_PTY_DIR = path.join(ROOT, 'node_modules', 'node-pty');

function fail(message) {
  console.error(`[postinstall] ${message}`);
  process.exit(1);
}

if (!fs.existsSync(NODE_PTY_DIR)) {
  // Lockfile-only / partial installs do not materialize node_modules.
  console.log('[postinstall] node-pty not installed; skipping helper check');
  process.exit(0);
}

let pkg;
try {
  pkg = JSON.parse(fs.readFileSync(path.join(NODE_PTY_DIR, 'package.json'), 'utf8'));
} catch (e) {
  fail(`cannot read node-pty package.json: ${e.message}`);
}

const legacyAgent = path.join(NODE_PTY_DIR, 'lib', 'windowsPtyAgent.js');
if (!fs.existsSync(legacyAgent)) {
  fail(`expected ${path.relative(ROOT, legacyAgent)} to exist (node-pty ${pkg.version})`);
}
const agentSource = fs.readFileSync(legacyAgent, 'utf8');
if (/stream(?:_1)?\.Socket/.test(agentSource)) {
  fail(
    `node-pty ${pkg.version} contains legacy stream.Socket references. ` +
    'Do not patch node_modules in place; add a reviewed patch-package patch or upgrade node-pty.'
  );
}

console.log(`[postinstall] node-pty ${pkg.version}: net.Socket check OK (no in-place patch needed)`);

if (process.platform === 'darwin') {
  const helpers = [
    ...['darwin-arm64', 'darwin-x64'].map((arch) =>
      path.join(NODE_PTY_DIR, 'prebuilds', arch, 'spawn-helper')),
    // Source builds (no prebuild) put the helper under build/Release.
    path.join(NODE_PTY_DIR, 'build', 'Release', 'spawn-helper'),
  ];
  for (const helper of helpers) {
    if (!fs.existsSync(helper)) continue;
    try {
      fs.chmodSync(helper, 0o755);
      console.log(`[postinstall] chmod +x ${path.relative(ROOT, helper)}`);
    } catch (e) {
      fail(`chmod ${path.relative(ROOT, helper)} failed: ${e.message}`);
    }
  }
}
