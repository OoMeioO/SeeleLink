#!/usr/bin/env node
/**
 * verify-dependencies.cjs — supply-chain gate for package-lock.json
 *
 * Checks (all offline, deterministic):
 *   1. .npmrc points at the official npm registry (no unaudited mirror).
 *   2. Every resolved package comes from https://registry.npmjs.org and has a
 *      valid sha512 integrity hash (no git/file/link dependencies).
 *   3. package-lock root dependencies match package.json.
 *   4. Every dependency install script (hasInstallScript) is explicitly
 *      reviewed and pinned in package.json#allowScripts (npm >= 11 blocks
 *      unreviewed install scripts by default).
 *   5. If node_modules is present, node-pty does not contain the legacy
 *      stream.Socket code that used to be patched in place.
 *
 * To use an audited mirror, add its hostname to ALLOWED_REGISTRY_HOSTS below
 * with a review record in docs/SUPPLY_CHAIN.md; do not do it casually.
 */

const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const ALLOWED_REGISTRY_HOSTS = new Set(['registry.npmjs.org']);
const REQUIRED_INTEGRITY_ALG = 'sha512-';

const failures = [];
const notes = [];

function fail(message) {
  failures.push(message);
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(path.join(ROOT, file), 'utf8'));
  } catch (e) {
    fail(`cannot read ${file}: ${e.message}`);
    return null;
  }
}

function packageNameFromKey(key) {
  const idx = key.lastIndexOf('node_modules/');
  if (idx === -1) return key;
  return key.slice(idx + 'node_modules/'.length);
}

function main() {
  const pkg = readJson('package.json');
  const lock = readJson('package-lock.json');
  if (!pkg || !lock) return finish();

  // 1) .npmrc registry
  const npmrcPath = path.join(ROOT, '.npmrc');
  if (!fs.existsSync(npmrcPath)) {
    fail('.npmrc is missing (registry must be pinned to https://registry.npmjs.org/)');
  } else {
    const npmrc = fs.readFileSync(npmrcPath, 'utf8');
    const m = npmrc.match(/^\s*registry\s*=\s*(\S+)\s*$/m);
    if (!m) {
      fail('.npmrc must set registry=https://registry.npmjs.org/');
    } else {
      const url = m[1].replace(/\/+$/, '');
      if (url !== 'https://registry.npmjs.org') {
        fail(`.npmrc registry must be https://registry.npmjs.org/, got ${m[1]}`);
      }
    }
  }

  // 2) lockfile structure / integrity / registry
  if (!lock.lockfileVersion || lock.lockfileVersion < 3) {
    fail(`package-lock.json lockfileVersion must be >= 3, got ${lock.lockfileVersion}`);
  }
  const packages = lock.packages || {};
  const rootEntry = packages[''];
  if (!rootEntry) {
    fail('package-lock.json is missing the root package entry');
  } else {
    if (rootEntry.name !== pkg.name) {
      fail(`lock root name (${rootEntry.name}) != package.json name (${pkg.name})`);
    }
    if (rootEntry.version !== pkg.version) {
      fail(`lock root version (${rootEntry.version}) != package.json version (${pkg.version})`);
    }
  }

  // 3) root dependency sync with package.json
  const expectedDeps = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) };
  const lockDeps = { ...(rootEntry?.dependencies || {}), ...(rootEntry?.devDependencies || {}) };
  for (const [name, range] of Object.entries(expectedDeps)) {
    if (lockDeps[name] !== range) {
      fail(`dependency range drift for ${name}: package.json=${range}, lock=${lockDeps[name]}`);
    }
  }
  for (const name of Object.keys(lockDeps)) {
    if (!(name in expectedDeps)) {
      fail(`lockfile has dependency ${name} that is not in package.json`);
    }
  }

  let resolvedCount = 0;
  let integrityCount = 0;
  const installScriptPackages = [];

  for (const [key, entry] of Object.entries(packages)) {
    if (key === '') continue;
    const name = entry.name || packageNameFromKey(key);
    if (entry.link) {
      fail(`link dependency not allowed: ${key}`);
      continue;
    }
    if (entry.resolved) {
      resolvedCount++;
      let url;
      try {
        url = new URL(entry.resolved);
      } catch {
        fail(`invalid resolved URL for ${key}: ${entry.resolved}`);
        continue;
      }
      if (url.protocol !== 'https:') {
        fail(`non-https resolved URL for ${key}: ${entry.resolved}`);
      }
      if (!ALLOWED_REGISTRY_HOSTS.has(url.hostname)) {
        fail(`unapproved registry host for ${key}: ${url.hostname}`);
      }
    } else if (entry.version && !entry.dev) {
      // Root-level bundled/linked entries without resolved are suspicious.
      if (key.includes('node_modules/')) {
        fail(`missing resolved URL for ${key}@${entry.version}`);
      }
    }
    if (entry.integrity) {
      integrityCount++;
      if (!entry.integrity.startsWith(REQUIRED_INTEGRITY_ALG)) {
        fail(`integrity for ${key} must use ${REQUIRED_INTEGRITY_ALG}, got ${entry.integrity}`);
      } else {
        const b64 = entry.integrity.slice(REQUIRED_INTEGRITY_ALG.length);
        const bytes = Buffer.from(b64, 'base64');
        if (bytes.length !== 64) {
          fail(`sha512 integrity for ${key} decoded to ${bytes.length} bytes (expected 64)`);
        }
      }
    } else if (entry.version && key.includes('node_modules/')) {
      fail(`missing integrity for ${key}@${entry.version}`);
    }
    if (entry.hasInstallScript) {
      installScriptPackages.push(`${name}@${entry.version}`);
    }
  }

  // 4) reviewed install scripts
  const allowScripts = pkg.allowScripts || {};
  const approved = Object.entries(allowScripts)
    .filter(([, allowed]) => allowed === true)
    .map(([spec]) => spec)
    .sort();
  const installed = installScriptPackages.sort();
  for (const spec of installed) {
    if (allowScripts[spec] !== true) {
      fail(`install script not reviewed: ${spec} is missing from package.json#allowScripts`);
    }
  }
  for (const spec of approved) {
    if (!installed.includes(spec)) {
      fail(`stale allowScripts approval: ${spec} (not an installed install-script package)`);
    }
  }

  // 5) node-pty legacy patch check (when node_modules exists)
  const nodePtyDir = path.join(ROOT, 'node_modules', 'node-pty');
  if (fs.existsSync(nodePtyDir)) {
    const agent = path.join(nodePtyDir, 'lib', 'windowsPtyAgent.js');
    if (fs.existsSync(agent)) {
      const src = fs.readFileSync(agent, 'utf8');
      if (/stream(?:_1)?\.Socket/.test(src)) {
        fail('node_modules/node-pty contains legacy stream.Socket; do not patch in place');
      }
    }
  }

  notes.push(`packages scanned: ${Object.keys(packages).length - 1} (${resolvedCount} resolved, ${integrityCount} integrity)`);
  notes.push(`reviewed install scripts: ${approved.length} (${approved.join(', ') || 'none'})`);

  finish();
}

function finish() {
  for (const n of notes) console.log(`[check:deps] ${n}`);
  if (failures.length === 0) {
    console.log('[check:deps] OK: registry, integrity, lockfile sync and install-script approvals verified');
    process.exit(0);
  }
  console.error(`[check:deps] FAILED with ${failures.length} issue(s):`);
  for (const f of failures) console.error(`  - ${f}`);
  process.exit(1);
}

main();
