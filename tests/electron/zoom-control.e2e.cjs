#!/usr/bin/env node
/**
 * zoom-control.e2e.cjs — Settings → Appearance zoom bar redesign
 * (Griseo zoom-control-redesign spec, 2026-12-24).
 *
 * Runs hidden/offscreen via the shared harness:
 *   node tests/electron/support/hidden/run-hidden.cjs tests/electron/zoom-control.e2e.cjs
 *
 * Covers:
 *   - first row of 界面与布局 (above 设计主题), first screen, Omni + classic
 *   - single .zoom-control bar: 34px frame, 28px items, svg/row/button centering <=1px
 *   - presets 90/100/125/150, custom current insertion/sort, testids
 *   - ±10 steps, 50/200 disabled boundaries + tooltips/aria
 *   - keyboard Tab/Enter/Space + focus ring
 *   - dark/light token contrast + legacy theme tokens
 *   - 100/125/150 no overflow / no wrapping
 */
'use strict';

const path = require('path');
const os = require('os');
const H = require('./interaction-helpers.cjs');

const EVIDENCE_DIR = process.env.ZOOM_EVIDENCE_DIR || path.join(os.tmpdir(), 'seelelink-zoom-evidence');
const rec = H.createRecorder('zoom-control', EVIDENCE_DIR);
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
  connections: [],
  data: {},
};

async function setWindowSize(app, width, height) {
  await app.app.evaluate(({ BrowserWindow }, s) => {
    const w = BrowserWindow.getAllWindows()[0];
    if (w) w.setSize(s.width, s.height);
  }, { width, height });
  await H.sleep(450);
}

async function zoomFactor(app) {
  return app.app.evaluate(({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows()[0];
    return w ? w.webContents.getZoomFactor() : 0;
  });
}

const readZoom = (win) => win.evaluate(() => {
  const row = [...document.querySelectorAll('.settings-row')].find((r) => (r.textContent || '').includes('界面缩放'));
  const control = document.querySelector('.zoom-control');
  const buttons = control ? [...control.querySelectorAll('button')] : [];
  const r = (el) => {
    if (!el) return null;
    const b = el.getBoundingClientRect();
    return { x: b.x, y: b.y, left: b.left, right: b.right, top: b.top, bottom: b.bottom, width: b.width, height: b.height, cx: b.left + b.width / 2, cy: b.top + b.height / 2 };
  };
  const rowRect = r(row);
  const controlRect = r(control);
  const svgs = buttons.filter((b) => b.querySelector('svg')).map((b) => {
    const svg = b.querySelector('svg');
    const sr = r(svg);
    const br = r(b);
    return { testid: b.getAttribute('data-testid'), svg: sr, button: br, centerDelta: Math.abs(sr.cy - br.cy), display: getComputedStyle(svg).display };
  });
  const content = document.querySelector('.settings-content');
  const inner = document.querySelector('.settings-content-inner');
  const page = document.querySelector('[data-testid="settings-page"]');
  const label = row ? row.querySelector('.settings-row-label') : null;
  const desc = row ? row.querySelector('.settings-row-desc') : null;
  const contentRect = r(content);
  const innerRect = r(inner);
  const pageRect = r(page);
  const labelRect = r(label);
  const descRect = r(desc);
  const labelBlockRect = labelRect && descRect ? (() => {
    const left = Math.min(labelRect.left, descRect.left);
    const right = Math.max(labelRect.right, descRect.right);
    const top = Math.min(labelRect.top, descRect.top);
    const bottom = Math.max(labelRect.bottom, descRect.bottom);
    return { left, right, top, bottom, width: right - left, height: bottom - top, cx: (left + right) / 2, cy: (top + bottom) / 2 };
  })() : null;
  const contentCs = content ? getComputedStyle(content) : null;
  const contentPaddingLeft = contentCs ? parseFloat(contentCs.paddingLeft) : 0;
  const contentPaddingTop = contentCs ? parseFloat(contentCs.paddingTop) : 0;
  const innerCs = inner ? getComputedStyle(inner) : null;
  return {
    rowRect,
    controlRect,
    contentRect,
    innerRect,
    pageRect,
    labelRect,
    descRect,
    labelBlockRect,
    contentPaddingLeft,
    contentPaddingTop,
    innerMarginLeft: innerCs ? parseFloat(innerCs.marginLeft) : null,
    innerLeftOffsetFromContent: innerRect && contentRect ? innerRect.left - contentRect.left : null,
    rowLeftOffsetFromPaddingEdge: rowRect && contentRect ? rowRect.left - (contentRect.left + contentPaddingLeft) : null,
    rowTopOffsetFromPage: rowRect && contentRect ? rowRect.top - contentRect.top : null,
    labelBlockCenterDelta: controlRect && labelBlockRect ? Math.abs(controlRect.cy - labelBlockRect.cy) : null,
    rowInTopLeft: !!(rowRect && contentRect && innerRect && innerWidth && innerHeight
      && innerRect.left - contentRect.left <= contentPaddingLeft + 1
      && rowRect.left - (contentRect.left + contentPaddingLeft) <= 2
      && rowRect.left <= innerWidth * 0.25
      && rowRect.top >= contentRect.top
      && rowRect.top - contentRect.top <= 140
      && rowRect.top <= innerHeight * 0.30
      && rowRect.bottom <= innerHeight),
    rowText: row ? row.innerText.replace(/\s+/g, ' ').trim() : '',
    controlRole: control ? control.getAttribute('role') : null,
    controlLabel: control ? control.getAttribute('aria-label') : null,
    controlCount: document.querySelectorAll('.zoom-control').length,
    buttons: buttons.map((b) => ({
      testid: b.getAttribute('data-testid'),
      text: b.innerText.trim(),
      active: b.getAttribute('data-active'),
      pressed: b.getAttribute('aria-pressed'),
      current: b.getAttribute('aria-current'),
      ariaLabel: b.getAttribute('aria-label'),
      title: b.getAttribute('title'),
      disabled: b.disabled,
      rect: r(b),
      color: getComputedStyle(b).color,
      background: getComputedStyle(b).backgroundColor,
      fontWeight: getComputedStyle(b).fontWeight,
      fontSize: getComputedStyle(b).fontSize,
      fontVariantNumeric: getComputedStyle(b).fontVariantNumeric,
      cursor: getComputedStyle(b).cursor,
      opacity: getComputedStyle(b).opacity,
    })),
    svgs,
    presetCount: document.querySelectorAll('[data-testid^="zoom-preset-"]').length,
    currentCount: document.querySelectorAll('[data-testid="zoom-current"]').length,
    currentEl: document.querySelector('[data-testid="zoom-current"]')?.innerText.trim() || null,
    stored: localStorage.getItem('seelelink-zoom'),
    firstGroupTitle: document.querySelector('[data-settings-panel="appearance"] .settings-group-title')?.textContent?.trim() || '',
    firstRowLabel: document.querySelector('[data-settings-panel="appearance"] .settings-row .settings-row-label')?.textContent?.trim() || '',
    themeGroupTitle: [...document.querySelectorAll('[data-settings-panel="appearance"] .settings-group-title')].map((e) => e.textContent.trim()),
    zoomRowBeforeTheme: (() => {
      const zr = row?.getBoundingClientRect();
      const tg = [...document.querySelectorAll('[data-settings-panel="appearance"] .settings-group-title')].find((e) => e.textContent.trim() === '设计主题');
      const tr = tg?.getBoundingClientRect();
      return !!(zr && tr && zr.bottom <= tr.top + 1);
    })(),
    rowInFirstScreen: !!(rowRect && rowRect.top >= 0 && rowRect.bottom <= innerHeight),
    rowInContentLeft: !!(rowRect && rowRect.left < innerWidth / 2),
    innerWidth,
    innerHeight,
    scrollWidth: document.documentElement.scrollWidth,
  };
});

function geometrySummary(s) {
  const btns = s.buttons;
  const control = s.controlRect;
  const row = s.rowRect;
  const heights = btns.map((b) => Math.round(b.rect.height * 10) / 10);
  const cySpread = Math.max(...btns.map((b) => b.rect.cy)) - Math.min(...btns.map((b) => b.rect.cy));
  const rowDelta = Math.abs(row.cy - control.cy);
  const btnVsControl = Math.max(...btns.map((b) => Math.abs(b.rect.cy - control.cy)));
  const svgDelta = Math.max(...s.svgs.map((x) => x.centerDelta));
  return { heights, cySpread, rowDelta, btnVsControl, svgDelta, controlHeight: control.height, rowHeight: row.height };
}

async function main() {
  let app;
  try {
    H.ensureDir(EVIDENCE_DIR);
    H.ensureDir(path.join(EVIDENCE_DIR, 'screenshots'));
    app = await H.launchApp({ name: 'zoom-control', config: SEED, evidenceDir: EVIDENCE_DIR });
    const { win } = app;

    // ── 1. Position / structure ────────────────────────────────────────────
    try {
      await H.goSettings(win, 'appearance');
      await win.evaluate(() => { const c = document.querySelector('.settings-content'); if (c) c.scrollTop = 0; });
      await H.sleep(250);
      const s = await readZoom(win);
      check('ZOOM-POSITION-FIRST-ROW',
        '外观首屏左上角：界面与布局第一行即界面缩放，位于设计主题之前，无需滚动',
        s.controlCount === 1 && s.firstGroupTitle === '界面与布局' && s.firstRowLabel === '界面缩放'
          && s.zoomRowBeforeTheme && s.rowInFirstScreen && s.rowInContentLeft
          && s.themeGroupTitle.indexOf('界面与布局') < s.themeGroupTitle.indexOf('设计主题'),
        { firstRow: '界面缩放', beforeTheme: true, firstScreen: true }, {
          firstGroupTitle: s.firstGroupTitle, firstRowLabel: s.firstRowLabel, themeGroupTitle: s.themeGroupTitle,
          zoomRowBeforeTheme: s.zoomRowBeforeTheme, rowInFirstScreen: s.rowInFirstScreen, rowInContentLeft: s.rowInContentLeft,
          row: s.rowRect, innerHeight: s.innerHeight,
        });
      const s768 = await (async () => { await setWindowSize(app, 1280, 768); await H.sleep(250); const r = await readZoom(win); await setWindowSize(app, 1400, 900); await H.sleep(250); return r; })();
      check('ZOOM-POSITION-1280x768', '1280×768 下界面缩放仍在首屏可见（左上角第一行）',
        s768.rowInFirstScreen && s768.rowInTopLeft && s768.zoomRowBeforeTheme,
        { rowInFirstScreen: true }, { row: s768.rowRect, innerHeight: s768.innerHeight });
      const topLeftSummary = (x) => ({
        rowInTopLeft: x.rowInTopLeft,
        innerWidth: x.innerWidth, innerHeight: x.innerHeight,
        contentRect: x.contentRect, innerRect: x.innerRect,
        rowRect: x.rowRect, controlRect: x.controlRect,
        contentPaddingLeft: x.contentPaddingLeft,
        innerMarginLeft: x.innerMarginLeft,
        innerLeftOffsetFromContent: x.innerLeftOffsetFromContent,
        rowLeftOffsetFromPaddingEdge: x.rowLeftOffsetFromPaddingEdge,
        rowTopOffsetFromPage: x.rowTopOffsetFromPage,
      });
      check('ZOOM-POSITION-TOPLEFT-BBOX',
        '外观内容列左对齐到内容区左上角（非 auto 居中）：1440×900 与 1280×768 下缩放行 bbox 相对窗口/内容区实测均位于左上角区域',
        s.rowInTopLeft && s768.rowInTopLeft
          && s.innerMarginLeft !== null && s.innerMarginLeft <= s.contentPaddingLeft + 1
          && s768.innerMarginLeft !== null && s768.innerMarginLeft <= s768.contentPaddingLeft + 1
          && s.rowLeftOffsetFromPaddingEdge !== null && s.rowLeftOffsetFromPaddingEdge <= 2
          && s768.rowLeftOffsetFromPaddingEdge !== null && s768.rowLeftOffsetFromPaddingEdge <= 2,
        { rowInTopLeft: true, innerLeftAligned: true, rowLeft: '<= 25% window width', rowTop: '<= 30% window height' },
        { at1440: topLeftSummary(s), at1280: topLeftSummary(s768) });

      const order = s.buttons.map((b) => b.testid || b.text);
      check('ZOOM-STRUCTURE-TESTIDS',
        '单一 .zoom-control：[−][90][100][125][150][+]；testid 保留，zoom-preset-* 恰好 4 项，预设值时无 zoom-current；无「当前 N%」重复文字',
        order.join(',') === 'zoom-minus,zoom-preset-90,zoom-preset-100,zoom-preset-125,zoom-preset-150,zoom-plus'
          && s.controlRole === 'group' && s.controlLabel === '界面缩放'
          && s.presetCount === 4 && s.currentCount === 0
          && s.rowText.includes('选择预设或 −/+ 微调（50–200%）')
          && !/当前\s*\d+%/.test(s.rowText)
          && s.buttons.find((b) => b.testid === 'zoom-minus').ariaLabel === '缩小 10%'
          && s.buttons.find((b) => b.testid === 'zoom-plus').ariaLabel === '放大 10%'
          && s.buttons.find((b) => b.testid === 'zoom-preset-100').active === 'true'
          && s.buttons.find((b) => b.testid === 'zoom-preset-100').pressed === 'true'
          && s.buttons.find((b) => b.testid === 'zoom-preset-90').title === '缩放到 90%',
        { order: 'minus, 4 presets, plus', presets: 4, current: 0 }, {
          order, role: s.controlRole, label: s.controlLabel, presetCount: s.presetCount, currentCount: s.currentCount,
          rowText: s.rowText, buttons: s.buttons.map((b) => ({ testid: b.testid, active: b.active, pressed: b.pressed, ariaLabel: b.ariaLabel, title: b.title })),
        });

      const g = geometrySummary(s);
      check('ZOOM-GEOMETRY-CENTERING',
        '缩放条 34px 外框 / 28px 内项；所有子项与 svg 垂直居中（偏差 ≤1px），行中心与控件中心一致',
        Math.abs(g.controlHeight - 34) <= 0.6 && g.heights.every((h) => Math.abs(h - 28) <= 0.6)
          && g.cySpread <= 1 && g.rowDelta <= 1 && g.btnVsControl <= 1 && g.svgDelta <= 1
          && s.svgs.every((x) => x.display === 'block')
          && s.buttons.every((b) => b.fontSize === '11.5px' && b.fontVariantNumeric === 'tabular-nums'),
        { controlHeight: 34, itemHeight: 28, cySpread: '<=1', svgDelta: '<=1' }, {
          ...g, svgs: s.svgs.map((x) => ({ testid: x.testid, centerDelta: x.centerDelta, display: x.display })),
          fontSizes: [...new Set(s.buttons.map((b) => b.fontSize))],
        });
      check('ZOOM-ALIGN-LABEL-CENTERING',
        '缩放条与左侧标签块垂直居中：控件中心 vs 标签块中心 ≤1px、控件中心 vs 行中心 ≤1px、按钮/svg 同心 ≤1px',
        g.controlHeight === 34 && Math.abs(g.btnVsControl) <= 1 && g.svgDelta <= 1
          && s.labelBlockCenterDelta !== null && s.labelBlockCenterDelta <= 1
          && Math.abs(g.rowDelta) <= 1
          && s.labelBlockRect && s.controlRect
          && s.controlRect.top >= s.labelBlockRect.top - 2 && s.controlRect.bottom <= s.labelBlockRect.bottom + 2,
        { labelBlockCenterDelta: '<=1', rowDelta: '<=1', btnVsControl: '<=1', svgDelta: '<=1' },
        { labelBlockCenterDelta: s.labelBlockCenterDelta, rowDelta: g.rowDelta, btnVsControl: g.btnVsControl, svgDelta: g.svgDelta, control: s.controlRect, labelBlock: s.labelBlockRect, row: s.rowRect });
      await app.shot('zoom-100-dark');
    } catch (e) {
      rec.record('SEC-A-FATAL', 'position/structure/geometry', 'FAIL', 'no exception', e.stack || e.message);
    }

    // ── 2. Custom value + insertion order + click behavior ───────────────
    try {
      await win.click('[data-testid="zoom-preset-100"]');
      await H.sleep(200);
      await win.click('[data-testid="zoom-plus"]');
      await H.sleep(450);
      const s110 = await readZoom(win);
      const order110 = s110.buttons.map((b) => b.testid || b.text);
      check('ZOOM-CUSTOM-110',
        '100% 点 + → 110%：自定义项 zoom-current 插入 100 与 125 之间，data-active/aria-current，预设仍 4 项',
        s110.stored === '110' && s110.currentCount === 1 && s110.currentEl === '110%'
          && order110.join(',') === 'zoom-minus,zoom-preset-90,zoom-preset-100,zoom-current,zoom-preset-125,zoom-preset-150,zoom-plus'
          && s110.presetCount === 4
          && s110.buttons.find((b) => b.testid === 'zoom-current').active === 'true'
          && s110.buttons.find((b) => b.testid === 'zoom-current').current === 'true'
          && s110.buttons.find((b) => b.testid === 'zoom-current').title === '当前缩放'
          && s110.buttons.find((b) => b.testid === 'zoom-current').ariaLabel === '当前缩放 110%',
        { stored: '110', current: '110%', order: '90,100,current,125,150', presets: 4 },
        { stored: s110.stored, currentCount: s110.currentCount, currentEl: s110.currentEl, order110, currentBtn: s110.buttons.find((b) => b.testid === 'zoom-current') });
      await app.shot('zoom-110-dark');

      await win.click('[data-testid="zoom-preset-125"]');
      await H.sleep(450);
      const z125 = { stored: await win.evaluate(() => localStorage.getItem('seelelink-zoom')), factor: await zoomFactor(app), s: await readZoom(win) };
      await win.click('[data-testid="zoom-plus"]');
      await H.sleep(450);
      const s135 = await readZoom(win);
      const order135 = s135.buttons.map((b) => b.testid || b.text);
      check('ZOOM-ACCEPTANCE-CLICKS',
        'zoom-preset-125 → 125%；再 zoom-plus → 135%（自定义项位于 125 与 150 之间）；zoom-preset-100 → 100% 无自定义项',
        z125.stored === '125' && Math.abs(z125.factor - 1.25) < 0.02
          && s135.stored === '135' && s135.currentEl === '135%'
          && order135.join(',') === 'zoom-minus,zoom-preset-90,zoom-preset-100,zoom-preset-125,zoom-current,zoom-preset-150,zoom-plus'
          && s135.buttons.find((b) => b.testid === 'zoom-preset-125').active === 'false'
          && s135.buttons.find((b) => b.testid === 'zoom-current').active === 'true',
        { z125: 1.25, z135: '135%', order: '125,current,150' },
        { z125: { stored: z125.stored, factor: z125.factor }, s135: { stored: s135.stored, currentEl: s135.currentEl, order135 } });
      await win.click('[data-testid="zoom-preset-100"]');
      await H.sleep(400);
      const s100 = await readZoom(win);
      check('ZOOM-RESET-PRESET',
        '点击 zoom-preset-100 → 100%，自定义项消失，预设 100 高亮',
        s100.stored === '100' && s100.currentCount === 0 && s100.presetCount === 4
          && s100.buttons.find((b) => b.testid === 'zoom-preset-100').active === 'true',
        { stored: '100', currentCount: 0 }, { stored: s100.stored, currentCount: s100.currentCount });
    } catch (e) {
      rec.record('SEC-B-FATAL', 'custom value & clicks', 'FAIL', 'no exception', e.stack || e.message);
    }

    // ── 3. Bounds 50 / 200 + disabled + tooltips ─────────────────────────
    try {
      for (let i = 0; i < 5; i++) { await win.click('[data-testid="zoom-minus"]'); await H.sleep(110); }
      await H.sleep(350);
      const s50 = await readZoom(win);
      const minus50 = s50.buttons.find((b) => b.testid === 'zoom-minus');
      const plus50 = s50.buttons.find((b) => b.testid === 'zoom-plus');
      const order50 = s50.buttons.map((b) => b.testid || b.text);
      await win.evaluate(() => document.querySelector('[data-testid="zoom-minus"]').click());
      await H.sleep(200);
      const afterDisabledMinus = await win.evaluate(() => localStorage.getItem('seelelink-zoom'));
      check('ZOOM-BOUNDS-MIN',
        '到 50%：− 禁用（disabled / opacity .4 / not-allowed / title 已是最小 50%），禁用态点击不改变缩放；自定义项 50 排最前',
        s50.stored === '50' && minus50.disabled === true && plus50.disabled === false
          && minus50.title === '已是最小 50%' && minus50.opacity === '0.4' && minus50.cursor === 'not-allowed'
          && afterDisabledMinus === '50'
          && s50.currentEl === '50%' && order50.join(',') === 'zoom-minus,zoom-current,zoom-preset-90,zoom-preset-100,zoom-preset-125,zoom-preset-150,zoom-plus',
        { zoom: '50', minusDisabled: true, currentFirst: true },
        { stored: s50.stored, minus: { disabled: minus50.disabled, title: minus50.title, opacity: minus50.opacity, cursor: minus50.cursor }, plus: { disabled: plus50.disabled }, order50, afterDisabledMinus });
      await app.shot('zoom-50-dark');

      for (let i = 0; i < 15; i++) { await win.click('[data-testid="zoom-plus"]'); await H.sleep(100); }
      await H.sleep(350);
      const s200 = await readZoom(win);
      const minus200 = s200.buttons.find((b) => b.testid === 'zoom-minus');
      const plus200 = s200.buttons.find((b) => b.testid === 'zoom-plus');
      const order200 = s200.buttons.map((b) => b.testid || b.text);
      await win.evaluate(() => document.querySelector('[data-testid="zoom-plus"]').click());
      await H.sleep(200);
      const afterDisabledPlus = await win.evaluate(() => localStorage.getItem('seelelink-zoom'));
      check('ZOOM-BOUNDS-MAX',
        '到 200%：+ 禁用（disabled / opacity .4 / not-allowed / title 已是最大 200%），禁用态点击不改变缩放；自定义项 200 排最后',
        s200.stored === '200' && plus200.disabled === true && minus200.disabled === false
          && plus200.title === '已是最大 200%' && plus200.opacity === '0.4' && plus200.cursor === 'not-allowed'
          && afterDisabledPlus === '200'
          && s200.currentEl === '200%' && order200.join(',') === 'zoom-minus,zoom-preset-90,zoom-preset-100,zoom-preset-125,zoom-preset-150,zoom-current,zoom-plus',
        { zoom: '200', plusDisabled: true, currentLast: true },
        { stored: s200.stored, plus: { disabled: plus200.disabled, title: plus200.title, opacity: plus200.opacity, cursor: plus200.cursor }, minus: { disabled: minus200.disabled }, order200, afterDisabledPlus });
      await app.shot('zoom-200-dark');
      await win.click('[data-testid="zoom-preset-100"]');
      await H.sleep(450);
    } catch (e) {
      rec.record('SEC-C-FATAL', 'zoom bounds', 'FAIL', 'no exception', e.stack || e.message);
    }

    // ── 4. Keyboard + focus ring ──────────────────────────────────────────
    try {
      await win.click('[data-testid="zoom-preset-100"]');
      await H.sleep(250);
      // Explicit focus: in the hidden/offscreen harness a mouse click can land
      // while the window is unfocused, leaving activeElement on body; focusing
      // the button first makes the Tab-order assertion deterministic.
      await win.focus('[data-testid="zoom-preset-100"]');
      await win.keyboard.press('Tab');
      await H.sleep(150);
      const focus1 = await win.evaluate(() => {
        const el = document.activeElement;
        const cs = el ? getComputedStyle(el) : null;
        return { testid: el?.getAttribute('data-testid') || '', outlineWidth: cs?.outlineWidth || '', outlineStyle: cs?.outlineStyle || '', outlineOffset: cs?.outlineOffset || '', outlineColor: cs?.outlineColor || '' };
      });
      await win.keyboard.press('Enter');
      await H.sleep(350);
      const afterEnter = await win.evaluate(() => ({ stored: localStorage.getItem('seelelink-zoom'), active: document.querySelector('[data-testid="zoom-preset-125"]')?.getAttribute('data-active') }));
      // Re-focus a stable preset (native zoom change can reset focus), then
      // walk the Tab order to + without activating anything.
      await win.click('[data-testid="zoom-preset-100"]');
      await H.sleep(700);
      await win.click('[data-testid="zoom-preset-100"]');
      await H.sleep(150);
      const tabOrder = [];
      for (let i = 0; i < 3; i++) {
        await win.keyboard.press('Tab');
        await H.sleep(120);
        tabOrder.push(await win.evaluate(() => document.activeElement?.getAttribute('data-testid') || document.activeElement?.tagName || ''));
      }
      const focusPlus = tabOrder[tabOrder.length - 1];
      await win.keyboard.press('Space');
      await H.sleep(350);
      const afterSpace = await win.evaluate(() => ({
        stored: localStorage.getItem('seelelink-zoom'),
        current: document.querySelector('[data-testid="zoom-current"]')?.textContent?.trim() || null,
      }));
      // custom current item is focusable and sits between 100 and 125 in Tab order
      await win.click('[data-testid="zoom-current"]');
      await H.sleep(150);
      const currentFocus = await win.evaluate(() => document.activeElement?.getAttribute('data-testid') || '');
      await win.keyboard.press('Tab');
      await H.sleep(120);
      const afterCurrentTab = await win.evaluate(() => document.activeElement?.getAttribute('data-testid') || '');
      // minus is reachable backwards from the first preset
      await win.click('[data-testid="zoom-preset-100"]');
      await H.sleep(700);
      await win.click('[data-testid="zoom-preset-100"]');
      await H.sleep(150);
      await win.keyboard.press('Shift+Tab');
      await H.sleep(120);
      await win.keyboard.press('Shift+Tab');
      await H.sleep(120);
      const focusMinus = await win.evaluate(() => document.activeElement?.getAttribute('data-testid') || '');
      check('ZOOM-KEYBOARD',
        '键盘：Tab 依次到达 −/预设/自定义项/+，焦点环 2px primary + 1px offset，Enter/Space 触发',
        focus1.testid === 'zoom-preset-125' && focus1.outlineWidth === '2px' && focus1.outlineStyle === 'solid' && focus1.outlineOffset === '1px'
          && afterEnter.stored === '125' && afterEnter.active === 'true'
          && tabOrder.join(',') === 'zoom-preset-125,zoom-preset-150,zoom-plus'
          && focusPlus === 'zoom-plus' && afterSpace.stored === '110' && afterSpace.current === '110%'
          && focusMinus === 'zoom-minus' && currentFocus === 'zoom-current' && afterCurrentTab === 'zoom-preset-125',
        { focus: 'zoom-preset-125', outline: '2px solid + 1px offset', enter: '125', tabOrder: '125,150,plus', space: '110', shiftTab: 'zoom-minus', currentTab: 'current -> 125' },
        { focus1, afterEnter, tabOrder, focusPlus, afterSpace, focusMinus, currentFocus, afterCurrentTab });
      await win.click('[data-testid="zoom-preset-100"]');
      await H.sleep(400);
    } catch (e) {
      rec.record('SEC-D-FATAL', 'keyboard', 'FAIL', 'no exception', e.stack || e.message);
    }

    // ── 5. Dark / light / legacy theme tokens + hover ────────────────────
    try {
      const measureTheme = () => win.evaluate(() => {
        const probe = document.createElement('div');
        probe.style.cssText = 'position:absolute;width:0;height:0;visibility:hidden';
        document.body.appendChild(probe);
        const token = (name) => { probe.style.color = `var(${name})`; return getComputedStyle(probe).color; };
        probe.style.borderTopLeftRadius = 'var(--radius-md)';
        const radiusMd = getComputedStyle(probe).borderTopLeftRadius;
        const tokens = {
          bg: token('--bg'), border: token('--border'), primary: token('--primary'),
          primarySubtle: token('--primary-subtle'), textSecondary: token('--text-secondary'),
          text: token('--text'), radiusMd,
        };
        probe.remove();
        const control = document.querySelector('.zoom-control');
        const activeBtn = document.querySelector('.zoom-control .zoom-preset[data-active="true"]');
        const inactiveBtn = [...document.querySelectorAll('.zoom-control .zoom-preset')].find((b) => b.getAttribute('data-active') !== 'true');
        const cs = getComputedStyle(control);
        const as = getComputedStyle(activeBtn);
        const parse = (s) => { const m = s.match(/rgba?\(([^)]+)\)/); if (!m) return null; const p = m[1].split(',').map((x) => parseFloat(x)); return { r: p[0], g: p[1], b: p[2], a: p[3] === undefined ? 1 : p[3] }; };
        const blend = (fg, bg) => ({ r: fg.r * fg.a + bg.r * (1 - fg.a), g: fg.g * fg.a + bg.g * (1 - fg.a), b: fg.b * fg.a + bg.b * (1 - fg.a), a: 1 });
        const lum = (c) => {
          const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); };
          return 0.2126 * f(c.r) + 0.7152 * f(c.g) + 0.0722 * f(c.b);
        };
        const contrast = (a, b) => { const l1 = lum(a), l2 = lum(b); return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05); };
        const ctrlBg = parse(cs.backgroundColor);
        const activeFg = parse(as.color);
        const activeBg = blend(parse(as.backgroundColor), ctrlBg);
        return {
          designTheme: document.documentElement.getAttribute('data-design-theme'),
          tokens,
          controlBg: cs.backgroundColor,
          controlBorder: cs.borderTopColor,
          controlRadius: cs.borderRadius,
          activeColor: as.color,
          activeBg: as.backgroundColor,
          activeWeight: as.fontWeight,
          activeShadow: as.boxShadow,
          inactiveColor: getComputedStyle(inactiveBtn).color,
          contrastActive: contrast(activeFg, activeBg),
          contrastInactive: contrast(parse(getComputedStyle(inactiveBtn).color), ctrlBg),
        };
      });
      const dark = await measureTheme();
      await win.click('[data-testid="settings-theme-atelier-light"]');
      await H.sleep(450);
      const light = await measureTheme();
      await app.shot('zoom-100-light');
      await win.click('[data-testid="settings-theme-atelier"]');
      await H.sleep(450);
      const legacy = await (async () => {
        const btn = win.locator('[data-testid="settings-theme-linear"]');
        if (await btn.count()) { await btn.click(); await H.sleep(450); }
        const m = await measureTheme();
        await win.click('[data-testid="theme-reset-default"]');
        await H.sleep(450);
        return m;
      })();
      const tokenDriven = (m) => m.controlBg === m.tokens.bg && m.controlBorder === m.tokens.border
        && m.activeColor === m.tokens.primary && m.controlRadius === m.tokens.radiusMd
        && m.activeWeight === '600' && /inset/.test(m.activeShadow);
      check('ZOOM-THEME-TOKENS',
        '深色 Atelier 曜石 / 浅色 Atelier 月白 / 旧主题：控件全部走 CSS 变量自动适配；Atelier 选中态 ≥4.5、未选中深色 ≥7/浅色 ≥4.5',
        dark.designTheme === 'atelier' && light.designTheme === 'atelier-light'
          && tokenDriven(dark) && tokenDriven(light) && tokenDriven(legacy)
          && dark.tokens.bg !== light.tokens.bg && dark.tokens.primary !== light.tokens.primary
          && legacy.designTheme !== 'atelier' && legacy.designTheme !== 'atelier-light'
          && dark.contrastActive >= 4.5 && light.contrastActive >= 4.5
          && dark.contrastInactive >= 7 && light.contrastInactive >= 4.5,
        { themes: ['atelier', 'atelier-light', 'legacy'], tokenDriven: true, contrastActive: '>=4.5', contrastInactiveDark: '>=7' },
        { dark: { designTheme: dark.designTheme, tokens: dark.tokens, contrastActive: dark.contrastActive, contrastInactive: dark.contrastInactive, activeColor: dark.activeColor, controlBg: dark.controlBg },
          light: { designTheme: light.designTheme, tokens: light.tokens, contrastActive: light.contrastActive, contrastInactive: light.contrastInactive, activeColor: light.activeColor, controlBg: light.controlBg },
          legacy: { designTheme: legacy.designTheme, tokenDriven: tokenDriven(legacy), contrastActive: legacy.contrastActive, contrastInactive: legacy.contrastInactive, tokens: legacy.tokens, controlRadius: legacy.controlRadius } });

      // hover feedback on an inactive preset
      const baseBg = await win.evaluate(() => getComputedStyle(document.querySelector('[data-testid="zoom-preset-125"]')).backgroundColor);
      await win.hover('[data-testid="zoom-preset-125"]');
      await H.sleep(200);
      const hoverState = await win.evaluate(() => {
        const el = document.querySelector('[data-testid="zoom-preset-125"]');
        const probe = document.createElement('div');
        probe.style.cssText = 'position:absolute;width:0;height:0;visibility:hidden;background:var(--bg-hover)';
        document.body.appendChild(probe);
        const expected = getComputedStyle(probe).backgroundColor;
        probe.remove();
        return { hoverBg: getComputedStyle(el).backgroundColor, expectedHover: expected, hoverColor: getComputedStyle(el).color };
      });
      check('ZOOM-HOVER', '预设项 hover 使用 var(--bg-hover) 背景反馈',
        hoverState.hoverBg !== baseBg && hoverState.hoverBg === hoverState.expectedHover,
        { hoverBg: 'var(--bg-hover)' }, { baseBg, ...hoverState });
      await win.mouse.move(5, 5);
      await H.sleep(150);
    } catch (e) {
      rec.record('SEC-E-FATAL', 'themes', 'FAIL', 'no exception', e.stack || e.message);
    }

    // ── 6. 100 / 125 / 150: no overflow, no wrapping ─────────────────────
    try {
      const results = {};
      for (const target of [100, 125, 150]) {
        await win.click(`[data-testid="zoom-preset-${target}"]`);
        await H.sleep(700);
        const s = await readZoom(win);
        const g = geometrySummary(s);
        const withinViewport = s.controlRect.right <= s.innerWidth + 1 && s.controlRect.left >= -1;
        const withinRow = s.controlRect.left >= s.rowRect.left - 1 && s.controlRect.right <= s.rowRect.right + 1;
        const noOverflow = s.scrollWidth <= s.innerWidth + 1;
        const fitsControl = s.buttons.every((b) => b.rect.left >= s.controlRect.left - 1 && b.rect.right <= s.controlRect.right + 1);
        results[target] = {
          factor: await zoomFactor(app), innerWidth: s.innerWidth, scrollWidth: s.scrollWidth,
          control: s.controlRect, row: s.rowRect, rowInFirstScreen: s.rowInFirstScreen,
          heights: g.heights, cySpread: g.cySpread, withinViewport, withinRow, noOverflow, fitsControl,
          presetCount: s.presetCount,
        };
        await app.shot(`zoom-${target}`);
      }
      check('ZOOM-NO-OVERFLOW-100-125-150',
        '100% / 125% / 150%：缩放条不溢出（视口/行/容器内），不换行错位，行仍在首屏',
        [100, 125, 150].every((z) => {
          const r = results[z];
          return Math.abs(r.factor - z / 100) < 0.02 && r.withinViewport && r.withinRow && r.noOverflow && r.fitsControl
            && r.cySpread <= 1 && r.heights.every((h) => Math.abs(h - 28) <= 0.6) && r.rowInFirstScreen && r.presetCount === 4;
        }),
        { zooms: [100, 125, 150], noOverflow: true, noWrap: true }, results);
      await win.click('[data-testid="zoom-preset-100"]');
      await H.sleep(500);
    } catch (e) {
      rec.record('SEC-F-FATAL', 'overflow sweep', 'FAIL', 'no exception', e.stack || e.message);
    }

    // ── 7. Classic layout parity ─────────────────────────────────────────
    try {
      await H.goSettings(win, 'appearance');
      await win.locator('[data-testid="layout-preset-select"]').selectOption('classic');
      await H.sleep(700);
      const classic = await readZoom(win);
      const classicGeometry = classic.controlRect ? geometrySummary(classic) : null;
      check('ZOOM-CLASSIC-PARITY',
        '经典布局下界面缩放仍在设置→外观首屏左上角第一行，控件结构/居中一致',
        classic.controlCount === 1 && classic.firstRowLabel === '界面缩放' && classic.rowInFirstScreen && classic.rowInTopLeft
          && classic.zoomRowBeforeTheme && classic.presetCount === 4
          && classicGeometry && classicGeometry.cySpread <= 1 && classicGeometry.svgDelta <= 1,
        { layout: 'classic', firstRow: '界面缩放', geometry: true },
        { controlCount: classic.controlCount, firstRowLabel: classic.firstRowLabel, rowInFirstScreen: classic.rowInFirstScreen, rowInTopLeft: classic.rowInTopLeft, innerMarginLeft: classic.innerMarginLeft, rowLeftOffsetFromPaddingEdge: classic.rowLeftOffsetFromPaddingEdge, presetCount: classic.presetCount, geometry: classicGeometry, row: classic.rowRect });
      await app.shot('zoom-100-classic');
      await win.locator('[data-testid="layout-preset-select"]').selectOption('omni');
      await H.sleep(600);
    } catch (e) {
      rec.record('SEC-G-FATAL', 'classic layout', 'FAIL', 'no exception', e.stack || e.message);
    }

    const realErrors = app.errors().filter((e) => !/spawn adb ENOENT|spawn ssh ENOENT/.test(e));
    check('ZOOM-NO-PAGE-ERRORS', '缩放条测试全程无 renderer pageerror / console error', realErrors.length === 0, [], realErrors.slice(0, 8));
  } catch (e) {
    rec.record('SUITE-FATAL', 'zoom-control suite harness', 'FAIL', 'no exception', e.stack || e.message);
  } finally {
    let cleanup = null;
    if (app) {
      try { cleanup = await app.cleanup(); } catch (e) { cleanup = { error: e.message }; }
      const okCleanup = cleanup && Array.isArray(cleanup.residual) && cleanup.residual.length === 0 && cleanup.runDirRemoved === true && Array.isArray(cleanup.securityAfter) && cleanup.securityAfter.length === 0;
      const hiddenOk = !!(cleanup && cleanup.hiddenState && cleanup.hiddenState.dockVisible === false
        && Array.isArray(cleanup.hiddenState.windows)
        && cleanup.hiddenState.windows.every((w) => w.visible === false && w.focused === false && w.focusable === false));
      check('ZOOM-CLEANUP', '无残留 Electron/harness 进程或 SecurityAgent；临时 runDir 已删除；隐藏窗口全程未显示/未聚焦（dock 隐藏）',
        okCleanup && hiddenOk,
        { residual: [], runDirRemoved: true, securityAgent: [], windowsHidden: true }, cleanup);
      if (cleanup && cleanup.frontAfter !== cleanup.frontBefore) {
        rec.observe('OBS-FRONT-SHARED-MACHINE', 'zoom-control cleanup',
          `frontmost app changed ${cleanup.frontBefore} -> ${cleanup.frontAfter} during cleanup; concurrent workers were running Electron/Chrome on this shared host (hiddenState confirms this app's windows stayed hidden/unfocused).`, 'INFO');
      }
    }
    const summary = rec.writeSummary(app ? app.errors() : [], cleanup);
    console.log(`\n[zoom-control] ${summary.totals.passed} passed, ${summary.totals.failed} failed, ${summary.totals.skipped} skipped (total ${summary.totals.total}) — evidence: ${EVIDENCE_DIR}`);
    process.exit(summary.totals.failed > 0 ? 1 : 0);
  }
}

main().catch((e) => { console.error('FATAL', e.stack || e); process.exit(1); });
