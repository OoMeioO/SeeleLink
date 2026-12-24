#!/usr/bin/env node
'use strict';
/**
 * ux-m1-m5.e2e.cjs — hidden/offscreen verification for UX review M-1..M-5.
 * Run: node tests/electron/support/hidden/run-hidden.cjs tests/electron/ux-m1-m5.e2e.cjs
 */
const path = require('path');
const fs = require('fs');
const { launchHidden } = require('./support/hidden/hidden-harness.cjs');

const SHOT_DIR = process.env.UX_M1_M5_SHOT_DIR || '';
const CONFIG = {
  settings: {
    ui: { zoom: 100, layoutPreset: 'omni' },
    webBridge: { enabled: true, host: '127.0.0.1', port: 9382, allowRemote: false, tokenUnavailable: true },
    controlApi: { enabled: false, host: '127.0.0.1', port: 9380 },
    mcpApi: { enabled: false, host: '127.0.0.1', port: 9381 },
  },
  connections: [
    { id: 'ux-ssh', name: '失败 SSH', type: 'ssh', host: '127.0.0.1', port: '1', username: 'tester', password: '' },
    { id: 'ux-ws', name: '失败 WS', type: 'websocket', url: 'ws://127.0.0.1:9' },
    { id: 'ux-ftp', name: '失败 FTP', type: 'ftp', host: '127.0.0.1', port: '2121', username: 'anonymous', password: '' },
    { id: 'ux-serial', name: '调试串口', type: 'serial', serialPort: '/dev/cu.seelelink-fake0', baudRate: '115200' },
  ],
};

const checks = [];
function check(id, ok, detail) {
  checks.push({ id, ok: !!ok, detail });
  console.log(`[${ok ? 'PASS' : 'FAIL'}] ${id}${ok ? '' : ' :: ' + JSON.stringify(detail)}`);
}
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

async function shot(win, name) {
  if (!SHOT_DIR) return;
  try { await win.screenshot({ path: path.join(SHOT_DIR, name) }); } catch { /* ignore */ }
}

async function ensureDomain(win, id) {
  if (!(await win.locator('[data-testid="domain-rail"]').count()) || !(await win.locator('[data-testid="domain-rail"]').first().isVisible())) {
    const viewName = win.locator('[data-testid="global-view-name"]');
    if (await viewName.count()) {
      await viewName.click();
      await win.locator('[data-testid="home-page"]').waitFor({ state: 'visible', timeout: 6000 }).catch(() => {});
      await sleep(250);
    }
  }
  const cur = await win.evaluate(() => {
    const panel = document.querySelector('[data-testid="domain-panel"]');
    return {
      panel: panel?.getAttribute('data-domain-panel') || '',
      visible: !!panel && panel.getBoundingClientRect().width > 0,
    };
  });
  if (cur.panel === id && cur.visible) return;
  await win.locator(`[data-testid="domain-rail-${id}"]`).click();
  await win.locator(`[data-testid="domain-panel"][data-domain-panel="${id}"]`).waitFor({ state: 'visible', timeout: 8000 });
  await sleep(250);
}

async function main() {
  const session = await launchHidden({ config: CONFIG, fakeSerialPorts: ['/dev/cu.seelelink-fake0', '/dev/cu.seelelink-fake1'] });
  const { win } = session;
  try {
    // ── M-1: SSH / WS / FTP connect failure must not show 已连接 ──────────
    await ensureDomain(win, 'terminal');
    await win.locator('[data-lib-item="ux-ssh"]').click();
    await win.locator('[data-testid="terminal-error-block"]').waitFor({ state: 'visible', timeout: 12000 });
    await sleep(350);
    const sshState = await win.evaluate(() => {
      const pane = document.querySelector('[data-testid="pane-header"]');
      const chip = pane?.querySelector('[data-pane-status]');
      const statusBar = document.querySelector('[data-testid="omni-status-bar"]')?.innerText || '';
      const tab = [...document.querySelectorAll('[data-testid="session-tabs"] [data-session-tab]')].find(e => (e.textContent || '').includes('失败 SSH'));
      return {
        paneStatus: chip?.getAttribute('data-pane-status') || '',
        paneText: pane?.innerText?.replace(/\n/g, ' | ') || '',
        errorText: document.querySelector('[data-testid="terminal-error-message"]')?.textContent || '',
        retry: !!document.querySelector('[data-testid="terminal-error-retry"]'),
        edit: !!document.querySelector('[data-testid="terminal-error-edit"]'),
        tabTitle: tab?.getAttribute('title') || '',
        statusBar,
      };
    });
    check('M1-SSH-FAIL', sshState.paneStatus === 'error' && sshState.errorText.includes('连接被拒绝') && sshState.retry && sshState.edit
      && !sshState.paneText.includes('已连接') && !sshState.statusBar.includes('已连接'), sshState);
    await shot(win, 'm1-ssh-fail.png');

    // open WS failure
    await ensureDomain(win, 'terminal');
    await win.locator('[data-lib-item="ux-ws"]').click();
    await win.waitForFunction(() => {
      const panes = [...document.querySelectorAll('[data-testid="pane-header"]')];
      const active = panes.find(p => p.getAttribute('data-pane-active') === 'true');
      const chip = active?.querySelector('[data-pane-status]');
      return chip && chip.getAttribute('data-pane-status') === 'error';
    }, null, { timeout: 12000 }).catch(() => {});
    await sleep(300);
    const wsState = await win.evaluate(() => {
      const active = [...document.querySelectorAll('[data-testid="pane-header"]')].find(p => p.getAttribute('data-pane-active') === 'true');
      const chip = active?.querySelector('[data-pane-status]');
      const block = active?.closest('[data-testid="session-area"]')?.querySelector('[data-testid="terminal-error-block"]');
      return {
        paneStatus: chip?.getAttribute('data-pane-status') || '',
        paneText: active?.innerText?.replace(/\n/g, ' | ') || '',
        errorText: block?.querySelector('[data-testid="terminal-error-message"]')?.textContent || '',
        statusBar: document.querySelector('[data-testid="omni-status-bar"]')?.innerText || '',
      };
    });
    check('M1-WS-FAIL', wsState.paneStatus === 'error' && !wsState.paneText.includes('已连接') && !wsState.statusBar.includes('已连接'), wsState);

    // open FTP failure
    await ensureDomain(win, 'ftp');
    await win.locator('[data-lib-item="ux-ftp"]').click();
    await win.locator('[data-testid="ftp-error"]').waitFor({ state: 'visible', timeout: 12000 });
    await sleep(500);
    const ftpState = await win.evaluate(() => {
      const pane = document.querySelector('[data-testid="pane-header"]');
      const chip = pane?.querySelector('[data-pane-status]');
      const err = document.querySelector('[data-testid="ftp-error"]');
      const jump = document.querySelector('[data-testid="ftp-jump"]');
      const jr = jump?.getBoundingClientRect();
      return {
        paneStatus: chip?.getAttribute('data-pane-status') || '',
        paneText: pane?.innerText?.replace(/\n/g, ' | ') || '',
        statusBar: document.querySelector('[data-testid="omni-status-bar"]')?.innerText || '',
        errorMessage: document.querySelector('[data-testid="ftp-error-message"]')?.textContent || '',
        errorVisibleText: err?.innerText || '',
        hasDetail: !!document.querySelector('[data-testid="ftp-error-detail"]'),
        detailText: document.querySelector('[data-testid="ftp-error-detail"] code')?.textContent || '',
        jumpWhiteSpace: jump ? getComputedStyle(jump).whiteSpace : '',
        jumpRect: jr ? { w: Math.round(jr.width), h: Math.round(jr.height) } : null,
      };
    });
    check('M1-FTP-FAIL', ftpState.paneStatus === 'error' && !ftpState.paneText.includes('已连接') && !ftpState.statusBar.includes('已连接'), ftpState);
    check('M5-FTP-ERROR-COPY', ftpState.errorMessage.includes('无法连接 127.0.0.1:2121') && ftpState.errorMessage.includes('连接被拒绝')
      && ftpState.errorMessage.includes('FTP 服务') && !ftpState.errorMessage.includes('control socket'), ftpState);
    check('M5-FTP-ERROR-DETAIL', ftpState.hasDetail && ftpState.detailText.includes('ECONNREFUSED') && ftpState.detailText.includes('control socket'), ftpState);
    check('M5-FTP-JUMP-NOWRAP', ftpState.jumpWhiteSpace === 'nowrap' && ftpState.jumpRect && ftpState.jumpRect.w >= 40 && ftpState.jumpRect.h <= 32, ftpState);
    await shot(win, 'm5-ftp-fail.png');

    // ── M-2: English selection shows in-development note ─────────────────
    await win.locator('[data-testid="global-settings-button"]').click();
    await win.locator('[data-testid="settings-page"]').waitFor({ state: 'visible', timeout: 8000 });
    await win.locator('[data-testid="settings-nav-appearance"]').click();
    await win.locator('[data-settings-panel="appearance"]').waitFor({ state: 'visible', timeout: 5000 });
    const enLabel = await win.locator('[data-testid="ui-language-select"] option[value="en-US"]').textContent();
    await win.locator('[data-testid="ui-language-select"]').selectOption('en-US');
    await sleep(250);
    const langState = await win.evaluate(() => ({
      note: document.querySelector('[data-testid="ui-language-note"]')?.textContent || '',
      noteColor: document.querySelector('[data-testid="ui-language-note"]') ? getComputedStyle(document.querySelector('[data-testid="ui-language-note"]')).color : '',
      stored: localStorage.getItem('seelelink-ui-language'),
    }));
    check('M2-LANGUAGE-NOTE', /开发中/.test(enLabel || '') && langState.note.includes('仍为简体中文') && langState.stored === 'en-US', { enLabel, ...langState });
    await shot(win, 'm2-language.png');

    // ── M-3: WebBridge localized error + unified card + collapsed note ───
    await win.locator('[data-testid="settings-nav-integrations"]').click();
    await win.locator('[data-settings-panel="integrations"]').waitFor({ state: 'visible', timeout: 5000 });
    await win.locator('[data-testid="webbridge-error"]').waitFor({ state: 'visible', timeout: 8000 });
    await sleep(300);
    const wbState = await win.evaluate(() => {
      const card = document.querySelector('[data-testid="service-card-web-bridge-inner"]');
      const err = document.querySelector('[data-testid="webbridge-error"]');
      const reset = document.querySelector('[data-testid="webbridge-token-regenerate"]');
      const note = document.querySelector('[data-testid="integrations-security-note"]');
      return {
        serviceCard: card?.className || '',
        hasHead: !!card?.querySelector('.service-card-head'),
        hasDot: !!card?.querySelector('.service-card-head .status-dot'),
        checkbox: !!card?.querySelector('input[data-testid="webbridge-enabled"][type="checkbox"]'),
        toggleText: document.querySelector('[data-testid="webbridge-toggle"]')?.textContent || '',
        health: document.querySelector('[data-testid="webbridge-health"]')?.textContent || '',
        errorText: err?.innerText || '',
        resetBorder: reset ? getComputedStyle(reset).borderColor : '',
        resetFontWeight: reset ? getComputedStyle(reset).fontWeight : '',
        noteOpen: note?.hasAttribute('open'),
        noteSummary: note?.querySelector('summary')?.textContent || '',
      };
    });
    check('M3-WEBBRIDGE-ERROR-CN', wbState.errorText.includes('密钥库迁移失败') && wbState.errorText.includes('重置')
      && !wbState.errorText.split('详情')[0].includes('OS keychain migration failed'), wbState);
    check('M3-WEBBRIDGE-CARD-CONSISTENT', wbState.serviceCard.includes('service-card') && wbState.hasHead && wbState.hasDot
      && wbState.checkbox && wbState.toggleText.includes('启用'), wbState);
    check('M3-WEBBRIDGE-RESET-HIGHLIGHT', Number(wbState.resetFontWeight) >= 600 && wbState.resetBorder !== '', wbState);
    check('M3-SECURITY-NOTE-COLLAPSED', wbState.noteOpen === false && wbState.noteSummary.includes('安全默认'), wbState);
    await shot(win, 'm3-integrations.png');

    // ── M-4: serial discovery reuses saved connection + inspector rows ───
    await ensureDomain(win, 'serial');
    await win.locator('[data-discovery-item="serial:/dev/cu.seelelink-fake0"]').waitFor({ state: 'visible', timeout: 8000 });
    await win.locator('[data-discovery-item="serial:/dev/cu.seelelink-fake0"]').click();
    await win.locator('[data-testid="session-tabs"]').waitFor({ state: 'visible', timeout: 10000 });
    await sleep(800);
    const serialState = await win.evaluate(() => {
      const tabs = [...document.querySelectorAll('[data-testid="session-tabs"] [data-session-tab]')];
      const tab = tabs.find(e => (e.textContent || '').includes('调试串口')) || tabs[tabs.length - 1];
      const savedRows = [...document.querySelectorAll('[data-lib-item]')].map(e => e.getAttribute('data-lib-item'));
      const extraSessions = [...document.querySelectorAll('[data-session-item]')].map(e => e.getAttribute('data-session-key'));
      const sections = [...document.querySelectorAll('[data-domain-section]')].map(e => e.getAttribute('data-domain-section'));
      const pane = document.querySelector('[data-testid="pane-header"]');
      const chip = pane?.querySelector('[data-pane-status]');
      return {
        tabText: tab?.textContent || '',
        tabTitle: tab?.getAttribute('title') || '',
        savedRows,
        extraSessions,
        sections,
        paneText: pane?.innerText?.replace(/\n/g, ' | ') || '',
        paneStatus: chip?.getAttribute('data-pane-status') || '',
      };
    });
    check('M4-SERIAL-REUSE-SAVED', serialState.tabText.includes('调试串口') && serialState.savedRows.includes('ux-serial')
      && serialState.extraSessions.length === 0 && !serialState.sections.includes('active-sessions'), serialState);
    check('M4-SERIAL-STATUS', serialState.paneStatus === 'connected' || serialState.paneStatus === 'connecting', serialState);
    // open inspector and check serial detail rows
    const inspectorBtn = win.locator('[data-testid="pane-inspector"]');
    if (await inspectorBtn.count()) {
      await inspectorBtn.first().click();
      await win.locator('[data-testid="inspector"]').waitFor({ state: 'visible', timeout: 5000 }).catch(() => {});
      await sleep(300);
    }
    const serialInspector = await win.evaluate(() => {
      const ins = document.querySelector('[data-testid="inspector"]');
      if (!ins) return { present: false, text: '' };
      const text = ins.innerText || '';
      const detailLabels = [...ins.querySelectorAll('[data-inspector-detail]')].map(e => e.getAttribute('data-inspector-detail'));
      return {
        present: true,
        text: text.replace(/\n/g, ' | '),
        detailLabels,
        endpointRows: detailLabels.filter(l => l === '端点').length,
        serialRows: detailLabels.filter(l => l === '串口').length,
        paramRows: detailLabels.filter(l => l === '串口参数').length,
      };
    });
    check('M4-INSPECTOR-DEDUPE', !serialInspector.present || (serialInspector.endpointRows === 0 && serialInspector.serialRows === 1 && serialInspector.paramRows === 1), serialInspector);
    await shot(win, 'm4-serial.png');

    // temp session without saved connection uses device description
    await ensureDomain(win, 'serial');
    await win.locator('[data-discovery-item="serial:/dev/cu.seelelink-fake1"]').click();
    await sleep(700);
    const tempState = await win.evaluate(() => {
      const tabs = [...document.querySelectorAll('[data-testid="session-tabs"] [data-session-tab]')].map(e => e.textContent || '');
      const extra = [...document.querySelectorAll('[data-session-item]')].map(e => e.textContent || '');
      const sections = [...document.querySelectorAll('[data-domain-section]')].map(e => e.getAttribute('data-domain-section'));
      return { tabs, extra, sections };
    });
    check('M4-SERIAL-TEMP-NAME', tempState.tabs.some(t => t.includes('SeeleLink Fake Serial')) && !tempState.tabs.some(t => /^\s*\/dev\/cu\.seelelink-fake1/.test(t)), tempState);
    check('M4-SERIAL-TEMP-SECTION', tempState.sections.includes('active-sessions') && tempState.extra.some(t => t.includes('SeeleLink Fake Serial')), tempState);
    await shot(win, 'm4-serial-temp.png');

    check('no-page-errors', session.pageErrors.length === 0, session.pageErrors.slice(0, 3));
  } finally {
    await session.close();
  }
  const failed = checks.filter(c => !c.ok);
  console.log(`\nUX M1-M5 HIDDEN E2E: ${checks.length - failed.length}/${checks.length} passed, ${failed.length} failed`);
  process.exit(failed.length ? 1 : 0);
}

main().catch((e) => { console.error(e && e.stack ? e.stack : e); process.exit(1); });
