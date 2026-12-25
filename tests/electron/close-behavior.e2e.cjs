#!/usr/bin/env node
/**
 * close-behavior.e2e.cjs — verifies the main-window close handler source log
 * and hide-to-tray / real-quit paths (run seelelink-crash-cd-20261225).
 *
 * 1) close button (minimizeToTray=true) logs `Window close requested
 *    (quitting=false, minimizeToTray=true)` + `Window hidden to tray` and the
 *    window/app stays alive (background services keep running).
 * 2) real quit (app:quit) logs `Window close requested (quitting=true, ...)`
 *    then `Window closed` / `App quitting (before-quit)` / `App will-quit`.
 *
 * Run: env -u ELECTRON_RUN_AS_NODE node tests/electron/close-behavior.e2e.cjs
 */
'use strict';

const path = require('path');
const os = require('os');
const fs = require('fs');
const H = require('./interaction-helpers.cjs');

const EVIDENCE_DIR = process.env.INTERACTION_EVIDENCE_DIR || path.join(os.tmpdir(), 'seelelink-close-behavior-evidence');
const rec = H.createRecorder('close-behavior', EVIDENCE_DIR);
const check = (id, title, cond, expected, actual, extra) => rec.record(id, title, cond ? 'PASS' : 'FAIL', expected, actual, extra);

const SEED = {
  settings: {
    ui: { zoom: 100, layoutPreset: 'omni' },
    serial: { autoProbe: true },
    log: { enabled: true, path: null },
    followPath: { enabled: false },
    device: { allowLocalNetwork: false, lanAllowlist: [], tls: false },
    startup: { autoLaunch: false, launchHidden: false, minimizeToTray: true },
    update: { autoCheck: false },
  },
  connections: [],
  data: {},
};

function readLog(seeleDir) {
  const p = path.join(seeleDir, 'electron.log');
  return fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : '';
}

async function main() {
  let app = null;
  try {
    app = await H.launchApp({ name: 'close-behavior', config: SEED });
    const { win, session } = app;
    const logPath = path.join(session.seeleDir, 'electron.log');

    // 1) Window close button → hide to tray (not quit)
    await win.evaluate(() => { window.electronAPI?.windowClose?.(); });
    await H.waitFor(() => readLog(session.seeleDir).includes('Window hidden to tray'), 6000);
    const logAfterClose = readLog(session.seeleDir);
    const alive = await app.app.evaluate(({ BrowserWindow }) => {
      const wins = BrowserWindow.getAllWindows();
      return { count: wins.length, destroyed: wins.map(w => w.isDestroyed()), visible: wins.map(w => w.isVisible()) };
    });
    const closeLine = (logAfterClose.split('\n').find(l => l.includes('Window close requested')) || '').trim();
    check('CLOSE-HIDE-TO-TRAY',
      'close button logs trigger source (quitting=false, minimizeToTray=true), hides to tray, keeps window/app alive',
      closeLine.includes('Window close requested (quitting=false, minimizeToTray=true)')
        && logAfterClose.includes('Window hidden to tray')
        && alive.count === 1 && alive.destroyed.every(d => d === false)
        && !logAfterClose.includes('App quitting (before-quit)'),
      { closeLine: 'Window close requested (quitting=false, minimizeToTray=true)', hidden: true, alive: 1, quitting: false },
      { closeLine, alive, hasHidden: logAfterClose.includes('Window hidden to tray'), hasBeforeQuit: logAfterClose.includes('App quitting (before-quit)') });

    // 2) Real quit (app:quit) → clean quit path
    try {
      await win.evaluate(() => { window.electronAPI?.appQuit?.(); });
    } catch (e) { /* renderer may close before evaluate resolves */ }
    await H.waitFor(() => {
      const l = readLog(session.seeleDir);
      return l.includes('App quitting (before-quit)') && l.includes('App will-quit');
    }, 8000);
    const logAfterQuit = readLog(session.seeleDir);
    const quitCloseLine = (logAfterQuit.split('\n').filter(l => l.includes('Window close requested')).pop() || '').trim();
    check('QUIT-LOGS-SOURCE-AND-CLEANUP',
      'real quit logs quitting=true close request then Window closed / App quitting / App will-quit cleanup',
      quitCloseLine.includes('Window close requested (quitting=true, minimizeToTray=true)')
        && logAfterQuit.includes('Window closed')
        && logAfterQuit.includes('App quitting (before-quit)')
        && logAfterQuit.includes('App will-quit — cleaning up')
        && logAfterQuit.includes('Plugin manager shut down'),
      { closeLine: 'Window close requested (quitting=true, minimizeToTray=true)', closed: true, cleanup: true },
      { quitCloseLine, hasClosed: logAfterQuit.includes('Window closed'), hasWillQuit: logAfterQuit.includes('App will-quit — cleaning up'), hasPluginShutdown: logAfterQuit.includes('Plugin manager shut down'), logPath });
  } catch (e) {
    check('CLOSE-BEHAVIOR-FATAL', 'close behavior suite', false, 'no exception', e.stack || e.message);
  } finally {
    if (app) { try { await app.cleanup(); } catch (e) { /* ignore */ } }
  }
  const payload = rec.writeSummary([], {});
  const failed = payload.results.filter((r) => r.status === 'FAIL');
  console.log(`\nclose-behavior: ${payload.totals.passed} passed / ${failed.length} failed (total ${payload.totals.total})`);
  process.exit(failed.length ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
