#!/usr/bin/env node
/**
 * run-unit-in-electron.cjs — run Vitest unit tests under Electron's embedded Node
 *
 * F-02 requires the test matrix to run on both the host Node runtime and the
 * Node runtime embedded in Electron. Electron is launched with
 * ELECTRON_RUN_AS_NODE=1 so no display/GUI is needed.
 */
const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const { ensureElectron } = require('./ensure-electron.cjs');
ensureElectron();
const electronPath = require(path.join(ROOT, 'node_modules', 'electron'));
const vitestEntry = path.join(ROOT, 'node_modules', 'vitest', 'vitest.mjs');

if (!fs.existsSync(vitestEntry)) {
  console.error(`[electron-node] vitest entry not found: ${vitestEntry}`);
  process.exit(1);
}

const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1' };
delete env.NODE_OPTIONS;

console.log('[electron-node] runtime:', electronPath);
const result = spawnSync(electronPath, [vitestEntry, 'run'], {
  cwd: ROOT,
  env,
  stdio: 'inherit',
});
if (result.error) {
  console.error('[electron-node] failed to launch Electron:', result.error.message);
  process.exit(1);
}
process.exit(result.status === null ? 1 : result.status);
