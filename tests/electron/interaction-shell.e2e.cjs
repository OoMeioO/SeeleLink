#!/usr/bin/env node
/**
 * interaction-shell.e2e.cjs — Omni shell interaction coverage (brief §1–§6).
 *
 * Drives the hidden/offscreen Electron build through Bronya's hidden harness
 * with fake adb (MOCK123) / fake tailscale / fake serial ports and an isolated
 * HOME + config. Covers:
 *   §1 global bar 5 controls, sidebar three-state + ⌘B, view name, Omnibar
 *      (⌘K / input / arrows / Enter / ESC / groups / pages mode), protocol
 *      picker (all 9 protocols), settings gear + ⌘,, settings hides + 新建,
 *      narrow window (<960) Omnibar icon + drawer;
 *   §2 9 domains (SSH / 终端 / WebSocket separated): active state, tooltip, same-domain collapse, discovery /
 *      refresh / pair / manual add / trust / token / empty states, saved rows,
 *      favorite + context menu, all private-tool folds;
 *   §3 Home: empty state + new connection, 2×2 recent cards, no legacy
 *      cards/banner/tools, view name + ⌘K go home, H-1 home/domain sync;
 *   §4 SessionTabs: hidden with no sessions, switch, close active/non-active,
 *      overflow, data-session-key, no legacy buttons, unread dot reachability;
 *   §5 PaneHeader: split / inspector / close / SSH follow / IR more → library;
 *   §6 Inspector: only on session views, tab switching, close, log toggle.
 *
 * Run: node tests/electron/interaction-shell.e2e.cjs
 * Evidence: INTERACTION_EVIDENCE_DIR (default os.tmpdir()/seelelink-interaction-evidence)
 */
'use strict';

const path = require('path');
const os = require('os');
const fs = require('fs');
const H = require('./interaction-helpers.cjs');

const EVIDENCE_DIR = process.env.INTERACTION_EVIDENCE_DIR || path.join(os.tmpdir(), 'seelelink-interaction-evidence');
const rec = H.createRecorder('shell', EVIDENCE_DIR);
const check = (id, title, cond, expected, actual, extra) => rec.record(id, title, cond ? 'PASS' : 'FAIL', expected, actual, extra);

const SEED = {
  settings: {
    ui: { zoom: 100, layoutPreset: 'omni' },
    serial: { autoProbe: true },
    log: { enabled: true, path: null },
    followPath: { enabled: false },
  },
  connections: [
    { id: 'conn-ssh', name: '演示 SSH', type: 'ssh', host: '192.0.2.10', port: '22', username: 'demo' },
    { id: 'conn-shell', name: '本地 Zsh', type: 'cmd' },
    { id: 'conn-ws', name: '演示 WS', type: 'websocket', url: 'ws://127.0.0.1:9000' },
    { id: 'conn-serial', name: 'Mock 串口', type: 'serial', serialPort: '/dev/cu.seelelink-fake1', baudRate: '115200' },
    { id: 'conn-ftp', name: '演示 FTP', type: 'ftp', host: '127.0.0.1', port: '21', username: 'demo', password: 'demo' },
    { id: 'conn-tailnet', name: '实验室串口', type: 'netserial', host: '100.64.0.20', port: '9400', serialHost: '100.64.0.20', serialTcpPort: 9400, serialTransport: 'tcp', baudRate: '115200' },
  ],
  data: {
    ir: {
      deviceTypes: [{ id: 'dt-tv', name: '电视', category: 'tv' }],
      commands: [
        { id: 'cmd-power', name: '电源', category: '电视', deviceTypeId: 'dt-tv', adbArgs: ['shell', 'input', 'keyevent', '26'], description: 'KEYCODE_POWER' },
        { id: 'cmd-up', name: '上', category: '电视', deviceTypeId: 'dt-tv', adbArgs: ['shell', 'input', 'keyevent', '19'], description: 'KEYCODE_DPAD_UP' },
      ],
      devices: [{ id: 'ir-tv', name: '客厅电视', connectionType: 'usb-adb', adbDeviceId: 'MOCK123', deviceTypeId: 'dt-tv' }],
      sequences: [{ id: 'seq-wake', name: '开机序列', deviceId: 'ir-tv', steps: [{ commandId: 'cmd-power', delayMs: 10 }] }],
    },
    adbTunnels: [{ id: 'tunnel-seed', name: '开发机', host: '192.0.2.20', user: 'dev', sshPort: 22, bindPort: 5037, keyPath: '' }],
  },
};

const DOMAIN_LABELS = { ssh: 'SSH', terminal: '终端', websocket: 'WebSocket', serial: '串口', tailnet: 'Tailnet', android: 'Android', ir: 'IR', device: '设备', ftp: 'FTP' };
const DOMAIN_IDS = ['ssh', 'terminal', 'websocket', 'serial', 'tailnet', 'android', 'ir', 'device', 'ftp'];
const FOLD_KEYS = { serial: 'serial-presets', android: 'android-quickkeys', tailnet: 'tailnet-manual', device: 'device-trust', ir: 'ir-quick', ftp: 'ftp-transfer' };
const FOLD_PANELS = { serial: 'serial-presets-panel', android: 'android-quickkeys-panel', tailnet: 'tailnet-tools-panel', device: 'device-tools-panel', ir: 'ir-tools-panel', ftp: 'ftp-tools-panel' };

const PROTOCOLS = ['ssh', 'shell', 'websocket', 'serial', 'netserial', 'android', 'device', 'ir', 'ftp'];

async function waitToast(win, contains, timeout = 2500) {
  return H.waitFor(async () => {
    const el = win.locator('[data-testid="app-toast"]');
    if (!(await el.count())) return null;
    const text = (await el.first().innerText()).trim();
    return text.includes(contains) ? text : null;
  }, timeout, 80);
}

async function main() {
  let app;
  try {
    app = await H.launchApp({
      name: 'shell',
      config: SEED,
      env: { FAKE_ADB_FAIL_CONNECT_PATTERN: '^192\\.0\\.2\\.1:' },
    });
    const { win, session } = app;

    // ── 0. Hidden preconditions & initial render ──────────────────────────
    try {
      const hidden = await session.getHiddenState();
      const audit = session.auditRecords();
      const auditHidden = audit.filter((r) => Array.isArray(r.windows)).every((r) => r.dockVisible === false && r.windows.every((w) => w.visible === false && w.focused === false));
      check('HIDDEN-WINDOW', 'offscreen window is hidden, unfocused, non-focusable, dock hidden',
        hidden.windows.length > 0 && hidden.windows.every((w) => w.visible === false && w.focused === false && w.focusable === false && w.constructorOptions?.offscreen === true && w.constructorOptions?.show === false && w.constructorOptions?.skipTaskbar === true)
          && hidden.dockVisible === false && hidden.commandLine.useMockKeychain === true && hidden.safeStorageCheck?.roundtrip === true && auditHidden,
        { hidden: true, dockHidden: true, mockKeychain: true, auditHidden: true }, { hidden, auditRecords: audit.length, auditHidden });
      check('HIDDEN-FRONTMOST', 'launching the hidden app does not bring it to the foreground',
        app.frontBefore === H.frontmostApp() && !/Electron/i.test(H.frontmostApp()),
        'frontmost unchanged (not Electron)', { before: app.frontBefore, after: H.frontmostApp() });

      const initial = await win.evaluate(() => {
        const bar = document.querySelector('[data-testid="global-bar"]');
        const ids = Array.from(bar.querySelectorAll('button')).map((b) => b.getAttribute('data-testid'));
        return {
          barIds: ids,
          barButtons: bar.querySelectorAll('button').length,
          hasLayout: !!bar.querySelector('[data-testid^="layout-switch-"]'),
          hasTheme: !!bar.querySelector('[data-testid="global-theme-button"]'),
          hasService: !!bar.querySelector('[data-testid="service-capsule"]'),
          hasAdb: !!bar.querySelector('[data-testid="adb-capsule"]'),
          home: !!document.querySelector('[data-testid="home-page"]'),
          title: document.querySelector('[data-testid="home-page"] h1')?.textContent || '',
          viewName: document.querySelector('[data-testid="global-view-name"]')?.textContent || '',
          empty: !!document.querySelector('[data-testid="home-recent-empty"]'),
          newBtn: !!document.querySelector('[data-testid="home-new-connection"]'),
          quick: !!document.querySelector('[data-testid="home-quick-actions"]'),
          banner: !!document.querySelector('[data-testid="omni-first-run-hint"]'),
          homeText: document.querySelector('[data-testid="home-page"]')?.innerText || '',
          tabs: !!document.querySelector('[data-testid="session-tabs"]'),
          sidebar: document.querySelector('[data-testid="library-sidebar"]')?.getAttribute('data-sidebar-mode') || 'none',
        };
      });
      check('BAR-5', 'global bar exposes exactly the 5 v4.3 controls (no layout/theme/service/ADB)',
        initial.barButtons === 5 && initial.barIds.join(',') === 'global-sidebar-toggle,global-view-name,omnibar,global-new-connection,global-settings-button'
          && !initial.hasLayout && !initial.hasTheme && !initial.hasService && !initial.hasAdb,
        ['global-sidebar-toggle', 'global-view-name', 'omnibar', 'global-new-connection', 'global-settings-button'], initial);
      check('HOME-INITIAL', 'initial Home: 开始连接 title, empty state + new connection, no legacy 6 cards/banner/tools, no tabs',
        initial.home && initial.title === '开始连接' && initial.viewName === '连接库' && initial.empty && initial.newBtn
          && !initial.quick && !initial.banner && !initial.tabs && !/ADB Bridge|IR 指令库/.test(initial.homeText),
        { title: '开始连接', viewName: '连接库', empty: true, newBtn: true, noLegacy: true }, initial);

      const toast = await waitToast(win, '已启用新布局 Omni', 2500);
      check('HOME-FIRST-RUN-TOAST', 'first-run Omni hint is a one-time toast (no blue banner)', !!toast, 'toast 已启用新布局 Omni', toast);

      await win.click('[data-testid="home-new-connection"]');
      await win.locator('[data-testid="protocol-picker"]').waitFor({ state: 'visible', timeout: 5000 });
      const pickerOpts = await win.evaluate(() => [...document.querySelectorAll('[data-protocol-option]')].map((e) => e.getAttribute('data-protocol-option')));
      check('HOME-EMPTY-NEW', 'Home empty-state 新建连接 opens the protocol picker with all 9 protocols',
        PROTOCOLS.every((p) => pickerOpts.includes(p)) && pickerOpts.length === PROTOCOLS.length,
        PROTOCOLS, pickerOpts);
      await H.press(win, 'Escape');
      await H.waitFor(async () => (await win.locator('[data-testid="protocol-picker"]').count()) === 0, 2500);
      await app.shot('01-home-empty');
    } catch (e) {
      rec.record('SEC0-FATAL', 'hidden preconditions / initial render', 'FAIL', 'no exception', e.message);
    }

    // ── 1. Global bar: sidebar cycle, view name, settings, + 新建, narrow ──
    try {
      const cycle = [];
      for (let i = 0; i < 4; i++) {
        await win.click('[data-testid="global-sidebar-toggle"]');
        await H.sleep(260);
        cycle.push(await win.evaluate(() => ({
          mode: document.querySelector('[data-testid="library-sidebar"]')?.getAttribute('data-sidebar-mode') || 'none',
          panel: !!document.querySelector('[data-testid="domain-panel"]'),
          label: document.querySelector('[data-testid="global-sidebar-toggle"]')?.getAttribute('aria-label') || '',
          stored: localStorage.getItem('seelelink-sidebar-mode'),
        })));
      }
      check('BAR-SIDEBAR-CYCLE', '[≡] toggles expanded ↔ icons (never fully hidden) with matching labels + persistence',
        cycle.map((c) => c.mode).join(',') === 'icons,expanded,icons,expanded'
          && !cycle[0].panel && cycle[1].panel && !cycle[2].panel && cycle[3].panel
          && cycle[0].stored === 'icons' && cycle[1].stored === 'expanded' && cycle[2].stored === 'icons' && cycle[3].stored === 'expanded'
          && cycle[0].label === '展开侧栏' && cycle[1].label === '折叠侧栏' && cycle[2].label === '展开侧栏' && cycle[3].label === '折叠侧栏',
        { modes: ['icons', 'expanded', 'icons', 'expanded'], labels: ['展开侧栏', '折叠侧栏', '展开侧栏', '折叠侧栏'] }, cycle);

      const kb = [];
      for (let i = 0; i < 2; i++) {
        await H.press(win, 'Meta+b');
        await H.sleep(120);
        kb.push(await win.evaluate(() => document.querySelector('[data-testid="library-sidebar"]')?.getAttribute('data-sidebar-mode') || 'none'));
      }
      check('BAR-SIDEBAR-CMD-B', '⌘B toggles sidebar expanded ↔ icons (never fully hidden)',
        kb[0] === 'icons' && kb[1] === 'expanded', ['icons', 'expanded'], kb);

      // view name from a domain view returns home
      await win.click('[data-testid="domain-rail-serial"]');
      await H.sleep(300);
      const inDomain = await win.evaluate(() => document.querySelector('[data-testid="global-view-name"]')?.textContent || '');
      await win.click('[data-testid="global-view-name"]');
      await win.waitForSelector('[data-testid="home-page"]', { timeout: 5000 });
      const backHome = await win.evaluate(() => ({
        home: !!document.querySelector('[data-testid="home-page"]'),
        viewName: document.querySelector('[data-testid="global-view-name"]')?.textContent || '',
      }));
      check('BAR-VIEW-NAME', 'view name shows the current domain and clicking it returns Home (连接库)',
        inDomain === '串口' && backHome.home && backHome.viewName === '连接库', { domain: '串口', home: '连接库' }, { inDomain, backHome });

      // settings gear
      await win.click('[data-testid="global-settings-button"]');
      await win.waitForSelector('[data-testid="settings-page"]', { timeout: 6000 });
      await H.sleep(220);
      const settingsChrome = await win.evaluate(() => ({
        page: !!document.querySelector('[data-testid="settings-page"]'),
        sidebar: !!document.querySelector('[data-testid="library-sidebar"]'),
        newBtn: !!document.querySelector('[data-testid="global-new-connection"]'),
        nav: document.querySelectorAll('[data-testid^="settings-nav-"]').length,
        viewName: document.querySelector('[data-testid="global-view-name"]')?.textContent || '',
      }));
      check('SETTINGS-CHROME', 'Settings hides the app sidebar and + 新建; nav owns the left column',
        settingsChrome.page && !settingsChrome.sidebar && !settingsChrome.newBtn && settingsChrome.nav === 6 && settingsChrome.viewName === '设置',
        { page: true, sidebar: false, newBtn: false, nav: 6, viewName: '设置' }, settingsChrome);
      await H.goHome(win);
      await H.press(win, 'Meta+,');
      await win.waitForSelector('[data-testid="settings-page"]', { timeout: 6000 });
      const cmdComma = await win.evaluate(() => !!document.querySelector('[data-testid="settings-page"]'));
      check('BAR-CMD-COMMA', '⌘, opens Settings', cmdComma, true, cmdComma);
      await H.goHome(win);

      // + 新建 protocol picker: all 9 protocols
      await win.click('[data-testid="global-new-connection"]');
      await win.locator('[data-testid="protocol-picker"]').waitFor({ state: 'visible', timeout: 5000 });
      const opts = await win.evaluate(() => [...document.querySelectorAll('[data-protocol-option]')].map((e) => e.getAttribute('data-protocol-option')));
      check('PICKER-ALL', '+ 新建 shows all 9 protocol options (SSH/Shell/WebSocket/Serial/Tailnet/Android/Device/IR/FTP)',
        PROTOCOLS.every((p) => opts.includes(p)) && opts.length === 9, PROTOCOLS, opts);

      const forms = {};
      for (const p of ['ssh', 'shell', 'websocket', 'serial', 'ftp']) {
        await win.click(`[data-protocol-option="${p}"]`);
        await win.locator('[data-testid="form-dialog"]').waitFor({ state: 'visible', timeout: 5000 });
        forms[p] = await win.evaluate(() => ({
          title: document.querySelector('[data-testid="form-dialog"]')?.innerText?.split('\n')[0] || '',
          name: !!document.querySelector('[data-testid="conn-name"]'),
          host: !!document.querySelector('[data-testid="conn-host"]'),
          port: !!document.querySelector('[data-testid="conn-port"]'),
          user: !!document.querySelector('[data-testid="conn-username"]'),
          pass: !!document.querySelector('[data-testid="conn-password"]'),
          url: !!document.querySelector('[data-testid="conn-url"]'),
          serial: !!document.querySelector('[data-testid="conn-serial-port"]'),
          baud: !!document.querySelector('[data-testid="conn-baud"]'),
          refresh: !!document.querySelector('[data-testid="conn-serial-refresh"]'),
        }));
        await win.click('[data-testid="form-dialog-cancel"]');
        await H.waitFor(async () => (await win.locator('[data-testid="form-dialog"]').count()) === 0, 3000);
        if (p === 'shell' || p === 'serial' || p === 'ftp') await win.click('[data-testid="global-new-connection"]');
        else await win.click('[data-testid="global-new-connection"]');
        await win.locator('[data-testid="protocol-picker"]').waitFor({ state: 'visible', timeout: 5000 });
      }
      check('PICKER-FORMS', 'SSH / Shell / WebSocket / Serial / FTP options open the matching new-connection form fields',
        forms.ssh.host && forms.ssh.port && forms.ssh.user && forms.ssh.pass
          && forms.shell.name && !forms.shell.host
          && forms.websocket.url && forms.websocket.host
          && forms.serial.serial && forms.serial.baud && forms.serial.refresh
          && forms.ftp.host && forms.ftp.port && forms.ftp.user && forms.ftp.pass,
        { ssh: ['host', 'port', 'username', 'password'], shell: ['name'], websocket: ['url'], serial: ['serialPort', 'baud'], ftp: ['host', 'port', 'user', 'pass'] }, forms);

      // protocol picker routes for netserial / android / ir / device
      const routes = {};
      for (const p of ['netserial', 'android', 'ir', 'device']) {
        await win.click(`[data-protocol-option="${p}"]`);
        await H.sleep(450);
        routes[p] = await win.evaluate(() => ({
          viewName: document.querySelector('[data-testid="global-view-name"]')?.textContent || '',
          picker: !!document.querySelector('[data-protocol-picker], [data-testid="protocol-picker"]'),
          panel: document.querySelector('[data-testid="domain-panel"]')?.getAttribute('data-domain-panel') || '',
          home: !!document.querySelector('[data-testid="home-page"]'),
        }));
        await H.goHome(win);
        await win.click('[data-testid="global-new-connection"]');
        await win.locator('[data-testid="protocol-picker"]').waitFor({ state: 'visible', timeout: 5000 });
      }
      await H.press(win, 'Escape');
      await H.waitFor(async () => (await win.locator('[data-testid="protocol-picker"]').count()) === 0, 3000);
      check('PICKER-ROUTES', 'Tailnet/Android/IR/Device options close the picker and open the matching domain view',
        routes.netserial.viewName === 'Tailnet' && routes.android.viewName === 'Android' && routes.ir.viewName === 'IR' && routes.device.viewName === '设备'
          && !routes.netserial.home && !routes.android.home && !routes.ir.home && !routes.device.home
          && routes.netserial.panel === 'tailnet' && routes.android.panel === 'android' && routes.ir.panel === 'ir' && routes.device.panel === 'device',
        { netserial: 'Tailnet', android: 'Android', ir: 'IR', device: '设备', panels: true }, routes);

      // narrow window (<960): Omnibar collapses to icon, sidebar becomes drawer
      await app.app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; if (w) w.setSize(900, 700); });
      await H.sleep(500);
      const narrow = await win.evaluate(() => {
        const omni = document.querySelector('[data-testid="omnibar"]');
        return {
          tag: omni?.tagName || '',
          aria: omni?.getAttribute('aria-label') || '',
          sidebar: !!document.querySelector('[data-testid="library-sidebar"]'),
          backdrop: !!document.querySelector('[data-testid="library-drawer-backdrop"]'),
          innerWidth,
        };
      });
      await win.click('[data-testid="global-sidebar-toggle"]');
      await H.sleep(350);
      const drawerOpen = await win.evaluate(() => ({
        sidebar: !!document.querySelector('[data-testid="library-sidebar"]'),
        mode: document.querySelector('[data-testid="library-sidebar"]')?.getAttribute('data-sidebar-mode') || 'none',
        panel: !!document.querySelector('[data-testid="domain-panel"]'),
        backdrop: !!document.querySelector('[data-testid="library-drawer-backdrop"]'),
      }));
      await win.click('[data-testid="library-drawer-backdrop"]');
      await H.sleep(300);
      const drawerClosed = await win.evaluate(() => !!document.querySelector('[data-testid="library-sidebar"]'));
      check('BAR-NARROW', 'narrow (<960px): Omnibar shrinks to a search icon, sidebar becomes a drawer with backdrop',
        narrow.innerWidth < 960 && narrow.tag === 'BUTTON' && narrow.aria.length > 0 && !narrow.sidebar && !narrow.backdrop
          && drawerOpen.sidebar && drawerOpen.mode === 'expanded' && drawerOpen.panel && drawerOpen.backdrop && !drawerClosed,
        { innerWidth: '<960', omnibar: 'BUTTON', drawerOpen: true, backdropCloses: true }, { narrow, drawerOpen, drawerClosed });
      // Esc on drawer (Griseo L-15 suggestion) — observed, not a brief failure
      await win.click('[data-testid="global-sidebar-toggle"]');
      await H.sleep(300);
      await H.press(win, 'Escape');
      await H.sleep(200);
      const drawerEsc = await win.evaluate(() => !!document.querySelector('[data-testid="library-sidebar"]'));
      rec.observe('OBS-NARROW-ESC', 'narrow drawer', drawerEsc ? 'Esc does not close the narrow drawer (L-15 suggestion); backdrop does.' : 'Esc closes the narrow drawer.');
      if (drawerEsc) await win.click('[data-testid="library-drawer-backdrop"]');
      await app.app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; if (w) w.setSize(1400, 900); });
      await H.sleep(500);
      const wideBack = await win.evaluate(() => ({
        sidebar: !!document.querySelector('[data-testid="library-sidebar"]'),
        mode: document.querySelector('[data-testid="library-sidebar"]')?.getAttribute('data-sidebar-mode') || 'none',
        omniTag: document.querySelector('[data-testid="omnibar"]')?.tagName || '',
      }));
      check('BAR-WIDE-BACK', 'resizing back to wide restores the docked sidebar and full Omnibar',
        wideBack.sidebar && wideBack.mode === 'expanded' && wideBack.omniTag === 'BUTTON', { sidebar: true, mode: 'expanded' }, wideBack);
      await H.goHome(win);
    } catch (e) {
      rec.record('SEC1-FATAL', 'global bar controls', 'FAIL', 'no exception', e.stack || e.message);
    }

    // ── 2. Omnibar (⌘K): groups, input, arrows, Enter, ESC, pages mode ────
    try {
      await H.goHome(win);
      await win.click('[data-testid="omnibar"]');
      await win.locator('[data-command-palette]').waitFor({ state: 'visible', timeout: 6000 });
      await H.sleep(220);
      const emptyPalette = await win.evaluate(() => ({
        mode: document.querySelector('[data-command-palette]')?.getAttribute('data-palette-mode'),
        sections: [...document.querySelectorAll('[data-palette-section]')].map((e) => e.getAttribute('data-palette-section')),
        rows: [...document.querySelectorAll('[data-palette-row]')].map((e) => e.getAttribute('data-palette-row')),
        inputFocused: document.activeElement?.getAttribute('data-palette-input') === '1',
      }));
      check('OMNI-GROUPS', 'Omnibar click opens palette focused, grouped (最近连接/收藏/常用动作) with action rows',
        emptyPalette.mode === 'search' && emptyPalette.sections.includes('recent') && emptyPalette.sections.includes('favorites') && emptyPalette.sections.includes('actions')
          && emptyPalette.rows.includes('action:ui:openSettings') && emptyPalette.rows.includes('action:ui:goHome') && emptyPalette.inputFocused,
        { sections: ['recent', 'favorites', 'actions'], focused: true }, emptyPalette);

      await win.locator('[data-palette-input]').fill('演示 SSH');
      await H.sleep(260);
      const connRows = await H.paletteRows(win);
      const connSections = await win.evaluate(() => [...document.querySelectorAll('[data-palette-section]')].map((e) => e.getAttribute('data-palette-section')));
      check('OMNI-SEARCH-CONN', 'typing filters across connections/sessions and groups results',
        connRows.some((r) => r.id === 'conn:conn-ssh') && connSections.includes('connections'), { row: 'conn:conn-ssh', section: 'connections' }, { connRows, connSections });

      // arrows move active row, Enter opens active
      await win.locator('[data-palette-input]').fill('设置');
      await H.sleep(260);
      const beforeMove = await H.paletteRows(win);
      const activeBefore = beforeMove.findIndex((r) => r.active);
      await H.press(win, 'ArrowDown');
      const afterDown = await H.paletteRows(win);
      const activeDown = afterDown.findIndex((r) => r.active);
      await H.press(win, 'ArrowUp');
      const afterUp = await H.paletteRows(win);
      const activeUp = afterUp.findIndex((r) => r.active);
      check('OMNI-ARROWS', '↑/↓ move the active palette row',
        activeBefore >= 0 && activeDown === activeBefore + 1 && activeUp === activeBefore,
        { before: 0, down: 1, up: 0 }, { activeBefore, activeDown, activeUp, rows: beforeMove.slice(0, 5).map((r) => r.id) });

      // Enter opens active row (open settings row)
      await win.locator('[data-palette-input]').fill('打开设置');
      await H.sleep(260);
      const settingsRows = await H.paletteRows(win);
      await H.press(win, 'Enter');
      await win.waitForSelector('[data-testid="settings-page"]', { timeout: 6000 });
      const enterOpened = await win.evaluate(() => ({ settings: !!document.querySelector('[data-testid="settings-page"]'), palette: !!document.querySelector('[data-command-palette]') }));
      check('OMNI-ENTER', 'Enter executes the active row (打开设置 → Settings) and closes the palette',
        settingsRows.some((r) => r.id === 'action:ui:openSettings') && enterOpened.settings && !enterOpened.palette,
        { row: 'action:ui:openSettings', settings: true, palette: false }, { settingsRows: settingsRows.slice(0, 4), enterOpened });
      await H.goHome(win);

      // ESC closes; ⌘K toggles
      await H.press(win, 'Meta+k');
      await win.locator('[data-command-palette]').waitFor({ state: 'visible', timeout: 5000 });
      await H.press(win, 'Escape');
      await H.waitFor(async () => (await win.locator('[data-command-palette]').count()) === 0, 3000);
      const escClosed = (await win.locator('[data-command-palette]').count()) === 0;
      await H.press(win, 'Meta+k');
      await win.locator('[data-command-palette]').waitFor({ state: 'visible', timeout: 5000 });
      await H.press(win, 'Meta+k');
      await H.waitFor(async () => (await win.locator('[data-command-palette]').count()) === 0, 3000);
      const kClosed = (await win.locator('[data-command-palette]').count()) === 0;
      check('OMNI-ESC-TOGGLE', 'ESC and ⌘K close the palette', escClosed && kClosed, { esc: true, cmdK: true }, { escClosed, kClosed });

      // pages mode
      await H.openPalette(win, '切换页面');
      const switchRows = await H.paletteRows(win);
      await win.locator('[data-palette-row="action:window:switchTab"]').click();
      await win.waitForFunction(() => document.querySelector('[data-command-palette]')?.getAttribute('data-palette-mode') === 'pages', null, { timeout: 4000 });
      const pagesMode = await win.evaluate(() => ({
        mode: document.querySelector('[data-command-palette]')?.getAttribute('data-palette-mode'),
        placeholder: document.querySelector('[data-palette-input]')?.getAttribute('placeholder') || '',
      }));
      await win.locator('[data-palette-input]').fill('IR 指令库');
      await H.sleep(240);
      const pageRows = await H.paletteRows(win);
      await win.locator('[data-palette-input]').fill('');
      await H.sleep(150);
      await H.press(win, 'Backspace');
      const backToSearch = await win.evaluate(() => document.querySelector('[data-command-palette]')?.getAttribute('data-palette-mode'));
      await win.locator('[data-palette-input]').fill('IR 指令库');
      await H.sleep(240);
      await H.press(win, 'Enter');
      await win.locator('[data-testid="settings-tool-panel-ir-library"]').waitFor({ state: 'visible', timeout: 8000 });
      const irDirect = await win.evaluate(() => ({
        viewName: document.querySelector('[data-testid="global-view-name"]')?.textContent || '',
        panel: !!document.querySelector('[data-testid="settings-tool-panel-ir-library"]'),
        navCurrent: document.querySelector('[data-testid^="settings-nav-"][aria-current="page"]')?.getAttribute('data-settings-section') || '',
      }));
      check('OMNI-PAGES', 'pages mode: 切换页面 → filter → Enter opens IR 指令库; Backspace returns to search',
        switchRows.some((r) => r.id === 'action:window:switchTab') && pagesMode.mode === 'pages' && pagesMode.placeholder.includes('Backspace')
          && pageRows.some((r) => r.id === 'page:ir-library') && backToSearch === 'search' && irDirect.panel && irDirect.viewName === 'IR 指令库' && irDirect.navCurrent === 'tools',
        { mode: 'pages', row: 'page:ir-library', viewName: 'IR 指令库', nav: 'tools' }, { pagesMode, pageRows: pageRows.slice(0, 6), backToSearch, irDirect });

      // ⌘K direct entries + view name consistency (Griseo #7)
      const direct = {};
      for (const [query, rowId, expectView, expectPanel] of [
        ['预设', 'page:presets', '预设', 'settings-tool-panel-presets'],
        ['日志会话', 'page:logs', '日志会话', 'settings-tool-panel-logs'],
        ['IR 指令库', 'action:ui:openIrLibrary', 'IR 指令库', 'settings-tool-panel-ir-library'],
        ['ADB Bridge', 'action:ui:openAdbBridge', 'ADB Bridge', 'service-card-adb-bridge'],
      ]) {
        await H.goHome(win);
        await H.openPalette(win, query);
        const rows = await H.paletteRows(win);
        const target = win.locator(`[data-palette-row="${rowId}"]`);
        let clicked = false;
        if (await target.count()) { await target.first().click(); clicked = true; }
        if (!clicked) {
          // presets/logs direct row may only exist in pages mode; fall back to page row if present
          const fallback = win.locator(`[data-palette-row="page:${rowId === 'page:presets' ? 'presets' : rowId === 'page:logs' ? 'logs' : 'ir-library'}"]`);
          if (await fallback.count()) { await fallback.first().click(); clicked = true; }
        }
        await win.locator(`[data-testid="${expectPanel}"]`).waitFor({ state: 'visible', timeout: 8000 }).catch(() => {});
        direct[query] = await win.evaluate((panel) => ({
          clicked: true,
          rows: [...document.querySelectorAll('[data-palette-row]')].length,
          viewName: document.querySelector('[data-testid="global-view-name"]')?.textContent || '',
          panel: !!document.querySelector(`[data-testid="${panel}"]`),
        }), expectPanel);
        direct[query].clicked = clicked;
        direct[query].hadRow = rows.some((r) => r.id === rowId) || rows.some((r) => r.id === `page:${rowId.replace(/^page:/, '')}`);
      }
      check('OMNI-DIRECT-VIEWNAME', '⌘K direct entries reach presets / logs / IR library / ADB Bridge with consistent view name (Griseo #7)',
        direct['预设'].clicked && direct['预设'].viewName === '预设' && direct['预设'].panel
          && direct['日志会话'].clicked && direct['日志会话'].viewName === '日志会话' && direct['日志会话'].panel
          && direct['IR 指令库'].clicked && direct['IR 指令库'].viewName === 'IR 指令库' && direct['IR 指令库'].panel
          && direct['ADB Bridge'].clicked && direct['ADB Bridge'].viewName === 'ADB Bridge' && direct['ADB Bridge'].panel,
        { presets: '预设', logs: '日志会话', ir: 'IR 指令库', adb: 'ADB Bridge' }, direct);
      if (direct['IR 指令库'].viewName === 'IR 指令库') {
        rec.observe('OBS-M4-TOOL-NAV', 'settings → tools', 'View name shows 工具名 (IR 指令库) while settings nav highlights 工具 (M-4): 3-level nav (设置→工具→IR 三 tab).');
      }
      await H.goHome(win);
    } catch (e) {
      rec.record('SEC2-FATAL', 'Omnibar', 'FAIL', 'no exception', e.stack || e.message);
    }

    // ── 3. Left sidebar: 9 domains (SSH / 终端 / WebSocket separated), panels, folds, discovery
    try {
      await H.goHome(win);
      const rail = await win.evaluate(() => ({
        mode: document.querySelector('[data-testid="library-sidebar"]')?.getAttribute('data-sidebar-mode'),
        domains: [...document.querySelectorAll('[data-testid="domain-rail"] [data-domain-id]')].map((e) => ({ id: e.getAttribute('data-domain-id'), label: e.getAttribute('aria-label') || e.getAttribute('title') || '' })),
        railWidth: Math.round(document.querySelector('[data-testid="domain-rail"]')?.getBoundingClientRect().width || 0),
        iconRailWidth: Math.round(document.querySelector('[data-testid="domain-icon-rail"]')?.getBoundingClientRect().width || 0),
        labelsWidth: Math.round(document.querySelector('[data-testid="domain-labels"]')?.getBoundingClientRect().width || 0),
        panelWidth: Math.round(document.querySelector('[data-testid="domain-panel"]')?.getBoundingClientRect().width || 0),
      }));
      check('RAIL-9', 'left sidebar shows the 9 domains in order with full labels, 176px rail (48px fixed icon rail + 128px labels) + 240px panel',
        rail.mode === 'expanded' && rail.domains.map((d) => d.id).join(',') === DOMAIN_IDS.join(',')
          && rail.domains.every((d) => d.label === DOMAIN_LABELS[d.id]) && rail.railWidth === 176
          && rail.iconRailWidth === 48 && rail.labelsWidth === 128 && rail.panelWidth === 240,
        { ids: DOMAIN_IDS, labels: DOMAIN_LABELS, railWidth: 176, iconRail: 48, labels: 128, panelWidth: 240 }, rail);

      const domainResults = {};
      for (const id of DOMAIN_IDS) {
        await win.click(`[data-testid="domain-rail-${id}"]`);
        await H.sleep(id === 'android' ? 900 : 450);
        const info = await win.evaluate((domainId) => {
          const panel = document.querySelector('[data-testid="domain-panel"]');
          const railBtn = document.querySelector(`[data-testid="domain-rail-${domainId}"]`);
          return {
            panelDomain: panel?.getAttribute('data-domain-panel') || '',
            active: railBtn?.getAttribute('data-active'),
            current: railBtn?.getAttribute('aria-current') || '',
            refresh: !!document.querySelector(`[data-testid="discovery-refresh-${domainId}"]`),
            headerNew: !!document.querySelector('[data-testid="domain-new-connection"], [data-testid="domain-new-ftp"]'),
            sections: [...(panel?.querySelectorAll('[data-domain-section]') || [])].map((s) => s.getAttribute('data-domain-section')),
            header: document.querySelector('[data-testid="domain-panel-header"]')?.innerText?.replace(/\s+/g, ' ').trim() || '',
            viewName: document.querySelector('[data-testid="global-view-name"]')?.textContent || '',
            items: [...document.querySelectorAll('[data-discovery-item]')].map((e) => e.getAttribute('data-discovery-item')),
            empty: panel?.querySelector('[data-testid^="domain-empty-"]')?.innerText?.trim() || '',
            libItems: [...document.querySelectorAll('[data-lib-item]')].map((e) => e.getAttribute('data-lib-item')),
            shellOpts: [...document.querySelectorAll('[data-testid^="local-shell-"]')].map((e) => e.getAttribute('data-testid')),
          };
        }, id);
        const foldKey = FOLD_KEYS[id];
        let fold = null;
        if (foldKey) {
          const before = await win.evaluate(({ k, p }) => ({
            expanded: document.querySelector(`[data-testid="domain-fold-${k}"]`)?.getAttribute('aria-expanded'),
            panel: !!document.querySelector(`[data-testid="${p}"]`),
          }), { k: foldKey, p: FOLD_PANELS[id] });
          await win.click(`[data-testid="domain-fold-${foldKey}"]`);
          await H.sleep(260);
          const opened = await win.evaluate(({ k, p }) => ({
            expanded: document.querySelector(`[data-testid="domain-fold-${k}"]`)?.getAttribute('aria-expanded'),
            panel: !!document.querySelector(`[data-testid="${p}"]`),
          }), { k: foldKey, p: FOLD_PANELS[id] });
          await win.click(`[data-testid="domain-fold-${foldKey}"]`);
          await H.sleep(180);
          fold = { before, opened };
        }
        domainResults[id] = { ...info, fold };
      }

      const dOk = {
        ssh: domainResults.ssh.panelDomain === 'ssh' && domainResults.ssh.active === 'true' && domainResults.ssh.headerNew
          && domainResults.ssh.libItems.includes('conn-ssh') && !domainResults.ssh.libItems.includes('conn-shell') && !domainResults.ssh.libItems.includes('conn-ws')
          && domainResults.ssh.shellOpts.length === 0,
        websocket: domainResults.websocket.panelDomain === 'websocket' && domainResults.websocket.active === 'true' && domainResults.websocket.headerNew
          && domainResults.websocket.libItems.includes('conn-ws') && !domainResults.websocket.libItems.includes('conn-shell') && !domainResults.websocket.libItems.includes('conn-ssh')
          && domainResults.websocket.shellOpts.length === 0,
        serial: domainResults.serial.panelDomain === 'serial' && domainResults.serial.active === 'true' && domainResults.serial.refresh
          && domainResults.serial.items.includes('serial:/dev/cu.seelelink-fake0') && domainResults.serial.items.includes('serial:/dev/cu.seelelink-fake1')
          && domainResults.serial.libItems.includes('conn-serial') && domainResults.serial.fold.before.expanded === 'false' && !domainResults.serial.fold.before.panel && domainResults.serial.fold.opened.expanded === 'true' && domainResults.serial.fold.opened.panel,
        tailnet: domainResults.tailnet.panelDomain === 'tailnet' && domainResults.tailnet.active === 'true' && domainResults.tailnet.refresh
          && domainResults.tailnet.items.some((i) => i.startsWith('tailnet-candidate:')) && domainResults.tailnet.libItems.includes('conn-tailnet')
          && domainResults.tailnet.fold.before.expanded === 'false' && !domainResults.tailnet.fold.before.panel && domainResults.tailnet.fold.opened.panel,
        android: domainResults.android.panelDomain === 'android' && domainResults.android.active === 'true' && domainResults.android.refresh
          && domainResults.android.items.includes('android:MOCK123') && domainResults.android.fold.before.expanded === 'false' && !domainResults.android.fold.before.panel && domainResults.android.fold.opened.panel,
        ir: domainResults.ir.panelDomain === 'ir' && domainResults.ir.active === 'true' && domainResults.ir.refresh
          && domainResults.ir.items.includes('ir:ir-tv') && domainResults.ir.fold.before.expanded === 'false' && !domainResults.ir.fold.before.panel && domainResults.ir.fold.opened.panel,
        device: domainResults.device.panelDomain === 'device' && domainResults.device.active === 'true' && domainResults.device.refresh
          && domainResults.device.empty.length > 0 && domainResults.device.fold.before.expanded === 'false' && !domainResults.device.fold.before.panel && domainResults.device.fold.opened.panel,
        ftp: domainResults.ftp.panelDomain === 'ftp' && domainResults.ftp.active === 'true' && domainResults.ftp.headerNew
          && domainResults.ftp.libItems.includes('conn-ftp') && domainResults.ftp.fold.before.expanded === 'false' && !domainResults.ftp.fold.before.panel && domainResults.ftp.fold.opened.panel,
        terminal: domainResults.terminal.panelDomain === 'terminal' && domainResults.terminal.active === 'true' && domainResults.terminal.headerNew
          && domainResults.terminal.libItems.includes('conn-shell') && !domainResults.terminal.libItems.includes('conn-ssh') && !domainResults.terminal.libItems.includes('conn-ws')
          && domainResults.terminal.shellOpts.length >= 1,
      };
      for (const id of DOMAIN_IDS) {
        check(`DOMAIN-${id.toUpperCase()}`, `${DOMAIN_LABELS[id]} domain: active state, panel, discovery/saved/empty, private fold collapsed by default then expands`,
          dOk[id], { panelDomain: id, active: 'true', fold: 'collapsed→expanded' }, domainResults[id]);
      }

      // WebSocket domain + opens the WebSocket form directly (independent entry)
      await win.click('[data-testid="domain-rail-websocket"]');
      await H.sleep(300);
      await win.click('[data-testid="domain-new-connection"]');
      await win.locator('[data-testid="form-dialog"]').waitFor({ state: 'visible', timeout: 5000 });
      const wsForm = await win.evaluate(() => ({
        url: !!document.querySelector('[data-testid="conn-url"]'),
        host: !!document.querySelector('[data-testid="conn-host"]'),
        password: !!document.querySelector('[data-testid="conn-password"]'),
        domain: document.querySelector('[data-testid="domain-panel"]')?.getAttribute('data-domain-panel') || '',
      }));
      await H.press(win, 'Escape');
      await H.waitFor(async () => (await win.locator('[data-testid="form-dialog"]').count()) === 0, 3000);
      check('DOMAIN-WEBSOCKET-NEW', 'WebSocket domain + opens the WebSocket connection form (url field, no SSH password field)',
        wsForm.domain === 'websocket' && wsForm.url && wsForm.host && !wsForm.password, { domain: 'websocket', url: true, password: false }, wsForm);

      // serial refresh
      const serialBefore = session.readConfig().settings.serial;
      await win.click('[data-testid="domain-rail-serial"]');
      await H.sleep(350);
      await win.click('[data-testid="discovery-refresh-serial"]');
      await H.sleep(500);
      const serialAfter = await win.evaluate(() => [...document.querySelectorAll('[data-discovery-item^="serial:"]')].map((e) => e.getAttribute('data-discovery-item')));
      check('DOMAIN-SERIAL-REFRESH', 'serial domain refresh keeps fake ports listed', serialAfter.includes('serial:/dev/cu.seelelink-fake0') && serialAfter.includes('serial:/dev/cu.seelelink-fake1'), 2, serialAfter);

      // tailnet explicit pair → config → unpair → config
      await win.click('[data-testid="domain-rail-tailnet"]');
      await H.sleep(600);
      const pairBtn = win.locator('[data-testid^="tailnet-pair-"]').first();
      const pairTestId = await pairBtn.getAttribute('data-testid');
      await pairBtn.click();
      await H.waitFor(async () => (session.readConfig().settings.netSerial?.peers || []).length >= 1, 5000);
      const afterPair = await win.evaluate(() => ({
        paired: [...document.querySelectorAll('[data-discovery-item^="tailnet-paired:"]')].map((e) => e.getAttribute('data-discovery-item')),
        unpairBtn: !!document.querySelector('[data-testid^="tailnet-unpair-"]'),
      }));
      const peersCfg = session.readConfig().settings.netSerial?.peers || [];
      check('DOMAIN-TAILNET-PAIR', 'Tailnet 配对 writes the selected peer to config and swaps the candidate to a paired row',
        peersCfg.length === 1 && afterPair.paired.length === 1 && afterPair.unpairBtn, { peers: 1, pairedRow: true }, { pairTestId, peersCfg, afterPair });
      await win.locator('[data-testid^="tailnet-unpair-"]').first().click();
      await H.waitFor(async () => (session.readConfig().settings.netSerial?.peers || []).length === 0, 5000);
      const afterUnpair = await win.evaluate(() => ({
        paired: document.querySelectorAll('[data-discovery-item^="tailnet-paired:"]').length,
        candidates: document.querySelectorAll('[data-discovery-item^="tailnet-candidate:"]').length,
      }));
      check('DOMAIN-TAILNET-UNPAIR', '取消配对 removes the peer from config and restores the candidate row',
        (session.readConfig().settings.netSerial?.peers || []).length === 0 && afterUnpair.paired === 0 && afterUnpair.candidates >= 1,
        { peers: 0, candidates: '>=1' }, afterUnpair);

      // tailnet manual add navigates to NetSerial page
      await win.click('[data-testid="tailnet-manual-add"]');
      await win.waitForSelector('[data-testid="netserial-page"]', { timeout: 6000 });
      const netView = await win.evaluate(() => ({ viewName: document.querySelector('[data-testid="global-view-name"]')?.textContent || '', page: !!document.querySelector('[data-testid="netserial-page"]') }));
      check('DOMAIN-TAILNET-MANUAL', 'Tailnet 手动添加… opens the Tailnet page', netView.page && netView.viewName === 'Tailnet', { page: true, viewName: 'Tailnet' }, netView);
      await H.goHome(win);

      // android manual IP failure: error alert, copy, adjacency (Griseo #5 / M-2)
      await win.click('[data-testid="domain-rail-android"]');
      await H.sleep(900);
      await win.locator('input[aria-label="手动 IP"]').fill('192.0.2.1:5555');
      await win.click('[data-testid="android-manual-connect"]');
      await win.waitForSelector('[data-testid="domain-error-android"]', { timeout: 6000 }).catch(() => {});
      await H.sleep(350);
      const androidErr = await win.evaluate(() => {
        const err = document.querySelector('[data-testid="domain-error-android"]');
        const input = document.querySelector('input[aria-label="手动 IP"]');
        const er = err?.getBoundingClientRect();
        const ir = input?.getBoundingClientRect();
        return {
          present: !!err,
          role: err?.getAttribute('role') || '',
          text: err?.innerText?.trim() || '',
          inputValue: input?.value || '',
          gap: er && ir ? Math.round(ir.top - er.bottom) : null,
          devices: [...document.querySelectorAll('[data-discovery-item^="android:"]')].map((e) => e.getAttribute('data-discovery-item')),
          tabs: !!document.querySelector('[data-testid="session-tabs"]'),
        };
      });
      check('DOMAIN-ANDROID-ERROR-ALERT', 'Android 手动 IP 失败: role=alert callout appears, device list kept, input retained, no session opened',
        androidErr.present && androidErr.role === 'alert' && androidErr.text.includes('连接失败') && androidErr.devices.includes('android:MOCK123') && androidErr.inputValue === '192.0.2.1:5555' && !androidErr.tabs,
        { role: 'alert', textIncludes: '连接失败', devices: ['android:MOCK123'], input: '192.0.2.1:5555', tabs: false }, androidErr);
      check('DOMAIN-ANDROID-ERROR-COPY', 'Android 手动 IP 失败文案没有重复“连接失败”前缀 (Griseo #5 / M-2)',
        androidErr.present && !/连接失败[:：]\s*连接失败/.test(androidErr.text), '连接失败：请确认设备已开启无线ADB', androidErr.text);
      check('DOMAIN-ANDROID-ERROR-ADJACENT', 'Android 手动 IP 失败错误条紧邻手动 IP 输入框 (Griseo #5)',
        androidErr.gap !== null && Math.abs(androidErr.gap) <= 40, 'gap <= 40px from input row', { gap: androidErr.gap, text: androidErr.text });
      await app.shot('02-android-manual-ip-error');
      await win.locator('input[aria-label="手动 IP"]').fill('');

      // IR domain: open device session, send quick command, open library
      await win.click('[data-testid="domain-rail-ir"]');
      await H.sleep(500);
      await win.locator('[data-discovery-item="ir:ir-tv"]').click();
      await win.waitForSelector('[data-testid="session-tabs"]', { timeout: 6000 });
      await H.sleep(300);
      const irSession = await win.evaluate(() => ({
        viewName: document.querySelector('[data-testid="global-view-name"]')?.textContent || '',
        pane: !!document.querySelector('[data-testid="pane-header"]'),
        more: !!document.querySelector('[data-testid="pane-ir-library"]'),
      }));
      check('DOMAIN-IR-SESSION', 'clicking the IR device opens an IR session with pane header + more→library action',
        irSession.viewName === '客厅电视' && irSession.pane && irSession.more, { viewName: '客厅电视', pane: true, more: true }, irSession);
      const irFoldState = await win.locator('[data-testid="domain-fold-ir-quick"]').getAttribute('aria-expanded');
      if (irFoldState !== 'true') { await win.click('[data-testid="domain-fold-ir-quick"]'); await H.sleep(260); }
      const quickCount = await win.locator('[data-ir-quick]').count();
      const adbBefore = session.adbLogText();
      if (quickCount > 0) {
        await win.locator('[data-ir-quick]').first().click();
        await H.sleep(500);
      }
      const adbAfterIr = session.adbLogText();
      check('DOMAIN-IR-QUICK', 'IR 当前设备命令 fold lists commands and clicking one sends via fake adb',
        quickCount >= 2 && adbAfterIr.length > adbBefore.length && /keyevent/.test(adbAfterIr), { commands: '>=2', adbLog: 'keyevent' }, { quickCount, adbDelta: adbAfterIr.length - adbBefore.length });
      await win.click('[data-testid="ir-tools-open-library"]');
      await win.locator('[data-testid="settings-tool-panel-ir-library"]').waitFor({ state: 'visible', timeout: 8000 });
      check('DOMAIN-IR-LIBRARY-LINK', 'IR fold 指令库… opens Settings → Tools → IR 指令库', true, true, true);
      await H.goHome(win);

      // device domain: trust writes allowlist, token never persisted
      await win.click('[data-testid="domain-rail-device"]');
      await H.sleep(400);
      await win.click('[data-testid="domain-fold-device-trust"]');
      await H.sleep(260);
      const devicePanel = await win.evaluate(() => ({
        host: !!document.querySelector('input[aria-label="信任设备主机"]'),
        port: !!document.querySelector('input[aria-label="设备端口"]'),
        tokenType: document.querySelector('input[aria-label="设备 Token"]')?.getAttribute('type') || '',
        trustBtn: !!document.querySelector('[data-testid="device-trust-button"]'),
      }));
      await win.locator('input[aria-label="信任设备主机"]').fill('192.168.50.10');
      await win.locator('input[aria-label="设备端口"]').fill('9400');
      await win.click('[data-testid="device-trust-button"]');
      await H.waitFor(async () => {
        const cfg = session.readConfig();
        return cfg.settings?.device?.allowLocalNetwork === true && (cfg.settings?.device?.lanAllowlist || []).includes('192.168.50.10');
      }, 5000);
      const deviceCfg = session.readConfig().settings.device;
      const deviceUi = await win.evaluate(() => ({ hostAfter: document.querySelector('input[aria-label="信任设备主机"]')?.value || '', trusted: document.querySelector('[data-testid="domain-panel"]')?.innerText?.includes('192.168.50.10') || false }));
      check('DOMAIN-DEVICE-TRUST', '设备域 信任与 Token: explicit trust adds host to lanAllowlist and enables allowLocalNetwork; token input is masked',
        devicePanel.host && devicePanel.port && devicePanel.trustBtn && devicePanel.tokenType === 'password' && deviceCfg.allowLocalNetwork === true && deviceCfg.lanAllowlist.includes('192.168.50.10'),
        { allowLocalNetwork: true, lanAllowlist: ['192.168.50.10'], tokenType: 'password' }, { devicePanel, deviceCfg, deviceUi });
      const rawConfigText = fs.readFileSync(path.join(session.seeleDir, 'config.yaml'), 'utf8');
      check('DOMAIN-DEVICE-TOKEN', 'device token is not written to config.yaml', !/deviceToken:\s*\S+/.test(rawConfigText), 'no persisted deviceToken', /deviceToken:\s*\S+/.test(rawConfigText));

      // ftp domain: saved row opens FTP session; transfer queue fold links to queue
      await win.click('[data-testid="domain-rail-ftp"]');
      await H.sleep(350);
      await win.click('[data-testid="domain-fold-ftp-transfer"]');
      await H.sleep(260);
      const ftpFold = await win.evaluate(() => ({
        panel: !!document.querySelector('[data-testid="ftp-tools-panel"]'),
        text: document.querySelector('[data-testid="ftp-tools-panel"]')?.innerText?.trim() || '',
        queueBtn: !!document.querySelector('[data-testid="ftp-tools-open-queue"]'),
      }));
      await win.click('[data-testid="ftp-tools-open-queue"]');
      await H.sleep(550);
      const ftpView = await win.evaluate(() => {
        const page = document.querySelector('[data-testid="ftp-page"]');
        const r = page?.getBoundingClientRect();
        return { viewName: document.querySelector('[data-testid="global-view-name"]')?.textContent || '', page: !!page, visible: !!r && r.width > 0 && r.height > 0 && getComputedStyle(page).display !== 'none' };
      });
      check('DOMAIN-FTP-QUEUE-LINK', 'FTP 传输队列 fold shows status and 打开传输队列… switches the main area to the FTP page',
        ftpFold.panel && ftpFold.queueBtn && ftpView.page && ftpView.visible && ftpView.viewName === 'FTP',
        { panel: true, page: true, visible: true, viewName: 'FTP' }, { ftpFold, ftpView });
      if (!ftpView.visible) rec.observe('OBS-FTP-QUEUE-NOOP', 'FTP domain fold', '打开传输队列… calls setActiveTab(ftp) without updating Omni activeView; from another domain view the main area stays on the previous view.', 'MED');
      await H.goHome(win);
      await H.openPalette(win, 'FTP');
      await win.locator('[data-palette-row="page:ftp"]').click();
      await H.sleep(700);
      const ftpFromHome = await win.evaluate(() => ({
        viewName: document.querySelector('[data-testid="global-view-name"]')?.textContent || '',
        emptyPrompt: (document.querySelector('[data-testid="keep-alive-ftp"], .page-shell, [style*="height: 100%"]')?.innerText || document.body.innerText).includes('左侧选择已保存的 FTP 连接'),
        home: !!document.querySelector('[data-testid="home-page"]'),
      }));
      check('DOMAIN-FTP-FROM-HOME', '⌘K pages → FTP switches to the FTP view (view name FTP + empty-session prompt)', ftpFromHome.viewName === 'FTP' && ftpFromHome.emptyPrompt && !ftpFromHome.home, { viewName: 'FTP', emptyPrompt: true }, ftpFromHome);
      await win.locator('[data-lib-item="conn-ftp"]').click();
      await win.waitForSelector('[data-testid="ftp-page"]', { timeout: 7000 });
      await H.sleep(350);
      await win.waitForSelector('[data-testid="session-tabs"]', { timeout: 6000 });
      await H.sleep(350);
      const ftpSession = await win.evaluate(() => ({
        viewName: document.querySelector('[data-testid="global-view-name"]')?.textContent || '',
        tabs: document.querySelectorAll('[data-testid="session-tabs"] [data-session-tab]').length,
        page: !!document.querySelector('[data-testid="ftp-page"]'),
      }));
      check('DOMAIN-FTP-OPEN', 'clicking a saved FTP connection opens an FTP session tab + page',
        ftpSession.viewName === '演示 FTP' && ftpSession.tabs >= 1 && ftpSession.page, { viewName: '演示 FTP', tabs: 1, page: true }, ftpSession);

      // same-domain collapse → icons → hover tooltips for all 8 → click expands
      await win.click('[data-testid="domain-rail-ftp"]');
      await H.sleep(300);
      const collapsed = await win.evaluate(() => ({
        mode: document.querySelector('[data-testid="library-sidebar"]')?.getAttribute('data-sidebar-mode'),
        panel: !!document.querySelector('[data-testid="domain-panel"]'),
        railWidth: Math.round(document.querySelector('[data-testid="domain-rail"]')?.getBoundingClientRect().width || 0),
        iconRailWidth: Math.round(document.querySelector('[data-testid="domain-icon-rail"]')?.getBoundingClientRect().width || 0),
        labelsWidth: Math.round(document.querySelector('[data-testid="domain-labels"]')?.getBoundingClientRect().width || 0),
        labelsHidden: document.querySelector('[data-testid="domain-labels"]')?.getAttribute('aria-hidden'),
        iconRects: [...document.querySelectorAll('[data-testid="domain-icon-rail"] [data-domain-id]')].map((el) => {
          const r = el.querySelector('svg')?.getBoundingClientRect();
          return { id: el.getAttribute('data-domain-id'), left: r?.left, top: r?.top, width: r?.width, height: r?.height };
        }),
      }));
      const tips = {};
      for (const id of DOMAIN_IDS) {
        await win.hover(`[data-testid="domain-rail-${id}"]`);
        await H.sleep(120);
        tips[id] = await win.evaluate(() => document.querySelector('[data-testid="domain-rail-tip"]')?.textContent || '');
      }
      check('RAIL-COLLAPSE', 'clicking the active domain collapses the panel to a 48px icon rail (fixed 48px icon rail, 128px labels hidden)',
        collapsed.mode === 'icons' && !collapsed.panel && collapsed.railWidth === 48 && collapsed.iconRailWidth === 48
          && collapsed.labelsWidth === 128 && collapsed.labelsHidden === 'true',
        { mode: 'icons', railWidth: 48, iconRail: 48, labels: 128 }, collapsed);
      check('RAIL-TOOLTIPS', 'icons-only hover shows the full domain name tooltip for all 9 domains',
        DOMAIN_IDS.every((id) => tips[id] === DOMAIN_LABELS[id]), DOMAIN_LABELS, tips);
      await win.click('[data-testid="domain-rail-android"]');
      await H.sleep(350);
      const iconExpand = await win.evaluate(() => ({
        mode: document.querySelector('[data-testid="library-sidebar"]')?.getAttribute('data-sidebar-mode'),
        panel: document.querySelector('[data-testid="domain-panel"]')?.getAttribute('data-domain-panel') || '',
        iconRailWidth: Math.round(document.querySelector('[data-testid="domain-icon-rail"]')?.getBoundingClientRect().width || 0),
        labelsWidth: Math.round(document.querySelector('[data-testid="domain-labels"]')?.getBoundingClientRect().width || 0),
        labelsHidden: document.querySelector('[data-testid="domain-labels"]')?.getAttribute('aria-hidden'),
        iconRects: [...document.querySelectorAll('[data-testid="domain-icon-rail"] [data-domain-id]')].map((el) => {
          const r = el.querySelector('svg')?.getBoundingClientRect();
          return { id: el.getAttribute('data-domain-id'), left: r?.left, top: r?.top, width: r?.width, height: r?.height };
        }),
      }));
      check('RAIL-ICON-EXPAND', 'clicking a domain in icons mode expands the rail with that panel',
        iconExpand.mode === 'expanded' && iconExpand.panel === 'android', { mode: 'expanded', panel: 'android' }, iconExpand);
      const stableIcons = collapsed.iconRects.length === 9 && collapsed.iconRects.every((r, i) => {
        const a = iconExpand.iconRects[i];
        return a && a.id === r.id && ['left', 'top', 'width', 'height'].every((k) => Math.abs(a[k] - r[k]) <= 0.5);
      });
      check('RAIL-STABLE', 'icons stay fixed between icons and expanded states (all 9 icon rects within 0.5px)',
        stableIcons && iconExpand.iconRailWidth === 48 && iconExpand.labelsWidth === 128 && iconExpand.labelsHidden === null,
        { iconRail: 48, labels: 128, maxDeltaPx: 0.5 }, { before: collapsed.iconRects, after: iconExpand.iconRects });
      await app.shot('03-domain-android');
    } catch (e) {
      rec.record('SEC3-FATAL', 'left sidebar domains', 'FAIL', 'no exception', e.stack || e.message);
    }

    // ── 4. Home: H-1 sync, 2×2 recent cards, view name, ⌘K home ───────────
    try {
      await H.goHome(win);
      // H-1: on Home, is a domain highlighted / panel shown?
      const homeSync = await win.evaluate(() => ({
        viewName: document.querySelector('[data-testid="global-view-name"]')?.textContent || '',
        activeDomains: [...document.querySelectorAll('[data-testid="domain-rail"] [data-active="true"]')].map((e) => e.getAttribute('data-domain-id')),
        panel: document.querySelector('[data-testid="domain-panel"]')?.getAttribute('data-domain-panel') || '',
        home: !!document.querySelector('[data-testid="home-page"]'),
      }));
      check('H1-HOME-DOMAIN-SYNC', 'Home keeps domain rail/panel in sync: no domain highlighted or panel shown while on Home (Griseo H-1)',
        homeSync.home && homeSync.activeDomains.length === 0 && !homeSync.panel,
        { activeDomains: [], panel: '' }, homeSync);
      const activeDomain = homeSync.activeDomains[0] || 'ftp';
      // make sure the sidebar is expanded on Home (reproduce the expanded + highlighted-domain case)
      let modeNow = await win.locator('[data-testid="library-sidebar"]').getAttribute('data-sidebar-mode');
      if (modeNow !== 'expanded') {
        await win.click(`[data-testid="domain-rail-${activeDomain}"]`);
        await H.sleep(350);
        await H.goHome(win);
        modeNow = await win.locator('[data-testid="library-sidebar"]').getAttribute('data-sidebar-mode');
      }
      await win.click(`[data-testid="domain-rail-${activeDomain}"]`);
      await H.sleep(400);
      const afterHighlightedClick = await win.evaluate(() => ({
        home: !!document.querySelector('[data-testid="home-page"]'),
        viewName: document.querySelector('[data-testid="global-view-name"]')?.textContent || '',
        mode: document.querySelector('[data-testid="library-sidebar"]')?.getAttribute('data-sidebar-mode') || 'none',
        panel: !!document.querySelector('[data-testid="domain-panel"]'),
      }));
      check('H1-HOME-CLICK-HIGHLIGHTED', 'from Home, clicking the highlighted domain enters that domain instead of collapsing the panel (Griseo H-1 / J-2)',
        !afterHighlightedClick.home && afterHighlightedClick.panel && afterHighlightedClick.mode === 'expanded',
        { leftHome: true, panel: true, mode: 'expanded' }, afterHighlightedClick);
      if (afterHighlightedClick.mode === 'icons') {
        // restore expanded state so the rest of the section can run
        await win.click(`[data-testid="domain-rail-${activeDomain}"]`);
        await H.sleep(350);
      }
      await H.goHome(win);

      // recent cards: sessions opened above (IR + FTP) should appear in the 2×2 grid
      await H.waitFor(async () => (await win.locator('[data-testid="home-recent-grid"]').count()) > 0, 4000);
      const homeGrid = await win.evaluate(() => {
        const grid = document.querySelector('[data-testid="home-recent-grid"]');
        const cards = grid ? [...grid.querySelectorAll('[data-testid^="home-recent-"]')] : [];
        return {
          grid: !!grid,
          columns: grid ? getComputedStyle(grid).gridTemplateColumns.split(' ').length : 0,
          cards: cards.length,
          ids: cards.map((c) => c.getAttribute('data-testid')),
          noLegacy: !document.querySelector('[data-testid="home-quick-actions"]') && !document.querySelector('[data-testid="omni-first-run-hint"]'),
          noTools: !/ADB Bridge|IR 指令库/.test(document.querySelector('[data-testid="home-page"]')?.innerText || ''),
        };
      });
      check('HOME-RECENT-GRID', 'Home shows recent items as a 2-column grid (up to 4 cards) with no legacy cards/banner/tools',
        homeGrid.grid && homeGrid.columns === 2 && homeGrid.cards >= 1 && homeGrid.cards <= 4 && homeGrid.noLegacy && homeGrid.noTools,
        { columns: 2, cards: '1..4', noLegacy: true }, homeGrid);

      const firstCard = win.locator('[data-testid="home-recent-grid"] > button').first();
      const firstCardId = await firstCard.getAttribute('data-testid');
      await firstCard.click();
      await H.sleep(450);
      const afterCard = await win.evaluate(() => ({ home: !!document.querySelector('[data-testid="home-page"]'), viewName: document.querySelector('[data-testid="global-view-name"]')?.textContent || '', pane: !!document.querySelector('[data-testid="pane-header"]') }));
      check('HOME-CARD-CLICK', 'clicking a recent card activates the session / opens the connection',
        !afterCard.home && afterCard.viewName !== '连接库' && afterCard.viewName.length > 0, { leftHome: true }, { firstCardId, afterCard });

      await H.goHome(win);
      await H.openPalette(win, '返回首页');
      const homeRow = win.locator('[data-palette-row="action:ui:goHome"]');
      const hasHomeRow = (await homeRow.count()) > 0;
      if (hasHomeRow) await homeRow.first().click();
      await H.sleep(350);
      const paletteHome = await win.evaluate(() => ({ home: !!document.querySelector('[data-testid="home-page"]'), palette: !!document.querySelector('[data-command-palette]') }));
      check('HOME-CMD-K', '⌘K 返回首页 returns Home and closes the palette', hasHomeRow && paletteHome.home && !paletteHome.palette, { home: true, palette: false }, { hasHomeRow, paletteHome });
      await app.shot('04-home-recent');
    } catch (e) {
      rec.record('SEC4-FATAL', 'Home', 'FAIL', 'no exception', e.stack || e.message);
    }

    // ── 5. SessionTabs + PaneHeader + Inspector ───────────────────────────
    try {
      // start clean: close any open session via the session tab close buttons
      await H.goHome(win);
      for (let i = 0; i < 10 && (await win.locator('[data-testid="session-tabs"] [data-session-tab]').count()); i++) {
        await win.locator('[data-testid="session-tabs"] [data-session-tab] button').first().click();
        await H.sleep(280);
      }
      if ((await win.locator('[data-testid="library-sidebar"]').getAttribute('data-sidebar-mode')) !== 'expanded') {
        await win.click('[data-testid="global-sidebar-toggle"]');
        await H.sleep(250);
      }
      // ensure terminal domain selected
      if ((await win.locator('[data-testid="domain-panel"]').getAttribute('data-domain-panel')) !== 'terminal') {
        await win.click('[data-testid="domain-rail-terminal"]');
        await H.sleep(350);
      }
      const noTabs = await win.evaluate(() => !document.querySelector('[data-testid="session-tabs"]'));
      check('TABS-HIDDEN-EMPTY', 'SessionTabs bar is fully hidden when there are no sessions', noTabs, true, noTabs);

      const shellBtn = win.locator('[data-testid^="local-shell-"]').first();
      const shellTestId = await shellBtn.getAttribute('data-testid');
      await shellBtn.click();
      await win.waitForSelector('[data-testid="session-tabs"]', { timeout: 8000 });
      await H.sleep(400);
      const tab1 = await win.evaluate(() => ({
        tabs: document.querySelectorAll('[data-testid="session-tabs"] [data-session-tab]').length,
        keys: [...new Set([...document.querySelectorAll('[data-testid="session-tabs"] [data-session-key]')].map((e) => e.getAttribute('data-session-key')))],
        selected: [...document.querySelectorAll('[data-testid="session-tabs"] [role="tab"]')].map((e) => e.getAttribute('aria-selected')),
        closeBtns: document.querySelectorAll('[data-testid^="session-tab-close-"]').length,
        legacy: !!document.querySelector('[data-testid="session-tabs"] [data-testid="session-tabs-split"], [data-testid="session-tabs"] [data-testid="session-tabs-inspector"], [data-testid="session-tabs"] [data-testid="session-tabs-new"]'),
        plus: [...document.querySelectorAll('[data-testid="session-tabs"] button')].some((b) => (b.getAttribute('aria-label') || '').includes('新建')),
        pane: !!document.querySelector('[data-testid="pane-header"]'),
        paneKey: document.querySelector('[data-testid="pane-header"]')?.getAttribute('data-pane-key') || '',
        viewName: document.querySelector('[data-testid="global-view-name"]')?.textContent || '',
      }));
      check('TABS-OPEN', 'opening a local shell shows SessionTabs with data-session-key, aria-selected, close button, no legacy buttons',
        tab1.tabs === 1 && tab1.keys.length === 1 && tab1.selected[0] === 'true' && tab1.closeBtns === 1 && !tab1.legacy && !tab1.plus && tab1.pane,
        { tabs: 1, selected: 'true', closeBtns: 1, noLegacy: true }, tab1);

      // open a second shell
      if ((await win.locator('[data-testid="domain-panel"]').getAttribute('data-domain-panel')) !== 'terminal') {
        await win.click('[data-testid="domain-rail-terminal"]');
        await H.sleep(300);
      }
      await win.locator('[data-testid^="local-shell-"]').first().click();
      await H.waitFor(async () => (await win.locator('[data-testid="session-tabs"] [data-session-tab]').count()) === 2, 6000);
      await H.sleep(350);
      const tabs2 = await win.evaluate(() => [...document.querySelectorAll('[data-testid="session-tabs"] [data-session-tab]')].map((e) => ({ key: e.getAttribute('data-session-key'), selected: e.getAttribute('aria-selected') })));
      check('TABS-TWO', 'opening a second shell adds a second tab with a unique data-session-key',
        tabs2.length === 2 && tabs2[0].key !== tabs2[1].key && tabs2.some((t) => t.selected === 'true'), { count: 2, unique: true }, tabs2);

      // switch tab
      const inactive = tabs2.find((t) => t.selected !== 'true');
      await win.locator(`[data-testid="session-tab-${inactive.key}"]`).click();
      await H.sleep(300);
      const switched = await win.evaluate(() => ({
        selected: [...document.querySelectorAll('[data-testid="session-tabs"] [role="tab"]')].find((e) => e.getAttribute('aria-selected') === 'true')?.getAttribute('data-session-key') || '',
        paneKey: document.querySelector('[data-testid="pane-header"]')?.getAttribute('data-pane-key') || '',
      }));
      check('TABS-SWITCH', 'clicking a session tab activates it and updates the pane header', switched.selected === inactive.key && switched.paneKey === inactive.key, inactive.key, switched);

      // close non-active tab
      const activeAfter = switched.selected;
      const other = tabs2.find((t) => t.key !== activeAfter);
      await win.click(`[data-testid="session-tab-close-${other.key}"]`);
      await H.waitFor(async () => (await win.locator('[data-testid="session-tabs"] [data-session-tab]').count()) === 1, 5000);
      const afterCloseOther = await win.evaluate(() => ({
        count: document.querySelectorAll('[data-testid="session-tabs"] [data-session-tab]').length,
        selected: document.querySelector('[data-testid="session-tabs"] [role="tab"][aria-selected="true"]')?.getAttribute('data-session-key') || '',
      }));
      check('TABS-CLOSE-OTHER', 'closing a non-active tab keeps the active tab unchanged',
        afterCloseOther.count === 1 && afterCloseOther.selected === activeAfter, { count: 1, active: activeAfter }, afterCloseOther);

      // close active via ⌘W
      await H.press(win, 'Meta+w');
      await H.waitFor(async () => (await win.locator('[data-testid="session-tabs"]').count()) === 0, 5000);
      const afterCmdW = await win.evaluate(() => ({ tabs: !!document.querySelector('[data-testid="session-tabs"]'), count: document.querySelector('[data-testid="status-session-count"]')?.textContent || '' }));
      check('TABS-CMD-W', '⌘W closes the active tab; closing the last tab hides the bar', !afterCmdW.tabs && afterCmdW.count.includes('0 个会话'), { tabs: false, count: '0 个会话' }, afterCmdW);

      // open two shells again for split / pane header / inspector
      if ((await win.locator('[data-testid="domain-panel"]').getAttribute('data-domain-panel')) !== 'terminal') {
        await win.click('[data-testid="domain-rail-terminal"]');
        await H.sleep(300);
      }
      await win.locator('[data-testid^="local-shell-"]').first().click();
      await win.waitForSelector('[data-testid="session-tabs"]', { timeout: 8000 });
      await H.sleep(300);
      await win.locator('[data-testid^="local-shell-"]').first().click();
      await H.waitFor(async () => (await win.locator('[data-testid="session-tabs"] [data-session-tab]').count()) === 2, 6000);
      await H.sleep(350);

      if ((await win.locator('[data-testid="pane-inspector"]').getAttribute('aria-pressed')) === 'true') {
        await win.click('[data-testid="pane-inspector"]');
        await H.sleep(250);
      }
      const paneButtons = await win.evaluate(() => ({
        split: !!document.querySelector('[data-testid="pane-split"]'),
        inspector: !!document.querySelector('[data-testid="pane-inspector"]'),
        close: !!document.querySelector('[data-testid="pane-close"]'),
        splitPressed: document.querySelector('[data-testid="pane-split"]')?.getAttribute('aria-pressed'),
        inspectorPressed: document.querySelector('[data-testid="pane-inspector"]')?.getAttribute('aria-pressed'),
        panes: document.querySelectorAll('[data-testid="pane-header"]').length,
      }));
      check('PANE-HEADER', 'PaneHeader exposes split / inspector / close; split and inspector start off',
        paneButtons.split && paneButtons.inspector && paneButtons.close && paneButtons.splitPressed === 'false' && paneButtons.inspectorPressed === 'false' && paneButtons.panes === 1,
        { split: true, inspector: true, close: true, panes: 1 }, paneButtons);

      // split on via button, off via ⌘\
      await win.click('[data-testid="pane-split"]');
      await H.sleep(450);
      const splitOn = await win.evaluate(() => ({
        panes: document.querySelectorAll('[data-testid="pane-header"]').length,
        pressed: document.querySelector('[data-testid="pane-split"]')?.getAttribute('aria-pressed'),
        status: document.querySelector('[data-testid="omni-status-bar"]')?.innerText || '',
      }));
      check('PANE-SPLIT-ON', 'clicking 分屏 shows two panes and marks split active',
        splitOn.panes === 2 && splitOn.pressed === 'true', { panes: 2, pressed: 'true' }, splitOn);
      await H.press(win, 'Meta+\\');
      await H.sleep(450);
      const splitOff = await win.evaluate(() => ({ panes: document.querySelectorAll('[data-testid="pane-header"]').length, pressed: document.querySelector('[data-testid="pane-split"]')?.getAttribute('aria-pressed') }));
      check('PANE-SPLIT-CMD-BACKSLASH', '⌘\\ toggles split back off', splitOff.panes === 1 && splitOff.pressed === 'false', { panes: 1, pressed: 'false' }, splitOff);

      // inspector toggle via button + ⌘I + tabs + close
      await win.click('[data-testid="pane-inspector"]');
      await win.waitForSelector('[data-testid="inspector"]', { timeout: 5000 });
      await H.sleep(250);
      const insp = await win.evaluate(() => ({
        present: !!document.querySelector('[data-testid="inspector"]'),
        tabs: [...document.querySelectorAll('[data-testid="inspector"] [role="tab"]')].map((e) => ({ id: e.getAttribute('data-inspector-tab'), label: e.textContent.trim(), selected: e.getAttribute('aria-selected') })),
        panePressed: document.querySelector('[data-testid="pane-inspector"]')?.getAttribute('aria-pressed'),
        panel: document.querySelector('[data-inspector-panel]')?.getAttribute('data-inspector-panel') || '',
        details: [...document.querySelectorAll('[data-inspector-detail]')].map((e) => e.getAttribute('data-inspector-detail')),
        close: !!document.querySelector('[data-testid="inspector-close"]'),
      }));
      check('INSPECTOR-OPEN', 'pane-inspector opens the Inspector with capability tabs and loaded details',
        insp.present && insp.panePressed === 'true' && insp.tabs.length >= 2 && insp.panel === 'details' && insp.details.length > 0 && insp.close,
        { present: true, tabs: '>=2', panel: 'details', details: '>=1' }, insp);
      const logsTab = insp.tabs.find((t) => t.id === 'logs');
      if (logsTab) {
        await win.locator(`[data-testid="inspector-tab-logs"]`).click();
        await H.sleep(260);
        const logsPanel = await win.evaluate(() => ({
          panel: document.querySelector('[data-inspector-panel]')?.getAttribute('data-inspector-panel') || '',
          toggle: document.querySelector('[data-testid="inspector-session-log-toggle"]')?.innerText?.trim() || '',
        }));
        const beforeToggle = session.readConfig().settings.log?.enabled;
        await win.click('[data-testid="inspector-session-log-toggle"]');
        await H.sleep(450);
        const afterToggle = session.readConfig().settings.log?.enabled;
        const toggleText = await win.locator('[data-testid="inspector-session-log-toggle"]').innerText();
        check('INSPECTOR-LOGS-TAB', 'Inspector 会话日志 tab switches panel; toggle flips session-log config + label',
          logsPanel.panel === 'logs' && logsPanel.toggle.includes('会话日志') && afterToggle === !beforeToggle && toggleText.includes(afterToggle ? '开启' : '关闭'),
          { panel: 'logs', configFlipped: true }, { logsPanel, beforeToggle, afterToggle, toggleText: toggleText.trim() });
        await win.click('[data-testid="inspector-session-log-toggle"]');
        await H.sleep(350);
      } else {
        rec.record('INSPECTOR-LOGS-TAB', 'Inspector 会话日志 tab', 'FAIL', 'logs tab present', insp.tabs);
      }
      const detailsTab = insp.tabs.find((t) => t.id === 'details');
      if (detailsTab) {
        await win.locator('[data-testid="inspector-tab-details"]').click();
        await H.sleep(200);
      }
      await win.click('[data-testid="inspector-close"]');
      await H.waitFor(async () => (await win.locator('[data-testid="inspector"]').count()) === 0, 3000);
      const inspClosed = (await win.locator('[data-testid="inspector"]').count()) === 0;
      await H.press(win, 'Meta+i');
      await H.sleep(350);
      const inspReopen = await win.evaluate(() => !!document.querySelector('[data-testid="inspector"]'));
      check('INSPECTOR-CLOSE-CMD-I', 'Inspector close button hides it; ⌘I reopens it', inspClosed && inspReopen, { closed: true, reopened: true }, { inspClosed, inspReopen });

      // inspector hidden on non-session views
      await H.goHome(win);
      const inspHome = await win.evaluate(() => !!document.querySelector('[data-testid="inspector"]'));
      await win.click('[data-testid="global-settings-button"]');
      await win.waitForSelector('[data-testid="settings-page"]', { timeout: 6000 });
      await H.sleep(250);
      const inspSettings = await win.evaluate(() => !!document.querySelector('[data-testid="inspector"]'));
      await H.goHome(win);
      check('INSPECTOR-ONLY-SESSION', 'Inspector is not rendered on Home or Settings', !inspHome && !inspSettings, { home: false, settings: false }, { inspHome, inspSettings });
      await H.press(win, 'Meta+i'); // turn inspector preference off again for later sections
      await H.sleep(200);

      // SSH pane header follow toggle
      if ((await win.locator('[data-testid="domain-panel"]').getAttribute('data-domain-panel')) !== 'ssh') {
        await win.click('[data-testid="domain-rail-ssh"]');
        await H.sleep(300);
      }
      await win.locator('[data-lib-item="conn-ssh"]').click();
      await H.waitFor(async () => (await win.locator('[data-testid="pane-follow"]').count()) > 0, 6000);
      await H.sleep(250);
      const followBefore = await win.locator('[data-testid="pane-follow"]').getAttribute('aria-pressed');
      await win.click('[data-testid="pane-follow"]');
      await H.sleep(450);
      const followAfter = await win.evaluate(() => ({ pressed: document.querySelector('[data-testid="pane-follow"]')?.getAttribute('aria-pressed'), cfg: null }));
      const followCfg = session.readConfig().settings.followPath?.enabled;
      await win.click('[data-testid="pane-follow"]');
      await H.sleep(350);
      check('PANE-SSH-FOLLOW', 'SSH pane header exposes 文件跟随 toggle that flips aria-pressed + followPath config',
        followBefore === 'false' && followAfter.pressed === 'true' && followCfg === true, { before: 'false', after: 'true', config: true }, { followBefore, followAfter, followCfg });
      await win.click('[data-testid="pane-close"]');
      await H.sleep(300);

      // IR pane more → IR library
      if ((await win.locator('[data-testid="domain-panel"]').getAttribute('data-domain-panel')) !== 'ir') {
        await win.click('[data-testid="domain-rail-ir"]');
        await H.sleep(450);
      }
      await win.locator('[data-discovery-item="ir:ir-tv"]').click();
      await win.waitForSelector('[data-testid="pane-ir-library"]', { timeout: 6000 });
      await win.click('[data-testid="pane-ir-library"]');
      await win.locator('[data-testid="settings-tool-panel-ir-library"]').waitFor({ state: 'visible', timeout: 8000 });
      check('PANE-IR-MORE', 'IR pane header 更多→指令库 opens Settings → Tools → IR 指令库', true, true, true);
      await H.goHome(win);

      // overflow: open many shells and measure the tab strip scroll
      if ((await win.locator('[data-testid="domain-panel"]').getAttribute('data-domain-panel')) !== 'terminal') {
        await win.click('[data-testid="domain-rail-terminal"]');
        await H.sleep(300);
      }
      for (let i = 0; i < 9; i++) {
        await win.locator('[data-testid^="local-shell-"]').first().click();
        await H.sleep(160);
      }
      await win.waitForSelector('[data-testid="session-tabs"]', { timeout: 6000 });
      await H.sleep(350);
      const overflow = await win.evaluate(() => {
        const bar = document.querySelector('[data-testid="session-tabs"]');
        const strip = bar?.firstElementChild;
        return { count: bar?.querySelectorAll('[data-session-tab]').length || 0, scrollWidth: strip?.scrollWidth || 0, clientWidth: strip?.clientWidth || 0, overflowX: strip ? getComputedStyle(strip).overflowX : '' };
      });
      check('TABS-OVERFLOW', 'many open sessions overflow horizontally inside the tab strip (scrollable, no page overflow)',
        overflow.count >= 8 && overflow.scrollWidth > overflow.clientWidth && overflow.overflowX === 'auto', { count: '>=8', scrollable: true }, overflow);

      // middle-click closes a tab
      const beforeMiddle = await win.locator('[data-testid="session-tabs"] [data-session-tab]').count();
      const middleTab = win.locator('[data-testid="session-tabs"] [data-session-tab]').first();
      await middleTab.click({ button: 'middle' });
      await H.sleep(350);
      const afterMiddle = await win.locator('[data-testid="session-tabs"] [data-session-tab]').count();
      check('TABS-MIDDLE-CLOSE', 'middle-clicking a tab closes it', afterMiddle === beforeMiddle - 1, beforeMiddle - 1, { beforeMiddle, afterMiddle });

      // unread dot reachability: no UI path sets unread (setUnread has no call sites)
      const unreadReachable = await win.evaluate(() => document.querySelectorAll('[data-unread="1"]').length > 0);
      check('TABS-UNREAD-DOT', 'unread dot can be produced by session output while another tab is active (brief §4)',
        unreadReachable, 'at least one [data-unread="1"] after background output', { unreadReachable, note: 'uiStore.setUnread has no call sites in src/ui' });
      if (!unreadReachable) rec.observe('OBS-UNREAD-DEAD', 'SessionTabs', 'Unread dot ([data-unread="1"]) is implemented in SessionTabs/uiStore but setUnread is never called anywhere in src/ui — marker is unreachable through the UI.', 'LOW');

      // close all remaining sessions via the tab strip (always visible above Home)
      for (let i = 0; i < 24 && (await win.locator('[data-testid="session-tabs"] [data-session-tab]').count()); i++) {
        await win.locator('[data-testid="session-tabs"] [data-session-tab] button').first().click();
        await H.sleep(160);
      }
      const closedAll = await win.evaluate(() => ({ tabs: !!document.querySelector('[data-testid="session-tabs"]'), count: document.querySelector('[data-testid="status-session-count"]')?.textContent || '' }));
      check('TABS-CLOSE-ALL', 'closing all sessions hides SessionTabs and shows 0 个会话', !closedAll.tabs && closedAll.count.includes('0 个会话'), { tabs: false, count: '0 个会话' }, closedAll);
    } catch (e) {
      rec.record('SEC5-FATAL', 'session tabs / pane header / inspector', 'FAIL', 'no exception', e.stack || e.message);
    }

    // ── Errors & cleanup (completed fully in suite tail below) ────────────
    await H.goHome(win);
    const realErrors = app.errors().filter((e) => !/spawn adb ENOENT|spawn ssh ENOENT/.test(e));
    check('SHELL-NO-PAGE-ERRORS', 'no renderer pageerror/console errors during the shell suite', realErrors.length === 0, [], realErrors.slice(0, 8));
    await app.shot('05-shell-final-home');
  } catch (e) {
    rec.record('SUITE-FATAL', 'interaction-shell suite harness', 'FAIL', 'no exception', e.stack || e.message);
  } finally {
    let cleanup = null;
    if (app) {
      try { cleanup = await app.cleanup(); } catch (e) { cleanup = { error: e.message }; }
      const okCleanup = cleanup && Array.isArray(cleanup.residual) && cleanup.residual.length === 0 && cleanup.runDirRemoved === true && Array.isArray(cleanup.securityAfter) && cleanup.securityAfter.length === 0;
      check('SHELL-CLEANUP', 'no residual Electron/harness processes or SecurityAgent; temp runDir removed; frontmost app unchanged',
        okCleanup && cleanup.frontAfter === cleanup.frontBefore && !/Electron/i.test(cleanup.frontAfter),
        { residual: [], runDirRemoved: true, securityAgent: [], frontUnchanged: true }, cleanup);
    }
    const summary = rec.writeSummary(app ? app.errors() : [], cleanup);
    console.log(`\n[shell] ${summary.totals.passed} passed, ${summary.totals.failed} failed, ${summary.totals.skipped} skipped (total ${summary.totals.total}) — evidence: ${EVIDENCE_DIR}`);
    process.exit(summary.totals.failed > 0 ? 1 : 0);
  }
}

main().catch((e) => { console.error('FATAL', e.stack || e); process.exit(1); });
