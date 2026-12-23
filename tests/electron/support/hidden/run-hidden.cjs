#!/usr/bin/env node
'use strict';

/**
 * Run any Playwright Electron test under the offscreen/hidden wrapper.
 *
 *   node tests/electron/support/hidden/run-hidden.cjs tests/electron/v43-omni.e2e.cjs
 *
 * Sets NODE_OPTIONS=--require=force-hidden-playwright.cjs so every
 * electron.launch() is redirected to the offscreen wrapper with
 * --hidden --use-mock-keychain --password-store=basic.
 */
const path = require('path');
const fs = require('fs');
const { spawnSync } = require('child_process');

const REPO = path.resolve(__dirname, '..', '..', '..', '..');
const FORCE = path.join(__dirname, 'force-hidden-playwright.cjs');
const WRAPPER_APP = path.join(__dirname, 'offscreen-app');

const script = process.argv[2];
if (!script) {
  console.error('Usage: node tests/electron/support/hidden/run-hidden.cjs <test-script.cjs> [args...]');
  process.exit(2);
}
const resolvedScript = path.resolve(process.cwd(), script);
if (!fs.existsSync(resolvedScript)) {
  console.error(`Test script not found: ${resolvedScript}`);
  process.exit(2);
}

const existingNodeOptions = process.env.NODE_OPTIONS || '';
const nodeOptions = `${existingNodeOptions} --require=${FORCE}`.trim();
const auditFile = process.env.SEELE_HIDDEN_AUDIT_FILE || '';
const env = {
  ...process.env,
  NODE_OPTIONS: nodeOptions,
  SEELE_HIDDEN_SNAPSHOT: REPO,
  SEELE_HIDDEN_WRAPPER: WRAPPER_APP,
  SEELE_HIDDEN_AUDIT_FILE: auditFile,
  SEELE_HIDDEN_BLOCK_PORTS: '1',
};
delete env.ELECTRON_RUN_AS_NODE;

const result = spawnSync(process.execPath, [resolvedScript, ...process.argv.slice(3)], {
  cwd: REPO,
  env,
  stdio: 'inherit',
});
if (result.error) {
  console.error(result.error.message);
  process.exit(1);
}
process.exit(result.status === null ? 1 : result.status);
