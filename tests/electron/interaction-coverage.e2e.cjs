#!/usr/bin/env node
/**
 * interaction-coverage.e2e.cjs — top-level runner for the v4.3 interaction
 * coverage suites (hidden/offscreen Electron, isolated HOME + fake devices).
 *
 *   node tests/electron/interaction-coverage.e2e.cjs
 *   INTERACTION_EVIDENCE_DIR=/path/to/evidence node tests/electron/interaction-coverage.e2e.cjs
 *   node tests/electron/interaction-coverage.e2e.cjs --only shell|settings|journeys
 *
 * Suites:
 *   interaction-shell.e2e.cjs      §1–§6  global bar / Omnibar / 9 domains (SSH / 终端 / WebSocket separated) /
 *                                         Home / SessionTabs / PaneHeader / Inspector
 *   interaction-settings.e2e.cjs   §7–§10 settings 6 sections / embedded tools /
 *                                         shortcuts / switching / zoom H-2 / reload
 *   interaction-journeys.e2e.cjs   §11    human journeys / Android failure matrix /
 *                                         FTP queue / IR / classic regression
 *
 * Every suite launches its own hidden Electron instance through
 * tests/electron/support/hidden/hidden-harness.cjs, writes evidence
 * (results-<suite>.json, dom/, screenshots/) and cleans up its processes and
 * temporary directories before exiting. A non-zero exit code means at least
 * one assertion FAILED (product defects are reported as FAIL in the results).
 */
'use strict';

const path = require('path');
const fs = require('fs');
const os = require('os');
const { spawnSync } = require('child_process');

const DIR = __dirname;
const EVIDENCE_DIR = process.env.INTERACTION_EVIDENCE_DIR || path.join(os.tmpdir(), 'seelelink-interaction-evidence');
fs.mkdirSync(EVIDENCE_DIR, { recursive: true });

const ALL = [
  { id: 'shell', file: 'interaction-shell.e2e.cjs' },
  { id: 'settings', file: 'interaction-settings.e2e.cjs' },
  { id: 'journeys', file: 'interaction-journeys.e2e.cjs' },
];

function argValue(flag) {
  const i = process.argv.indexOf(flag);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : '';
}
const only = argValue('--only');
const suites = only ? ALL.filter((s) => s.id === only) : ALL;
if (suites.length === 0) {
  console.error(`Unknown suite "${only}". Available: ${ALL.map((s) => s.id).join(', ')}`);
  process.exit(2);
}

const env = { ...process.env, INTERACTION_EVIDENCE_DIR: EVIDENCE_DIR };
const startedAt = new Date().toISOString();
const suiteSummaries = [];
let exitCode = 0;

for (const suite of suites) {
  console.log(`\n════════ ${suite.id} (${suite.file}) ════════`);
  const res = spawnSync(process.execPath, [path.join(DIR, suite.file)], { cwd: path.resolve(DIR, '..', '..'), env, stdio: 'inherit', timeout: 300000 });
  let totals = null;
  let failed = [];
  try {
    const payload = JSON.parse(fs.readFileSync(path.join(EVIDENCE_DIR, `results-${suite.id}.json`), 'utf8'));
    totals = payload.totals;
    failed = payload.results.filter((r) => r.status === 'FAIL').map((r) => ({ id: r.id, title: r.title }));
  } catch (e) { /* summary written below */ }
  suiteSummaries.push({ suite: suite.id, exitCode: res.status, signal: res.signal, totals, failed });
  if (res.status !== 0) exitCode = 1;
}

const aggregate = {
  finishedAt: new Date().toISOString(),
  startedAt,
  evidenceDir: EVIDENCE_DIR,
  suites: suiteSummaries,
  totals: suiteSummaries.reduce((acc, s) => {
    if (s.totals) {
      acc.total += s.totals.total;
      acc.passed += s.totals.passed;
      acc.failed += s.totals.failed;
      acc.skipped += s.totals.skipped;
    }
    return acc;
  }, { total: 0, passed: 0, failed: 0, skipped: 0 }),
};
fs.writeFileSync(path.join(EVIDENCE_DIR, 'summary.json'), JSON.stringify(aggregate, null, 2) + '\n');

console.log('\n════════ interaction coverage summary ════════');
for (const s of suiteSummaries) {
  const t = s.totals || { total: 0, passed: 0, failed: 0, skipped: 0 };
  console.log(`  ${s.suite.padEnd(9)} exit=${s.exitCode}  ${t.passed} passed / ${t.failed} failed / ${t.skipped} skipped (total ${t.total})`);
  for (const f of s.failed) console.log(`      FAIL ${f.id}: ${f.title}`);
}
console.log(`  TOTAL     ${aggregate.totals.passed} passed / ${aggregate.totals.failed} failed / ${aggregate.totals.skipped} skipped (total ${aggregate.totals.total})`);
console.log(`  evidence: ${EVIDENCE_DIR}/summary.json`);
process.exit(exitCode);
