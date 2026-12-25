#!/usr/bin/env node
/**
 * Verify that the packaged app.asar contains every production dependency
 * (including transitive ones) required at runtime.
 *
 * Why this exists: electron-builder 26 collects dependencies by running
 * `npm list --include prod --omit dev --json`. When `node_modules` is a
 * symlink (common in Orca worktrees), npm 11 reports every package as
 * "extraneous" and returns no dependency tree, so electron-builder only
 * packs the direct dependencies from package.json and silently drops
 * transitive modules such as `asn1` (ssh2) and
 * `@serialport/parser-byte-length` (serialport). The packaged app then
 * fails with "Cannot find module 'asn1'" / "Cannot find module
 * '@serialport/parser-byte-length'". This script fails the build if any
 * production module from package-lock.json is missing from the asar.
 */
'use strict';

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');

/** Resolve the full production dependency graph from package-lock.json. */
function collectProductionPackages(lock) {
  const packages = (lock && lock.packages) || {};
  const result = new Map(); // package name (e.g. asn1, @serialport/parser-byte-length) -> version
  const visited = new Set();

  function resolveDep(fromPath, name) {
    // Walk up node_modules scopes like Node's resolver.
    let base = fromPath;
    while (true) {
      const candidate = base ? `${base}/node_modules/${name}` : `node_modules/${name}`;
      if (packages[candidate]) return candidate;
      if (!base) return null;
      const idx = base.lastIndexOf('/node_modules/');
      base = idx >= 0 ? base.slice(0, idx) : '';
    }
  }

  function visit(pkgPath) {
    if (!pkgPath || visited.has(pkgPath)) return;
    visited.add(pkgPath);
    const entry = packages[pkgPath];
    if (!entry) return;
    // Only record actual node_modules packages (not the root project).
    if (pkgPath.startsWith('node_modules/')) {
      const name = pkgPath.replace(/^node_modules\//, '').split('/node_modules/').pop();
      result.set(name, entry.version || '');
    }
    const deps = { ...(entry.dependencies || {}), ...(entry.optionalDependencies || {}) };
    for (const name of Object.keys(deps)) {
      const child = resolveDep(pkgPath, name);
      if (child) visit(child);
    }
  }

  const root = packages[''] || {};
  for (const name of Object.keys(root.dependencies || {})) {
    const resolved = resolveDep('', name);
    if (resolved) visit(resolved);
    else result.set(`node_modules/${name}`, '(unresolved in lockfile)');
  }
  return result;
}

/** Verify an asar archive has all production packages; returns { ok, missing, checked }. */
function verifyAsar(asarPath, opts = {}) {
  const asar = require('@electron/asar');
  const root = opts.root || ROOT;
  const lock = JSON.parse(fs.readFileSync(path.join(root, 'package-lock.json'), 'utf8'));
  const required = collectProductionPackages(lock);
  const listed = asar.listPackage(asarPath);
  const present = new Set();
  for (const p of listed) {
    // /node_modules/<name>/package.json  or /node_modules/@scope/<name>/package.json
    // Match both top-level and nested node_modules packages.
    const m = /(?:^|\/)node_modules\/((?:@[^/]+\/)?[^/]+)\/package\.json$/.exec(p);
    if (m) present.add(m[1]);
  }
  const missing = [];
  for (const name of required.keys()) {
    if (!present.has(name)) missing.push(name);
  }
  return { ok: missing.length === 0, checked: required.size, missing: missing.sort() };
}

if (require.main === module) {
  const target = process.argv[2];
  if (!target) {
    console.error('usage: node scripts/verify-packaged-deps.cjs <path/to/app.asar>');
    process.exit(2);
  }
  const r = verifyAsar(target);
  if (!r.ok) {
    console.error(`Packaged dependencies incomplete: ${r.missing.length}/${r.checked} production packages missing from ${target}`);
    console.error('Missing: ' + r.missing.join(', '));
    console.error('Hint: electron-builder drops transitive deps when node_modules is a symlink; materialize node_modules (cp -cR) before building.');
    process.exit(1);
  }
  console.log(`Packaged dependencies OK: ${r.checked} production packages present in ${path.basename(target)}`);
}

module.exports = { collectProductionPackages, verifyAsar };
