#!/usr/bin/env node
'use strict';

/**
 * Harness + test-hook self-check for interaction tests.
 *
 *   node tests/electron/support/hidden/harness-selfcheck.cjs
 *
 * Exercises the hidden harness, fake adb/serial, and a sample of the
 * data-testid hooks added for the interaction coverage work. Kiana can copy
 * patterns from here into tests/electron/*.e2e.cjs.
 */
const { launchHidden } = require('./hidden-harness.cjs');

const checks = [];
function check(id, ok, detail) {
  checks.push({ id, ok: !!ok, detail });
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${id}${ok ? '' : ' :: ' + JSON.stringify(detail)}`);
}

const CONFIG = {
  settings: { ui: { zoom: 100, layoutPreset: 'omni' } },
  connections: [
    { id: 'conn-term', name: '本地终端', type: 'cmd', favorite: false, lastUsedAt: Date.now() },
    { id: 'conn-ssh', name: '验收 SSH', type: 'ssh', host: '127.0.0.1', port: '22', username: 'tester', favorite: true, lastUsedAt: Date.now() - 1000 },
  ],
  data: {
    ir: {
      deviceTypes: [{ id: 'dt-tv', name: '电视', category: 'tv' }],
      commands: [{ id: 'cmd-power', name: '电源', category: '电视', deviceTypeId: 'dt-tv', adbArgs: ['shell', 'input', 'keyevent', '26'], description: 'KEYCODE_POWER' }],
      devices: [{ id: 'ir-tv', name: '客厅电视', connectionType: 'usb-adb', adbDeviceId: 'MOCK123', deviceTypeId: 'dt-tv' }],
      sequences: [{ id: 'seq-wake', name: '开机序列', deviceId: 'ir-tv', steps: [{ commandId: 'cmd-power', delayMs: 10 }] }],
    },
    adbTunnels: [],
  },
};

async function main() {
  const session = await launchHidden({
    config: CONFIG,
    fakeSerialPorts: ['/dev/cu.seelelink-fake0', '/dev/cu.seelelink-fake1'],
    env: { FAKE_ADB_CONNECT_FAIL_PATTERN: '^192\\.0\\.2\\.1:' },
  });
  const { win } = session;
  try {
    // 1. hidden precondition
    const hidden = await session.getHiddenState();
    check('hidden-window', hidden.windows.length > 0
      && hidden.windows.every(w => w.visible === false && w.focused === false && w.focusable === false && w.constructorOptions?.offscreen === true)
      && hidden.dockVisible === false && hidden.safeStorageCheck?.roundtrip === true, hidden);

    // 2. Library sidebar saved-row menu hooks
    // Default selected domain is terminal; click another domain first so
    // clicking terminal expands its panel instead of collapsing to icons.
    await win.locator('[data-testid="domain-rail-android"]').click();
    await win.locator('[data-testid="domain-panel"][data-domain-panel="android"]').waitFor({ state: 'visible', timeout: 8000 });
    await win.locator('[data-testid="domain-rail-terminal"]').click();
    await win.locator('[data-testid="domain-panel"][data-domain-panel="terminal"]').waitFor({ state: 'visible', timeout: 8000 });
    await win.locator('[data-testid="lib-more-conn-term"]').click();
    await win.locator('[data-lib-menu="conn-term"]').waitFor({ state: 'visible', timeout: 4000 });
    const menu = await win.evaluate(() => ({
      fav: !!document.querySelector('[data-testid="lib-fav-conn-term"]'),
      runPreset: !!document.querySelector('[data-testid="lib-menu-run-preset"]'),
      split: !!document.querySelector('[data-testid="lib-menu-split"]'),
      del: !!document.querySelector('[data-testid="lib-menu-delete"]'),
    }));
    check('sidebar-menu-testids', menu.fav && menu.runPreset && menu.split && menu.del, menu);
    await win.keyboard.press('Escape');
    await win.locator('[data-lib-menu="conn-term"]').waitFor({ state: 'hidden', timeout: 3000 });
    check('sidebar-menu-escape', true, true);

    // 3. Fake serial click opens a session
    await win.locator('[data-testid="domain-rail-serial"]').click();
    await win.locator('[data-testid="domain-panel"][data-domain-panel="serial"]').waitFor({ state: 'visible', timeout: 8000 });
    await win.locator('[data-discovery-item="serial:/dev/cu.seelelink-fake0"]').waitFor({ state: 'visible', timeout: 8000 });
    await win.locator('[data-discovery-item="serial:/dev/cu.seelelink-fake0"]').click();
    await win.locator('[data-testid="session-tabs"]').waitFor({ state: 'visible', timeout: 10000 });
    const serialTab = await win.evaluate(() => ({
      tabs: !!document.querySelector('[data-testid="session-tabs"]'),
      closeBtn: !!document.querySelector('[data-testid^="session-tab-close-"]'),
      pane: !!document.querySelector('[data-testid="pane-header"]'),
    }));
    check('fake-serial-session', serialTab.tabs && serialTab.closeBtn && serialTab.pane, serialTab);
    await win.locator('[data-testid="pane-close"]').click();
    await win.locator('[data-testid="session-tabs"]').waitFor({ state: 'hidden', timeout: 5000 });
    check('close-session-hides-tabs', true, true);

    // 4. Settings general / appearance / theme gallery hooks
    await win.locator('[data-testid="global-settings-button"]').click();
    await win.locator('[data-testid="settings-page"]').waitFor({ state: 'visible', timeout: 8000 });
    // Default settings section is integrations; navigate to general explicitly.
    await win.locator('[data-testid="settings-nav-general"]').click();
    await win.locator('[data-settings-panel="general"]').waitFor({ state: 'visible', timeout: 5000 });
    await win.waitForSelector('[data-testid="startup-autoLaunch"]', { timeout: 5000 }).catch(() => {});
    const general = await win.evaluate(() => ({
      logEnabled: !!document.querySelector('[data-testid="log-enabled"]'),
      logPath: !!document.querySelector('[data-testid="log-path-input"]'),
      logSave: !!document.querySelector('[data-testid="log-save"]'),
      follow: !!document.querySelector('[data-testid="follow-path-toggle"]'),
      configOpen: !!document.querySelector('[data-testid="config-open"]'),
      configCopy: !!document.querySelector('[data-testid="config-copy"]'),
      capture: !!document.querySelector('[data-testid="window-capture-auto"]'),
      startup: !!document.querySelector('[data-testid="startup-autoLaunch"]'),
    }));
    check('settings-general-testids', Object.values(general).every(Boolean), general);

    await win.locator('[data-testid="settings-nav-appearance"]').click();
    await win.locator('[data-settings-panel="appearance"]').waitFor({ state: 'visible', timeout: 5000 });
    const appearance = await win.evaluate(() => ({
      zoomMinus: !!document.querySelector('[data-testid="zoom-minus"]'),
      zoomPlus: !!document.querySelector('[data-testid="zoom-plus"]'),
      gallery: !!document.querySelector('[data-testid="open-theme-gallery"]'),
      reset: !!document.querySelector('[data-testid="theme-reset-default"]'),
    }));
    check('settings-appearance-testids', Object.values(appearance).every(Boolean), appearance);
    await win.locator('[data-testid="open-theme-gallery"]').click();
    await win.locator('[data-theme-gallery-tab="builtin"]').waitFor({ state: 'visible', timeout: 5000 });
    const gallery = await win.evaluate(() => ({
      reset: !!document.querySelector('[data-testid="theme-gallery-reset"]'),
      darkToggle: !!document.querySelector('[data-testid="theme-group-dark-toggle"]'),
      cards: document.querySelectorAll('[data-theme-card]').length,
    }));
    check('theme-gallery-testids', gallery.reset && gallery.darkToggle && gallery.cards > 0, gallery);
    await win.locator('[data-testid="modal-close"]').click();
    await win.locator('[data-theme-gallery-tab="builtin"]').waitFor({ state: 'hidden', timeout: 5000 });

    // 5. Integrations: WebBridge + ADB Bridge expand/new tunnel hooks
    await win.locator('[data-testid="settings-nav-integrations"]').click();
    await win.locator('[data-settings-panel="integrations"]').waitFor({ state: 'visible', timeout: 5000 });
    const integrations = await win.evaluate(() => ({
      wbToggle: !!document.querySelector('[data-testid="webbridge-toggle"]'),
      wbInput: !!document.querySelector('[data-testid="webbridge-token-input"]'),
      wbSave: !!document.querySelector('[data-testid="webbridge-token-save"]'),
      adbToggle: !!document.querySelector('[data-testid="adb-bridge-settings-toggle"]'),
      controlRestart: !!document.querySelector('[data-testid="control-restart"]'),
    }));
    check('settings-integrations-testids', Object.values(integrations).every(Boolean), integrations);
    await win.locator('[data-testid="adb-bridge-settings-toggle"]').click();
    await win.locator('[data-testid="adb-bridge-settings-new"]').click();
    await win.locator('[data-testid="adb-bridge-host"]').waitFor({ state: 'visible', timeout: 5000 });
    const adbBridge = await win.evaluate(() => ({
      item: document.querySelectorAll('[data-testid^="adb-bridge-item-"]').length,
      name: !!document.querySelector('[data-testid="adb-bridge-name"]'),
      host: !!document.querySelector('[data-testid="adb-bridge-host"]'),
      save: !!document.querySelector('[data-testid="adb-bridge-save"]'),
      start: !!document.querySelector('[data-testid="adb-bridge-start"]'),
    }));
    check('adb-bridge-testids', adbBridge.item >= 1 && adbBridge.name && adbBridge.host && adbBridge.save && adbBridge.start, adbBridge);

    // 6. Tools: presets / logs / IR library hooks
    await win.locator('[data-testid="settings-nav-tools"]').click();
    await win.locator('[data-testid="preset-page"]').waitFor({ state: 'visible', timeout: 8000 });
    await win.waitForFunction(() => document.querySelectorAll('[data-testid^="preset-item-"]').length > 0, null, { timeout: 8000 }).catch(() => {});
    const presets = await win.evaluate(() => ({
      refresh: !!document.querySelector('[data-testid="preset-refresh"]'),
      items: document.querySelectorAll('[data-testid^="preset-item-"]').length,
      first: document.querySelector('[data-testid^="preset-item-"]')?.getAttribute('data-testid') || null,
    }));
    check('preset-page-testids', presets.refresh && presets.items > 0, presets);
    if (presets.first) {
      await win.locator(`[data-testid="${presets.first}"]`).click();
      await win.locator('[data-testid="preset-run"]').waitFor({ state: 'visible', timeout: 4000 });
      check('preset-run-testid', true, true);
    }
    await win.locator('[data-testid="settings-tool-tab-logs"]').click();
    await win.locator('[data-testid="logs-page"]').waitFor({ state: 'visible', timeout: 5000 });
    const logs = await win.evaluate(() => ({
      cleanup: !!document.querySelector('[data-testid="logs-cleanup"]'),
      refresh: !!document.querySelector('[data-testid="logs-refresh"]'),
      maxFile: !!document.querySelector('[data-testid="logs-max-file"]'),
      save: !!document.querySelector('[data-testid="logs-save"]'),
    }));
    check('logs-page-testids', Object.values(logs).every(Boolean), logs);
    await win.locator('[data-testid="settings-tool-tab-ir-library"]').click();
    await win.locator('[data-testid="ir-add-command"]').waitFor({ state: 'visible', timeout: 5000 });
    const irCommands = await win.evaluate(() => ({
      add: !!document.querySelector('[data-testid="ir-add-command"]'),
      edit: !!document.querySelector('[data-testid="ir-command-edit-cmd-power"]'),
      del: !!document.querySelector('[data-testid="ir-command-delete-cmd-power"]'),
    }));
    check('ir-command-testids', Object.values(irCommands).every(Boolean), irCommands);
    await win.locator('[data-testid="settings-ir-tab-sequences"]').click();
    await win.locator('[data-testid="ir-add-sequence"]').waitFor({ state: 'visible', timeout: 4000 });
    const irSeq = await win.evaluate(() => ({
      add: !!document.querySelector('[data-testid="ir-add-sequence"]'),
      run: !!document.querySelector('[data-testid="ir-sequence-run-seq-wake"]'),
      del: !!document.querySelector('[data-testid="ir-sequence-delete-seq-wake"]'),
    }));
    check('ir-sequence-testids', Object.values(irSeq).every(Boolean), irSeq);
    await win.locator('[data-testid="settings-ir-tab-types"]').click();
    await win.locator('[data-testid="ir-add-type"]').waitFor({ state: 'visible', timeout: 4000 });
    const irTypes = await win.evaluate(() => ({
      add: !!document.querySelector('[data-testid="ir-add-type"]'),
      edit: !!document.querySelector('[data-testid="ir-type-edit-dt-tv"]'),
      del: !!document.querySelector('[data-testid="ir-type-delete-dt-tv"]'),
    }));
    check('ir-type-testids', Object.values(irTypes).every(Boolean), irTypes);

    // 7. Android manual IP success + failure error bar
    await win.locator('[data-testid="global-view-name"]').click();
    await win.locator('[data-testid="home-page"]').waitFor({ state: 'visible', timeout: 5000 });
    await win.locator('[data-testid="domain-rail-android"]').click();
    await win.locator('[data-testid="domain-panel"][data-domain-panel="android"]').waitFor({ state: 'visible', timeout: 8000 });
    await win.locator('[data-discovery-item="android:MOCK123"]').waitFor({ state: 'visible', timeout: 8000 });
    await win.locator('input[aria-label="手动 IP"]').fill('192.0.2.55:5555');
    await win.locator('[data-testid="android-manual-connect"]').click();
    await win.locator('[data-testid="session-tabs"]').waitFor({ state: 'visible', timeout: 10000 });
    const androidOk = await win.evaluate(() => ({
      tabs: !!document.querySelector('[data-testid="session-tabs"]'),
      error: document.querySelector('[data-testid="domain-error-android"]')?.innerText || '',
    }));
    check('android-manual-ip-success', androidOk.tabs && !androidOk.error, androidOk);
    const adbLog = session.adbLogText();
    check('fake-adb-logged-connect', adbLog.includes('["connect","192.0.2.55:5555"]'), adbLog.slice(-300));

    await win.locator('input[aria-label="手动 IP"]').fill('192.0.2.1:5555');
    await win.locator('[data-testid="android-manual-connect"]').click();
    await win.locator('[data-testid="domain-error-android"]').waitFor({ state: 'visible', timeout: 8000 });
    const androidErr = await win.evaluate(() => ({
      error: document.querySelector('[data-testid="domain-error-android"]')?.innerText || '',
      input: document.querySelector('input[aria-label="手动 IP"]')?.value || '',
      devices: document.querySelectorAll('[data-discovery-item^="android:"]').length,
    }));
    check('android-manual-ip-failure', androidErr.error.includes('连接失败') && androidErr.input === '192.0.2.1:5555' && androidErr.devices >= 1, androidErr);

    // 8. Global view-name returns home
    await win.locator('[data-testid="global-view-name"]').click();
    await win.locator('[data-testid="home-page"]').waitFor({ state: 'visible', timeout: 5000 });
    check('view-name-home', true, true);

    // 9. New-connection flow (protocol picker -> form -> save) + toast hook
    await win.locator('[data-testid="global-new-connection"]').click();
    await win.locator('[data-testid="protocol-picker"]').waitFor({ state: 'visible', timeout: 5000 });
    const protocolCount = await win.locator('[data-protocol-option]').count();
    await win.locator('[data-protocol-option="ssh"]').click();
    await win.locator('[data-testid="form-dialog"]').waitFor({ state: 'visible', timeout: 5000 });
    await win.locator('[data-testid="conn-name"]').fill('自检 SSH');
    await win.locator('[data-testid="conn-host"]').fill('192.0.2.9');
    await win.locator('[data-testid="conn-port"]').fill('2222');
    await win.locator('[data-testid="conn-username"]').fill('tester');
    await win.locator('[data-testid="form-dialog-submit"]').click();
    await win.locator('[data-testid="form-dialog"]').waitFor({ state: 'hidden', timeout: 5000 });
    await win.waitForTimeout(300);
    const saved = session.readConfig().connections || [];
    check('new-connection-flow', protocolCount === 9 && saved.some(c => c.name === '自检 SSH' && c.host === '192.0.2.9' && String(c.port) === '2222'), { protocolCount, saved });

    await win.locator('[data-testid="global-new-connection"]').click();
    await win.locator('[data-testid="protocol-picker"]').waitFor({ state: 'visible', timeout: 5000 });
    await win.locator('[data-protocol-option="ir"]').click();
    await win.locator('[data-testid="app-toast"]').waitFor({ state: 'visible', timeout: 4000 });
    const toastText = await win.locator('[data-testid="app-toast"]').innerText();
    check('toast-hook', toastText.includes('已打开 IR 设备页'), toastText);

    // 10. Classic layout switch + classic DOM hooks + switch back
    await win.locator('[data-testid="global-settings-button"]').click();
    await win.locator('[data-testid="settings-page"]').waitFor({ state: 'visible', timeout: 8000 });
    await win.locator('[data-testid="settings-nav-appearance"]').click();
    await win.locator('[data-testid="layout-preset-select"]').selectOption('classic');
    await win.locator('[data-testid="classic-status-bar"]').waitFor({ state: 'visible', timeout: 8000 });
    const classic = await win.evaluate(() => ({
      navTabs: [...document.querySelectorAll('[data-nav-tab]')].map(el => el.getAttribute('data-nav-tab')),
      statusBar: !!document.querySelector('[data-testid="classic-status-bar"]'),
      globalBar: !!document.querySelector('[data-testid="global-bar"]'),
    }));
    check('classic-layout-hooks', classic.statusBar && !classic.globalBar && classic.navTabs.includes('ssh') && classic.navTabs.includes('settings'), classic);
    await win.locator('[data-nav-tab="settings"]').click();
    await win.locator('[data-testid="settings-nav-appearance"]').click();
    await win.locator('[data-testid="layout-preset-select"]').selectOption('omni');
    await win.locator('[data-testid="global-bar"]').waitFor({ state: 'visible', timeout: 8000 });
    check('layout-roundtrip-omni', true, true);

    check('no-page-errors', session.pageErrors.length === 0, session.pageErrors.slice(0, 3));
  } finally {
    const cleanup = await session.close();
    check('cleanup-no-residual', cleanup.residual.length === 0, cleanup.residual);
    check('cleanup-run-dir-removed', cleanup.runDirRemoved, cleanup);
  }

  const failed = checks.filter(c => !c.ok);
  console.log(`\nHARNESS SELF-CHECK: ${checks.length - failed.length}/${checks.length} passed, ${failed.length} failed`);
  process.exit(failed.length ? 1 : 0);
}

main().catch((e) => {
  console.error(e && e.stack ? e.stack : e);
  process.exit(1);
});
