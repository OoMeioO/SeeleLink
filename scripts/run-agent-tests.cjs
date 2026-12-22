#!/usr/bin/env node
/**
 * run-agent-tests.cjs — run the Device Agent Python unittest suite
 *
 * The agent tests live in `agent/tests` (merged from the Device Agent lane)
 * and use only the Python standard library. Missing tests or a missing
 * Python interpreter are failures, never silent skips.
 *
 * Usage:
 *   node scripts/run-agent-tests.cjs
 *   node scripts/run-agent-tests.cjs --agent-dir <path-to-agent-dir>
 */
const { spawnSync } = require('child_process');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');

function parseArgs(argv) {
  const idx = argv.indexOf('--agent-dir');
  return {
    agentDir: idx >= 0 && argv[idx + 1]
      ? path.resolve(process.cwd(), argv[idx + 1])
      : path.join(ROOT, 'agent'),
  };
}

function resolvePython() {
  const candidates = [];
  if (process.env.PYTHON) candidates.push(process.env.PYTHON);
  candidates.push('python3', 'python');
  for (const cmd of candidates) {
    const res = spawnSync(cmd, ['--version'], { encoding: 'utf8' });
    if (!res.error && res.status === 0) {
      const version = `${res.stdout || ''}${res.stderr || ''}`.trim();
      return { cmd, version };
    }
  }
  return null;
}

function main() {
  const { agentDir } = parseArgs(process.argv.slice(2));
  const testsDir = path.join(agentDir, 'tests');
  if (!fs.existsSync(testsDir) || !fs.statSync(testsDir).isDirectory()) {
    console.error(`[agent-tests] ERROR: agent tests directory not found: ${testsDir}`);
    console.error('[agent-tests] This gate requires agent/tests (Device Agent lane). Refusing to skip.');
    process.exit(1);
  }
  const testFiles = fs.readdirSync(testsDir).filter((name) => /^test_.*\.py$/.test(name));
  if (testFiles.length === 0) {
    console.error(`[agent-tests] ERROR: no test_*.py files found in ${testsDir}`);
    process.exit(1);
  }

  const python = resolvePython();
  if (!python) {
    console.error('[agent-tests] ERROR: python3/python interpreter not found');
    process.exit(1);
  }
  console.log(`[agent-tests] ${python.version} (${python.cmd}), ${testFiles.length} test files in ${path.relative(ROOT, testsDir) || testsDir}`);

  const result = spawnSync(python.cmd, ['-m', 'unittest', 'discover', '-s', 'tests', '-v'], {
    cwd: agentDir,
    stdio: 'inherit',
  });
  if (result.error) {
    console.error(`[agent-tests] ERROR: failed to launch ${python.cmd}: ${result.error.message}`);
    process.exit(1);
  }
  process.exit(result.status === null ? 1 : result.status);
}

main();
