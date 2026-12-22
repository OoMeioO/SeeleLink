#!/usr/bin/env node
/**
 * ensure-electron.cjs — guarantee the locked Electron binary is present
 *
 * Electron 45 no longer ships an npm postinstall download script, so a clean
 * `npm ci` leaves `node_modules/electron/dist` absent. Electron's own
 * install.js downloads the binary from the official release (or an audited
 * ELECTRON_MIRROR) and verifies it against the package's bundled
 * checksums.json. This wrapper checks the lockfile version, installs on
 * demand, and verifies dist/version + executable path afterwards.
 *
 * Usage:
 *   node scripts/ensure-electron.cjs          # install if missing, then verify
 *   node scripts/ensure-electron.cjs --check  # verify only (no download)
 */
const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const ELECTRON_DIR = path.join(ROOT, 'node_modules', 'electron');

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function expectedVersion() {
  try {
    const lock = readJson(path.join(ROOT, 'package-lock.json'));
    const entry = lock.packages && lock.packages['node_modules/electron'];
    return entry && entry.version ? entry.version : null;
  } catch {
    return null;
  }
}

function installedInfo() {
  const expected = expectedVersion();
  const pkgPath = path.join(ELECTRON_DIR, 'package.json');
  if (!fs.existsSync(pkgPath)) {
    return { ok: false, reason: 'node_modules/electron is not installed; run npm ci first' };
  }
  let pkg;
  try {
    pkg = readJson(pkgPath);
  } catch (e) {
    return { ok: false, reason: `cannot read node_modules/electron/package.json: ${e.message}` };
  }
  if (expected && pkg.version !== expected) {
    return { ok: false, reason: `installed electron package ${pkg.version} != lockfile ${expected}` };
  }

  const pathTxt = path.join(ELECTRON_DIR, 'path.txt');
  if (!fs.existsSync(pathTxt)) {
    return { ok: false, reason: 'Electron binary is not downloaded (path.txt missing)' };
  }
  const rel = fs.readFileSync(pathTxt, 'utf8').trim();
  const binary = path.join(ELECTRON_DIR, 'dist', rel);
  if (!rel || !fs.existsSync(binary)) {
    return { ok: false, reason: `Electron binary missing at node_modules/electron/dist/${rel || '<path.txt empty>'}` };
  }
  try {
    fs.accessSync(binary, process.platform === 'win32' ? fs.constants.F_OK : fs.constants.X_OK);
  } catch {
    return { ok: false, reason: `Electron binary is not executable: ${path.relative(ROOT, binary)}` };
  }

  const versionFile = path.join(ELECTRON_DIR, 'dist', 'version');
  if (!fs.existsSync(versionFile)) {
    return { ok: false, reason: 'Electron dist/version is missing' };
  }
  const distVersion = fs.readFileSync(versionFile, 'utf8').trim().replace(/^v/, '');
  if (distVersion !== pkg.version) {
    return { ok: false, reason: `Electron dist version ${distVersion} != package ${pkg.version}` };
  }

  return { ok: true, version: pkg.version, binary };
}

function ensureElectron({ log = console.log } = {}) {
  const before = installedInfo();
  if (before.ok) {
    log(`[ensure-electron] Electron ${before.version} binary ready: ${path.relative(ROOT, before.binary)}`);
    return before;
  }

  log(`[ensure-electron] ${before.reason}; installing with node_modules/electron/install.js ...`);
  const installScript = path.join(ELECTRON_DIR, 'install.js');
  if (!fs.existsSync(installScript)) {
    throw new Error('node_modules/electron/install.js not found; run npm ci first');
  }
  const result = spawnSync(process.execPath, [installScript], {
    cwd: ROOT,
    stdio: 'inherit',
  });
  if (result.error) {
    throw new Error(`failed to run Electron install.js: ${result.error.message}`);
  }
  if (result.status !== 0) {
    throw new Error(`Electron install.js exited with status ${result.status}`);
  }

  const after = installedInfo();
  if (!after.ok) {
    throw new Error(`Electron install did not produce a usable binary: ${after.reason}`);
  }
  log(`[ensure-electron] Electron ${after.version} binary ready: ${path.relative(ROOT, after.binary)}`);
  return after;
}

module.exports = { installedInfo, ensureElectron, expectedVersion };

if (require.main === module) {
  const checkOnly = process.argv.includes('--check');
  try {
    if (checkOnly) {
      const info = installedInfo();
      if (!info.ok) {
        console.error(`[ensure-electron] ERROR: ${info.reason}`);
        process.exit(1);
      }
      console.log(`[ensure-electron] Electron ${info.version} binary ready: ${path.relative(ROOT, info.binary)}`);
    } else {
      ensureElectron();
    }
  } catch (e) {
    console.error(`[ensure-electron] ERROR: ${e.message}`);
    process.exit(1);
  }
}
