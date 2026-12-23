#!/usr/bin/env node
'use strict';

/**
 * Hidden-harness smoke check.
 *
 *   node tests/electron/support/hidden/smoke.cjs
 *
 * Verifies the interaction-coverage worktree can launch the built app hidden
 * (offscreen + mock keychain + fake adb/tailscale/serial), run a couple of
 * interactions, close cleanly and leave no Electron process behind.
 */
const { launchHidden } = require('./hidden-harness.cjs');

const checks = [];
function check(id, ok, detail) {
  checks.push({ id, ok: !!ok, detail });
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${id}${ok ? '' : ' :: ' + JSON.stringify(detail)}`);
}

async function main() {
  const session = await launchHidden({ fakeSerialPorts: ['/dev/cu.seelelink-fake0', '/dev/cu.seelelink-fake1'] });
  const { win } = session;
  try {
    const hidden = await session.getHiddenState();
    check('hidden-window', hidden.windows.length > 0
      && hidden.windows.every(w => w.visible === false && w.focused === false && w.focusable === false)
      && hidden.dockVisible === false
      && hidden.safeStorageCheck?.available === true && hidden.safeStorageCheck?.roundtrip === true, hidden);

    const bar = await win.evaluate(() => ({
      exists: !!document.querySelector('[data-testid="global-bar"]'),
      domains: document.querySelectorAll('[data-testid="domain-rail"] [data-domain-id]').length,
      home: !!document.querySelector('[data-testid="home-page"]'),
    }));
    check('shell-rendered', bar.exists && bar.domains === 7 && bar.home, bar);

    await win.locator('[data-testid="domain-rail-serial"]').click();
    await win.locator('[data-testid="domain-panel"][data-domain-panel="serial"]').waitFor({ state: 'visible', timeout: 8000 });
    await win.waitForTimeout(500);
    const serial = await win.evaluate(() => ({
      rows: [...document.querySelectorAll('[data-discovery-item^="serial:"]')].map(el => el.getAttribute('data-discovery-item')),
      empty: !!document.querySelector('[data-testid="domain-empty-serial"]'),
    }));
    check('fake-serial-discovery', serial.rows.length === 2 && serial.rows.includes('serial:/dev/cu.seelelink-fake0'), serial);

    await win.keyboard.press(process.platform === 'darwin' ? 'Meta+k' : 'Control+k');
    await win.locator('[data-command-palette]').waitFor({ state: 'visible', timeout: 8000 });
    await win.keyboard.press('Escape');
    await win.locator('[data-command-palette]').waitFor({ state: 'hidden', timeout: 5000 });
    check('palette-open-escape', true, true);

    const fakeAdb = await win.evaluate(() => window.electronAPI.execAdb(['devices', '-l']));
    check('fake-adb', !!fakeAdb && fakeAdb.ok === true && String(fakeAdb.stdout || '').includes('MOCK123'), fakeAdb);

    check('no-page-errors', session.pageErrors.length === 0, session.pageErrors.slice(0, 3));
  } finally {
    const cleanup = await session.close();
    check('cleanup-no-residual', cleanup.residual.length === 0, cleanup.residual);
    check('cleanup-run-dir-removed', cleanup.runDirRemoved, cleanup);
  }

  const failed = checks.filter(c => !c.ok);
  console.log(`\nHIDDEN SMOKE: ${checks.length - failed.length}/${checks.length} passed, ${failed.length} failed`);
  process.exit(failed.length ? 1 : 0);
}

main().catch((e) => {
  console.error(e && e.stack ? e.stack : e);
  process.exit(1);
});
