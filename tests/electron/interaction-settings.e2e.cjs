#!/usr/bin/env node
/**
 * interaction-settings.e2e.cjs — Settings / tools / shortcuts / switching
 * coverage (brief §7–§10 + Griseo H-2, H-3, #4, #6, #7).
 *
 * Sections:
 *   A. Settings: 6 sections, all controls (general, appearance, integrations,
 *      tools, workspace, about), theme gallery, zoom, layout, language,
 *      reduced motion, service cards, ADB Bridge, workspace paths, updates.
 *   B. Tools views: presets list/params/run, log sessions quota/cleanup,
 *      IR library 3 segments CRUD, ADB Bridge list/new/edit/save/delete;
 *      ⌘K direct entries + view-name consistency.
 *   C. Shortcut matrix: ⌘K, ⌘,, ⌘I, ⌘\, ⌘N, ⌘B, ⌘W, Ctrl+Tab, ⌘/,
 *      ⌘1..9, ESC, ⌘F, ⌘Z, input/terminal focus, modal suppression.
 *   D. Switching & persistence: Omni↔classic (data-nav-tab/state keep-alive),
 *      themes (Atelier 曜石/月白/reset), sidebar three-state, split,
 *      inspector, zoom 100/125/150 bounds (H-2), narrow/wide, reload
 *      persistence (sidebarMode/layout/theme/zoom/activeView).
 *   E. Interaction inventories (every visible control), OBS, errors, cleanup.
 *
 * Run: node tests/electron/interaction-settings.e2e.cjs
 */
'use strict';

const path = require('path');
const os = require('os');
const fs = require('fs');
const H = require('./interaction-helpers.cjs');

const EVIDENCE_DIR = process.env.INTERACTION_EVIDENCE_DIR || path.join(os.tmpdir(), 'seelelink-interaction-evidence');
const rec = H.createRecorder('settings', EVIDENCE_DIR);
const check = (id, title, cond, expected, actual, extra) => rec.record(id, title, cond ? 'PASS' : 'FAIL', expected, actual, extra);

const SEED = {
  settings: {
    ui: { zoom: 100, layoutPreset: 'omni' },
    serial: { autoProbe: true },
    log: { enabled: true, path: null },
    followPath: { enabled: false },
    device: { allowLocalNetwork: false, lanAllowlist: [], tls: false },
    startup: { autoLaunch: false, launchHidden: false, minimizeToTray: false },
    update: { autoCheck: false },
  },
  connections: [
    { id: 'conn-shell', name: '本地 Zsh', type: 'cmd' },
    { id: 'conn-serial', name: 'Mock 串口', type: 'serial', serialPort: '/dev/cu.seelelink-fake1', baudRate: '115200' },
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
    adbTunnels: [{ id: 'tunnel-seed', name: '开发机', host: '192.168.50.20', user: 'dev', sshPort: 22, bindPort: 5037, keyPath: '' }],
  },
};

const SECTION_IDS = ['general', 'appearance', 'integrations', 'tools', 'workspace', 'about'];
const SECTION_LABELS = ['通用', '外观', '集成', '工具', '工作区与路径', '关于与更新'];
const SECTION_TITLES = { general: '通用', appearance: '外观', integrations: '集成', tools: '工具', workspace: '工作区与路径', about: '关于与更新' };

async function setWindowSize(app, width, height) {
  await app.app.evaluate(({ BrowserWindow }, s) => { const w = BrowserWindow.getAllWindows()[0]; if (w) w.setSize(s.width, s.height); }, { width, height });
  await H.sleep(450);
}

async function zoomFactor(app) {
  return app.app.evaluate(({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows()[0];
    return w ? w.webContents.getZoomFactor() : 0;
  });
}

async function main() {
  let app;
  try {
    app = await H.launchApp({ name: 'settings', config: SEED });
    const { win, session } = app;
    const cfg = () => session.readConfig();

    // ── A. Settings 6 sections ────────────────────────────────────────────
    try {
      await win.click('[data-testid="global-settings-button"]');
      await win.waitForSelector('[data-testid="settings-page"]', { timeout: 6000 });
      await H.sleep(250);
      const shell = await win.evaluate(() => ({
        sidebar: !!document.querySelector('[data-testid="library-sidebar"]'),
        newBtn: !!document.querySelector('[data-testid="global-new-connection"]'),
        navs: [...document.querySelectorAll('[data-testid^="settings-nav-"]')].map((e) => ({ id: e.getAttribute('data-settings-section'), label: e.textContent.trim() })),
        navWidth: Math.round(document.querySelector('.settings-nav')?.getBoundingClientRect().width || 0),
        contentMax: getComputedStyle(document.querySelector('.settings-content-inner')).maxWidth,
        defaultSection: document.querySelector('[data-testid^="settings-nav-"][aria-current="page"]')?.getAttribute('data-settings-section') || '',
      }));
      check('SETTINGS-6-SECTIONS', 'Settings hides app sidebar + 新建, nav owns left column with the 6 sections',
        !shell.sidebar && !shell.newBtn && shell.navs.length === 6 && shell.navs.map((n) => n.label).join(',') === SECTION_LABELS.join(',')
          && shell.navWidth >= 200 && shell.contentMax === '760px',
        { sections: SECTION_LABELS, navWidth: '>=200', contentMax: '760px' }, shell);

      const sectionPanels = {};
      for (const id of SECTION_IDS) {
        await win.click(`[data-testid="settings-nav-${id}"]`);
        await H.sleep(240);
        sectionPanels[id] = await win.evaluate((sid) => ({
          panel: !!document.querySelector(`[data-settings-panel="${sid}"]`),
          title: document.querySelector('[data-testid="settings-title"]')?.textContent?.trim() || '',
          current: document.querySelector('[data-testid^="settings-nav-"][aria-current="page"]')?.getAttribute('data-settings-section') || '',
          sidebar: !!document.querySelector('[data-testid="library-sidebar"]'),
        }), id);
      }
      check('SETTINGS-SECTIONS-SWITCH', 'each of the 6 settings sections switches panel, title and nav current state',
        SECTION_IDS.every((id) => sectionPanels[id].panel && sectionPanels[id].title.includes(SECTION_TITLES[id]) && sectionPanels[id].current === id && !sectionPanels[id].sidebar),
        SECTION_TITLES, sectionPanels);

      // ── General ──
      await win.click('[data-testid="settings-nav-general"]');
      await H.sleep(250);
      const generalControls = await win.evaluate(() => ({
        logEnabled: !!document.querySelector('[data-testid="log-enabled"]'),
        logPath: !!document.querySelector('[data-testid="log-path-input"]'),
        logSave: !!document.querySelector('[data-testid="log-save"]'),
        logChoose: !!document.querySelector('[data-testid="log-path-choose"]'),
        captureAuto: !!document.querySelector('[data-testid="window-capture-auto"]'),
        captureForeground: !!document.querySelector('[data-testid="window-capture-foreground"]'),
        follow: !!document.querySelector('[data-testid="follow-path-toggle"]'),
        configOpen: !!document.querySelector('[data-testid="config-open"]'),
        configCopy: !!document.querySelector('[data-testid="config-copy"]'),
        startupAuto: !!document.querySelector('[data-testid="startup-autoLaunch"]'),
        startupHidden: !!document.querySelector('[data-testid="startup-launchHidden"]'),
        startupTray: !!document.querySelector('[data-testid="startup-minimizeToTray"]'),
        startupLanCopy: !!document.querySelector('[data-testid="startup-lan-copy"]'),
      }));
      check('SETTINGS-GENERAL-CONTROLS', '通用 section exposes session log, capture mode, SSH follow, config path, startup toggles',
        Object.values(generalControls).every(Boolean), 'all general controls present', generalControls);

      // log toggle + path + save
      const logEnabledBefore = await win.locator('[data-testid="log-enabled"]').isChecked();
      await win.click('[data-testid="log-enabled"]');
      await win.click('[data-testid="log-save"]');
      await H.waitFor(async () => cfg().settings?.log?.enabled === !logEnabledBefore, 4000);
      const logOff = cfg().settings?.log?.enabled;
      await win.click('[data-testid="log-enabled"]');
      await win.locator('[data-testid="log-path-input"]').fill('/tmp/seelelink-interaction-logdir');
      await win.click('[data-testid="log-save"]');
      await H.waitFor(async () => cfg().settings?.log?.path === '/tmp/seelelink-interaction-logdir', 4000);
      const logCfg = cfg().settings?.log;
      await win.locator('[data-testid="log-path-input"]').fill('');
      await win.click('[data-testid="log-save"]');
      await H.sleep(300);
      check('SETTINGS-GENERAL-LOG', '会话日志 toggle + directory + 保存 persist to config.yaml',
        logEnabledBefore === true && logOff === false && logCfg.enabled === true && logCfg.path === '/tmp/seelelink-interaction-logdir',
        { toggledOff: false, enabled: true, path: '/tmp/seelelink-interaction-logdir' }, { logEnabledBefore, logOff, logCfg });

      // window capture mode
      const captureBefore = await win.locator('[data-testid="window-capture-auto"]').getAttribute('data-active');
      await win.click('[data-testid="window-capture-foreground"]');
      await H.sleep(350);
      const captureAfter = await win.evaluate(() => ({
        foreground: document.querySelector('[data-testid="window-capture-foreground"]')?.getAttribute('data-active'),
        auto: document.querySelector('[data-testid="window-capture-auto"]')?.getAttribute('data-active'),
      }));
      await win.click('[data-testid="window-capture-auto"]');
      await H.sleep(250);
      check('SETTINGS-GENERAL-CAPTURE', '窗口截图 mode buttons switch active state',
        captureBefore === 'true' && captureAfter.foreground === 'true' && captureAfter.auto === 'false', { foregroundActive: true }, captureAfter);

      // SSH follow toggle
      await win.click('[data-testid="follow-path-toggle"]');
      await H.waitFor(async () => cfg().settings?.followPath?.enabled === true, 4000);
      await win.click('[data-testid="follow-path-toggle"]');
      await H.sleep(300);
      check('SETTINGS-GENERAL-FOLLOW', 'SSH 路径跟随 toggle flips followPath.enabled in config',
        cfg().settings?.followPath?.enabled === false, { enabledAfterSecondClick: false }, cfg().settings?.followPath);

      // startup toggles (avoid autoLaunch: would touch real login items)
      await win.click('[data-testid="startup-launchHidden"]');
      await H.waitFor(async () => cfg().settings?.startup?.launchHidden === true, 4000);
      await win.click('[data-testid="startup-launchHidden"]');
      await win.click('[data-testid="startup-minimizeToTray"]');
      await H.waitFor(async () => cfg().settings?.startup?.minimizeToTray === true, 4000);
      await win.click('[data-testid="startup-minimizeToTray"]');
      await H.sleep(300);
      rec.record('SETTINGS-GENERAL-AUTOLAUNCH', '开机自启 toggle (skipped: would mutate host login items; harness does not stub setLoginItemSettings)', 'SKIP', 'toggle persisted', 'not clicked for host safety', { present: generalControls.startupAuto });
      check('SETTINGS-GENERAL-STARTUP', '启动时进入后台模式 + 关闭按钮隐藏到托盘 toggles persist; autoLaunch control present',
        generalControls.startupAuto && cfg().settings?.startup?.launchHidden === false && cfg().settings?.startup?.minimizeToTray === false,
        { launchHidden: false, minimizeToTray: false }, cfg().settings?.startup);

      // config copy (no OS opener)
      await win.click('[data-testid="config-copy"]');
      const copyToast = await H.waitFor(async () => {
        const t = win.locator('[data-testid="app-toast"]');
        if (!(await t.count())) return null;
        const text = await t.first().innerText();
        return text.includes('已复制配置路径') ? text : null;
      }, 2500, 80);
      check('SETTINGS-GENERAL-CONFIG-COPY', '复制 config path shows 已复制配置路径 toast (打开 skipped: opens external editor)',
        !!copyToast, 'toast 已复制配置路径', copyToast);
      rec.record('SETTINGS-GENERAL-CONFIG-OPEN', '打开 user config (skipped: opens external editor via shell.openPath)', 'SKIP', 'external editor', 'not clicked for host safety');
      rec.record('SETTINGS-GENERAL-DIR-CHOOSER', '选择目录 buttons (skipped: native dialog; harness does not stub dialog)', 'SKIP', 'native dialog', 'not clicked for host safety');

      // ── Appearance ──
      await win.click('[data-testid="settings-nav-appearance"]');
      await H.sleep(300);
      await win.evaluate(() => { const c = document.querySelector('.settings-content'); if (c) c.scrollTop = 0; });
      await H.sleep(200);
      const appearance = await win.evaluate(() => {
        const cards = [...document.querySelectorAll('[data-testid^="settings-theme-"]')].filter((e) => e.getAttribute('data-testid') !== 'settings-theme-grid');
        const layout = document.querySelector('[data-testid="layout-preset-select"]');
        const lr = layout?.getBoundingClientRect();
        return {
          cardCount: cards.length,
          firstTwo: cards.slice(0, 2).map((c) => c.getAttribute('data-testid')),
          active: cards.filter((c) => c.getAttribute('data-active') === 'true').map((c) => c.getAttribute('data-testid')),
          gallery: !!document.querySelector('[data-testid="open-theme-gallery"]'),
          reset: !!document.querySelector('[data-testid="theme-reset-default"]'),
          zoomPresets: [...document.querySelectorAll('[data-testid^="zoom-preset-"]')].map((e) => e.getAttribute('data-testid')),
          zoomMinus: !!document.querySelector('[data-testid="zoom-minus"]'),
          zoomPlus: !!document.querySelector('[data-testid="zoom-plus"]'),
          language: !!document.querySelector('[data-testid="ui-language-select"]'),
          reducedMotion: !!document.querySelector('[data-testid="reduced-motion-toggle"]'),
          layout: !!layout,
          layoutTop: lr ? Math.round(lr.top) : null,
          innerHeight,
          layoutInFirstScreen: !!lr && lr.bottom <= innerHeight,
          layoutValue: layout?.value || '',
          layoutOptions: layout ? [...layout.options].map((o) => o.value) : [],
        };
      });
      check('SETTINGS-APPEARANCE-CONTROLS', '外观: 18 theme cards (Atelier 曜石/月白 first), gallery, reset, zoom presets/±, language, reduced motion, layout',
        appearance.cardCount === 18 && appearance.firstTwo.join(',') === 'settings-theme-atelier,settings-theme-atelier-light' && appearance.active.includes('settings-theme-atelier')
          && appearance.gallery && appearance.reset && appearance.zoomPresets.length === 4 && appearance.zoomMinus && appearance.zoomPlus
          && appearance.language && appearance.reducedMotion && appearance.layout && appearance.layoutOptions.join(',') === 'omni,classic' && appearance.layoutValue === 'omni',
        { cards: 18, first: ['atelier', 'atelier-light'], zoomPresets: 4, layoutOptions: ['omni', 'classic'] }, appearance);
      check('H2-APPEARANCE-LAYOUT-FIRST-SCREEN', '设置 → 外观: 布局（Omni/经典） selector is visible in the first screen without scrolling (Griseo #6 / M-3)',
        appearance.layoutInFirstScreen, { layoutBottom: '<= innerHeight' }, { layoutTop: appearance.layoutTop, innerHeight: appearance.innerHeight, layoutInFirstScreen: appearance.layoutInFirstScreen });
      if (!appearance.layoutInFirstScreen) rec.observe('OBS-M3-LAYOUT-BELOW-FOLD', 'Settings → Appearance', `Layout preset selector is below the first screen (top=${appearance.layoutTop}, innerHeight=${appearance.innerHeight}); buried under 18 theme cards (M-3).`, 'MED');
      await setWindowSize(app, 1280, 768);
      await H.sleep(350);
      await win.evaluate(() => { const c = document.querySelector('.settings-content'); if (c) c.scrollTop = 0; });
      await H.sleep(200);
      const layout768 = await win.evaluate(() => { const el = document.querySelector('[data-testid="layout-preset-select"]'); const r = el?.getBoundingClientRect(); return { top: r ? Math.round(r.top) : null, bottom: r ? Math.round(r.bottom) : null, innerHeight }; });
      check('H2-APPEARANCE-LAYOUT-1280x768', '设置 → 外观 at 1280×768 (Griseo screenshot size): 布局 selector is visible without scrolling (Griseo #6 / M-3)',
        layout768.bottom !== null && layout768.bottom <= layout768.innerHeight, { bottom: '<= innerHeight' }, layout768);
      if (!(layout768.bottom !== null && layout768.bottom <= layout768.innerHeight)) rec.observe('OBS-M3-LAYOUT-BELOW-FOLD', 'Settings → Appearance', `At 1280×768 the layout preset selector sits below the fold (top=${layout768.top}, innerHeight=${layout768.innerHeight}) under 18 theme cards (M-3).`, 'MED');
      await setWindowSize(app, 1400, 900);
      await H.sleep(350);

      // theme gallery open/close
      await win.click('[data-testid="open-theme-gallery"]');
      await win.waitForSelector('[data-theme-gallery-tab="builtin"]', { timeout: 5000 });
      const galleryBuiltin = await win.evaluate(() => ({
        tabs: [...document.querySelectorAll('[data-theme-gallery-tab]')].map((e) => e.getAttribute('data-theme-gallery-tab')),
        cards: document.querySelectorAll('[data-theme-card]').length,
        reset: !!document.querySelector('[data-testid="theme-gallery-reset"]'),
        darkToggle: !!document.querySelector('[data-testid="theme-group-dark-toggle"]'),
        lightToggle: !!document.querySelector('[data-testid="theme-group-light-toggle"]'),
        close: !!document.querySelector('[data-testid="modal-close"]'),
      }));
      await win.click('[data-theme-gallery-tab="upload"]');
      await H.sleep(250);
      const galleryUpload = await win.evaluate(() => ({ dropzone: !!document.querySelector('[data-testid="theme-upload-dropzone"]') }));
      await win.click('[data-theme-gallery-tab="import"]');
      await H.sleep(250);
      const galleryImport = await win.evaluate(() => ({ url: !!document.querySelector('[data-testid="theme-import-url"]'), submit: !!document.querySelector('[data-testid="theme-import-submit"]') }));
      await win.click('[data-testid="modal-close"]');
      await H.waitFor(async () => (await win.locator('[data-theme-gallery-tab="builtin"]').count()) === 0, 3000);
      check('SETTINGS-THEME-GALLERY', '主题画廊 opens with builtin cards, dark/light group toggles, upload dropzone, URL import and closes',
        galleryBuiltin.tabs.join(',') === 'builtin,upload,import' && galleryBuiltin.cards > 0 && galleryBuiltin.reset && galleryBuiltin.darkToggle && galleryBuiltin.lightToggle
          && galleryUpload.dropzone && galleryImport.url && galleryImport.submit && galleryBuiltin.close,
        { tabs: ['builtin', 'upload', 'import'], cards: '>0', reset: true, upload: true, url: true }, { galleryBuiltin, galleryUpload, galleryImport });

      // theme switching + reset + no pollution
      const readTheme = () => win.evaluate(() => {
        const root = document.documentElement;
        const cs = getComputedStyle(root);
        return {
          theme: root.getAttribute('data-theme'), design: root.getAttribute('data-design-theme'),
          bgVar: cs.getPropertyValue('--bg').trim(), primary: cs.getPropertyValue('--primary').trim(), text: cs.getPropertyValue('--text').trim(),
          stored: localStorage.getItem('seelelink-design-theme'),
        };
      });
      const darkTheme = await readTheme();
      await win.click('[data-testid="settings-theme-atelier-light"]');
      await H.sleep(350);
      const lightTheme = await readTheme();
      await win.click('[data-testid="theme-reset-default"]');
      await H.sleep(350);
      const resetTheme = await readTheme();
      check('SETTINGS-THEME-SWITCH', 'Atelier 曜石 ↔ 月白 changes data-theme/data-design-theme + CSS tokens; 恢复默认 restores Atelier 曜石 without residual pollution',
        darkTheme.theme === 'dark' && darkTheme.design === 'atelier' && lightTheme.theme === 'light' && lightTheme.design === 'atelier-light'
          && lightTheme.stored === 'atelier-light' && lightTheme.bgVar !== darkTheme.bgVar && lightTheme.primary !== darkTheme.primary
          && resetTheme.theme === 'dark' && resetTheme.design === 'atelier' && resetTheme.bgVar === darkTheme.bgVar && resetTheme.primary === darkTheme.primary && resetTheme.text === darkTheme.text,
        { dark: 'atelier', light: 'atelier-light', reset: 'atelier' }, { darkTheme, lightTheme, resetTheme });

      // zoom presets 100/125 + ±; record missing 150 preset
      await win.click('[data-testid="zoom-preset-125"]');
      await H.sleep(600);
      const z125 = { factor: await zoomFactor(app), stored: await win.evaluate(() => localStorage.getItem('seelelink-zoom')), cfg: cfg().settings?.ui?.zoom };
      await win.click('[data-testid="zoom-plus"]');
      await H.sleep(500);
      const zPlus = { factor: await zoomFactor(app), stored: await win.evaluate(() => localStorage.getItem('seelelink-zoom')) };
      await win.click('[data-testid="zoom-preset-100"]');
      await H.sleep(600);
      const z100 = { factor: await zoomFactor(app), stored: await win.evaluate(() => localStorage.getItem('seelelink-zoom')), cfg: cfg().settings?.ui?.zoom };
      check('SETTINGS-ZOOM', 'zoom presets 100/125 apply native zoom factor + persist to localStorage/config; ± steps adjust by 10',
        Math.abs(z125.factor - 1.25) < 0.02 && z125.stored === '125' && z125.cfg === 125
          && Math.abs(zPlus.factor - 1.35) < 0.02 && zPlus.stored === '135'
          && Math.abs(z100.factor - 1) < 0.02 && z100.stored === '100' && z100.cfg === 100,
        { z100: 1, z125: 1.25, plus: 1.35 }, { z125, zPlus, z100 });
      if (!appearance.zoomPresets.includes('zoom-preset-150')) {
        rec.observe('OBS-ZOOM-150', 'Settings → Appearance', 'No 150% zoom preset (presets are 90/100/110/125); 150% is only reachable via ±10 steps or config (brief mentions 100/125/150).', 'LOW');
      }

      // language + reduced motion
      await win.locator('[data-testid="ui-language-select"]').selectOption('en-US');
      await H.sleep(200);
      const lang = await win.evaluate(() => localStorage.getItem('seelelink-ui-language'));
      await win.locator('[data-testid="ui-language-select"]').selectOption('zh-CN');
      await win.click('[data-testid="reduced-motion-toggle"]');
      await H.sleep(250);
      const motionOn = await win.evaluate(() => ({ pressed: document.querySelector('[data-testid="reduced-motion-toggle"]')?.getAttribute('aria-pressed'), data: document.documentElement.dataset.reducedMotion, stored: localStorage.getItem('seelelink-reduced-motion') }));
      await win.click('[data-testid="reduced-motion-toggle"]');
      await H.sleep(200);
      const motionOff = await win.evaluate(() => ({ pressed: document.querySelector('[data-testid="reduced-motion-toggle"]')?.getAttribute('aria-pressed'), data: document.documentElement.dataset.reducedMotion }));
      check('SETTINGS-LANGUAGE-MOTION', '语言 select persists preference; 减少动效 toggles aria-pressed + html[data-reduced-motion] + localStorage',
        lang === 'en-US' && motionOn.pressed === 'true' && motionOn.data === '1' && motionOn.stored === '1' && motionOff.pressed === 'false' && motionOff.data === '0',
        { lang: 'en-US', motion: ['1', '0'] }, { lang, motionOn, motionOff });

      // ── Integrations ──
      await win.click('[data-testid="settings-nav-integrations"]');
      await H.sleep(300);
      const integrations = await win.evaluate(() => ({
        control: !!document.querySelector('[data-testid="service-card-control-api"]'),
        mcp: !!document.querySelector('[data-testid="service-card-mcp-server"]'),
        web: !!document.querySelector('[data-testid="service-card-web-bridge"]'),
        adb: !!document.querySelector('[data-testid="service-card-adb-bridge"]'),
        controlFields: ['control-enabled', 'control-host', 'control-port', 'control-save', 'control-restart'].every((id) => !!document.querySelector(`[data-testid="${id}"]`)),
        mcpFields: ['mcp-enabled', 'mcp-host', 'mcp-port', 'mcp-save', 'mcp-restart', 'mcp-token', 'mcp-copy-config'].every((id) => !!document.querySelector(`[data-testid="${id}"]`)),
        webFields: ['webbridge-toggle', 'webbridge-copy-local', 'webbridge-token-input', 'webbridge-token-save', 'webbridge-token-regenerate'].every((id) => !!document.querySelector(`[data-testid="${id}"]`)),
      }));
      check('SETTINGS-INTEGRATIONS-CONTROLS', '集成: Control API / MCP Server / WebBridge / ADB Bridge cards with all config controls',
        integrations.control && integrations.mcp && integrations.web && integrations.adb && integrations.controlFields && integrations.mcpFields && integrations.webFields,
        { cards: 4, controlFields: true, mcpFields: true, webFields: true }, integrations);

      // Control API config save
      await win.locator('[data-testid="control-host"]').fill('127.0.0.1');
      await win.locator('[data-testid="control-port"]').fill('9390');
      await win.click('[data-testid="control-save"]');
      await H.waitFor(async () => cfg().settings?.controlApi?.port === 9390, 4000);
      const ctrlCfg = cfg().settings?.controlApi;
      await win.locator('[data-testid="control-port"]').fill('9380');
      await win.click('[data-testid="control-save"]');
      await H.sleep(300);
      check('SETTINGS-CONTROL-API', 'Control API host/port/enabled save persists to config (port 9390 round-trip, restored 9380)',
        ctrlCfg.port === 9390 && ctrlCfg.host === '127.0.0.1' && ctrlCfg.enabled === false, { port: 9390, enabled: false }, ctrlCfg);
      rec.record('SETTINGS-CONTROL-RESTART', 'Control API 重启服务 (skipped: starts/stops service side effects)', 'SKIP', 'service restart', 'not clicked');

      // MCP token save + clear; copy config disabled while disabled
      const mcpCopyDisabled = await win.locator('[data-testid="mcp-copy-config"]').isDisabled();
      await win.locator('[data-testid="mcp-token"]').fill('interaction-mcp-token-123456');
      await win.click('[data-testid="mcp-save"]');
      await H.sleep(500);
      const mcpClearVisible = await win.locator('[data-testid="mcp-token-clear"]').count();
      if (mcpClearVisible) {
        await win.click('[data-testid="mcp-token-clear"]');
        await win.click('[data-testid="mcp-save"]');
        await H.sleep(500);
      }
      const mcpCfg = cfg().settings?.mcpApi;
      check('SETTINGS-MCP', 'MCP token save → 清除 → save; Copy Config is disabled while MCP is off; config stays disabled',
        mcpCopyDisabled && mcpClearVisible > 0 && mcpCfg?.enabled === false && mcpCfg?.host === '127.0.0.1',
        { copyDisabled: true, clearShown: true, enabled: false }, { mcpCopyDisabled, mcpClearVisible, mcpCfg });
      rec.record('SETTINGS-MCP-RESTART', 'MCP 重启服务 (skipped: service side effect)', 'SKIP', 'service restart', 'not clicked');

      // WebBridge token save + copy local + toggle on/off
      await win.click('[data-testid="webbridge-copy-local"]');
      await win.locator('[data-testid="webbridge-token-input"]').fill('interaction-web-token-123456');
      await win.click('[data-testid="webbridge-token-save"]');
      await H.sleep(700);
      const wbSaved = await win.evaluate(() => ({
        msg: [...document.querySelectorAll('div')].map((d) => d.textContent || '').find((t) => t.includes('保存成功') || t.includes('保存失败')) || '',
        toggle: document.querySelector('[data-testid="webbridge-toggle"]')?.textContent?.trim() || '',
      }));
      await win.click('[data-testid="webbridge-toggle"]');
      await H.sleep(700);
      const wbEnabledCfg = cfg().settings?.webBridge?.enabled;
      await win.click('[data-testid="webbridge-toggle"]');
      await H.sleep(700);
      const wbDisabledCfg = cfg().settings?.webBridge?.enabled;
      check('SETTINGS-WEBBRIDGE', 'WebBridge token save + 开启/关闭 toggle persists enabled state (round-trip to disabled)',
        wbSaved.toggle.length > 0 && wbEnabledCfg === true && wbDisabledCfg === false, { enabledThenDisabled: [true, false] }, { wbSaved, wbEnabledCfg, wbDisabledCfg });
      await win.click('[data-testid="webbridge-token-regenerate"]');
      await H.sleep(700);
      const wbRegen = await win.evaluate(() => document.querySelector('[data-testid="webbridge-token-input"]')?.value || '');
      check('SETTINGS-WEBBRIDGE-REGEN', 'WebBridge 重置 generates a one-time revealed token', wbRegen.length >= 8, 'new token shown once', { tokenLength: wbRegen.length });

      // ADB Bridge in settings: expand, list, new, edit, save, delete
      await win.click('[data-testid="adb-bridge-settings-toggle"]');
      await H.sleep(400);
      await win.click('[data-testid="adb-bridge-item-tunnel-seed"]');
      await H.sleep(300);
      const adbList1 = await win.evaluate(() => ({
        items: [...document.querySelectorAll('[data-testid^="adb-bridge-item-"]')].map((e) => e.getAttribute('data-testid')),
        page: !!document.querySelector('[data-testid="adb-bridge-page"]'),
        save: !!document.querySelector('[data-testid="adb-bridge-save"]'),
      }));
      await win.click('[data-testid="adb-bridge-settings-new"]');
      await H.sleep(450);
      const tunnelIds1 = (cfg().data?.adbTunnels || []).map((t) => t.id);
      await win.locator('[data-testid="adb-bridge-name"]').fill('交互测试隧道');
      await win.locator('[data-testid="adb-bridge-host"]').fill('192.168.50.30');
      await win.locator('[data-testid="adb-bridge-user"]').fill('tester');
      await win.locator('[data-testid="adb-bridge-ssh-port"]').fill('2222');
      await win.locator('[data-testid="adb-bridge-bind-port"]').fill('5038');
      await win.click('[data-testid="adb-bridge-save"]');
      await H.waitFor(async () => (cfg().data?.adbTunnels || []).some((t) => t.name === '交互测试隧道' && t.host === '192.168.50.30' && Number(t.sshPort) === 2222 && Number(t.bindPort) === 5038), 5000);
      const tunnelsAfterSave = cfg().data?.adbTunnels || [];
      const newTunnel = tunnelsAfterSave.find((t) => t.name === '交互测试隧道');
      const startEnabled = await win.locator('[data-testid="adb-bridge-start"]').isEnabled();
      rec.record('SETTINGS-ADB-START', 'ADB Bridge 建立隧道 (skipped: would spawn ssh to a host)', 'SKIP', 'ssh tunnel', 'not clicked');
      if (newTunnel) {
        await win.click(`[data-testid="adb-bridge-delete-${newTunnel.id}"]`);
        await H.waitFor(async () => !(cfg().data?.adbTunnels || []).some((t) => t.id === newTunnel.id), 5000);
      }
      const tunnelsAfterDelete = cfg().data?.adbTunnels || [];
      check('SETTINGS-ADB-BRIDGE', 'ADB Bridge settings: list seed tunnel, 新建, edit fields, 保存 persists, delete removes; 建立隧道 enabled when host+user set',
        adbList1.items.includes('adb-bridge-item-tunnel-seed') && adbList1.page && adbList1.save
          && tunnelIds1.length === 2 && !!newTunnel && startEnabled && tunnelsAfterDelete.length === 1,
        { seedListed: true, newSaved: true, deleted: true }, { adbList1, tunnelIds1, newTunnel, startEnabled, tunnelsAfterDelete });

      // ── Workspace ──
      await win.click('[data-testid="settings-nav-workspace"]');
      await H.sleep(300);
      const wsControls = await win.evaluate(() => ({
        root: !!document.querySelector('[data-testid="workspace-root-input"]'),
        apply: !!document.querySelector('[data-testid="workspace-root-apply"]'),
        reset: !!document.querySelector('[data-testid="workspace-root-reset"]'),
        choose: !!document.querySelector('[data-testid="workspace-root-choose"]'),
        items: ['logs', 'ftp', 'tmp', 'screenshots'].map((k) => ({ k, mode: !!document.querySelector(`[data-testid="workspace-item-mode-${k}"]`) })),
      }));
      await win.locator('[data-testid="workspace-root-input"]').fill('/tmp/seelelink-interaction-workspace');
      await win.click('[data-testid="workspace-root-apply"]');
      await H.sleep(500);
      const wsCfg = cfg().settings?.workspace || cfg().workspace || null;
      const wsCfgText = JSON.stringify(cfg());
      const rootApplied = wsCfgText.includes('/tmp/seelelink-interaction-workspace');
      // toggle logs item to custom and back
      await win.click('[data-testid="workspace-item-mode-logs"]');
      await H.sleep(450);
      const logsCustom = await win.evaluate(() => ({
        pathInput: !!document.querySelector('[data-testid="workspace-item-path-logs"]'),
        modeText: document.querySelector('[data-testid="workspace-item-mode-logs"]')?.textContent?.trim() || '',
      }));
      await win.click('[data-testid="workspace-item-mode-logs"]');
      await H.sleep(350);
      await win.click('[data-testid="workspace-root-reset"]');
      await H.sleep(450);
      const rootReset = !JSON.stringify(cfg()).includes('/tmp/seelelink-interaction-workspace');
      check('SETTINGS-WORKSPACE', '工作区与路径: root input/apply/reset persist; per-item 跟随/独立 toggle reveals custom path input',
        wsControls.root && wsControls.apply && wsControls.reset && wsControls.choose && wsControls.items.every((i) => i.mode)
          && rootApplied && logsCustom.pathInput && logsCustom.modeText === '独立路径' && rootReset,
        { rootApplied: true, customPathInput: true, reset: true }, { wsControls, rootApplied, logsCustom, rootReset });

      // ── About & update ──
      await win.click('[data-testid="settings-nav-about"]');
      await H.sleep(350);
      const about = await win.evaluate(() => ({
        version: document.querySelector('[data-settings-panel="about"]')?.innerText || '',
        check: !!document.querySelector('[data-testid="update-check"]'),
        autoCheck: !!document.querySelector('[data-testid="update-auto-check"]'),
        checkDisabled: document.querySelector('[data-testid="update-check"]')?.disabled || false,
      }));
      const autoBefore = cfg().settings?.update?.autoCheck;
      await win.click('[data-testid="update-auto-check"]');
      await H.sleep(500);
      const autoAfter = cfg().settings?.update?.autoCheck;
      await win.click('[data-testid="update-auto-check"]');
      await H.sleep(400);
      check('SETTINGS-ABOUT', '关于与更新: version info, 检查更新 button, 自动检查更新 toggle persists',
        about.version.includes('SeeleLink') && about.check && about.autoCheck && autoAfter !== autoBefore && cfg().settings?.update?.autoCheck === autoBefore,
        { autoCheckFlipped: true }, { about: { version: about.version.slice(0, 80), check: about.check, autoCheck: about.autoCheck }, autoBefore, autoAfter });
      // Custom OTA update source: rejects insecure public http, saves https, clears back to default
      try {
        const srcUi = await win.evaluate(() => ({
          manifestInput: !!document.querySelector('[data-testid="update-manifest-url"]'),
          saveBtn: !!document.querySelector('[data-testid="update-manifest-url-save"]'),
          currentVersion: document.querySelector('[data-testid="update-current-version"]')?.textContent?.trim() || '',
        }));
        await win.locator('[data-testid="update-manifest-url"]').fill('http://example.com/update-manifest.json');
        await win.click('[data-testid="update-manifest-url-save"]');
        await H.sleep(350);
        const badMsg = await win.evaluate(() => document.querySelector('[data-testid="update-manifest-url-msg"]')?.textContent?.trim() || '');
        const badRejected = !cfg().settings?.update?.manifestUrl;
        await win.locator('[data-testid="update-manifest-url"]').fill('https://updates.example/update-manifest.json');
        await win.click('[data-testid="update-manifest-url-save"]');
        await H.sleep(450);
        const goodMsg = await win.evaluate(() => document.querySelector('[data-testid="update-manifest-url-msg"]')?.textContent?.trim() || '');
        const savedUrl = cfg().settings?.update?.manifestUrl || '';
        await win.locator('[data-testid="update-manifest-url"]').fill('');
        await win.click('[data-testid="update-manifest-url-save"]');
        await H.sleep(400);
        const cleared = !cfg().settings?.update?.manifestUrl;
        check('SETTINGS-UPDATE-SOURCE', '软件更新: 自定义更新源输入框拒绝公网 http，保存 https 到 config，留空恢复默认',
          srcUi.manifestInput && srcUi.saveBtn && srcUi.currentVersion.includes('v0.')
            && /https/.test(badMsg) && badRejected
            && /已保存/.test(goodMsg) && savedUrl === 'https://updates.example/update-manifest.json' && cleared,
          { rejectPublicHttp: true, savedHttps: true, cleared: true },
          { srcUi, badMsg, badRejected, goodMsg, savedUrl, cleared });
      } catch (e) {
        rec.record('SETTINGS-UPDATE-SOURCE', 'custom update source', 'FAIL', 'no exception', e.stack || e.message);
      }
      rec.record('SETTINGS-UPDATE-CHECK', '检查更新 (skipped: would contact default Gitee manifest)', 'SKIP', 'network update check', 'not clicked');

      await app.shot('10-settings-about');
    } catch (e) {
      rec.record('SEC-A-FATAL', 'settings sections', 'FAIL', 'no exception', e.stack || e.message);
    }

    // ── B. Tools views (presets / logs / IR library / ADB Bridge) ─────────
    try {
      await H.goSettings(win, 'tools');
      await H.sleep(250);
      const toolTabs = await win.evaluate(() => ({
        tabs: [...document.querySelectorAll('[data-testid^="settings-tool-tab-"]')].map((e) => ({ id: e.getAttribute('data-testid'), label: e.textContent.trim(), active: e.getAttribute('data-active') })),
        panel: !!document.querySelector('[data-testid="settings-tool-panel-presets"]'),
        presetPage: !!document.querySelector('[data-testid="preset-page"]'),
      }));
      check('TOOLS-TABS', 'Settings → 工具 embeds 预设 / 日志会话 / IR 指令库 tabs and renders PresetPage by default',
        toolTabs.tabs.map((t) => t.label).join(',') === '预设,日志会话,IR 指令库' && toolTabs.panel && toolTabs.presetPage,
        { tabs: ['预设', '日志会话', 'IR 指令库'], presetPage: true }, toolTabs);

      // Preset list / variant / params / run / output / open logs
      await win.waitForSelector('[data-testid="preset-item-dump-props"]', { timeout: 6000 }).catch(() => {});
      const presetList = await win.evaluate(() => ({
        items: [...document.querySelectorAll('[data-testid^="preset-item-"]')].map((e) => e.getAttribute('data-testid')),
        refresh: !!document.querySelector('[data-testid="preset-refresh"]'),
        searchInput: !!document.querySelector('[data-testid="preset-page"] input[type="search"], [data-testid="preset-page"] input[placeholder*="搜索"]'),
      }));
      check('TOOLS-PRESETS-LIST', 'presets list shows builtin presets (install-apk, dump-props, …) with refresh',
        presetList.items.includes('preset-item-dump-props') && presetList.items.length >= 5 && presetList.refresh, { hasDumpProps: true, count: '>=5' }, presetList);
      check('TOOLS-PRESETS-SEARCH', 'preset list has a search/filter input (brief §8: 预设列表/搜索/运行/参数)',
        presetList.searchInput, 'search input in preset page', { searchInput: presetList.searchInput });
      if (!presetList.searchInput) rec.observe('OBS-PRESET-NO-SEARCH', 'Settings → Tools → Presets', 'PresetPage has no search/filter input; only grouped list + refresh (brief §8 mentions 搜索).', 'LOW');

      await win.click('[data-testid="preset-item-dump-props"]');
      await H.sleep(350);
      const presetDetail = await win.evaluate(() => ({
        variants: [...document.querySelectorAll('[data-testid^="preset-variant-"]')].map((e) => e.getAttribute('data-testid')),
        inputs: [...document.querySelectorAll('[data-testid^="preset-input-"]')].map((e) => e.getAttribute('data-testid')),
        run: !!document.querySelector('[data-testid="preset-run"]'),
        steps: document.querySelector('[data-testid="preset-page"]')?.innerText?.includes('步骤预览') || false,
        openLogs: !!document.querySelector('[data-testid="preset-open-logs"]'),
      }));
      const adbBefore = session.adbLogText();
      await win.locator('[data-testid="preset-input-key"]').fill('ro.product.model');
      await win.click('[data-testid="preset-run"]');
      await H.waitFor(async () => {
        const text = await win.locator('[data-testid="preset-page"]').innerText();
        return text.includes('完成') || text.includes('Pixel 8') || text.includes('执行输出');
      }, 8000, 150);
      await H.sleep(400);
      const presetRun = await win.evaluate(() => ({ text: document.querySelector('[data-testid="preset-page"]')?.innerText || '' }));
      const adbAfter = session.adbLogText();
      check('TOOLS-PRESETS-RUN', 'preset selection shows variant + parameter input; 运行 executes via fake adb and renders output',
        presetDetail.variants.includes('preset-variant-adb-getprop') && presetDetail.inputs.includes('preset-input-key') && presetDetail.run && presetDetail.steps && presetDetail.openLogs
          && adbAfter.length > adbBefore.length && /getprop/.test(adbAfter) && (presetRun.text.includes('Pixel 8') || presetRun.text.includes('完成')),
        { variant: 'adb-getprop', input: 'key', adb: 'getprop', output: 'Pixel 8 / 完成' }, { presetDetail, adbDelta: adbAfter.length - adbBefore.length, outputTail: presetRun.text.slice(-200) });
      await win.click('[data-testid="preset-open-logs"]');
      await win.waitForSelector('[data-testid="logs-page"]', { timeout: 5000 });
      const afterOpenLogs = await win.evaluate(() => ({ logs: !!document.querySelector('[data-testid="logs-page"]'), activeTab: document.querySelector('[data-testid="settings-tool-tab-logs"]')?.getAttribute('data-active') }));
      check('TOOLS-PRESET-OPEN-LOGS', '预设 → 打开日志管理… switches to the 日志会话 tab', afterOpenLogs.logs && afterOpenLogs.activeTab === 'true', { logs: true }, afterOpenLogs);

      // Log sessions page
      const logsUi = await win.evaluate(() => ({
        page: !!document.querySelector('[data-testid="logs-page"]'),
        cleanup: !!document.querySelector('[data-testid="logs-cleanup"]'),
        refresh: !!document.querySelector('[data-testid="logs-refresh"]'),
        maxFile: !!document.querySelector('[data-testid="logs-max-file"]'),
        maxTotal: !!document.querySelector('[data-testid="logs-max-total"]'),
        root: !!document.querySelector('[data-testid="logs-root-input"]'),
        save: !!document.querySelector('[data-testid="logs-save"]'),
        quotaText: document.querySelector('[data-testid="logs-page"]')?.innerText?.includes('配额') || false,
      }));
      await win.locator('[data-testid="logs-max-file"]').fill('64');
      await win.locator('[data-testid="logs-max-total"]').fill('640');
      await win.click('[data-testid="logs-save"]');
      await H.sleep(500);
      const logsNote = await win.locator('[data-testid="logs-page"]').innerText();
      await win.click('[data-testid="logs-refresh"]');
      await H.sleep(450);
      const logsValues = await win.evaluate(() => ({ maxFile: document.querySelector('[data-testid="logs-max-file"]')?.value, maxTotal: document.querySelector('[data-testid="logs-max-total"]')?.value }));
      await win.click('[data-testid="logs-cleanup"]');
      await H.sleep(600);
      const cleanupText = await win.locator('[data-testid="logs-page"]').innerText();
      check('TOOLS-LOGS', '日志会话: quota/list/refresh/save config (64/640) + cleanup runs and reports',
        logsUi.page && logsUi.cleanup && logsUi.refresh && logsUi.maxFile && logsUi.maxTotal && logsUi.root && logsUi.save && logsUi.quotaText
          && logsNote.includes('配置已保存') && logsValues.maxFile === '64' && logsValues.maxTotal === '640' && (cleanupText.includes('清理') || cleanupText.includes('配额')),
        { saved: '配置已保存', values: ['64', '640'], cleanup: 'reports' }, { logsUi, logsValues, cleanupTail: cleanupText.slice(-160) });

      // IR library: commands / sequences / types CRUD
      await win.click('[data-testid="settings-tool-tab-ir-library"]');
      await win.locator('[data-testid="settings-tool-panel-ir-library"]').waitFor({ state: 'visible', timeout: 5000 });
      await H.sleep(350);
      const irTabs = await win.evaluate(() => ({
        tabs: [...document.querySelectorAll('[data-testid^="settings-ir-tab-"]')].map((e) => ({ id: e.getAttribute('data-testid'), label: e.textContent.trim() })),
        page: !!document.querySelector('[data-testid="settings-tool-panel-ir-library"] [data-testid="ir-page"]'),
        cmd: !!document.querySelector('[data-testid="ir-command-cmd-power"]'),
      }));
      check('TOOLS-IR-TABS', 'IR 指令库 embeds IRPage with 指令库 / 序列 / 类型配置 segments and seeded commands',
        irTabs.tabs.map((t) => t.label).join(',') === '指令库,序列,类型配置' && irTabs.page && irTabs.cmd, { tabs: ['指令库', '序列', '类型配置'], cmd: true }, irTabs);

      // add command
      await win.click('[data-testid="ir-add-command"]');
      await win.waitForSelector('[data-testid="ir-command-name"]', { timeout: 5000 });
      await win.locator('[data-testid="ir-command-name"]').fill('静音测试');
      await win.locator('[data-testid="ir-command-category"]').selectOption('电视');
      await win.click('[data-testid="ir-command-mode-adb"]');
      await win.locator('[data-testid="ir-command-adb-cmd"]').fill('shell input keyevent 164');
      await win.click('[data-testid="form-dialog-submit"]');
      await H.waitFor(async () => (cfg().data?.ir?.commands || []).some((c) => c.name === '静音测试'), 5000);
      const addedCmd = (cfg().data.ir.commands || []).find((c) => c.name === '静音测试');
      // edit command
      if (addedCmd) {
        await win.click(`[data-testid="ir-command-edit-${addedCmd.id}"]`);
        await win.waitForSelector('[data-testid="ir-command-name"]', { timeout: 5000 });
        await win.locator('[data-testid="ir-command-name"]').fill('静音测试-改');
        await win.click('[data-testid="form-dialog-submit"]');
        await H.waitFor(async () => (cfg().data?.ir?.commands || []).some((c) => c.name === '静音测试-改'), 5000);
        await win.click(`[data-testid="ir-command-delete-${addedCmd.id}"]`);
        await H.waitFor(async () => !(cfg().data?.ir?.commands || []).some((c) => c.id === addedCmd.id), 5000);
      }
      const cmdGone = !(cfg().data?.ir?.commands || []).some((c) => c.id === addedCmd?.id);
      check('TOOLS-IR-COMMAND-CRUD', 'IR 指令库: 添加指令 → 编辑 → 删除 persists through config (data.ir.commands)',
        !!addedCmd && cmdGone, { added: true, edited: true, deleted: true }, { addedCmdId: addedCmd?.id, cmdGone });

      // sequences tab: seeded + run + add
      await win.click('[data-testid="settings-ir-tab-sequences"]');
      await H.sleep(350);
      const seqUi = await win.evaluate(() => ({
        page: !!document.querySelector('[data-testid="ir-page"]'),
        seeded: !!document.querySelector('[data-testid="ir-sequence-seq-wake"]'),
        run: !!document.querySelector('[data-testid="ir-sequence-run-seq-wake"]'),
        add: !!document.querySelector('[data-testid="ir-add-sequence"]'),
      }));
      const adbBeforeSeq = session.adbLogText();
      if (seqUi.run) { await win.click('[data-testid="ir-sequence-run-seq-wake"]'); await H.sleep(650); }
      const adbAfterSeq = session.adbLogText();
      await win.click('[data-testid="ir-add-sequence"]');
      await win.waitForSelector('[data-testid="ir-sequence-name"]', { timeout: 5000 });
      await win.locator('[data-testid="ir-sequence-name"]').fill('交互序列');
      await win.click('[data-testid="ir-sequence-step-add"]');
      await H.sleep(200);
      await win.click('[data-testid="form-dialog-submit"]');
      await H.waitFor(async () => (cfg().data?.ir?.sequences || []).some((s) => s.name === '交互序列'), 5000);
      const addedSeq = (cfg().data.ir.sequences || []).find((s) => s.name === '交互序列');
      if (addedSeq) {
        await win.click(`[data-testid="ir-sequence-delete-${addedSeq.id}"]`);
        await H.waitFor(async () => !(cfg().data?.ir?.sequences || []).some((s) => s.id === addedSeq.id), 5000);
      }
      check('TOOLS-IR-SEQUENCES', 'IR 序列: list seeded sequence, 执行 sends via fake adb, 创建序列 + 删除 persist',
        seqUi.seeded && seqUi.run && seqUi.add && adbAfterSeq.length > adbBeforeSeq.length && !!addedSeq && !(cfg().data.ir.sequences || []).some((s) => s.id === addedSeq.id),
        { seeded: true, executed: true, created: true, deleted: true }, { seqUi, adbDelta: adbAfterSeq.length - adbBeforeSeq.length, addedSeq: addedSeq?.id });

      // types tab: edit + add + delete
      await win.click('[data-testid="settings-ir-tab-types"]');
      await H.sleep(350);
      const typeUi = await win.evaluate(() => ({ seeded: !!document.querySelector('[data-testid="ir-type-dt-tv"]'), edit: !!document.querySelector('[data-testid="ir-type-edit-dt-tv"]'), add: !!document.querySelector('[data-testid="ir-add-type"]') }));
      await win.click('[data-testid="ir-add-type"]');
      await win.waitForSelector('[data-testid="ir-type-name"]', { timeout: 5000 });
      await win.locator('[data-testid="ir-type-name"]').fill('投影仪测试');
      await win.locator('[data-testid="ir-type-category"]').selectOption('投影仪');
      await win.click('[data-testid="form-dialog-submit"]');
      await H.waitFor(async () => (cfg().data?.ir?.deviceTypes || []).some((t) => t.name === '投影仪测试'), 5000);
      const addedType = (cfg().data.ir.deviceTypes || []).find((t) => t.name === '投影仪测试');
      if (addedType) {
        await win.click(`[data-testid="ir-type-edit-${addedType.id}"]`);
        await win.waitForSelector('[data-testid="ir-type-name"]', { timeout: 5000 });
        await win.locator('[data-testid="ir-type-name"]').fill('投影仪测试-改');
        await win.click('[data-testid="form-dialog-submit"]');
        await H.waitFor(async () => (cfg().data?.ir?.deviceTypes || []).some((t) => t.name === '投影仪测试-改'), 5000);
        await win.click(`[data-testid="ir-type-delete-${addedType.id}"]`);
        await H.waitFor(async () => !(cfg().data?.ir?.deviceTypes || []).some((t) => t.id === addedType.id), 5000);
      }
      check('TOOLS-IR-TYPES', 'IR 类型配置: 添加类型 → 编辑 → 删除 persist; seeded type still listed',
        typeUi.seeded && typeUi.edit && typeUi.add && !!addedType && !(cfg().data.ir.deviceTypes || []).some((t) => t.id === addedType.id),
        { added: true, edited: true, deleted: true }, { typeUi, addedType: addedType?.id });
      await app.shot('11-settings-tools-ir');
      await H.goHome(win);
    } catch (e) {
      rec.record('SEC-B-FATAL', 'tools views', 'FAIL', 'no exception', e.stack || e.message);
    }

    // ── C. Shortcut matrix ────────────────────────────────────────────────
    try {
      await H.goHome(win);
      // ensure sidebar expanded
      for (let i = 0; i < 3; i++) {
        const mode = await win.evaluate(() => document.querySelector('[data-testid="library-sidebar"]')?.getAttribute('data-sidebar-mode'));
        if (mode === 'expanded') break;
        await win.click('[data-testid="global-sidebar-toggle"]');
        await H.sleep(200);
      }

      // ⌘K / ESC
      await H.press(win, 'Meta+k');
      const kOpen = await win.locator('[data-command-palette]').count();
      await H.press(win, 'Escape');
      const kClosed = (await win.locator('[data-command-palette]').count()) === 0;
      check('KEY-CMD-K', '⌘K opens the command palette; ESC closes it', kOpen === 1 && kClosed, { open: 1, closed: true }, { kOpen, kClosed });

      // ⌘, settings
      await H.press(win, 'Meta+,');
      await win.waitForSelector('[data-testid="settings-page"]', { timeout: 5000 });
      const commaOpened = await win.evaluate(() => !!document.querySelector('[data-testid="settings-page"]'));
      await H.goHome(win);
      check('KEY-CMD-COMMA', '⌘, opens Settings', commaOpened, true, commaOpened);

      // ⌘N protocol picker + modal suppression of ⌘B + ESC
      const modeBeforeModal = await win.evaluate(() => document.querySelector('[data-testid="library-sidebar"]')?.getAttribute('data-sidebar-mode'));
      await H.press(win, 'Meta+n');
      await win.locator('[data-testid="protocol-picker"]').waitFor({ state: 'visible', timeout: 5000 });
      await H.press(win, 'Meta+b');
      const modeDuringModal = await win.evaluate(() => document.querySelector('[data-testid="library-sidebar"]')?.getAttribute('data-sidebar-mode'));
      await H.press(win, 'Escape');
      const pickerClosed = (await win.locator('[data-testid="protocol-picker"]').count()) === 0;
      check('KEY-CMD-N', '⌘N opens the protocol picker; ESC closes; global shortcuts are suppressed while a modal is open',
        modeBeforeModal === 'expanded' && modeDuringModal === 'expanded' && pickerClosed, { picker: true, sidebarUnchanged: true, escCloses: true }, { modeBeforeModal, modeDuringModal, pickerClosed });

      // ⌘B toggle (two-state: expanded ↔ icons, never fully hidden)
      const bModes = [];
      for (let i = 0; i < 2; i++) { await H.press(win, 'Meta+b'); await H.sleep(150); bModes.push(await win.evaluate(() => document.querySelector('[data-testid="library-sidebar"]')?.getAttribute('data-sidebar-mode') || 'none')); }
      check('KEY-CMD-B', '⌘B toggles sidebar expanded ↔ icons (never fully hidden)', bModes.join(',') === 'icons,expanded', ['icons', 'expanded'], bModes);

      // ⌘/ shortcuts sheet
      await H.press(win, 'Meta+/');
      await win.waitForSelector('[data-testid="shortcuts-sheet"]', { timeout: 5000 });
      const sheet = await win.evaluate(() => ({
        rows: [...document.querySelectorAll('[data-shortcut-row]')].map((e) => ({ action: e.getAttribute('data-shortcut-row'), text: e.innerText.replace(/\s+/g, ' ').trim() })),
        sheetText: document.querySelector('[data-testid="shortcuts-sheet"]')?.innerText || '',
      }));
      await H.press(win, 'Escape');
      const sheetClosed = (await win.locator('[data-testid="shortcuts-sheet"]').count()) === 0;
      check('KEY-CMD-SLASH', '⌘/ opens the shortcut cheat sheet (11 rows); ESC closes it', sheet.rows.length === 11 && sheetClosed, { rows: 11, escCloses: true }, { rows: sheet.rows.map((r) => r.action), sheetClosed });
      const staleCopy = /折叠 \/ 展开连接库侧栏/.test(sheet.sheetText) || /聚焦当前视图搜索/.test(sheet.sheetText);
      check('KEY-SHEET-COPY', 'shortcut cheat-sheet copy matches current Omni behaviour (Griseo L-2)',
        !staleCopy, 'no stale “折叠 / 展开连接库侧栏” / “聚焦当前视图搜索” copy', { staleCopy, sheetText: sheet.sheetText.slice(0, 300) });
      if (staleCopy) rec.observe('OBS-L2-SHEET-COPY', 'Shortcuts sheet', 'Cheat-sheet still says “折叠 / 展开连接库侧栏” and “聚焦当前视图搜索”, outdated for the 3-state sidebar and Omni (L-2).', 'LOW');

      // ⌘F in Omni
      const focusBefore = await win.evaluate(() => ({ tag: document.activeElement?.tagName || '', id: document.activeElement?.getAttribute('data-testid') || '' }));
      await H.press(win, 'Meta+f');
      await H.sleep(250);
      const focusAfter = await win.evaluate(() => ({
        tag: document.activeElement?.tagName || '',
        testid: document.activeElement?.getAttribute('data-testid') || '',
        placeholder: document.activeElement?.getAttribute('placeholder') || '',
        palette: !!document.querySelector('[data-command-palette]'),
        searchInput: !!document.querySelector('input[type="search"]'),
        viewName: document.querySelector('[data-testid="global-view-name"]')?.textContent || '',
      }));
      const cmdFEffective = focusAfter.palette || focusAfter.searchInput || (focusAfter.tag === 'INPUT' && focusAfter.placeholder.includes('搜索'));
      check('KEY-CMD-F', 'Omni: ⌘F has a visible effect (focus search or open palette) (Griseo H-3 / #3)',
        cmdFEffective, 'palette or search input focused', { focusBefore, focusAfter });
      if (!cmdFEffective) rec.observe('OBS-H3-CMD-F', 'Global shortcuts', '⌘F does nothing in Omni: resolveShortcut returns focus-search but searchInputRef only exists in the classic sidebar (H-3).', 'HIGH');

      // ⌘I with no session on Home
      const readToast = () => win.evaluate(() => ({ toast: document.querySelector('[data-testid="app-toast"]')?.innerText?.trim() || '', inspector: !!document.querySelector('[data-testid="inspector"]'), home: !!document.querySelector('[data-testid="home-page"]') }));
      await H.press(win, 'Meta+i');
      await H.sleep(300);
      const firstI = await readToast();
      await H.press(win, 'Meta+i');
      await H.sleep(300);
      const secondI = await readToast();
      const homeInspector = { toasts: [firstI.toast, secondI.toast], inspector: firstI.inspector || secondI.inspector, home: firstI.home };
      const iConsistent = !homeInspector.inspector ? !homeInspector.toasts.some((t) => /已展开检查器|已收起检查器/.test(t)) : true;
      check('KEY-CMD-I-NO-SESSION', 'no session + ⌘I: toast is consistent with the visible UI (or shortcut no-ops) (Griseo H-3 / #4)',
        iConsistent, 'no 已展开/已收起检查器 toast when the inspector cannot render', homeInspector);
      if (!iConsistent) rec.observe('OBS-H3-CMD-I', 'Global shortcuts', '⌘I on Home/Settings shows toast “已展开检查器” although the inspector only renders in session views (H-3).', 'HIGH');

      // ⌘\ with no session
      await H.press(win, 'Meta+\\');
      await H.sleep(300);
      const homeSplit = await win.evaluate(() => ({
        toast: document.querySelector('[data-testid="app-toast"]')?.innerText?.trim() || '',
        panes: document.querySelectorAll('[data-testid="pane-header"]').length,
        home: !!document.querySelector('[data-testid="home-page"]'),
      }));
      check('KEY-CMD-BACKSLASH-NO-SESSION', 'no session + ⌘\\: explains that two terminal sessions are required and does not change layout (Griseo #4)',
        homeSplit.panes === 0 && /会话|分屏/.test(homeSplit.toast), 'toast explains requirement', homeSplit);

      // ⌘1..9 unsupported (no side effects)
      const viewBeforeNums = await win.evaluate(() => document.querySelector('[data-testid="global-view-name"]')?.textContent || '');
      const numEffects = [];
      for (const n of ['1', '2', '3', '4', '5', '6', '7', '8', '9']) {
        await H.press(win, `Meta+${n}`);
        numEffects.push(await win.evaluate(() => ({ view: document.querySelector('[data-testid="global-view-name"]')?.textContent || '', palette: !!document.querySelector('[data-command-palette]') })));
      }
      check('KEY-CMD-1-9', '⌘1..9 are unbound (documented unsupported) and cause no side effects',
        numEffects.every((e) => e.view === viewBeforeNums && !e.palette), { unchanged: true }, { viewBeforeNums, distinct: [...new Set(numEffects.map((e) => e.view))] });

      // Open two shells for session-level shortcuts
      if ((await win.locator('[data-testid="library-sidebar"]').getAttribute('data-sidebar-mode')) !== 'expanded') {
        for (let i = 0; i < 3 && (await win.locator('[data-testid="library-sidebar"]').getAttribute('data-sidebar-mode')) !== 'expanded'; i++) { await win.click('[data-testid="global-sidebar-toggle"]'); await H.sleep(180); }
      }
      if ((await win.locator('[data-testid="domain-panel"]').getAttribute('data-domain-panel')) !== 'terminal') { await win.click('[data-testid="domain-rail-terminal"]'); await H.sleep(300); }
      await win.locator('[data-testid^="local-shell-"]').first().click();
      await win.waitForSelector('[data-testid="session-tabs"]', { timeout: 8000 });
      await H.sleep(250);
      await win.locator('[data-testid^="local-shell-"]').first().click();
      await H.waitFor(async () => (await win.locator('[data-testid="session-tabs"] [data-session-tab]').count()) === 2, 6000);
      await H.sleep(300);

      // ⌘I toggles inspector with session
      const inspBefore = await win.locator('[data-testid="inspector"]').count();
      await H.press(win, 'Meta+i');
      await H.sleep(300);
      const inspAfter = await win.locator('[data-testid="inspector"]').count();
      await H.press(win, 'Meta+i');
      await H.sleep(250);
      const inspBack = await win.locator('[data-testid="inspector"]').count();
      check('KEY-CMD-I', '⌘I toggles the inspector on session views', inspBefore !== inspAfter && inspAfter !== inspBack, { toggled: true }, { inspBefore, inspAfter, inspBack });

      // ⌘\ toggles split with 2 sessions
      await H.press(win, 'Meta+\\');
      await H.sleep(400);
      const splitPanes = await win.locator('[data-testid="pane-header"]').count();
      const inspInSplitBefore = await win.locator('[data-testid="inspector"]').count();
      await H.press(win, 'Meta+i');
      await H.sleep(300);
      const inspInSplitAfter = await win.locator('[data-testid="inspector"]').count();
      await H.press(win, 'Meta+i');
      await H.sleep(250);
      check('KEY-SPLIT-INSPECTOR', 'in split mode (2 panes), ⌘I still toggles the inspector', inspInSplitBefore !== inspInSplitAfter, 'toggled', { inspInSplitBefore, inspInSplitAfter });
      await H.press(win, 'Meta+\\');
      await H.sleep(350);
      const splitPanesOff = await win.locator('[data-testid="pane-header"]').count();
      check('KEY-CMD-BACKSLASH', '⌘\\ toggles split with two terminal sessions (2 panes ↔ 1 pane)', splitPanes === 2 && splitPanesOff === 1, { on: 2, off: 1 }, { splitPanes, splitPanesOff });

      // Ctrl+Tab / Ctrl+Shift+Tab
      const activeBeforeTab = await win.evaluate(() => document.querySelector('[data-testid="session-tabs"] [role="tab"][aria-selected="true"]')?.getAttribute('data-session-key') || '');
      await H.press(win, 'Control+Tab');
      const activeNext = await win.evaluate(() => document.querySelector('[data-testid="session-tabs"] [role="tab"][aria-selected="true"]')?.getAttribute('data-session-key') || '');
      await H.press(win, 'Control+Shift+Tab');
      const activePrev = await win.evaluate(() => document.querySelector('[data-testid="session-tabs"] [role="tab"][aria-selected="true"]')?.getAttribute('data-session-key') || '');
      check('KEY-CTRL-TAB', 'Ctrl+Tab / Ctrl+Shift+Tab cycle sessions', activeNext !== activeBeforeTab && activePrev === activeBeforeTab, { next: 'changed', prev: 'restored' }, { activeBeforeTab, activeNext, activePrev });

      // Terminal focus: Ctrl+W must not close tab; ⌘W closes; ⌘K still opens; ⌘Z no side effects
      await win.locator('.xterm:visible').first().click({ position: { x: 40, y: 20 } });
      await H.sleep(250);
      const tabsBeforeCtrlW = await win.locator('[data-testid="session-tabs"] [data-session-tab]').count();
      await H.press(win, 'Control+w');
      const tabsAfterCtrlW = await win.locator('[data-testid="session-tabs"] [data-session-tab]').count();
      await H.press(win, 'Meta+z');
      const afterCmdZ = await win.evaluate(() => ({ tabs: document.querySelectorAll('[data-testid="session-tabs"] [data-session-tab]').length, view: document.querySelector('[data-testid="global-view-name"]')?.textContent || '' }));
      await H.press(win, 'Meta+k');
      const paletteInTerm = await win.locator('[data-command-palette]').count();
      await H.press(win, 'Escape');
      await H.sleep(180);
      await H.press(win, 'Meta+w');
      await H.sleep(350);
      const tabsAfterCmdW = await win.locator('[data-testid="session-tabs"] [data-session-tab]').count();
      check('KEY-TERMINAL-FOCUS', 'terminal focused: Ctrl+W reaches the shell (tab kept), ⌘Z is not intercepted, ⌘K still opens palette, ⌘W closes the tab',
        tabsBeforeCtrlW === 2 && tabsAfterCtrlW === 2 && afterCmdZ.tabs === 2 && paletteInTerm === 1 && tabsAfterCmdW === 1,
        { ctrlW: 'kept', cmdZ: 'no side effect', cmdK: 'opens', cmdW: 'closes' }, { tabsBeforeCtrlW, tabsAfterCtrlW, afterCmdZ, paletteInTerm, tabsAfterCmdW });

      // Input focused: typing 'k' does not trigger palette; ⌘K still works
      await win.click('[data-testid="global-settings-button"]');
      await win.waitForSelector('[data-testid="settings-page"]', { timeout: 6000 });
      await win.click('[data-testid="settings-nav-general"]');
      await H.sleep(250);
      const pathInput = win.locator('[data-testid="log-path-input"]');
      await pathInput.click();
      await win.keyboard.type('k');
      await H.sleep(200);
      const afterTypingK = await win.evaluate(() => ({ palette: !!document.querySelector('[data-command-palette]'), value: document.querySelector('[data-testid="log-path-input"]')?.value || '' }));
      await pathInput.fill('');
      await H.press(win, 'Meta+k');
      const paletteFromInput = await win.locator('[data-command-palette]').count();
      await H.press(win, 'Escape');
      check('KEY-INPUT-FOCUS', 'typing “k” in an input does not open the palette; ⌘K does (intended global shortcut)',
        !afterTypingK.palette && afterTypingK.value.includes('k') && paletteFromInput === 1, { typed: 'k', palette: false, cmdK: true }, { afterTypingK, paletteFromInput });
      await H.goHome(win);

      // clean remaining sessions
      for (let i = 0; i < 6 && (await win.locator('[data-testid="session-tabs"] [data-session-tab]').count()); i++) {
        await win.locator('[data-testid="session-tabs"] [data-session-tab] button').first().click();
        await H.sleep(200);
      }
      await app.shot('12-shortcuts-sheet-closed');
    } catch (e) {
      rec.record('SEC-C-FATAL', 'shortcut matrix', 'FAIL', 'no exception', e.stack || e.message);
    }

    // ── D. Switching & persistence ────────────────────────────────────────
    try {
      await H.goHome(win);
      // Open 2 sessions (shell + fake serial) to populate 2×2 home cards
      if ((await win.locator('[data-testid="library-sidebar"]').getAttribute('data-sidebar-mode')) !== 'expanded') {
        for (let i = 0; i < 3 && (await win.locator('[data-testid="library-sidebar"]').getAttribute('data-sidebar-mode')) !== 'expanded'; i++) { await win.click('[data-testid="global-sidebar-toggle"]'); await H.sleep(180); }
      }
      if ((await win.locator('[data-testid="domain-panel"]').getAttribute('data-domain-panel')) !== 'terminal') { await win.click('[data-testid="domain-rail-terminal"]'); await H.sleep(300); }
      await win.locator('[data-testid^="local-shell-"]').first().click();
      await win.waitForSelector('[data-testid="session-tabs"]', { timeout: 8000 });
      await H.sleep(300);
      if ((await win.locator('[data-testid="domain-panel"]').getAttribute('data-domain-panel')) !== 'serial') { await win.click('[data-testid="domain-rail-serial"]'); await H.sleep(400); }
      await win.locator('[data-discovery-item="serial:/dev/cu.seelelink-fake0"]').click();
      await H.waitFor(async () => (await win.locator('[data-testid="session-tabs"] [data-session-tab]').count()) >= 2, 8000);
      await H.sleep(500);
      await H.goHome(win);
      await H.waitFor(async () => (await win.locator('[data-testid="home-recent-grid"] > button').count()) >= 2, 4000);
      const xtermBefore = await win.locator('.xterm').count();

      // H-2 zoom bounds at 100 / 125 / 150
      const zoomBounds = {};
      for (const target of [100, 125, 150]) {
        await H.goSettings(win, 'appearance');
        await H.sleep(200);
        if (target === 100 || target === 125) {
          await win.click(`[data-testid="zoom-preset-${target}"]`);
        } else {
          // 150% is not a preset: start from 90% and press + six times (90→150)
          await win.click('[data-testid="zoom-preset-90"]');
          await H.sleep(350);
          for (let i = 0; i < 6; i++) { await win.click('[data-testid="zoom-plus"]'); await H.sleep(120); }
        }
        await H.sleep(650);
        const factor = await zoomFactor(app);
        await H.goHome(win);
        await H.sleep(550);
        const bounds = await H.checkRightBounds(win, [
          '[data-testid="global-new-connection"]',
          '[data-testid="global-settings-button"]',
          '[data-testid="home-recent-grid"] > button',
          '[data-testid="global-bar"]',
        ]);
        const doc = await win.evaluate(() => ({ innerWidth, innerHeight, scrollWidth: document.documentElement.scrollWidth, zoom: localStorage.getItem('seelelink-zoom') }));
        zoomBounds[target] = { factor, bounds, doc };
        await app.shot(`13-home-zoom-${target}`);
      }
      const h2 = [100, 125, 150].every((z) => zoomBounds[z].bounds.allWithinRight && zoomBounds[z].bounds.items.length >= 4 && zoomBounds[z].doc.scrollWidth <= zoomBounds[z].doc.innerWidth && Math.abs(zoomBounds[z].factor - z / 100) < 0.02);
      check('H2-ZOOM-BOUNDS', 'zoom 100/125/150: + 新建, settings gear, recent cards and global bar all stay within innerWidth; no horizontal overflow (Griseo H-2)',
        h2, { allWithinRight: true, noHorizontalOverflow: true, factors: [1, 1.25, 1.5] }, zoomBounds);
      // restore 100
      await H.goSettings(win, 'appearance');
      await win.click('[data-testid="zoom-preset-100"]');
      await H.sleep(550);
      const zoomRestored = await zoomFactor(app);
      check('ZOOM-RESTORE-100', 'zoom restored to 100% after the H-2 sweep', Math.abs(zoomRestored - 1) < 0.02, 1, zoomRestored);

      // Layout switch Omni ↔ Classic
      await H.goHome(win);
      const sessionKeysBefore = await H.getSessionKeys(win);
      const omniViewName = await win.evaluate(() => document.querySelector('[data-testid="global-view-name"]')?.textContent || '');
      await H.goSettings(win, 'appearance');
      await win.locator('[data-testid="layout-preset-select"]').selectOption('classic');
      await H.sleep(650);
      const classic = await win.evaluate(() => ({
        navTabs: [...document.querySelectorAll('[data-nav-tab]')].map((e) => e.getAttribute('data-nav-tab')),
        selectedNav: document.querySelector('[data-nav-tab][aria-selected="true"]')?.getAttribute('data-nav-tab') || '',
        classicStatus: !!document.querySelector('[data-testid="classic-status-bar"]'),
        globalBar: !!document.querySelector('[data-testid="global-bar"]'),
        sidebar: !!document.querySelector('[data-testid="library-sidebar"]'),
        sessionKeys: [...new Set([...document.querySelectorAll('[data-session-key]')].map((e) => e.getAttribute('data-session-key')))],
        xterm: document.querySelectorAll('.xterm').length,
        layoutStored: localStorage.getItem('seelelink-layout-preset'),
      }));
      check('SWITCH-CLASSIC', 'Omni → 经典: data-nav-tab tabs (12 on macOS), classic status bar, no Omni bar/sidebar, terminal DOM preserved',
        classic.navTabs.length === 12 && classic.navTabs.includes('ssh') && classic.navTabs.includes('settings') && !classic.navTabs.includes('powershell')
          && classic.classicStatus && !classic.globalBar && !classic.sidebar && classic.layoutStored === 'classic'
          && classic.selectedNav === 'settings' && classic.xterm === xtermBefore,
        { navTabs: 12, classicStatus: true, noGlobalBar: true, xtermKept: xtermBefore }, { classic, sessionKeysBefore, xtermBefore, omniViewName });

      // navigate classic tabs; data-nav-tab remains; open settings via nav tab and switch back to Omni
      await win.click('[data-nav-tab="cmd"]');
      await H.sleep(300);
      const classicCmd = await win.evaluate(() => ({ selected: document.querySelector('[data-nav-tab][aria-selected="true"]')?.getAttribute('data-nav-tab') || '', keys: [...new Set([...document.querySelectorAll('[data-session-key]')].map((e) => e.getAttribute('data-session-key')))], xterm: document.querySelectorAll('.xterm').length }));
      check('SWITCH-CLASSIC-TABS', '经典布局 tab 切换: data-nav-tab=cmd shows the preserved session tabs with data-session-key + terminal DOM',
        classicCmd.selected === 'cmd' && sessionKeysBefore.every((k) => classicCmd.keys.includes(k)) && classicCmd.xterm === xtermBefore,
        { selected: 'cmd', keysKept: true, xterm: xtermBefore }, { classicCmd, sessionKeysBefore });
      await win.click('[data-nav-tab="settings"]');
      await H.sleep(400);
      const classicSettings = await win.evaluate(() => ({ settings: !!document.querySelector('[data-testid="settings-page"]'), navTabs: document.querySelectorAll('[data-nav-tab]').length }));
      await win.click('[data-testid="settings-nav-appearance"]');
      await H.sleep(250);
      await win.locator('[data-testid="layout-preset-select"]').selectOption('omni');
      await H.sleep(650);
      const backOmni = await win.evaluate(() => ({
        globalBar: !!document.querySelector('[data-testid="global-bar"]'),
        navTabs: document.querySelectorAll('[data-nav-tab]').length,
        sessionKeys: [...new Set([...document.querySelectorAll('[data-session-key]')].map((e) => e.getAttribute('data-session-key')))],
        xterm: document.querySelectorAll('.xterm').length,
        sidebar: document.querySelector('[data-testid="library-sidebar"]')?.getAttribute('data-sidebar-mode') || 'none',
        layoutStored: localStorage.getItem('seelelink-layout-preset'),
      }));
      check('SWITCH-OMNI-BACK', '经典 → Omni: global bar returns, data-nav-tab removed, sessions + terminal DOM preserved',
        backOmni.globalBar && backOmni.navTabs === 0 && sessionKeysBefore.every((k) => backOmni.sessionKeys.includes(k)) && backOmni.xterm === xtermBefore && backOmni.layoutStored === 'omni',
        { globalBar: true, navTabs: 0, sessionsKept: true, xtermKept: xtermBefore }, { classicCmd, classicSettings, backOmni });
      await H.goHome(win);
      const sidebarAfterOmni = await win.evaluate(() => document.querySelector('[data-testid="library-sidebar"]')?.getAttribute('data-sidebar-mode') || 'none');
      check('SWITCH-OMNI-SIDEBAR', 'back in Omni, returning Home restores the docked sidebar in its previous state (expanded)', sidebarAfterOmni === 'expanded', 'expanded', sidebarAfterOmni);

      // Themes across views + persistence: select atelier-light, go home, verify, reload → persists
      await H.goSettings(win, 'appearance');
      await win.click('[data-testid="settings-theme-atelier-light"]');
      await H.sleep(350);
      await H.goHome(win);
      const lightHome = await win.evaluate(() => ({ theme: document.documentElement.getAttribute('data-theme'), design: document.documentElement.getAttribute('data-design-theme'), stored: localStorage.getItem('seelelink-design-theme') }));
      check('SWITCH-THEME-LIGHT', 'Atelier 月白 applies across Home (data-theme=light, data-design-theme=atelier-light, localStorage)',
        lightHome.theme === 'light' && lightHome.design === 'atelier-light' && lightHome.stored === 'atelier-light', { theme: 'light', design: 'atelier-light' }, lightHome);

      // Sidebar mode persistence: set icons, reload
      await win.click('[data-testid="global-sidebar-toggle"]');
      await H.sleep(250);
      const modeBeforeReload = await win.evaluate(() => ({ mode: document.querySelector('[data-testid="library-sidebar"]')?.getAttribute('data-sidebar-mode'), stored: localStorage.getItem('seelelink-sidebar-mode') }));
      await win.reload({ waitUntil: 'domcontentloaded' });
      await win.waitForSelector('[data-testid="global-bar"]', { timeout: 10000 });
      await H.sleep(650);
      const afterReload = await win.evaluate(() => ({
        home: !!document.querySelector('[data-testid="home-page"]'),
        viewName: document.querySelector('[data-testid="global-view-name"]')?.textContent || '',
        sidebarMode: document.querySelector('[data-testid="library-sidebar"]')?.getAttribute('data-sidebar-mode') || 'none',
        theme: document.documentElement.getAttribute('data-theme'),
        design: document.documentElement.getAttribute('data-design-theme'),
        layout: localStorage.getItem('seelelink-layout-preset'),
        zoom: localStorage.getItem('seelelink-zoom'),
        settings: !!document.querySelector('[data-testid="settings-page"]'),
        activeViewHint: document.querySelector('[data-testid="home-page"]') ? 'home' : 'other',
      }));
      check('RELOAD-PERSIST-SIDEBAR-THEME', 'reload persists sidebarMode (icons) + theme (Atelier 月白) + layout (omni)',
        modeBeforeReload.mode === 'icons' && afterReload.sidebarMode === 'icons' && afterReload.theme === 'light' && afterReload.design === 'atelier-light' && afterReload.layout === 'omni',
        { sidebarMode: 'icons', theme: 'light', layout: 'omni' }, { modeBeforeReload, afterReload });
      check('RELOAD-PERSIST-ACTIVEVIEW', 'reload persists activeView (brief §10: sidebarMode/layout/theme/activeView)',
        !afterReload.home && afterReload.activeViewHint !== 'home', 'previous active view restored after reload', { afterReload });
      if (afterReload.home) rec.observe('OBS-ACTIVEVIEW-NOT-PERSISTED', 'Reload', 'uiStore.activeView is not persisted; after reload the Omni app always returns to Home (activeView=home), while sidebarMode/layout/theme persist.', 'LOW');

      // restore: theme atelier, sidebar expanded
      await win.click('[data-testid="global-settings-button"]');
      await win.waitForSelector('[data-testid="settings-page"]', { timeout: 6000 });
      await win.click('[data-testid="settings-nav-appearance"]');
      await H.sleep(250);
      await win.click('[data-testid="theme-reset-default"]');
      await H.sleep(300);
      const themeReset = await win.evaluate(() => ({ design: document.documentElement.getAttribute('data-design-theme'), theme: document.documentElement.getAttribute('data-theme') }));
      check('SWITCH-THEME-RESET', 'after reload, 恢复默认主题 restores Atelier 曜石 (dark)', themeReset.design === 'atelier' && themeReset.theme === 'dark', { design: 'atelier', theme: 'dark' }, themeReset);
      await H.goHome(win);
      for (let i = 0; i < 3; i++) {
        const m = await win.evaluate(() => document.querySelector('[data-testid="library-sidebar"]')?.getAttribute('data-sidebar-mode'));
        if (m === 'expanded') break;
        await win.click('[data-testid="global-sidebar-toggle"]');
        await H.sleep(200);
      }

      // narrow/wide switch: 900 drawer + compact Omnibar; back to 1400
      await setWindowSize(app, 900, 700);
      const narrow = await win.evaluate(() => ({ innerWidth, omni: document.querySelector('[data-testid="omnibar"]')?.tagName || '', sidebar: !!document.querySelector('[data-testid="library-sidebar"]') }));
      await win.click('[data-testid="global-sidebar-toggle"]');
      await H.sleep(300);
      const narrowOpen = await win.evaluate(() => ({ drawer: !!document.querySelector('[data-testid="library-sidebar"]'), backdrop: !!document.querySelector('[data-testid="library-drawer-backdrop"]') }));
      await win.click('[data-testid="library-drawer-backdrop"]');
      await H.sleep(250);
      await setWindowSize(app, 1400, 900);
      const wide = await win.evaluate(() => ({ innerWidth, omni: document.querySelector('[data-testid="omnibar"]')?.tagName || '', sidebar: document.querySelector('[data-testid="library-sidebar"]')?.getAttribute('data-sidebar-mode') || 'none' }));
      check('SWITCH-NARROW-WIDE', 'narrow 900px → compact Omnibar + drawer; wide 1400px → full Omnibar + docked sidebar',
        narrow.innerWidth < 960 && narrow.omni === 'BUTTON' && !narrow.sidebar && narrowOpen.drawer && narrowOpen.backdrop && wide.innerWidth >= 960 && wide.omni === 'BUTTON' && wide.sidebar === 'expanded',
        { narrow: 'drawer', wide: 'docked' }, { narrow, narrowOpen, wide });
    } catch (e) {
      rec.record('SEC-D-FATAL', 'switching & persistence', 'FAIL', 'no exception', e.stack || e.message);
    }

    // ── E. Inventories, OBS, errors, cleanup ──────────────────────────────
    try {
      await H.goHome(win);
      const invHome = await H.inventory(win, 'home', rec);
      check('INV-HOME', 'Home inventory: all visible controls named, none right-clipped, no page overflow',
        invHome.controlCount >= 5 && invHome.unnamed.length === 0 && invHome.rightClipped.length === 0 && invHome.viewport.scrollWidth <= invHome.viewport.innerWidth + 1,
        { unnamed: 0, rightClipped: 0, noOverflow: true }, { count: invHome.controlCount, unnamed: invHome.unnamed, rightClipped: invHome.rightClipped, viewport: invHome.viewport });

      // walk 9 domain panels and settings sections for inventory coverage
      for (const id of ['ssh', 'terminal', 'websocket', 'serial', 'tailnet', 'android', 'ir', 'device', 'ftp']) {
        const mode = await win.locator('[data-testid="library-sidebar"]').getAttribute('data-sidebar-mode');
        if (mode !== 'expanded') { await win.click(`[data-testid="domain-rail-${id}"]`); await H.sleep(250); }
        else {
          const current = await win.locator('[data-testid="domain-panel"]').getAttribute('data-domain-panel');
          if (current !== id) { await win.click(`[data-testid="domain-rail-${id}"]`); await H.sleep(350); }
        }
        await H.inventory(win, `domain-${id}`, rec);
      }
      await H.goHome(win);
      await win.click('[data-testid="global-settings-button"]');
      await win.waitForSelector('[data-testid="settings-page"]', { timeout: 6000 });
      for (const id of SECTION_IDS) {
        await win.click(`[data-testid="settings-nav-${id}"]`);
        await H.sleep(260);
        await H.inventory(win, `settings-${id}`, rec);
      }
      const settingsInventories = rec.inventories.filter((i) => i.view.startsWith('settings-'));
      const settingsRightClipped = settingsInventories.flatMap((i) => i.rightClipped.map((c) => ({ view: i.view, name: c.name, testid: c.testid, right: c.rect.right })));
      const settingsOverflow = settingsInventories.filter((i) => i.viewport.scrollWidth > i.viewport.innerWidth + 1).map((i) => i.view);
      check('INV-SETTINGS', 'all 6 settings sections: no right-clipped controls and no horizontal document overflow at 100%',
        settingsRightClipped.length === 0 && settingsOverflow.length === 0, { rightClipped: 0, overflow: [] }, { settingsRightClipped, settingsOverflow });
      const unnamedSettings = settingsInventories.flatMap((i) => i.unnamed.map((c) => ({ view: i.view, tag: c.tag, type: c.type, testid: c.testid })));
      rec.observe('OBS-INVENTORY-UNNAMED', 'Settings inventory', unnamedSettings.length === 0 ? 'No unnamed visible controls found in settings.' : `${unnamedSettings.length} unnamed visible controls found: ${unnamedSettings.slice(0, 8).map((u) => `${u.view}:${u.tag}${u.type ? '[' + u.type + ']' : ''}`).join(', ')}`, unnamedSettings.length > 0 ? 'LOW' : 'INFO');
      rec.observe('OBS-M5-TOOLS-DISCOVERABILITY', 'Home', 'Home and sidebar expose no visible links to 预设 / 日志会话 / ADB Bridge / IR 指令库; only ⌘K or Settings → 工具 (M-5).', 'MED');
      await H.goHome(win);

      // pane header duplicate title observation
      if ((await win.locator('[data-testid="library-sidebar"]').getAttribute('data-sidebar-mode')) !== 'expanded') { await win.click('[data-testid="global-sidebar-toggle"]'); await H.sleep(250); }
      if ((await win.locator('[data-testid="domain-panel"]').getAttribute('data-domain-panel')) !== 'terminal') { await win.click('[data-testid="domain-rail-terminal"]'); await H.sleep(300); }
      await win.locator('[data-testid^="local-shell-"]').first().click();
      await win.waitForSelector('[data-testid="pane-header"]', { timeout: 6000 });
      await H.sleep(300);
      const paneText = await win.locator('[data-testid="pane-header"]').first().innerText();
      const paneDup = /(\S+)\s*\n\s*\1/.test(paneText.replace(/\r/g, '')) || /Zsh\s*\n\s*本地 Shell/.test(paneText);
      rec.observe('OBS-M6-PANE-DUP', 'PaneHeader', paneDup ? `PaneHeader repeats the title/endpoint (${JSON.stringify(paneText.replace(/\n/g, ' | '))}) (M-6).` : `PaneHeader text: ${paneText.replace(/\n/g, ' | ')}`, 'MED');
      const statusText = await win.locator('[data-testid="omni-status-bar"]').innerText();
      rec.observe('OBS-M7-STATUS-LOG', 'Status bar', `Status bar mixes connection status and log recording with green dots: ${JSON.stringify(statusText.replace(/\n/g, ' | '))} (M-7).`, 'MED');
      // close the session
      await win.locator('[data-testid="pane-close"]').first().click();
      await H.sleep(300);
      await H.goHome(win);

      const realErrors = app.errors().filter((e) => !/spawn adb ENOENT|spawn ssh ENOENT/.test(e));
      check('SETTINGS-NO-PAGE-ERRORS', 'no renderer pageerror/console errors during the settings/tools/shortcuts suite', realErrors.length === 0, [], realErrors.slice(0, 8));
    } catch (e) {
      rec.record('SEC-E-FATAL', 'inventory & OBS', 'FAIL', 'no exception', e.stack || e.message);
    }
    await app.shot('14-settings-final');
  } catch (e) {
    rec.record('SUITE-FATAL', 'interaction-settings suite harness', 'FAIL', 'no exception', e.stack || e.message);
  } finally {
    let cleanup = null;
    if (app) {
      try { cleanup = await app.cleanup(); } catch (e) { cleanup = { error: e.message }; }
      const okCleanup = cleanup && Array.isArray(cleanup.residual) && cleanup.residual.length === 0 && cleanup.runDirRemoved === true && Array.isArray(cleanup.securityAfter) && cleanup.securityAfter.length === 0;
      check('SETTINGS-CLEANUP', 'no residual Electron/harness processes or SecurityAgent; temp runDir removed; frontmost app unchanged',
        okCleanup && cleanup.frontAfter === cleanup.frontBefore && !/Electron/i.test(cleanup.frontAfter),
        { residual: [], runDirRemoved: true, securityAgent: [], frontUnchanged: true }, cleanup);
    }
    const summary = rec.writeSummary(app ? app.errors() : [], cleanup);
    console.log(`\n[settings] ${summary.totals.passed} passed, ${summary.totals.failed} failed, ${summary.totals.skipped} skipped (total ${summary.totals.total}) — evidence: ${EVIDENCE_DIR}`);
    process.exit(summary.totals.failed > 0 ? 1 : 0);
  }
}

main().catch((e) => { console.error('FATAL', e.stack || e); process.exit(1); });
