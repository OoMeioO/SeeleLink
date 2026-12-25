/**
 * v4.3 Omni shell E2E (hidden Electron window).
 *
 * Verifies the Owner-approved v4.3 shell: 5-control global bar, 9-domain
 * left sidebar (expanded / icons, no hidden state), simplified Home, hidden empty
 * SessionTabs, PaneHeader split/inspector, Settings (6 sections + embedded
 * tools), simplified Omni status bar, narrow drawer and TerminalPanel
 * keep-alive. Launches with `--hidden` (no visible window) and isolated HOME.
 *
 * Run: node tests/electron/v43-omni.e2e.cjs
 * Requires built dist-electron/ (`npm run build`).
 */
const path = require('path');
const os = require('os');
const fs = require('fs');
const { _electron: electron } = require('playwright');

const REPO = path.resolve(__dirname, '..', '..');
const ELECTRON = require(path.join(REPO, 'node_modules', 'electron'));
const EVIDENCE_DIR = process.env.V43_EVIDENCE_DIR || path.join(os.tmpdir(), 'v43-omni-evidence');
const results = [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function record(id, title, status, expected, actual) {
  results.push({ id, title, status, expected, actual });
  console.log(`[${status}] ${id} ${title}`);
  if (status !== 'PASS') {
    console.log(`        expected: ${JSON.stringify(expected)}`);
    console.log(`        actual:   ${JSON.stringify(actual)}`);
  }
}

(async () => {
  fs.mkdirSync(EVIDENCE_DIR, { recursive: true });
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'seelelink-v43-smoke-'));
  if (process.platform === 'darwin') {
    const realKeychains = path.join(process.env.HOME || os.homedir(), 'Library', 'Keychains');
    if (fs.existsSync(realKeychains)) {
      fs.mkdirSync(path.join(home, 'Library'), { recursive: true });
      fs.symlinkSync(realKeychains, path.join(home, 'Library', 'Keychains'));
    }
  }
  const seeleDir = path.join(home, '.seelelink');
  fs.mkdirSync(seeleDir, { recursive: true });
  fs.writeFileSync(path.join(seeleDir, 'config.yaml'), [
    'settings:',
    '  controlApi:',
    '    enabled: false',
    '  mcpApi:',
    '    enabled: false',
    '  webBridge:',
    '    enabled: false',
    '  startup:',
    '    autoLaunch: false',
    '    launchHidden: false',
    '  ui:',
    '    layoutPreset: omni',
    '',
  ].join('\n'));

  let app;
  const errors = [];
  try {
    app = await electron.launch({
      executablePath: ELECTRON,
      args: [
        `--user-data-dir=${path.join(home, 'electron-user-data')}`,
        '--hidden',
        '--use-mock-keychain',
        '--password-store=basic',
        '--disable-background-timer-throttling',
        '--disable-renderer-backgrounding',
        '--disable-backgrounding-occluded-windows',
        '.',
      ],
      cwd: REPO,
      env: { ...process.env, HOME: home, USERPROFILE: home },
      timeout: 30000,
    });
    const win = await app.firstWindow({ timeout: 20000 });
    win.setDefaultTimeout(10000);
    win.on('pageerror', (e) => errors.push('[pageerror] ' + e.message));
    win.on('console', (m) => { if (m.type() === 'error') errors.push('[console] ' + m.text()); });
    await win.waitForLoadState('domcontentloaded');
    await win.waitForSelector('[data-testid="global-bar"]', { timeout: 15000 });
    await win.waitForTimeout(600);

    const shot = async (name) => {
      try {
        await win.screenshot({ path: path.join(EVIDENCE_DIR, name), fullPage: false });
      } catch (e) { console.log('screenshot failed', name, e.message); }
    };
    const openPalette = async (query = '') => {
      await win.keyboard.press(process.platform === 'darwin' ? 'Meta+k' : 'Control+k');
      await win.locator('[data-command-palette]').waitFor({ state: 'visible', timeout: 8000 });
      await win.waitForTimeout(180);
      if (query) {
        await win.locator('[data-palette-input]').fill(query);
        await win.waitForTimeout(220);
      }
    };

    // ── 1. Global bar: 5 controls, no layout/theme/service/adb ────────────
    const barInfo = await win.evaluate(() => {
      const bar = document.querySelector('[data-testid="global-bar"]');
      const ids = Array.from(bar.querySelectorAll('[data-testid]')).map(el => el.getAttribute('data-testid'));
      return {
        buttons: bar.querySelectorAll('button').length,
        ids,
        hasLayout: !!bar.querySelector('[data-testid^="layout-switch-"]'),
        hasTheme: !!bar.querySelector('[data-testid="global-theme-button"]'),
        hasService: !!bar.querySelector('[data-testid="service-capsule"]'),
        hasAdb: !!bar.querySelector('[data-testid="adb-capsule"]'),
      };
    });
    record('OMNI-BAR', 'Global bar has 5 controls (no layout/theme/service/ADB)',
      barInfo.buttons === 5 && !barInfo.hasLayout && !barInfo.hasTheme && !barInfo.hasService && !barInfo.hasAdb ? 'PASS' : 'FAIL',
      { buttons: 5, noExtras: true }, barInfo);

    // First-run toast
    const toastText = await win.evaluate(() => document.body.innerText.includes('已启用新布局 Omni，可在 设置 → 外观 切回经典布局'));
    record('OMNI-TOAST', 'First-run Omni hint is a one-time toast', toastText ? 'PASS' : 'FAIL', true, toastText);

    // ── 2. Home simplified ────────────────────────────────────────────────
    const homeInfo = await win.evaluate(() => ({
      page: !!document.querySelector('[data-testid="home-page"]'),
      title: document.querySelector('[data-testid="home-page"] h1')?.textContent || '',
      hasQuick: !!document.querySelector('[data-testid="home-quick-actions"]'),
      hasBanner: !!document.querySelector('[data-testid="omni-first-run-hint"]'),
      hasEmpty: !!document.querySelector('[data-testid="home-recent-empty"]'),
      hasNewBtn: !!document.querySelector('[data-testid="home-new-connection"]'),
      hasTools: /ADB Bridge|IR 指令库/.test(document.querySelector('[data-testid="home-page"]')?.innerText || ''),
    }));
    record('OMNI-HOME', 'Home is simplified (title, no quick cards/banner/tools, empty + new button)',
      homeInfo.page && homeInfo.title === '开始连接' && !homeInfo.hasQuick && !homeInfo.hasBanner && homeInfo.hasEmpty && homeInfo.hasNewBtn && !homeInfo.hasTools ? 'PASS' : 'FAIL',
      { title: '开始连接', noQuick: true, noBanner: true, empty: true, newBtn: true }, homeInfo);

    // ── 3. Sidebar: 9 domains (SSH / 终端 / WebSocket separated), expanded rail + panel
    const railInfo = await win.evaluate(() => {
      const sb = document.querySelector('[data-testid="library-sidebar"]');
      const rail = document.querySelector('[data-testid="domain-rail"]');
      const domains = Array.from(rail.querySelectorAll('[data-domain-id]')).map(el => el.getAttribute('data-domain-id'));
      return {
        mode: sb?.getAttribute('data-sidebar-mode'),
        domains,
        panel: !!document.querySelector('[data-testid="domain-panel"]'),
        width: sb?.getBoundingClientRect().width,
        railWidth: rail?.getBoundingClientRect().width,
        iconRailWidth: document.querySelector('[data-testid="domain-icon-rail"]')?.getBoundingClientRect().width,
        labelsWidth: document.querySelector('[data-testid="domain-labels"]')?.getBoundingClientRect().width,
        panelWidth: document.querySelector('[data-testid="domain-panel"]')?.getBoundingClientRect().width,
        noTools: !sb?.querySelector('[data-testid^="library-tool-"]'),
        noNew: !sb?.querySelector('[data-testid="library-new-connection"]'),
      };
    });
    record('OMNI-RAIL', 'Sidebar expanded: 9 domain icons + 176px rail (48px fixed icon rail + 128px labels) + 240px panel',
      railInfo.mode === 'expanded' && railInfo.domains.length === 9 && railInfo.domains[0] === 'ssh' && railInfo.domains[1] === 'terminal' && railInfo.domains[2] === 'websocket'
        && railInfo.panel && railInfo.noTools && railInfo.noNew
        && Math.round(railInfo.railWidth) === 176 && Math.round(railInfo.iconRailWidth) === 48
        && Math.round(railInfo.labelsWidth) === 128 && Math.round(railInfo.panelWidth) === 240 ? 'PASS' : 'FAIL',
      { domains: 9, first: ['ssh', 'terminal', 'websocket'], rail: 176, iconRail: 48, labels: 128, panel: 240 }, railInfo);

    // SSH / 终端 / WebSocket are separate domains
    await win.click('[data-testid="domain-rail-ssh"]');
    await win.waitForTimeout(300);
    const sshPanel = await win.evaluate(() => ({
      domain: document.querySelector('[data-testid="domain-panel"]')?.getAttribute('data-domain-panel') || '',
      viewName: document.querySelector('[data-testid="global-view-name"]')?.textContent || '',
      shell: !!document.querySelector('[data-testid^="local-shell-"]'),
      sections: [...document.querySelectorAll('[data-domain-section]')].map((s) => s.getAttribute('data-domain-section')),
    }));
    await win.click('[data-testid="global-view-name"]');
    await win.waitForTimeout(300);
    await win.click('[data-testid="domain-rail-terminal"]');
    await win.waitForTimeout(300);
    const termPanel = await win.evaluate(() => ({
      domain: document.querySelector('[data-testid="domain-panel"]')?.getAttribute('data-domain-panel') || '',
      viewName: document.querySelector('[data-testid="global-view-name"]')?.textContent || '',
      shell: document.querySelectorAll('[data-testid^="local-shell-"]').length,
      sections: [...document.querySelectorAll('[data-domain-section]')].map((s) => s.getAttribute('data-domain-section')),
    }));
    record('OMNI-SSH-TERMINAL-SPLIT', 'SSH and 终端 are separate rail domains/panels (SSH has no local-shell; 终端 has local shell)',
      sshPanel.domain === 'ssh' && sshPanel.viewName === 'SSH' && !sshPanel.shell
        && termPanel.domain === 'terminal' && termPanel.viewName === '终端' && termPanel.shell >= 1
        && termPanel.sections.includes('local-shell') ? 'PASS' : 'FAIL',
      { ssh: 'SSH', terminal: '终端 + 本地 Shell' }, { sshPanel, termPanel });

    await win.click('[data-testid="global-view-name"]');
    await win.waitForTimeout(300);
    await win.click('[data-testid="domain-rail-websocket"]');
    await win.waitForTimeout(300);
    const wsPanel = await win.evaluate(() => ({
      domain: document.querySelector('[data-testid="domain-panel"]')?.getAttribute('data-domain-panel') || '',
      viewName: document.querySelector('[data-testid="global-view-name"]')?.textContent || '',
      shell: document.querySelectorAll('[data-testid^="local-shell-"]').length,
      newLabel: document.querySelector('[data-testid="domain-new-connection"]')?.getAttribute('aria-label') || '',
      sections: [...document.querySelectorAll('[data-domain-section]')].map((s) => s.getAttribute('data-domain-section')),
    }));
    record('OMNI-WEBSOCKET-DOMAIN', 'WebSocket is its own rail domain/panel (no local shell, WebSocket-specific + action)',
      wsPanel.domain === 'websocket' && wsPanel.viewName === 'WebSocket' && wsPanel.shell === 0
        && !wsPanel.sections.includes('local-shell') && wsPanel.newLabel === '新建 WebSocket 连接' ? 'PASS' : 'FAIL',
      { domain: 'websocket', viewName: 'WebSocket', newLabel: '新建 WebSocket 连接' }, wsPanel);

    await win.waitForTimeout(3300); // let the first-run toast clear for screenshots
    await shot('01-home-expanded-terminal.png');

    // ── 4. Serial domain: discovery + folded presets ──────────────────────
    await win.click('[data-testid="domain-rail-serial"]');
    await win.waitForTimeout(400);
    const serialInfo = await win.evaluate(() => {
      const panel = document.querySelector('[data-testid="domain-panel"]');
      const fold = document.querySelector('[data-testid="domain-fold-serial-presets"]');
      return {
        domain: panel?.getAttribute('data-domain-panel'),
        sections: Array.from(panel?.querySelectorAll('[data-domain-section]') || []).map(s => s.getAttribute('data-domain-section')),
        refresh: !!document.querySelector('[data-testid="discovery-refresh-serial"]'),
        foldExpanded: fold?.getAttribute('aria-expanded'),
        presetPanelBefore: !!document.querySelector('[data-testid="serial-presets-panel"]'),
        activeViewName: document.querySelector('[data-testid="global-view-name"]')?.textContent || '',
      };
    });
    record('OMNI-SERIAL', 'Serial panel: discovery/saved/fold, presets folded by default, home navigates to domain view',
      serialInfo.domain === 'serial' && serialInfo.sections.includes('discovery') && serialInfo.sections.includes('saved')
        && serialInfo.refresh && serialInfo.foldExpanded === 'false' && !serialInfo.presetPanelBefore ? 'PASS' : 'FAIL',
      { domain: 'serial', sections: ['discovery', 'saved'], foldExpanded: 'false' }, serialInfo);
    await win.click('[data-testid="domain-fold-serial-presets"]');
    await win.waitForTimeout(200);
    const presetOpen = await win.evaluate(() => !!document.querySelector('[data-testid="serial-presets-panel"]'));
    record('OMNI-SERIAL-FOLD', 'Serial presets fold expands (SerialPresetBar panel)', presetOpen ? 'PASS' : 'FAIL', true, presetOpen);
    await shot('02-serial-panel.png');

    // ── 5. Same-domain click collapses to icons; hover tooltip ────────────
    await win.click('[data-testid="domain-rail-serial"]');
    await win.waitForTimeout(250);
    const iconsInfo = await win.evaluate(() => {
      const sb = document.querySelector('[data-testid="library-sidebar"]');
      const rail = document.querySelector('[data-testid="domain-rail"]');
      const iconRail = document.querySelector('[data-testid="domain-icon-rail"]');
      const labels = document.querySelector('[data-testid="domain-labels"]');
      return {
        mode: sb?.getAttribute('data-sidebar-mode'),
        panel: !!document.querySelector('[data-testid="domain-panel"]'),
        railWidth: rail?.getBoundingClientRect().width,
        iconRailWidth: iconRail?.getBoundingClientRect().width,
        labelsWidth: labels?.getBoundingClientRect().width,
        labelsHidden: labels?.getAttribute('aria-hidden'),
        asideWidth: sb?.getBoundingClientRect().width,
        iconRects: [...document.querySelectorAll('[data-testid="domain-icon-rail"] [data-domain-id]')].map((el) => {
          const r = el.querySelector('svg')?.getBoundingClientRect();
          return { id: el.getAttribute('data-domain-id'), left: r?.left, top: r?.top, width: r?.width, height: r?.height };
        }),
      };
    });
    record('OMNI-ICONS', 'Same-domain click collapses panel to 48px icon rail (fixed 48px icon rail, 128px labels hidden)',
      iconsInfo.mode === 'icons' && !iconsInfo.panel && Math.round(iconsInfo.railWidth) === 48 && Math.round(iconsInfo.asideWidth) === 48
        && Math.round(iconsInfo.iconRailWidth) === 48 && Math.round(iconsInfo.labelsWidth) === 128 && iconsInfo.labelsHidden === 'true' ? 'PASS' : 'FAIL',
      { mode: 'icons', railWidth: 48, iconRail: 48, labels: 128 }, iconsInfo);
    try {
      await win.hover('[data-testid="domain-rail-android"]');
      await win.waitForSelector('[data-testid="domain-rail-tip"]', { timeout: 2500 }).catch(() => {});
      const tip = await win.evaluate(() => document.querySelector('[data-testid="domain-rail-tip"]')?.textContent || '');
      record('OMNI-TIP', 'Icons-only hover shows full domain name tooltip', tip === 'Android' ? 'PASS' : 'FAIL', 'Android', tip);
    } catch (e) {
      record('OMNI-TIP', 'Icons-only hover shows full domain name tooltip', 'FAIL', 'Android', e.message);
    }
    await shot('03-icons-rail.png');

    // ── 6. Click domain in icons mode expands with that panel ─────────────
    await win.click('[data-testid="domain-rail-android"]');
    await win.waitForTimeout(400);
    const androidInfo = await win.evaluate(() => {
      const panel = document.querySelector('[data-testid="domain-panel"]');
      return {
        mode: document.querySelector('[data-testid="library-sidebar"]')?.getAttribute('data-sidebar-mode'),
        domain: panel?.getAttribute('data-domain-panel'),
        lanScan: !!document.querySelector('[data-testid="android-lan-scan"]'),
        manualIp: !!document.querySelector('input[aria-label="手动 IP"]'),
        fold: document.querySelector('[data-testid="domain-fold-android-quickkeys"]')?.getAttribute('aria-expanded'),
        iconRailWidth: document.querySelector('[data-testid="domain-icon-rail"]')?.getBoundingClientRect().width,
        labelsWidth: document.querySelector('[data-testid="domain-labels"]')?.getBoundingClientRect().width,
        labelsHidden: document.querySelector('[data-testid="domain-labels"]')?.getAttribute('aria-hidden'),
        iconRects: [...document.querySelectorAll('[data-testid="domain-icon-rail"] [data-domain-id]')].map((el) => {
          const r = el.querySelector('svg')?.getBoundingClientRect();
          return { id: el.getAttribute('data-domain-id'), left: r?.left, top: r?.top, width: r?.width, height: r?.height };
        }),
      };
    });
    record('OMNI-ANDROID', 'Android panel: scan/manual IP + folded quick keys',
      androidInfo.mode === 'expanded' && androidInfo.domain === 'android' && androidInfo.lanScan && androidInfo.manualIp && androidInfo.fold === 'false' ? 'PASS' : 'FAIL',
      { domain: 'android', lanScan: true, manualIp: true, fold: 'false' }, androidInfo);
    const railStable = iconsInfo.iconRects.length === 9 && iconsInfo.iconRects.every((r, i) => {
      const a = androidInfo.iconRects[i];
      return a && a.id === r.id && ['left', 'top', 'width', 'height'].every((k) => Math.abs(a[k] - r[k]) <= 0.5);
    });
    record('RAIL-STABLE', 'Icons do not move between icons and expanded states (all 9 icon rects within 0.5px)',
      railStable && Math.round(androidInfo.iconRailWidth) === 48 && Math.round(androidInfo.labelsWidth) === 128
        && androidInfo.labelsHidden === null ? 'PASS' : 'FAIL',
      { iconRail: 48, labels: 128, maxDeltaPx: 0.5 }, { before: iconsInfo.iconRects, after: androidInfo.iconRects });

    // ── 7. Global bar [≡] toggles expanded ↔ icons (no hidden state) ──────
    const modes = [];
    for (let i = 0; i < 4; i++) {
      await win.click('[data-testid="global-sidebar-toggle"]');
      await win.waitForTimeout(260);
      modes.push(await win.evaluate(() => ({
        mode: document.querySelector('[data-testid="library-sidebar"]')?.getAttribute('data-sidebar-mode') || 'none',
        panel: !!document.querySelector('[data-testid="domain-panel"]'),
      })));
    }
    record('OMNI-CYCLE', '[≡] toggles expanded ↔ icons (never fully hidden)',
      modes.map((m) => m.mode).join(',') === 'icons,expanded,icons,expanded'
        && !modes[0].panel && modes[1].panel && !modes[2].panel && modes[3].panel ? 'PASS' : 'FAIL',
      ['icons', 'expanded', 'icons', 'expanded'], modes);

    // ── 8. Settings: no app sidebar, 6 sections, tools embedded ───────────
    await win.click('[data-testid="global-settings-button"]');
    await win.waitForTimeout(400);
    const settingsInfo = await win.evaluate(() => ({
      page: !!document.querySelector('[data-testid="settings-page"]'),
      sidebar: !!document.querySelector('[data-testid="library-sidebar"]'),
      navs: Array.from(document.querySelectorAll('[data-testid^="settings-nav-"]')).map(el => el.textContent.trim()),
      newBtn: !!document.querySelector('[data-testid="global-new-connection"]'),
      viewName: document.querySelector('[data-testid="global-view-name"]')?.textContent || '',
      navWidth: document.querySelector('.settings-nav')?.getBoundingClientRect().width,
      contentMax: getComputedStyle(document.querySelector('.settings-content-inner')).maxWidth,
    }));
    record('OMNI-SETTINGS', 'Settings hides app sidebar, shows 6 sections, hides + 新建',
      settingsInfo.page && !settingsInfo.sidebar && settingsInfo.navs.length === 6 && !settingsInfo.newBtn
        && settingsInfo.navs.join(',') === '通用,外观,集成,工具,工作区与路径,关于与更新' ? 'PASS' : 'FAIL',
      { navs: ['通用', '外观', '集成', '工具', '工作区与路径', '关于与更新'], noSidebar: true, noNew: true }, settingsInfo);

    await win.click('[data-testid="settings-nav-tools"]');
    await win.waitForTimeout(400);
    const toolsInfo = await win.evaluate(() => ({
      panel: !!document.querySelector('[data-settings-panel="tools"]'),
      presets: !!document.querySelector('[data-testid="settings-tool-panel-presets"]'),
      presetPage: !!document.querySelector('[data-testid="preset-page"]'),
      tabs: Array.from(document.querySelectorAll('[data-testid^="settings-tool-tab-"]')).map(el => el.textContent.trim()),
    }));
    record('OMNI-TOOLS', 'Settings → 工具 embeds presets / log sessions / IR library',
      toolsInfo.panel && toolsInfo.presets && toolsInfo.presetPage && toolsInfo.tabs.join(',') === '预设,日志会话,IR 指令库' ? 'PASS' : 'FAIL',
      { tabs: ['预设', '日志会话', 'IR 指令库'], presetPage: true }, toolsInfo);
    await win.click('[data-testid="settings-tool-tab-logs"]');
    await win.waitForTimeout(400);
    const logsPage = await win.evaluate(() => !!document.querySelector('[data-testid="settings-tool-panel-logs"] [data-testid="logs-page"]'));
    await win.click('[data-testid="settings-tool-tab-ir-library"]');
    await win.waitForTimeout(400);
    const irPage = await win.evaluate(() => ({
      page: !!document.querySelector('[data-testid="settings-tool-panel-ir-library"] [data-testid="ir-page"]'),
      tabs: Array.from(document.querySelectorAll('[data-testid^="settings-ir-tab-"]')).map(el => el.textContent.trim()),
    }));
    record('OMNI-TOOLS-2', 'Log sessions + IR library embedded and switchable', logsPage && irPage.page && irPage.tabs.join(',') === '指令库,序列,类型配置' ? 'PASS' : 'FAIL',
      { logsPage: true, irPage: true, irTabs: ['指令库', '序列', '类型配置'] }, { logsPage, ...irPage });
    await shot('04-settings-tools.png');

    await win.click('[data-testid="settings-nav-integrations"]');
    await win.waitForTimeout(300);
    const adbCard = await win.evaluate(() => ({
      adb: !!document.querySelector('[data-testid="service-card-adb-bridge"]'),
      control: !!document.querySelector('[data-testid="service-card-control-api"]'),
    }));
    record('OMNI-ADB-SETTINGS', 'ADB Bridge + service status live in Settings → 集成', adbCard.adb && adbCard.control ? 'PASS' : 'FAIL', { adb: true, control: true }, adbCard);

    // ── 9. View name click returns home ───────────────────────────────────
    await win.click('[data-testid="global-view-name"]');
    await win.waitForTimeout(400);
    const backHome = await win.evaluate(() => ({
      home: !!document.querySelector('[data-testid="home-page"]'),
      viewName: document.querySelector('[data-testid="global-view-name"]')?.textContent || '',
      sidebar: !!document.querySelector('[data-testid="library-sidebar"]'),
    }));
    record('OMNI-HOME-BACK', 'Clicking the global-bar view name returns to Home', backHome.home && backHome.viewName === '连接库' && backHome.sidebar ? 'PASS' : 'FAIL',
      { home: true, viewName: '连接库', sidebar: true }, backHome);

    // ── 9a. ⌘K direct entries: IR 指令库 + ADB Bridge (HIGH-01 / MED-01) ──
    await openPalette('IR 指令库');
    const irDirectRows = await win.evaluate(() => [...document.querySelectorAll('[data-palette-row]')].map(e => ({
      id: e.getAttribute('data-palette-row'),
      text: e.innerText.slice(0, 240),
    })));
    await win.locator('[data-palette-row="action:ui:openIrLibrary"]').click();
    await win.locator('[data-testid="settings-tool-panel-ir-library"]').waitFor({ state: 'visible', timeout: 8000 });
    const irDirectResult = await win.evaluate(() => ({
      settings: !!document.querySelector('[data-testid="settings-page"]'),
      irLibraryPanel: !!document.querySelector('[data-testid="settings-tool-panel-ir-library"]'),
      irPage: !!document.querySelector('[data-testid="settings-tool-panel-ir-library"] [data-testid="ir-page"]'),
      activeTab: window.__seelelink_active_tab_type || null,
      irTab: document.querySelector('[data-testid="settings-ir-tab-commands"]')?.getAttribute('data-active'),
    }));
    record('OMNI-PALETTE-IR-LIBRARY', '⌘K main search reaches Settings → Tools → IR 指令库 in one step',
      irDirectRows.some(r => /ir-library/i.test(r.id || '')) && irDirectResult.settings && irDirectResult.irLibraryPanel && irDirectResult.irPage && irDirectResult.activeTab === 'settings' && irDirectResult.irTab === 'true' ? 'PASS' : 'FAIL',
      { row: 'action:ui:openIrLibrary / page:ir-library', settings: true, irLibraryPanel: true, activeTab: 'settings' },
      { irDirectRows, irDirectResult });
    await win.click('[data-testid="global-view-name"]');
    await win.waitForTimeout(350);

    await openPalette('ADB Bridge');
    const adbDirectRows = await win.evaluate(() => [...document.querySelectorAll('[data-palette-row]')].map(e => ({
      id: e.getAttribute('data-palette-row'),
      text: e.innerText.slice(0, 240),
    })));
    await win.locator('[data-palette-row="action:ui:openAdbBridge"]').click();
    await win.locator('[data-testid="service-card-adb-bridge"]').waitFor({ state: 'visible', timeout: 8000 });
    const adbDirectResult = await win.evaluate(() => ({
      settings: !!document.querySelector('[data-testid="settings-page"]'),
      adbCard: !!document.querySelector('[data-testid="service-card-adb-bridge"]'),
      section: document.querySelector('[data-testid^="settings-nav-"][aria-current="page"]')?.getAttribute('data-settings-section') || null,
      activeTab: window.__seelelink_active_tab_type || null,
    }));
    record('OMNI-PALETTE-ADB-BRIDGE', '⌘K main search reaches Settings → Integrations → ADB Bridge in one step',
      adbDirectRows.some(r => /adb-bridge/i.test(r.id || '')) && adbDirectResult.settings && adbDirectResult.adbCard && adbDirectResult.section === 'integrations' && adbDirectResult.activeTab === 'settings' ? 'PASS' : 'FAIL',
      { row: 'action:ui:openAdbBridge / page:adb-bridge', settings: true, adbCard: true, section: 'integrations' },
      { adbDirectRows, adbDirectResult });
    await win.click('[data-testid="global-view-name"]');
    await win.waitForTimeout(350);

    await openPalette('切换页面');
    await win.locator('[data-palette-row="action:window:switchTab"]').click();
    await win.waitForFunction(() => document.querySelector('[data-command-palette]')?.getAttribute('data-palette-mode') === 'pages', null, { timeout: 4000 });
    await win.locator('[data-palette-input]').fill('IR 指令库');
    await win.waitForTimeout(220);
    const irPageRows = await win.evaluate(() => [...document.querySelectorAll('[data-palette-row]')].map(e => ({
      id: e.getAttribute('data-palette-row'),
      text: e.innerText.slice(0, 240),
    })));
    await win.locator('[data-palette-row="page:ir-library"]').click();
    await win.locator('[data-testid="settings-tool-panel-ir-library"]').waitFor({ state: 'visible', timeout: 8000 });
    const irPagesResult = await win.evaluate(() => ({
      settings: !!document.querySelector('[data-testid="settings-page"]'),
      irLibraryPanel: !!document.querySelector('[data-testid="settings-tool-panel-ir-library"]'),
      activeTab: window.__seelelink_active_tab_type || null,
    }));
    record('OMNI-PALETTE-PAGES-IR-LIBRARY', '⌘K pages mode IR 指令库 opens Settings → Tools → IR 指令库',
      irPageRows.some(r => r.id === 'page:ir-library') && irPagesResult.settings && irPagesResult.irLibraryPanel && irPagesResult.activeTab === 'settings' ? 'PASS' : 'FAIL',
      { row: 'page:ir-library', settings: true, irLibraryPanel: true },
      { irPageRows, irPagesResult });
    await win.click('[data-testid="global-view-name"]');
    await win.waitForTimeout(350);

    // ── 10. Local shell + session tabs + keep-alive + status bar ──────────
    await win.click('[data-testid="domain-rail-terminal"]');
    await win.waitForTimeout(350);
    await win.click('[data-testid="local-shell-cmd"]');
    await win.waitForSelector('[data-testid="session-tabs"]', { timeout: 5000 }).catch(() => {});
    await win.waitForTimeout(900);
    const sessionInfo = await win.evaluate(() => {
      const tabs = document.querySelector('[data-testid="session-tabs"]');
      return {
        tabs: !!tabs,
        keys: Array.from(new Set(Array.from(document.querySelectorAll('[data-session-key]')).map(el => el.getAttribute('data-session-key')))),
        pane: !!document.querySelector('[data-testid="pane-header"]'),
        paneSplit: !!document.querySelector('[data-testid="pane-split"]'),
        paneInspector: !!document.querySelector('[data-testid="pane-inspector"]'),
        tabsTools: !!tabs?.querySelector('[data-testid="session-tabs-split"], [data-testid="session-tabs-inspector"], [data-testid="session-tabs-new"]'),
        status: document.querySelector('[data-testid="omni-status-bar"]')?.innerText || '',
        xterm: document.querySelectorAll('.xterm').length,
      };
    });
    record('OMNI-SESSION', 'Local shell opens a session: tabs visible, pane header owns split/inspector, status bar simplified',
      sessionInfo.tabs && sessionInfo.keys.length === 1 && sessionInfo.pane && sessionInfo.paneSplit && sessionInfo.paneInspector && !sessionInfo.tabsTools && sessionInfo.xterm >= 1
        && sessionInfo.status.includes('已连接') && sessionInfo.status.includes('1 个会话') && sessionInfo.status.includes('本地 Shell') ? 'PASS' : 'FAIL',
      { tabs: true, keys: 1, paneTools: true, noTabTools: true, status: '已连接 / 本地 Shell / 1 个会话' }, sessionInfo);

    // switch home and back; terminal DOM must survive (keep-alive)
    await win.click('[data-testid="global-view-name"]');
    await win.waitForTimeout(300);
    await win.click(`[data-session-key="${sessionInfo.keys[0]}"]`);
    await win.waitForTimeout(400);
    const afterSwitch = await win.evaluate(() => ({
      xterm: document.querySelectorAll('.xterm').length,
      tabs: !!document.querySelector('[data-testid="session-tabs"]'),
    }));
    record('OMNI-KEEPALIVE', 'TerminalPanel stays mounted across home/session switches',
      afterSwitch.xterm === sessionInfo.xterm && afterSwitch.tabs ? 'PASS' : 'FAIL',
      { xterm: sessionInfo.xterm, tabs: true }, afterSwitch);
    await shot('05-session-shell.png');

    // close session → SessionTabs hidden
    await win.click('[data-testid="pane-close"]');
    await win.waitForTimeout(400);
    const afterClose = await win.evaluate(() => ({
      tabs: !!document.querySelector('[data-testid="session-tabs"]'),
      count: document.querySelector('[data-testid="status-session-count"]')?.textContent || '',
    }));
    record('OMNI-TABS-HIDDEN', 'SessionTabs hidden after closing the last session',
      !afterClose.tabs && afterClose.count.includes('0 个会话') ? 'PASS' : 'FAIL',
      { tabs: false, count: '0 个会话' }, afterClose);

    // ── 11. Narrow window (<960): drawer instead of icon rail ─────────────
    await app.evaluate(({ BrowserWindow }) => {
      const w = BrowserWindow.getAllWindows()[0];
      if (w) w.setSize(900, 700);
    });
    await win.waitForTimeout(500);
    const narrowClosed = await win.evaluate(() => ({
      sidebar: !!document.querySelector('[data-testid="library-sidebar"]'),
      backdrop: !!document.querySelector('[data-testid="library-drawer-backdrop"]'),
    }));
    await win.click('[data-testid="global-sidebar-toggle"]');
    await win.waitForTimeout(350);
    const narrowOpen = await win.evaluate(() => ({
      sidebar: !!document.querySelector('[data-testid="library-sidebar"]'),
      mode: document.querySelector('[data-testid="library-sidebar"]')?.getAttribute('data-sidebar-mode'),
      panel: !!document.querySelector('[data-testid="domain-panel"]'),
      backdrop: !!document.querySelector('[data-testid="library-drawer-backdrop"]'),
    }));
    record('OMNI-NARROW', 'Narrow window uses a drawer (rail + panel together)',
      !narrowClosed.sidebar && !narrowClosed.backdrop && narrowOpen.sidebar && narrowOpen.mode === 'expanded' && narrowOpen.panel && narrowOpen.backdrop ? 'PASS' : 'FAIL',
      { closed: false, open: true, mode: 'expanded', panel: true, backdrop: true }, { narrowClosed, narrowOpen });
    await win.click('[data-testid="library-drawer-backdrop"]');
    await win.waitForTimeout(250);
    const narrowAfterBackdrop = await win.evaluate(() => !!document.querySelector('[data-testid="library-sidebar"]'));
    record('OMNI-NARROW-CLOSE', 'Backdrop closes the narrow drawer', !narrowAfterBackdrop ? 'PASS' : 'FAIL', false, narrowAfterBackdrop);

    const realErrors = errors.filter(e => !/spawn adb ENOENT/.test(e));
    record('OMNI-ERRORS', 'No renderer page errors during the smoke run (ignoring missing adb binary in env)', realErrors.length === 0 ? 'PASS' : 'FAIL', [], realErrors.slice(0, 5));
  } catch (e) {
    record('OMNI-FATAL', 'v4.3 Omni smoke harness', 'FAIL', 'no exception', e.stack || e.message);
  } finally {
    try { if (app) await app.close(); } catch { /* ignore */ }
    try { fs.rmSync(home, { recursive: true, force: true }); } catch { /* ignore */ }
  }

  const failed = results.filter((r) => r.status === 'FAIL').length;
  console.log(`\nResults: ${results.length - failed} passed, ${failed} failed (evidence: ${EVIDENCE_DIR})`);
  fs.writeFileSync(path.join(EVIDENCE_DIR, 'omni-smoke-results.json'), JSON.stringify({ results, errors }, null, 2));
  process.exit(failed > 0 ? 1 : 0);
})();
