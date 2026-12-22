/**
 * SeeleLink Test Runner
 *
 * Runs the automated test suites and fails closed:
 *   - offline: UI build smoke, FTP loopback e2e, log-session quota/roll
 *   - online:  Control API (TCP), MCP API (HTTP), feature coverage
 *              (requires a running SeeleLink instance on 9380/9381)
 *   - e2e:     Electron follow-up E2E (launches its own app; needs a display)
 *
 * Modes:
 *   node tests/run-all.cjs              # offline + online; FAILS if services are down
 *   node tests/run-all.cjs --offline    # offline only (CI offline gate)
 *   node tests/run-all.cjs --e2e        # Electron E2E only
 *   node tests/run-all.cjs --offline --e2e
 *   node tests/run-all.cjs --list       # show selected tests without running
 *
 * Missing services, missing test files or missing node_modules are reported as
 * failures with a non-zero exit code. Nothing is silently skipped.
 */
const { spawn } = require('child_process');
const fs = require('fs');
const path = require('path');
const net = require('net');

const TESTS_DIR = __dirname;
const REPO_ROOT = path.resolve(__dirname, '..');

const TESTS = [
  { name: 'UI Build Smoke Tests', file: 'ui-smoke.cjs', group: 'offline', needsElectron: false, requiresNodeModules: false },
  { name: 'FTP e2e (offline loopback)', file: 'ftp-e2e.cjs', group: 'offline', needsElectron: false, requiresNodeModules: true },
  { name: 'Log Session quota/roll (offline)', file: 'log-session-quota-roll.cjs', group: 'offline', needsElectron: false, requiresNodeModules: true },
  { name: 'Control API (TCP)', file: 'control-api-tcp.cjs', group: 'online', needsElectron: true, requiresNodeModules: true },
  { name: 'MCP API (HTTP)', file: 'mcp-api-http.cjs', group: 'online', needsElectron: true, needsMcp: true, requiresNodeModules: true },
  { name: 'Feature Coverage (Control + MCP)', file: 'integration/feature-coverage.test.cjs', group: 'online', needsElectron: true, needsMcp: true, requiresNodeModules: true },
  { name: 'Electron Follow-up E2E', file: 'electron/followup.e2e.cjs', group: 'e2e', needsElectron: false, requiresNodeModules: true },
];

const CONTROL_PORT = 9380;
const MCP_PORT = 9381;

function parseArgs(argv) {
  const flags = new Set(argv.filter((a) => a.startsWith('--')));
  return {
    offline: flags.has('--offline'),
    e2e: flags.has('--e2e'),
    list: flags.has('--list'),
  };
}

function selectGroups(args) {
  if (args.offline || args.e2e) {
    const groups = [];
    if (args.offline) groups.push('offline');
    if (args.e2e) groups.push('e2e');
    return groups;
  }
  return ['offline', 'online'];
}

/**
 * Pure planning step (unit-tested): decides which tests run and why others
 * fail. Never returns a "skipped" status for a selected test.
 */
function buildPlan({ groups, controlOk, mcpOk, fileExists, nodeModulesExists, tests = TESTS }) {
  const plan = [];
  for (const test of tests) {
    if (!groups.includes(test.group)) continue;
    if (!fileExists(test.file)) {
      plan.push({ ...test, status: 'failed', reason: `test file not found: tests/${test.file}` });
      continue;
    }
    if (test.requiresNodeModules && !nodeModulesExists) {
      plan.push({ ...test, status: 'failed', reason: 'node_modules is missing; run `npm ci` first' });
      continue;
    }
    if (test.needsElectron && !controlOk) {
      plan.push({ ...test, status: 'failed', reason: `Control API (127.0.0.1:${CONTROL_PORT}) is not running` });
      continue;
    }
    if (test.needsMcp && !mcpOk) {
      plan.push({ ...test, status: 'failed', reason: `MCP API (127.0.0.1:${MCP_PORT}) is not running` });
      continue;
    }
    plan.push({ ...test, status: 'run', reason: null });
  }
  return plan;
}

function checkPort(port, timeoutMs = 2000) {
  return new Promise((resolve) => {
    const client = new net.Socket();
    const timer = setTimeout(() => {
      client.destroy();
      resolve(false);
    }, timeoutMs);
    client.connect(port, '127.0.0.1', () => {
      clearTimeout(timer);
      client.destroy();
      resolve(true);
    });
    client.on('error', () => {
      clearTimeout(timer);
      client.destroy();
      resolve(false);
    });
  });
}

function runTest(test) {
  return new Promise((resolve) => {
    console.log('');
    const proc = spawn(process.execPath, [test.file], {
      cwd: TESTS_DIR,
      stdio: 'inherit',
    });
    proc.on('close', (code, signal) => resolve({ code: code === null ? 1 : code, signal }));
    proc.on('error', (e) => {
      console.error(`Failed to run ${test.name}: ${e.message}`);
      resolve({ code: 1, signal: null });
    });
  });
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const groups = selectGroups(args);

  console.log('='.repeat(60));
  console.log('SeeleLink Automated Test Suite');
  console.log('='.repeat(60));
  console.log(`Mode: ${groups.join(' + ')}`);

  const selected = TESTS.filter((t) => groups.includes(t.group));
  const notSelected = TESTS.filter((t) => !groups.includes(t.group));
  if (args.list) {
    for (const t of selected) console.log(`  [${t.group}] ${t.name} (tests/${t.file})`);
    return 0;
  }

  const needsOnline = selected.some((t) => t.needsElectron || t.needsMcp);
  let controlOk = false;
  let mcpOk = false;
  if (needsOnline) {
    console.log('\nChecking SeeleLink services...');
    controlOk = await checkPort(CONTROL_PORT);
    mcpOk = await checkPort(MCP_PORT);
    console.log(`  Control API (${CONTROL_PORT}): ${controlOk ? 'RUNNING' : 'NOT running'}`);
    console.log(`  MCP API (${MCP_PORT}): ${mcpOk ? 'RUNNING' : 'NOT running'}`);
    if (!controlOk || !mcpOk) {
      console.error('\nERROR: required services are not running; online tests will be marked FAILED.');
      console.error('       Start SeeleLink first, or run `npm run test:offline` for the offline gate.\n');
    }
  }

  const plan = buildPlan({
    groups,
    controlOk,
    mcpOk,
    fileExists: (file) => fs.existsSync(path.join(TESTS_DIR, file)),
    nodeModulesExists: fs.existsSync(path.join(REPO_ROOT, 'node_modules')),
  });

  const results = [];
  for (const entry of plan) {
    if (entry.status === 'failed') {
      console.log(`\n❌ ${entry.name}: FAILED before run — ${entry.reason}`);
      results.push({ name: entry.name, status: 'failed', reason: entry.reason });
      continue;
    }
    console.log(`\n${'─'.repeat(60)}`);
    console.log(`Running: ${entry.name}`);
    const { code, signal } = await runTest(entry);
    results.push({
      name: entry.name,
      status: code === 0 ? 'passed' : 'failed',
      reason: code === 0 ? null : signal ? `signal ${signal}` : `exit code ${code}`,
    });
  }

  // Summary
  console.log('\n' + '='.repeat(60));
  console.log('SUMMARY');
  console.log('='.repeat(60));
  for (const r of results) {
    const icon = r.status === 'passed' ? '✅' : '❌';
    console.log(`  ${icon} ${r.name}: ${r.status}${r.reason ? ` (${r.reason})` : ''}`);
  }
  if (notSelected.length) {
    console.log('\nNot selected in this mode:');
    for (const t of notSelected) console.log(`  - ${t.name} [${t.group}]`);
  }
  const failed = results.filter((r) => r.status === 'failed').length;
  const passed = results.length - failed;
  console.log(`\nTotal: ${results.length}, Passed: ${passed}, Failed: ${failed}`);
  if (failed > 0) {
    console.error('\nTest gate FAILED.');
    return 1;
  }
  return 0;
}

module.exports = { TESTS, parseArgs, selectGroups, buildPlan };

if (require.main === module) {
  main()
    .then((code) => process.exit(code))
    .catch((err) => {
      console.error('Fatal error:', err && err.stack ? err.stack : err);
      process.exit(1);
    });
}
