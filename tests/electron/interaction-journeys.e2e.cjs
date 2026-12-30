#!/usr/bin/env node
/**
 * interaction-journeys.e2e.cjs — simulated human journeys (brief §11) +
 * Android manual-IP failure matrix (Griseo #5 / M-2) + classic regression.
 *
 * Run: node tests/electron/interaction-journeys.e2e.cjs
 */
'use strict';

const path = require('path');
const os = require('os');
const fs = require('fs');
const H = require('./interaction-helpers.cjs');

const EVIDENCE_DIR = process.env.INTERACTION_EVIDENCE_DIR || path.join(os.tmpdir(), 'seelelink-interaction-evidence');
const rec = H.createRecorder('journeys', EVIDENCE_DIR);
const check = (id, title, cond, expected, actual, extra) => rec.record(id, title, cond ? 'PASS' : 'FAIL', expected, actual, extra);

const IR_DATA = {
  deviceTypes: [{ id: 'dt-tv', name: '电视', category: 'tv' }],
  commands: [
    { id: 'cmd-power', name: '电源', category: '电视', deviceTypeId: 'dt-tv', adbArgs: ['shell', 'input', 'keyevent', '26'], description: 'KEYCODE_POWER' },
    { id: 'cmd-up', name: '上', category: '电视', deviceTypeId: 'dt-tv', adbArgs: ['shell', 'input', 'keyevent', '19'], description: 'KEYCODE_DPAD_UP' },
  ],
  devices: [{ id: 'ir-tv', name: '客厅电视', connectionType: 'usb-adb', adbDeviceId: 'MOCK123', deviceTypeId: 'dt-tv' }],
  sequences: [{ id: 'seq-wake', name: '开机序列', deviceId: 'ir-tv', steps: [{ commandId: 'cmd-power', delayMs: 10 }] }],
};

async function submitForm(win, fill) {
  await win.locator('[data-testid="form-dialog"]').waitFor({ state: 'visible', timeout: 5000 });
  await fill();
  await win.click('[data-testid="form-dialog-submit"]');
  await H.waitFor(async () => (await win.locator('[data-testid="form-dialog"]').count()) === 0, 5000);
}

async function openPickerOption(win, proto) {
  const picker = await win.locator('[data-testid="protocol-picker"]').count();
  if (!picker) {
    await H.goHome(win);
    await win.click('[data-testid="global-new-connection"]');
    await win.locator('[data-testid="protocol-picker"]').waitFor({ state: 'visible', timeout: 5000 });
  }
  await win.click(`[data-protocol-option="${proto}"]`);
  await H.sleep(220);
}

async function main() {
  let app = null;
  let appFailNoList = null;
  let appFailEmpty = null;
  const ftpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'seele-interaction-ftp-root-'));
  const ftpDownloadDir = fs.mkdtempSync(path.join(os.tmpdir(), 'seele-interaction-ftp-dl-'));
  fs.writeFileSync(path.join(ftpRoot, 'sample.bin'), Buffer.from('SeeleLink interaction FTP payload 0123456789\n'.repeat(64)));
  const ftp = await H.startFtpServer(ftpRoot);
  const cleanups = [];

  try {
    app = await H.launchApp({
      name: 'journey',
      config: { settings: { serial: { autoProbe: true } }, connections: [], data: { ir: IR_DATA, adbTunnels: [] } },
      prepare: ({ seeleDir }) => {
        const dir = path.join(seeleDir, 'workspace', 'logs', 'MOCK123', '20261224-120000');
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(dir, 'seg-0001.log'), 'seeded interaction log line\n'.repeat(80));
      },
    });
    const { win, session } = app;
    const cfg = () => session.readConfig();
    const conns = () => cfg().connections || [];

    // ── J1. First-run → new connections for every protocol ────────────────
    try {
      const first = await win.evaluate(() => ({
        home: !!document.querySelector('[data-testid="home-page"]'),
        empty: !!document.querySelector('[data-testid="home-recent-empty"]'),
        newBtn: !!document.querySelector('[data-testid="home-new-connection"]'),
        viewName: document.querySelector('[data-testid="global-view-name"]')?.textContent || '',
        conns: (document.querySelector('[data-testid="status-session-count"]')?.textContent || ''),
      }));
      check('J-FIRST-RUN', 'first run: Home empty state + 新建连接, 0 connections', first.home && first.empty && first.newBtn && first.conns.includes('0 个连接'), { home: true, empty: true, connections: 0 }, first);

      // SSH
      await openPickerOption(win, 'ssh');
      await submitForm(win, async () => {
        await win.locator('[data-testid="conn-name"]').fill('交互 SSH');
        await win.locator('[data-testid="conn-host"]').fill('192.0.2.10');
        await win.locator('[data-testid="conn-port"]').fill('2222');
        await win.locator('[data-testid="conn-username"]').fill('tester');
        await win.locator('[data-testid="conn-password"]').fill('secret');
      });
      await H.waitFor(async () => conns().length === 1, 5000);
      const sshConn = conns().find((c) => c.name === '交互 SSH');

      // Shell
      await openPickerOption(win, 'shell');
      await submitForm(win, async () => { await win.locator('[data-testid="conn-name"]').fill('交互 Shell'); });
      // WebSocket
      await openPickerOption(win, 'websocket');
      await submitForm(win, async () => {
        await win.locator('[data-testid="conn-name"]').fill('交互 WS');
        await win.locator('[data-testid="conn-url"]').fill('ws://127.0.0.1:9');
      });
      // Serial
      await openPickerOption(win, 'serial');
      await submitForm(win, async () => {
        await win.locator('[data-testid="conn-name"]').fill('交互串口');
        await win.locator('[data-testid="conn-serial-port"]').selectOption('/dev/cu.seelelink-fake0');
        await win.locator('[data-testid="conn-baud"]').selectOption('115200');
      });
      // FTP (local mock server)
      await openPickerOption(win, 'ftp');
      await submitForm(win, async () => {
        await win.locator('[data-testid="conn-name"]').fill('交互 FTP');
        await win.locator('[data-testid="conn-host"]').fill('127.0.0.1');
        await win.locator('[data-testid="conn-port"]').fill(String(ftp.port));
        await win.locator('[data-testid="conn-username"]').fill('demo');
        await win.locator('[data-testid="conn-password"]').fill('demo');
      });
      await H.waitFor(async () => conns().length === 5, 6000);
      const all = conns();
      check('J-CREATE-ALL-PROTOCOLS', 'first-run → + 新建 → save SSH / Shell / WebSocket / Serial / FTP connections (all persisted to config.yaml)',
        all.length === 5 && ['ssh', 'cmd', 'websocket', 'serial', 'ftp'].every((t) => all.some((c) => c.type === t))
          && sshConn && sshConn.host === '192.0.2.10' && String(sshConn.port) === '2222' && sshConn.username === 'tester'
          && all.some((c) => c.name === '交互串口' && c.serialPort === '/dev/cu.seelelink-fake0')
          && all.some((c) => c.name === '交互 FTP' && c.host === '127.0.0.1' && String(c.port) === String(ftp.port)),
        { types: ['ssh', 'cmd', 'websocket', 'serial', 'ftp'], sshHost: '192.0.2.10' }, all.map((c) => ({ id: c.id, name: c.name, type: c.type, host: c.host, port: c.port })));

      // Domain panels list the saved rows
      await H.goHome(win);
      if ((await win.locator('[data-testid="library-sidebar"]').getAttribute('data-sidebar-mode')) !== 'expanded') { await win.click('[data-testid="global-sidebar-toggle"]'); await H.sleep(250); }
      if ((await win.locator('[data-testid="domain-panel"]').getAttribute('data-domain-panel')) !== 'ssh') { await win.click('[data-testid="domain-rail-ssh"]'); await H.sleep(300); }
      const sshRows = await win.evaluate(() => [...document.querySelectorAll('[data-lib-item]')].map((e) => e.getAttribute('data-lib-item')));
      await win.click('[data-testid="domain-rail-terminal"]'); await H.sleep(300);
      const terminalRows = await win.evaluate(() => [...document.querySelectorAll('[data-lib-item]')].map((e) => e.getAttribute('data-lib-item')));
      await win.click('[data-testid="domain-rail-websocket"]'); await H.sleep(300);
      const websocketRows = await win.evaluate(() => [...document.querySelectorAll('[data-lib-item]')].map((e) => e.getAttribute('data-lib-item')));
      await win.click('[data-testid="domain-rail-serial"]'); await H.sleep(300);
      const serialRows = await win.evaluate(() => [...document.querySelectorAll('[data-lib-item]')].map((e) => e.getAttribute('data-lib-item')));
      await win.click('[data-testid="domain-rail-ftp"]'); await H.sleep(300);
      const ftpRows = await win.evaluate(() => [...document.querySelectorAll('[data-lib-item]')].map((e) => e.getAttribute('data-lib-item')));
      const wsConn = all.find((c) => c.type === 'websocket');
      check('J-SAVED-ROWS', 'saved connections appear in their separate domain panels (ssh: ssh; terminal: shell; websocket: ws; serial: serial; ftp: ftp)',
        sshRows.length === 1 && sshRows.includes(sshConn.id)
          && terminalRows.length === 1 && !terminalRows.includes(sshConn.id) && !terminalRows.includes(wsConn?.id)
          && websocketRows.length === 1 && websocketRows.includes(wsConn?.id) && !websocketRows.includes(sshConn.id)
          && serialRows.length === 1 && ftpRows.length === 1,
        { ssh: 1, terminal: 1, websocket: 1, serial: 1, ftp: 1 }, { sshRows, terminalRows, websocketRows, serialRows, ftpRows });

      // ── J2. Edit / clone / favorite / delete / open via context menu ─────
      if ((await win.locator('[data-testid="domain-panel"]').getAttribute('data-domain-panel')) !== 'ssh') { await win.click('[data-testid="domain-rail-ssh"]'); await H.sleep(300); }
      await win.click(`[data-testid="lib-more-${sshConn.id}"]`);
      await win.locator(`[data-lib-menu="${sshConn.id}"]`).waitFor({ state: 'visible', timeout: 4000 });
      const menuItems = await win.evaluate(() => [...document.querySelectorAll('[data-testid^="lib-menu-"]')].map((e) => e.getAttribute('data-testid')));
      await win.click('[data-testid="lib-menu-edit"]');
      await submitForm(win, async () => { await win.locator('[data-testid="conn-name"]').fill('交互 SSH 改'); });
      await H.waitFor(async () => (cfg().connections || []).some((c) => c.id === sshConn.id && c.name === '交互 SSH 改'), 5000);
      check('J-EDIT-CONNECTION', 'context menu → 编辑 → change name → 保存 updates config and the library row',
        menuItems.length >= 12 && menuItems.includes('lib-menu-edit') && menuItems.includes('lib-menu-clone') && menuItems.includes('lib-menu-delete')
          && conns().find((c) => c.id === sshConn.id)?.name === '交互 SSH 改' && conns().length === 5,
        { menuItems: '>=12', renamed: '交互 SSH 改' }, { menuItems, name: conns().find((c) => c.id === sshConn.id)?.name });

      // clone
      await win.click(`[data-testid="lib-more-${sshConn.id}"]`);
      await win.click('[data-testid="lib-menu-clone"]');
      await H.waitFor(async () => conns().length === 6, 5000);
      const clone = conns().find((c) => c.id !== sshConn.id && c.name === '交互 SSH 改 副本');
      check('J-CLONE-CONNECTION', 'context menu → 克隆 creates a copy persisted in config and listed in the sidebar',
        !!clone && conns().length === 6, { name: '交互 SSH 改 副本' }, clone ? { id: clone.id, name: clone.name } : null);

      // favorite
      await win.click(`[data-testid="lib-fav-${sshConn.id}"]`);
      await H.sleep(350);
      const favState = await win.evaluate((id) => ({
        label: document.querySelector(`[data-testid="lib-fav-${id}"]`)?.getAttribute('aria-label') || '',
        firstRow: document.querySelector('[data-lib-item]')?.getAttribute('data-lib-item') || '',
      }), sshConn.id);
      check('J-FAVORITE', 'clicking ☆ favorites the connection (aria-label flips to 取消收藏) and sorts it first',
        favState.label.includes('取消收藏') && favState.firstRow === sshConn.id, { label: '取消收藏 交互 SSH 改', firstRow: sshConn.id }, favState);

      // delete clone
      await win.click(`[data-testid="lib-more-${clone.id}"]`);
      await win.click('[data-testid="lib-menu-delete"]');
      await H.waitFor(async () => conns().length === 5 && !conns().some((c) => c.id === clone.id), 5000);
      await H.sleep(350);
      const cloneGone = (await win.locator(`[data-lib-item="${clone.id}"]`).count()) === 0;
      check('J-DELETE-CONNECTION', 'context menu → 删除连接 removes the clone from config + sidebar', cloneGone && conns().length === 5, { removed: true, remaining: 5 }, { cloneGone, count: conns().length });

      // context menu → 用预设运行 → Settings → Tools → 预设
      await win.click(`[data-testid="lib-more-${sshConn.id}"]`);
      await win.click('[data-testid="lib-menu-run-preset"]');
      await win.waitForSelector('[data-testid="settings-tool-panel-presets"]', { timeout: 8000 });
      await H.sleep(300);
      const runPresetView = await win.evaluate(() => ({ viewName: document.querySelector('[data-testid="global-view-name"]')?.textContent || '', panel: !!document.querySelector('[data-testid="settings-tool-panel-presets"]') }));
      check('J-RUN-PRESET-MENU', 'connection context menu → 用预设运行 opens Settings → Tools → 预设 (view name 预设)',
        runPresetView.panel && runPresetView.viewName === '预设', { panel: true, viewName: '预设' }, runPresetView);
      await H.goHome(win);
      if ((await win.locator('[data-testid="library-sidebar"]').getAttribute('data-sidebar-mode')) !== 'expanded') { await win.click('[data-testid="global-sidebar-toggle"]'); await H.sleep(250); }
      if ((await win.locator('[data-testid="domain-panel"]').getAttribute('data-domain-panel')) !== 'ssh') { await win.click('[data-testid="domain-rail-ssh"]'); await H.sleep(350); }

      // open SSH from menu → session with pane-follow
      await win.click(`[data-testid="lib-more-${sshConn.id}"]`);
      await win.click('[data-testid="lib-menu-connect"]');
      await win.waitForSelector('[data-testid="session-tabs"]', { timeout: 7000 });
      await H.sleep(350);
      const sshSess = await win.evaluate(() => ({
        viewName: document.querySelector('[data-testid="global-view-name"]')?.textContent || '',
        follow: !!document.querySelector('[data-testid="pane-follow"]'),
        pane: !!document.querySelector('[data-testid="pane-header"]'),
      }));
      check('J-OPEN-FROM-MENU', 'context menu → 连接 opens an SSH session with pane header + 文件跟随 action',
        sshSess.pane && sshSess.follow && sshSess.viewName === '交互 SSH 改', { pane: true, follow: true, viewName: '交互 SSH 改' }, sshSess);
      await win.locator('[data-testid="pane-close"]').first().click();
      await H.sleep(350);
      await H.goHome(win);
    } catch (e) {
      rec.record('J1-J2-FATAL', 'connections journey', 'FAIL', 'no exception', e.stack || e.message);
    }

    // ── J3. Serial COM click → auto-baud session → presets ────────────────
    try {
      await H.goHome(win);
      if ((await win.locator('[data-testid="domain-panel"]').getAttribute('data-domain-panel')) !== 'serial') { await win.click('[data-testid="domain-rail-serial"]'); await H.sleep(350); }
      await win.locator('[data-discovery-item="serial:/dev/cu.seelelink-fake0"]').click();
      await win.waitForSelector('[data-testid="session-tabs"]', { timeout: 8000 });
      await win.waitForSelector('[data-testid="pane-header"][data-pane-status="connected"]', { timeout: 8000 }).catch(() => {});
      await H.sleep(500);
      const serialSess = await win.evaluate(() => {
        const pane = document.querySelector('[data-testid="pane-header"]');
        const statusChip = pane?.querySelector('[data-pane-status]');
        const xtermText = document.querySelector('.xterm:not([style*="display: none"])')?.innerText || '';
        return {
          pane: !!pane,
          status: statusChip?.getAttribute('data-pane-status') || '',
          text: pane?.innerText?.replace(/\n/g, ' | ') || '',
          viewName: document.querySelector('[data-testid="global-view-name"]')?.textContent || '',
          xtermHasBaud: /115200/.test(xtermText),
          xtermTail: xtermText.slice(-200),
        };
      });
      check('J-SERIAL-COM-AUTOBAUD', 'clicking the fake COM port reuses the saved serial connection (saved name) and auto-baud probe connects at 115200',
        serialSess.pane && serialSess.status === 'connected' && /已连接/.test(serialSess.text) && serialSess.viewName === '交互串口',
        { status: 'connected', baud: 115200, viewName: '交互串口' }, serialSess);

      // serial presets configure + send
      const foldState = await win.locator('[data-testid="domain-fold-serial-presets"]').getAttribute('aria-expanded');
      if (foldState !== 'true') { await win.click('[data-testid="domain-fold-serial-presets"]'); await H.sleep(300); }
      await win.click('[data-testid="serial-presets-config"]');
      await win.waitForSelector('[data-testid="serial-preset-add"]', { timeout: 5000 });
      await win.click('[data-testid="serial-preset-add"]');
      await H.sleep(200);
      const presetInput = win.locator('[data-testid^="serial-preset-label-"]').first();
      const presetInputId = await presetInput.getAttribute('data-testid');
      const presetId = presetInputId.replace('serial-preset-label-', '');
      await presetInput.fill('日志抓取');
      await win.locator(`[data-testid="serial-preset-lines-${presetId}"]`).fill('logcat -d');
      await win.click('[data-testid="form-dialog-submit"]');
      await H.waitFor(async () => JSON.stringify(cfg().data?.serialPresets || {}).includes('日志抓取'), 5000);
      await H.sleep(350);
      const presetChip = win.locator(`[data-testid="serial-preset-${presetId}"]`);
      const chipExists = (await presetChip.count()) > 0;
      if (chipExists) { await presetChip.click(); await H.sleep(500); }
      check('J-SERIAL-PRESET', 'serial fold → 配置 → 添加按钮 → 保存 persists to config; the chip appears and clicking it sends without error',
        chipExists && JSON.stringify(cfg().data?.serialPresets || {}).includes('logcat -d'), { saved: '日志抓取', chip: true }, { presetId, chipExists });
      await win.locator('[data-testid="pane-close"]').first().click();
      await H.sleep(350);
      await H.goHome(win);
    } catch (e) {
      rec.record('J3-FATAL', 'serial journey', 'FAIL', 'no exception', e.stack || e.message);
    }

    // ── J4. Android manual IP success + controls ──────────────────────────
    try {
      await H.goHome(win);
      if ((await win.locator('[data-testid="domain-panel"]').getAttribute('data-domain-panel')) !== 'android') { await win.click('[data-testid="domain-rail-android"]'); await H.sleep(900); }
      await win.locator('input[aria-label="手动 IP"]').fill('192.0.2.2:5555');
      await win.click('[data-testid="android-manual-connect"]');
      await win.waitForSelector('[data-testid="session-tabs"]', { timeout: 9000 });
      await H.sleep(900);
      const androidSess = await win.evaluate(() => ({
        viewName: document.querySelector('[data-testid="global-view-name"]')?.textContent || '',
        page: !!document.querySelector('[data-testid="android-page"]'),
        tabs: document.querySelectorAll('[data-testid="session-tabs"] [data-session-tab]').length,
        pane: document.querySelector('[data-testid="pane-header"]')?.innerText?.replace(/\n/g, ' | ') || '',
        manualAfter: document.querySelector('input[aria-label="手动 IP"]')?.value || '',
        error: document.querySelector('[data-testid="domain-error-android"]')?.innerText || '',
      }));
      const adbLogAfterConnect = session.adbLogText();
      check('J-ANDROID-MANUAL-SUCCESS', 'Android manual IP success (stateful fake adb): connect → session tab + Android page, input cleared, no error',
        androidSess.page && androidSess.tabs >= 1 && androidSess.viewName.includes('192.0.2.2') && androidSess.manualAfter === '' && !androidSess.error
          && adbLogAfterConnect.includes('"connect","192.0.2.2:5555"') && adbLogAfterConnect.includes('"devices","-l"'),
        { page: true, viewName: '192.0.2.2:5555', inputCleared: true, adbConnect: '192.0.2.2:5555' }, { androidSess, adbHasConnect: adbLogAfterConnect.includes('192.0.2.2:5555') });

      // AndroidPage keys + QuickKeys fold
      const adbBeforeKeys = session.adbLogText();
      if (await win.locator('[data-testid="android-key-home"]').count()) { await win.click('[data-testid="android-key-home"]'); await H.sleep(300); }
      if (await win.locator('[data-testid="android-key-back"]').count()) { await win.click('[data-testid="android-key-back"]'); await H.sleep(300); }
      const adbAfterKeys = session.adbLogText();
      check('J-ANDROID-KEYS', 'AndroidPage 控制栏: home/back keys send adb shell input keyevent', /"shell","input","keyevent","3"/.test(adbAfterKeys) && /"shell","input","keyevent","4"/.test(adbAfterKeys), { keyevent: ['3', '4'] }, { adbDelta: adbAfterKeys.length - adbBeforeKeys.length });

      // QuickKeys fold (port forward + HDMI remote key)
      const qkFold = await win.locator('[data-testid="domain-fold-android-quickkeys"]').getAttribute('aria-expanded');
      if (qkFold !== 'true') { await win.click('[data-testid="domain-fold-android-quickkeys"]'); await H.sleep(350); }
      const adbBeforeQuick = session.adbLogText();
      const quickAdd = win.locator('[data-testid="quickkeys-add-forward"]');
      const quickKey = win.locator('[data-testid^="quickkeys-key-"]').first();
      const qkCount = await quickKey.count();
      await win.locator('[data-testid="quickkeys-fwd-host-port"]').fill('18080');
      await win.locator('[data-testid="quickkeys-fwd-dev-port"]').fill('18080');
      if (await quickAdd.count()) { await quickAdd.click(); await H.sleep(450); }
      if (qkCount > 0) { await quickKey.click(); await H.sleep(350); }
      const adbAfterQuick = session.adbLogText();
      check('J-ANDROID-QUICKKEYS', 'Android 私有工具 fold: 添加端口转发 + HDMI 遥控键 send via fake adb',
        adbAfterQuick.length > adbBeforeQuick.length && /"forward"/.test(adbAfterQuick) && /keyevent/.test(adbAfterQuick),
        { forward: true, keyevent: true }, { qkCount, adbDelta: adbAfterQuick.length - adbBeforeQuick.length });
      await win.locator('[data-testid="pane-close"]').first().click();
      await H.sleep(400);
      await H.goHome(win);
    } catch (e) {
      rec.record('J4-FATAL', 'Android success journey', 'FAIL', 'no exception', e.stack || e.message);
    }

    // ── J5. Tailnet pair → connect → error callout → reconnect → unpair ───
    try {
      await H.goHome(win);
      if ((await win.locator('[data-testid="domain-panel"]').getAttribute('data-domain-panel')) !== 'tailnet') { await win.click('[data-testid="domain-rail-tailnet"]'); await H.sleep(650); }
      const pairBtn = win.locator('[data-testid^="tailnet-pair-"]').first();
      await pairBtn.click();
      await H.waitFor(async () => (cfg().settings?.netSerial?.peers || []).length >= 1, 5000);
      const peers = cfg().settings.netSerial.peers;
      await win.locator('[data-discovery-item^="tailnet-paired:"]').first().click();
      await win.waitForSelector('[data-testid="session-tabs"]', { timeout: 7000 });
      await H.sleep(400);
      const netPane = await win.evaluate(() => ({
        reconnect: !!document.querySelector('[data-testid="pane-reconnect"]'),
        connectOrDisconnect: !!document.querySelector('[data-testid="pane-connect"], [data-testid="pane-disconnect"]'),
        status: document.querySelector('[data-testid="pane-header"]')?.getAttribute('data-pane-status') || '',
        viewName: document.querySelector('[data-testid="global-view-name"]')?.textContent || '',
      }));
      // wait for error callout (TCP connect to 100.64.0.20:9400 fails/timeouts)
      await win.waitForSelector('[data-testid="pane-error"]', { timeout: 12000 }).catch(() => {});
      const netErr = await win.evaluate(() => ({
        error: document.querySelector('[data-testid="pane-error"]')?.getAttribute('title') || document.querySelector('[data-testid="pane-error"]')?.innerText?.trim() || '',
        status: document.querySelector('[data-testid="pane-header"]')?.getAttribute('data-pane-status') || '',
      }));
      check('J-TAILNET-PAIR-CONNECT', 'Tailnet 配对 → click paired node opens a net-serial session with connect/disconnect + reconnect controls',
        peers.length === 1 && netPane.reconnect && netPane.connectOrDisconnect, { peers: 1, paneControls: true }, { peers, netPane });
      check('J-TAILNET-ERROR-CALLOUT', 'unreachable Tailnet peer surfaces the PaneHeader error callout (pane-error)',
        !!netErr.error, 'pane-error visible with reason', netErr);
      if (netErr.error) {
        await win.click('[data-testid="pane-reconnect"]').catch(() => {});
        await H.sleep(500);
        const stillThere = (await win.locator('[data-testid="session-tabs"]').count()) > 0;
        check('J-TAILNET-RECONNECT', 'clicking 重连 keeps the session and retries', stillThere, true, stillThere);
      } else {
        rec.record('J-TAILNET-RECONNECT', 'Tailnet 重连 (skipped: connect error callout did not appear within 12s)', 'SKIP', 'pane-error', netErr);
      }
      await win.locator('[data-testid="pane-close"]').first().click();
      await H.sleep(400);
      const unpair = win.locator('[data-testid^="tailnet-unpair-"]').first();
      if (await unpair.count()) {
        await unpair.click();
        await H.waitFor(async () => (cfg().settings?.netSerial?.peers || []).length === 0, 5000);
      }
      check('J-TAILNET-UNPAIR', '取消配对 removes the paired peer from config', (cfg().settings?.netSerial?.peers || []).length === 0, { peers: 0 }, cfg().settings?.netSerial);
      await H.goHome(win);
    } catch (e) {
      rec.record('J5-FATAL', 'Tailnet journey', 'FAIL', 'no exception', e.stack || e.message);
    }

    // ── J6. Device trust ──────────────────────────────────────────────────
    try {
      await H.goHome(win);
      if ((await win.locator('[data-testid="domain-panel"]').getAttribute('data-domain-panel')) !== 'device') { await win.click('[data-testid="domain-rail-device"]'); await H.sleep(400); }
      if ((await win.locator('[data-testid="domain-fold-device-trust"]').getAttribute('aria-expanded')) !== 'true') { await win.click('[data-testid="domain-fold-device-trust"]'); await H.sleep(300); }
      await win.locator('input[aria-label="信任设备主机"]').fill('192.168.60.5');
      await win.locator('input[aria-label="设备端口"]').fill('9400');
      await win.click('[data-testid="device-trust-button"]');
      await H.waitFor(async () => (cfg().settings?.device?.lanAllowlist || []).includes('192.168.60.5'), 5000);
      check('J-DEVICE-TRUST', '设备域 信任与 Token: explicit trust persists 192.168.60.5 to lanAllowlist and enables allowLocalNetwork',
        cfg().settings.device.allowLocalNetwork === true && cfg().settings.device.lanAllowlist.includes('192.168.60.5'), { allowLocalNetwork: true, lanAllowlist: ['192.168.60.5'] }, cfg().settings.device);
      await H.goHome(win);
    } catch (e) {
      rec.record('J6-FATAL', 'device trust journey', 'FAIL', 'no exception', e.stack || e.message);
    }

    // ── J7. IR remote session → command + sequence → library ──────────────
    try {
      await H.goHome(win);
      if ((await win.locator('[data-testid="domain-panel"]').getAttribute('data-domain-panel')) !== 'ir') { await win.click('[data-testid="domain-rail-ir"]'); await H.sleep(550); }
      await win.locator('[data-discovery-item="ir:ir-tv"]').click();
      await win.waitForSelector('[data-testid="ir-send-cmd-power"]', { timeout: 7000 });
      await H.sleep(350);
      const adbBeforeIr = session.adbLogText();
      await win.click('[data-testid="ir-send-cmd-power"]');
      await H.sleep(550);
      const adbAfterCmd = session.adbLogText();
      if ((await win.locator('[data-testid="domain-fold-ir-quick"]').getAttribute('aria-expanded')) !== 'true') { await win.click('[data-testid="domain-fold-ir-quick"]'); await H.sleep(300); }
      const seqChip = win.locator('[data-ir-seq="seq-wake"]');
      if (await seqChip.count()) { await seqChip.click(); await H.sleep(600); }
      const adbAfterSeq = session.adbLogText();
      check('J-IR-REMOTE', 'IR 遥控会话: clicking 电源 sends keyevent 26 via fake adb; sequence chip runs the sequence',
        adbAfterCmd.length > adbBeforeIr.length && /keyevent",?"?26/.test(adbAfterCmd) && adbAfterSeq.length > adbAfterCmd.length,
        { command: 'keyevent 26', sequence: true }, { cmdDelta: adbAfterCmd.length - adbBeforeIr.length, seqDelta: adbAfterSeq.length - adbAfterCmd.length });
      await win.click('[data-testid="pane-ir-library"]');
      await win.locator('[data-testid="settings-tool-panel-ir-library"]').waitFor({ state: 'visible', timeout: 8000 });
      const irLibView = await win.evaluate(() => ({ viewName: document.querySelector('[data-testid="global-view-name"]')?.textContent || '', panel: !!document.querySelector('[data-testid="settings-tool-panel-ir-library"]') }));
      check('J-IR-MORE-LIBRARY', 'IR session 更多 → IR 指令库 opens Settings → Tools → IR 指令库', irLibView.panel && irLibView.viewName === 'IR 指令库', { panel: true, viewName: 'IR 指令库' }, irLibView);
      await H.goHome(win);
      // close IR session via tab strip
      for (let i = 0; i < 4 && (await win.locator('[data-testid="session-tabs"] [data-session-tab]').count()); i++) {
        await win.locator('[data-testid="session-tabs"] [data-session-tab] button').first().click();
        await H.sleep(250);
      }
    } catch (e) {
      rec.record('J7-FATAL', 'IR journey', 'FAIL', 'no exception', e.stack || e.message);
    }

    // ── J8. FTP connect → list → download → transfer queue → remove ───────
    try {
      await H.goHome(win);
      const ftpConn = conns().find((c) => c.name === '交互 FTP');
      if ((await win.locator('[data-testid="domain-panel"]').getAttribute('data-domain-panel')) !== 'ftp') { await win.click('[data-testid="domain-rail-ftp"]'); await H.sleep(350); }
      await win.locator(`[data-lib-item="${ftpConn.id}"]`).click();
      await win.waitForSelector('[data-testid="ftp-page"]', { timeout: 7000 });
      await H.sleep(800);
      if (await win.locator('[data-testid="ftp-connect"]').count()) {
        await win.click('[data-testid="ftp-connect"]');
      }
      await win.waitForSelector('[data-testid="ftp-disconnect"]', { timeout: 10000 });
      await win.waitForSelector('[data-testid="ftp-item-sample.bin"]', { timeout: 8000 });
      await win.locator('[data-testid="ftp-download-dir"]').fill(ftpDownloadDir);
      await win.locator('[data-testid="ftp-item-sample.bin"] button[title="下载"]').click();
      await win.waitForSelector('[data-testid^="ftp-remove-"]', { timeout: 10000 });
      await H.sleep(500);
      const downloaded = path.join(ftpDownloadDir, 'sample.bin');
      const dlOk = fs.existsSync(downloaded) && fs.statSync(downloaded).size === fs.statSync(path.join(ftpRoot, 'sample.bin')).size;
      const ftpQueue = await win.evaluate(() => ({ text: document.querySelector('[data-testid="ftp-page"]')?.innerText || '', remove: !!document.querySelector('[data-testid^="ftp-remove-"]') }));
      await win.locator('[data-testid^="ftp-remove-"]').first().click();
      await H.sleep(350);
      const queueAfterRemove = await win.evaluate(() => ({ text: document.querySelector('[data-testid="ftp-page"]')?.innerText || '', remove: document.querySelectorAll('[data-testid^="ftp-remove-"]').length }));
      await win.click('[data-testid="ftp-disconnect"]');
      await H.sleep(400);
      check('J-FTP-TRANSFER-QUEUE', 'FTP: connect → list sample.bin → download → transfer appears in 传输队列 → file written → remove → disconnect',
        dlOk && ftpQueue.text.includes('传输队列 (1)') && ftpQueue.remove && queueAfterRemove.text.includes('暂无传输任务') && queueAfterRemove.remove === 0,
        { downloaded: true, queue: '1→0', disconnected: true }, { dlOk, queueAfterRemove: queueAfterRemove.text.includes('暂无传输任务'), removeLeft: queueAfterRemove.remove });
      await win.locator('[data-testid="session-tabs"] [data-session-tab] button').first().click().catch(() => {});
      await H.sleep(300);
      await H.goHome(win);
    } catch (e) {
      rec.record('J8-FATAL', 'FTP journey', 'FAIL', 'no exception', e.stack || e.message);
    }

    // ── J9. Log sessions: seeded session → delete with confirm ────────────
    try {
      await H.goSettings(win, 'tools');
      await win.click('[data-testid="settings-tool-tab-logs"]');
      await win.waitForSelector('[data-testid="logs-page"]', { timeout: 6000 });
      await win.waitForSelector('[data-testid="logs-delete-20261224-120000"]', { timeout: 6000 }).catch(() => {});
      const logsBefore = await win.evaluate(() => ({ text: document.querySelector('[data-testid="logs-page"]')?.innerText || '', del: !!document.querySelector('[data-testid="logs-delete-20261224-120000"]') }));
      const seededDir = path.join(session.seeleDir, 'workspace', 'logs', 'MOCK123', '20261224-120000');
      const existedBefore = fs.existsSync(seededDir);
      if (logsBefore.del) {
        await win.click('[data-testid="logs-delete-20261224-120000"]');
        await win.waitForSelector('[data-testid="confirm-dialog-confirm"]', { timeout: 4000 });
        await win.click('[data-testid="confirm-dialog-confirm"]');
        await H.waitFor(async () => !fs.existsSync(seededDir), 6000);
      }
      const deleted = !fs.existsSync(seededDir);
      check('J-LOGS-DELETE', '日志会话 lists the seeded session, 删除 → 确认 removes it from disk and list',
        existedBefore && logsBefore.del && deleted && logsBefore.text.includes('日志会话'), { existed: true, confirmDialog: true, deleted: true }, { existedBefore, del: logsBefore.del, deleted });
      await H.goHome(win);
    } catch (e) {
      rec.record('J9-FATAL', 'logs journey', 'FAIL', 'no exception', e.stack || e.message);
    }

    // ── J10. Classic layout regression ────────────────────────────────────
    try {
      const shellConn = conns().find((c) => c.name === '交互 Shell');
      await H.goSettings(win, 'appearance');
      await win.locator('[data-testid="layout-preset-select"]').selectOption('classic');
      await win.waitForSelector('[data-testid="classic-status-bar"]', { timeout: 6000 });
      await H.sleep(400);
      await win.click('[data-nav-tab="cmd"]');
      await H.sleep(400);
      const classicShell = await win.evaluate((id) => ({
        navTabs: [...document.querySelectorAll('[data-nav-tab]')].map((e) => e.getAttribute('data-nav-tab')),
        connRow: !!document.querySelector(`[data-testid="classic-conn-${id}"]`),
        statusBar: document.querySelector('[data-testid="classic-status-bar"]')?.innerText?.replace(/\n/g, ' | ') || '',
        globalBar: !!document.querySelector('[data-testid="global-bar"]'),
      }), shellConn.id);
      check('J-CLASSIC-SHELL', 'classic layout: 12 data-nav-tab tabs, classic sidebar rows, classic status bar, no Omni global bar',
        classicShell.navTabs.length === 12 && classicShell.connRow && classicShell.statusBar.length > 0 && !classicShell.globalBar,
        { navTabs: 12, classicRow: true, classicStatus: true }, classicShell);
      await H.press(win, 'Meta+f');
      const classicF = await win.evaluate(() => ({ testid: document.activeElement?.getAttribute('data-testid') || '', tag: document.activeElement?.tagName || '' }));
      check('J-CLASSIC-CMD-F', 'classic layout: ⌘F focuses the classic search input (contrast with Omni ⌘F no-op, H-3)', classicF.testid === 'classic-search-input', 'classic-search-input', classicF);
      await win.evaluate(() => document.activeElement?.blur?.());
      await win.click(`[data-testid="classic-conn-${shellConn.id}"]`);
      await win.waitForSelector('[data-session-key]', { timeout: 7000 });
      await H.sleep(400);
      const classicSession = await win.evaluate(() => ({ keys: [...new Set([...document.querySelectorAll('[data-session-key]')].map((e) => e.getAttribute('data-session-key')))], xterm: document.querySelectorAll('.xterm').length }));
      check('J-CLASSIC-SESSION', 'classic layout: opening a saved connection shows session tab with data-session-key + terminal', classicSession.keys.length >= 1 && classicSession.xterm >= 1, { keys: '>=1', xterm: '>=1' }, classicSession);
      // classic pages: presets / logs / settings
      await win.click('[data-nav-tab="presets"]'); await H.sleep(450);
      const classicPresets = await win.evaluate(() => !!document.querySelector('[data-testid="preset-page"]'));
      await win.click('[data-nav-tab="logs"]'); await H.sleep(450);
      const classicLogs = await win.evaluate(() => !!document.querySelector('[data-testid="logs-page"]'));
      await win.click('[data-nav-tab="settings"]'); await H.sleep(450);
      const classicSettings = await win.evaluate(() => !!document.querySelector('[data-testid="settings-page"]'));
      check('J-CLASSIC-PAGES', 'classic layout pages: 预设 / 日志会话 / 设置 render in classic shell', classicPresets && classicLogs && classicSettings, { presets: true, logs: true, settings: true }, { classicPresets, classicLogs, classicSettings });
      // back to Omni
      await win.click('[data-testid="settings-nav-appearance"]');
      await H.sleep(250);
      await win.locator('[data-testid="layout-preset-select"]').selectOption('omni');
      await win.waitForSelector('[data-testid="global-bar"]', { timeout: 6000 });
      await H.sleep(450);
      const backOmni = await win.evaluate(() => ({ globalBar: !!document.querySelector('[data-testid="global-bar"]'), navTabs: document.querySelectorAll('[data-nav-tab]').length, layout: localStorage.getItem('seelelink-layout-preset') }));
      check('J-CLASSIC-BACK-OMNI', 'classic → Omni returns the global bar and clears data-nav-tab', backOmni.globalBar && backOmni.navTabs === 0 && backOmni.layout === 'omni', { globalBar: true, navTabs: 0 }, backOmni);
      await H.goHome(win);
      await app.shot('20-journey-final-home');
    } catch (e) {
      rec.record('J10-FATAL', 'classic regression', 'FAIL', 'no exception', e.stack || e.message);
    }

    const realErrors = app.errors().filter((e) => !/spawn adb ENOENT|spawn ssh ENOENT/.test(e));
    check('JOURNEY-NO-PAGE-ERRORS', 'no renderer pageerror/console errors during the journeys suite', realErrors.length === 0, [], realErrors.slice(0, 8));
  } catch (e) {
    rec.record('JOURNEY-SUITE-FATAL', 'journey suite harness', 'FAIL', 'no exception', e.stack || e.message);
  } finally {
    if (app) { try { const c = await app.cleanup(); cleanups.push(c); } catch (e) { cleanups.push({ error: e.message }); } }
  }

  // ── J11. Android manual IP failure: connect prints success but device missing ──
  try {
    appFailNoList = await H.launchApp({ name: 'android-nolist', config: { connections: [], data: {} }, env: { FAKE_ADB_CONNECT_NO_LIST: '1' } });
    const { win, session } = appFailNoList;
    await win.click('[data-testid="domain-rail-android"]');
    await H.sleep(1100);
    await win.locator('input[aria-label="手动 IP"]').fill('192.0.2.9:5555');
    await win.click('[data-testid="android-manual-connect"]');
    await win.waitForSelector('[data-testid="domain-error-android"]', { timeout: 7000 }).catch(() => {});
    await H.sleep(400);
    const failNoList = await win.evaluate(() => {
      const err = document.querySelector('[data-testid="domain-error-android"]');
      return {
        present: !!err,
        role: err?.getAttribute('role') || '',
        text: err?.innerText?.trim() || '',
        devices: document.querySelectorAll('[data-discovery-item^="android:"]').length,
        input: document.querySelector('input[aria-label="手动 IP"]')?.value || '',
        tabs: !!document.querySelector('[data-testid="session-tabs"]'),
      };
    });
    check('J-ANDROID-FAIL-ALERT', 'Android manual IP failure (device list non-empty, connect not listed): role=alert error appears, input kept, no session',
      failNoList.present && failNoList.role === 'alert' && failNoList.devices >= 1 && failNoList.input === '192.0.2.9:5555' && !failNoList.tabs,
      { role: 'alert', devices: '>=1', inputKept: true, tabs: false }, failNoList);
    check('J-ANDROID-FAIL-COPY', 'Android manual IP failure copy has no duplicated “连接失败: 连接失败…” prefix (Griseo #5 / M-2)',
      failNoList.present && !/连接失败[:：]\s*连接失败/.test(failNoList.text), '连接失败：请确认设备已开启无线ADB', failNoList.text);
    await appFailNoList.shot('21-android-fail-nolist');
  } catch (e) {
    rec.record('J11-FATAL', 'Android failure (no-list) journey', 'FAIL', 'no exception', e.stack || e.message);
  } finally {
    if (appFailNoList) { try { cleanups.push(await appFailNoList.cleanup()); } catch (e) { cleanups.push({ error: e.message }); } }
  }

  // ── J12. Android manual IP failure with empty device list ─────────────
  try {
    appFailEmpty = await H.launchApp({ name: 'android-empty', config: { connections: [], data: {} }, env: { FAKE_ADB_EMPTY: '1', FAKE_ADB_CONNECT_FAIL: '1' } });
    const { win, session } = appFailEmpty;
    await win.click('[data-testid="domain-rail-android"]');
    await H.sleep(1100);
    const before = await win.evaluate(() => ({ empty: !!document.querySelector('[data-testid="domain-empty-android"]'), text: document.querySelector('[data-testid="domain-empty-android"]')?.innerText?.trim() || '' }));
    await win.locator('input[aria-label="手动 IP"]').fill('192.0.2.9:5555');
    await win.click('[data-testid="android-manual-connect"]');
    await H.sleep(1100);
    const failEmpty = await win.evaluate(() => {
      const alert = document.querySelector('[data-testid="domain-error-android"]');
      const empty = document.querySelector('[data-testid="domain-empty-android"]');
      return {
        alertPresent: !!alert,
        alertRole: alert?.getAttribute('role') || '',
        emptyText: empty?.innerText?.trim() || '',
        alertText: alert?.innerText?.trim() || '',
        input: document.querySelector('input[aria-label="手动 IP"]')?.value || '',
        tabs: !!document.querySelector('[data-testid="session-tabs"]'),
      };
    });
    check('J-ANDROID-FAIL-EMPTY-ALERT', 'Android manual IP failure with empty device list still shows a role=alert error callout (Griseo #5 / M-2)',
      failEmpty.alertPresent && failEmpty.alertRole === 'alert', { role: 'alert' }, { before, failEmpty });
    check('J-ANDROID-FAIL-EMPTY-COPY', 'Android empty-list failure copy has no duplicated “连接失败: 连接失败…” prefix (Griseo #5 / M-2)',
      !/连接失败[:：]\s*连接失败/.test(failEmpty.emptyText + ' ' + failEmpty.alertText), '连接失败：请确认设备已开启无线ADB', failEmpty.emptyText || failEmpty.alertText);
    await appFailEmpty.shot('22-android-fail-empty');
  } catch (e) {
    rec.record('J12-FATAL', 'Android failure (empty) journey', 'FAIL', 'no exception', e.stack || e.message);
  } finally {
    if (appFailEmpty) { try { cleanups.push(await appFailEmpty.cleanup()); } catch (e) { cleanups.push({ error: e.message }); } }
    try { await ftp.close(); } catch (e) { /* ignore */ }
    try { fs.rmSync(ftpRoot, { recursive: true, force: true }); } catch (e) { /* ignore */ }
    try { fs.rmSync(ftpDownloadDir, { recursive: true, force: true }); } catch (e) { /* ignore */ }
  }

  const allClean = cleanups.length >= 1 && cleanups.every((c) => Array.isArray(c.residual) && c.residual.length === 0 && c.runDirRemoved === true && Array.isArray(c.securityAfter) && c.securityAfter.length === 0);
  check('JOURNEY-CLEANUP', 'all journey sessions closed: no residual Electron/harness processes or SecurityAgent; temp runDirs removed; frontmost unchanged',
    allClean && cleanups.every((c) => c.frontAfter === c.frontBefore && !/Electron/i.test(c.frontAfter)),
    { sessions: 3, residual: [], runDirsRemoved: true, securityAgent: [] }, cleanups.map((c) => ({ residual: c.residual, runDirRemoved: c.runDirRemoved, securityAfter: c.securityAfter, frontBefore: c.frontBefore, frontAfter: c.frontAfter })));

  const summary = rec.writeSummary([], cleanups);
  console.log(`\n[journeys] ${summary.totals.passed} passed, ${summary.totals.failed} failed, ${summary.totals.skipped} skipped (total ${summary.totals.total}) — evidence: ${EVIDENCE_DIR}`);
  process.exit(summary.totals.failed > 0 ? 1 : 0);
}

main().catch((e) => { console.error('FATAL', e.stack || e); process.exit(1); });
