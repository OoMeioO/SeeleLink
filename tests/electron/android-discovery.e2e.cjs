/**
 * Android LAN/mDNS auto-discovery hidden E2E.
 *
 * Launches the built app offscreen/hidden with an isolated HOME, fake adb and
 * fake `adb mdns services` output (no real Android device or LAN traffic).
 * Verifies that automatic discovery (not just the manual button) finds an
 * Android 11+ Wireless Debugging device advertised via _adb-tls-connect._tcp
 * in both the default Omni layout and the classic layout.
 *
 * Run: npm run build && node tests/electron/android-discovery.e2e.cjs
 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const { launchHidden } = require('./support/hidden/hidden-harness.cjs');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const results = [];

function check(id, title, pass, expected, actual) {
  const status = pass ? 'PASS' : 'FAIL';
  results.push({ id, title, status, expected, actual });
  console.log(`[${status}] ${id} ${title}`);
  if (!pass) {
    console.log(`        expected: ${JSON.stringify(expected)}`);
    console.log(`        actual:   ${JSON.stringify(actual)}`);
  }
}

async function waitFor(fn, timeoutMs = 10000, interval = 150) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    try {
      const v = await fn();
      if (v) return v;
    } catch (e) { /* retry */ }
    await sleep(interval);
  }
  return null;
}

async function runCase(name, layout, deviceId, mdnsLine) {
  const runDir = fs.mkdtempSync(path.join(os.tmpdir(), `seele-android-discovery-${name}-`));
  const mdnsFile = path.join(runDir, 'mdns-services.txt');
  fs.writeFileSync(mdnsFile, mdnsLine + '\n');
  const config = {
    settings: { ui: { layoutPreset: layout } },
    connections: [],
    data: {},
  };
  const session = await launchHidden({
    runDir,
    config,
    waitForGlobalBar: layout === 'omni',
    env: { FAKE_ADB_MDNS_FILE: mdnsFile },
  });
  const { win } = session;
  try {
    if (layout === 'omni') {
      await win.click('[data-testid="domain-rail-android"]');
      const found = await waitFor(async () => win.locator(`[data-discovery-item="android:${deviceId}"]`).count());
      const info = await win.evaluate((id) => {
        const item = document.querySelector(`[data-discovery-item="android:${id}"]`);
        const auto = document.querySelector('[data-testid="android-domain-autoscan"]');
        const note = document.querySelector('[data-testid="android-discovery-note"]');
        return {
          itemText: item ? item.innerText.replace(/\s+/g, ' ').trim() : '',
          autoExists: !!auto,
          autoChecked: auto ? auto.checked : null,
          note: note ? note.innerText.trim() : '',
        };
      }, deviceId);
      const adbLog = session.adbLogText();
      check(`OMNI-${name}-DISCOVERED`, 'Omni Android panel auto-discovers mDNS wireless-debugging device',
        !!found && info.itemText.includes('Pixel 8'), { item: `android:${deviceId}`, textIncludes: 'Pixel 8' }, { found, info });
      check(`OMNI-${name}-AUTOSCAN`, 'Omni Android panel exposes default-on 自动扫描 toggle',
        info.autoExists && info.autoChecked === true, { autoExists: true, autoChecked: true }, info);
      check(`OMNI-${name}-ADB`, 'Auto discovery runs adb mdns services + adb connect',
        adbLog.includes('"mdns","services"') && adbLog.includes(`"connect","${deviceId}"`),
        { mdns: true, connect: deviceId }, { adbLogTail: adbLog.slice(-600) });
    } else {
      await win.waitForSelector('[data-nav-tab="android"]', { timeout: 12000 });
      await win.click('[data-nav-tab="android"]');
      const found = await waitFor(async () => win.locator(`[data-testid="android-sidebar-device-${deviceId}"]`).count());
      const info = await win.evaluate((id) => {
        const row = document.querySelector(`[data-testid="android-sidebar-device-${id}"]`);
        const auto = document.querySelector('[data-testid="android-sidebar-autoscan"]');
        return {
          rowText: row ? row.innerText.replace(/\s+/g, ' ').trim() : '',
          autoExists: !!auto,
          autoChecked: auto ? auto.checked : null,
        };
      }, deviceId);
      const adbLog = session.adbLogText();
      check(`CLASSIC-${name}-DISCOVERED`, 'Classic Android sidebar auto-discovers mDNS device without clicking manual scan',
        !!found && info.rowText.includes('Pixel 8'), { row: `android-sidebar-device-${deviceId}`, textIncludes: 'Pixel 8' }, { found, info });
      check(`CLASSIC-${name}-AUTOSCAN`, 'Classic Android sidebar auto-scan toggle is on by default',
        info.autoExists && info.autoChecked === true, { autoExists: true, autoChecked: true }, info);
      check(`CLASSIC-${name}-ADB`, 'Classic auto scan runs adb mdns services + adb connect',
        adbLog.includes('"mdns","services"') && adbLog.includes(`"connect","${deviceId}"`),
        { mdns: true, connect: deviceId }, { adbLogTail: adbLog.slice(-600) });
    }
    const hidden = await session.getHiddenState();
    check(`${name}-HIDDEN`, 'Window stayed hidden/offscreen with mock keychain',
      hidden.windows.length > 0 && hidden.windows.every((w) => w.visible === false && w.focused === false
        && w.constructorOptions && w.constructorOptions.offscreen === true && w.constructorOptions.show === false)
        && hidden.dockVisible === false && hidden.commandLine.useMockKeychain === true,
      { hidden: true }, hidden);
  } finally {
    const closed = await session.close();
    check(`${name}-CLEANUP`, 'No residual Electron process and isolated run dir removed',
      Array.isArray(closed.residual) && closed.residual.length === 0 && closed.runDirRemoved === true,
      { residual: [], runDirRemoved: true }, closed);
  }
}

(async () => {
  try {
    await runCase('MDNS-OMNI', 'omni', '192.168.1.60:41234', 'adb-MOCK\t_adb-tls-connect._tcp\t192.168.1.60:41234');
    await runCase('MDNS-CLASSIC', 'classic', '192.168.1.61:41235', 'adb-MOCK2\t_adb-tls-connect._tcp\t192.168.1.61:41235');
  } catch (e) {
    check('FATAL', 'Hidden Android discovery E2E ran without exception', false, 'no exception', e.stack || e.message);
  }
  const failed = results.filter((r) => r.status !== 'PASS').length;
  console.log(`\nAndroid discovery hidden E2E: ${results.length - failed} passed / ${failed} failed`);
  process.exit(failed > 0 ? 1 : 0);
})();
