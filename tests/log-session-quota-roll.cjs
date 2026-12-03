// Smoke test for log-session.cjs: quota LRU cleanup + single-file rollover + tag filter.
// Run: node tests/log-session-quota-roll.cjs
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { createLogSessionOps } = require('../electron/log-session.cjs');

const tmp = os.tmpdir();
const root = path.join(tmp, 'sl-logsmoke');
fs.rmSync(root, { recursive: true, force: true });

(async () => {
  // 1) Quota LRU cleanup ------------------------------------------------
  const ops = createLogSessionOps({ log: () => {} });
  ops.getSetConfig({ logsRoot: root, maxFileMb: 1, maxTotalMb: 3 });
  for (let i = 0; i < 4; i++) {
    const dir = path.join(root, `dev${i}`, `20260920-12000${i}`);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'seg-0001.log'), Buffer.alloc(1.2 * 1024 * 1024, 'x'));
    const d = new Date(Date.now() + i * 60000);
    fs.utimesSync(dir, d, d);
  }
  let l = ops.list();
  console.log('quota: initial sessions', l.sessions.length, 'totalMb', l.totalMb.toFixed(2));
  const c = ops.cleanup();
  console.log('quota: removed', c.removed.map((r) => r.session).join(','));
  l = ops.list();
  console.log('quota: after totalMb', l.totalMb.toFixed(2), 'sessions', l.sessions.length, l.totalMb <= 3 ? 'OK' : 'FAIL');
  if (l.totalMb > 3) process.exitCode = 1;

  // 2) Fake logcat child injected via spawnAdb hook (streams logcat-ish lines,
  //    1/5 matching the EXCLUDE tags, rest matching the KEEP tag).
  // Big-ish lines (~340B) so rollover triggers quickly; 1/5 excluded by tag filter.
  const fakeChild = () => {
    // eslint-disable-next-line
    return require('child_process').spawn(process.execPath, ['-e', `
      let n = 0;
      const keep = 'sample_tag watchdog stuff xyz |'.repeat(10);
      const excl = 'noise_a noise_b INFO noise_mark job |'.repeat(10);
      const iv = setInterval(() => {
        if (++n > 4000) { clearInterval(iv); process.exit(0); }
        process.stdout.write((n % 5 === 0 ? excl : keep) + '...\\n');
      }, 1);
    `], { windowsHide: true });
  };

  const ops2 = createLogSessionOps({ log: () => {}, findAdbPath: () => '', spawnAdb: fakeChild });
  ops2.getSetConfig({ logsRoot: root, maxFileMb: 1, maxTotalMb: 200 });
  const s = ops2.startLogcat('c1', {
    device: 'dut1', tags: ['sample_tag'], excludeTags: ['noise_b', 'noise_c'], maxFileMb: 1, maxTotalMb: 200,
  });
  console.log('roll: session created', s.ok, s.sessionId, s.sessionDir);

  // Let it stream ~2000 lines (~368KB, under 1MB cap → single file)
  await new Promise((res) => setTimeout(res, 1200));
  const files = fs.readdirSync(s.sessionDir).filter((f) => f.endsWith('.log'));
  const sizeMb = fs.statSync(path.join(s.sessionDir, files[0])).size / (1024 * 1024);
  console.log('roll: files', files.join(','), 'sizeMb', sizeMb.toFixed(2));
  // True single-file: under 1MB cap so NO seg-0002 yet
  console.log('roll: single-file OK?', files.length === 1);
  if (files.length !== 1) process.exitCode = 1;

  // Verify filtering: file must contain sample_tag, must NOT contain noise tags
  const text = fs.readFileSync(path.join(s.sessionDir, files[0]), 'utf8');
  const hasKeep = text.includes('sample_tag');
  const hasExcluded = text.includes('noise_a noise_b') || text.includes('noise_mark');
  console.log('filter: keeps sample_tag?', hasKeep, '| excludes noise tags?', !hasExcluded, (hasKeep && !hasExcluded) ? 'OK' : 'FAIL');
  if (!(hasKeep && !hasExcluded)) process.exitCode = 1;

  const st = ops2.stopLogcat('c1');
  console.log('roll: stopped, sizeMb', (st.sizeMb || 0).toFixed(2));

  // 3) Rollover via tiny cap (~500B): a 320B line exceeds it in 2 lines → seg-0002+.
  const ops3 = createLogSessionOps({ log: () => {}, findAdbPath: () => '', spawnAdb: fakeChild });
  ops3.getSetConfig({ logsRoot: root, maxFileMb: 0.0005, maxTotalMb: 200 });
  const s3 = ops3.startLogcat('c2', { device: 'dut1', tags: ['sample_tag'], excludeTags: ['noise_b', 'noise_c'] });
  await new Promise((res) => setTimeout(res, 1500));
  const files3 = fs.readdirSync(s3.sessionDir).filter((f) => f.endsWith('.log')).sort();
  // Stop child BEFORE asserting/cleanup so the write stream is closed and root
  // removal doesn't hit a still-streaming session (earlier: ENOENT on live write).
  const stop3 = ops3.stopLogcat('c2');
  console.log('roll: capped files', files3.join(','), '→ expect ≥2 files (rollover) ', files3.length >= 2 ? 'OK' : 'FAIL');
  if (files3.length < 2) process.exitCode = 1;

  // 4) Cleanup smoke on root
  const c2 = ops3.cleanup();
  console.log('final cleanup:', c2.removed.length, 'removed,', c2.totalMb.toFixed(2), 'MB left');

  console.log('SMOKE DONE');
  fs.rmSync(root, { recursive: true, force: true });
})().catch((e) => { console.error('SMOKE ERROR', e); fs.rmSync(root, { recursive: true, force: true }); process.exit(1); });