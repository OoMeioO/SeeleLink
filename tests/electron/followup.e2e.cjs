/**
 * Follow-up Electron E2E (macOS) — Auditor conditions 1, 2, 5, 6, 7, 8.
 *
 * Launches the built app with an isolated HOME and random ports, then verifies:
 *  - Copy Config reads the persisted token after a restart (untouched form).
 *  - Copy Config is disabled when MCP is off or the form is dirty.
 *  - The MCP / TCP / WebBridge keyboard paths all return the shared error.
 *  - The gated keyboard tools do not execute (input/clipboard unchanged).
 *  - Typing after Ctrl+Tab still reaches xterm; IME composition is ignored.
 *  - macOS Cmd+V / Ctrl+V / Ctrl+W / Cmd+W behavior after the modifier refactor.
 *
 * Run: node tests/electron/followup.e2e.cjs
 * Requires a display (macOS) and the built dist-electron output.
 */
const path = require('path');
const os = require('os');
const fs = require('fs');
const net = require('net');
const http = require('http');
const { _electron: electron } = require('playwright');

const REPO = path.resolve(__dirname, '..', '..');
const ELECTRON = require(path.join(REPO, 'node_modules', 'electron'));
const SHARED_ERROR = '当前平台未实现桌面自动化（鼠标/键盘）';
const results = [];
const consoleLog = [];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function record(id, title, status, expected, actual, evidence = '') {
  results.push({ id, title, status, expected, actual, evidence });
  const tag = status === 'PASS' ? 'PASS' : status === 'FAIL' ? 'FAIL' : status;
  console.log(`[${tag}] ${id} ${title}`);
  if (status !== 'PASS') {
    console.log(`        expected: ${JSON.stringify(expected)}`);
    console.log(`        actual:   ${JSON.stringify(actual)}`);
  }
}

function getFreePort() {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.on('error', reject);
    s.listen(0, '127.0.0.1', () => {
      const p = s.address().port;
      s.close(() => resolve(p));
    });
  });
}

async function waitPort(port, timeoutMs = 15000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const ok = await new Promise((res) => {
      const s = net.connect(port, '127.0.0.1');
      s.on('connect', () => { s.destroy(); res(true); });
      s.on('error', () => res(false));
      setTimeout(() => { try { s.destroy(); } catch { /* ignore */ } res(false); }, 500);
    });
    if (ok) return true;
    await sleep(200);
  }
  return false;
}

function tcpCommand(port, cmd, args = []) {
  return new Promise((resolve, reject) => {
    const c = net.connect(port, '127.0.0.1');
    let buf = '';
    const timer = setTimeout(() => { c.destroy(); reject(new Error('tcp timeout')); }, 8000);
    c.on('connect', () => c.write(JSON.stringify({ cmd, args }) + '\n'));
    c.on('data', (d) => {
      buf += d.toString();
      const nl = buf.indexOf('\n');
      if (nl >= 0) {
        clearTimeout(timer); c.destroy();
        try { resolve(JSON.parse(buf.slice(0, nl))); } catch (e) { reject(e); }
      }
    });
    c.on('error', (e) => { clearTimeout(timer); reject(e); });
  });
}

function mcpRequest(port, token, method, params = {}) {
  return new Promise((resolve, reject) => {
    const body = JSON.stringify({ jsonrpc: '2.0', id: Date.now(), method, params });
    const headers = {
      'Content-Type': 'application/json',
      'Accept': 'application/json, text/event-stream',
      'Content-Length': Buffer.byteLength(body),
    };
    if (token) headers.Authorization = `Bearer ${token}`;
    const req = http.request({ hostname: '127.0.0.1', port, path: '/', method: 'POST', headers }, (res) => {
      let d = '';
      res.on('data', (c) => { d += c; });
      res.on('end', () => {
        try { resolve(JSON.parse(d.trim())); } catch (e) { reject(new Error('bad json: ' + d.slice(0, 200))); }
      });
    });
    req.on('error', reject);
    req.setTimeout(10000, () => { req.destroy(); reject(new Error('mcp timeout')); });
    req.write(body);
    req.end();
  });
}

function wsInvoke(port, token, action, data = {}) {
  return new Promise((resolve, reject) => {
    const WebSocket = require('ws');
    const ws = new WebSocket(`ws://127.0.0.1:${port}`);
    const timer = setTimeout(() => { try { ws.close(); } catch { /* ignore */ } reject(new Error('ws timeout')); }, 8000);
    ws.on('open', () => ws.send(JSON.stringify({ type: 'auth', token })));
    ws.on('message', (raw) => {
      let msg;
      try { msg = JSON.parse(raw.toString()); } catch { return; }
      if (msg.type === 'connected') {
        ws.send(JSON.stringify({ type: 'invoke', id: 'inv1', action, data }));
      } else if (msg.type === 'response' && msg.id === 'inv1') {
        clearTimeout(timer); ws.close(); resolve(msg.result);
      } else if (msg.type === 'error') {
        clearTimeout(timer); ws.close(); reject(new Error(msg.error));
      }
    });
    ws.on('error', (e) => { clearTimeout(timer); reject(e); });
  });
}

(async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'seelelink-followup-'));
  // Electron 45 resolves the macOS keychain through $HOME; point the isolated
  // HOME's Keychains at the real user's so safeStorage works while ~/.seelelink
  // stays isolated.
  if (process.platform === 'darwin') {
    const realKeychains = path.join(process.env.HOME || os.homedir(), 'Library', 'Keychains');
    if (fs.existsSync(realKeychains)) {
      fs.mkdirSync(path.join(home, 'Library'), { recursive: true });
      fs.symlinkSync(realKeychains, path.join(home, 'Library', 'Keychains'));
    }
  }
  const seeleDir = path.join(home, '.seelelink');
  fs.mkdirSync(seeleDir, { recursive: true });
  const controlPort = await getFreePort();
  const mcpPort = await getFreePort();
  const webPort = await getFreePort();
  const mcpToken = 'e2e-mcp-token-123456';
  const webToken = 'e2e-web-token-123456';
  fs.writeFileSync(path.join(seeleDir, 'config.yaml'), [
    'settings:',
    '  controlApi:',
    '    enabled: true',
    '    host: 127.0.0.1',
    `    port: ${controlPort}`,
    '  mcpApi:',
    '    enabled: true',
    '    host: 127.0.0.1',
    `    port: ${mcpPort}`,
    `    token: ${mcpToken}`,
    '  webBridge:',
    '    enabled: true',
    '    host: 127.0.0.1',
    `    port: ${webPort}`,
    `    token: ${webToken}`,
    '  startup:',
    '    autoLaunch: false',
    '    launchHidden: false',
    // The existing follow-up assertions target the classic protocol-tab shell
    // (data-nav-tab / classic sidebar list). N1 defaults new installs to Omni,
    // so opt this isolated run into the classic layout explicitly.
    '  ui:',
    '    layoutPreset: classic',
    '',
  ].join('\n'));

  let app;
  try {
    app = await electron.launch({
      executablePath: ELECTRON,
      // Isolate Chromium/Electron userData too: on macOS app.getPath('userData')
      // uses NSHomeDirectory (ignores HOME), which would collide with a running
      // SeeleLink instance's single-instance lock.
      // Keep the window hidden (no visible Electron window on the desktop):
      // main.cjs honors `--hidden` by skipping show()/focus() on ready-to-show.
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
    win.setDefaultTimeout(15000);
    win.on('console', (m) => { if (m.type() === 'error' || m.type() === 'warning') consoleLog.push(`[${m.type()}] ${m.text()}`); });
    win.on('pageerror', (e) => consoleLog.push('[pageerror] ' + e.message));
    await win.waitForLoadState('domcontentloaded');
    await win.waitForTimeout(1200);

    const controlOk = await waitPort(controlPort);
    const mcpOk = await waitPort(mcpPort);
    const webOk = await waitPort(webPort);
    record('E2E-ENV', 'App services start with isolated config', controlOk && mcpOk && webOk ? 'PASS' : 'FAIL',
      { controlPort, mcpPort, webPort }, { controlOk, mcpOk, webOk });

    const readClip = () => app.evaluate(({ clipboard }) => clipboard.readText());
    const writeClip = (t) => app.evaluate(({ clipboard }, text) => clipboard.writeText(text), t);
    const activeTabId = () => win.evaluate(() => window.__seelelink_active_tab_id || null);
    const sessionCount = () => win.evaluate(() => (window.__seelelink_tabs || []).length);
    const rows = () => win.evaluate(() => {
      const terms = Array.from(document.querySelectorAll('.xterm'));
      const vis = terms.find((t) => t.offsetParent !== null) || terms[0];
      return vis ? (vis.querySelector('.xterm-rows')?.innerText || '') : '';
    });
    const waitFor = async (fn, timeoutMs = 8000, every = 150) => {
      const end = Date.now() + timeoutMs;
      while (Date.now() < end) {
        try { if (await fn()) return true; } catch { /* ignore */ }
        await sleep(every);
      }
      return false;
    };
    const setSpy = () => win.evaluate(() => {
      if (!window.__terminalPanelInput || !window.__terminalPanelInput.__spy) {
        window.__rawTerminalInput = window.__terminalPanelInput;
      }
      window.__pasteSpy = [];
      const raw = window.__rawTerminalInput;
      const fn = (tabId, data) => { window.__pasteSpy.push(data); return raw(tabId, data); };
      fn.__spy = true;
      window.__terminalPanelInput = fn;
    });
    const readSpy = () => win.evaluate(() => window.__pasteSpy || []);

    // ── Copy Config UI (conditions 1, 2, 8) ────────────────────────────────
    await win.click('[data-nav-tab="settings"]');
    await win.waitForSelector('[data-testid="mcp-copy-config"]', { timeout: 15000 });
    await win.waitForTimeout(500);
    const copyBtn = win.locator('[data-testid="mcp-copy-config"]');
    const reason = win.locator('#mcp-copy-config-reason');
    const tokenInput = win.locator('[data-testid="mcp-token"]');

    const tokenFieldEmpty = (await tokenInput.inputValue()) === '';
    const copyEnabled = await copyBtn.isEnabled();
    record('E2E-C1', 'Copy Config enabled after restart; token field is untouched', copyEnabled && tokenFieldEmpty ? 'PASS' : 'FAIL',
      { copyEnabled: true, tokenFieldEmpty: true }, { copyEnabled, tokenFieldEmpty, reason: await reason.innerText() });

    await copyBtn.click();
    await win.waitForTimeout(400);
    const clip = await readClip();
    let parsed = null;
    try { parsed = JSON.parse(clip); } catch { /* ignore */ }
    const url = parsed?.mcpServers?.SeeleLink?.url;
    const auth = parsed?.mcpServers?.SeeleLink?.headers?.Authorization;
    const toastVisible = (await win.getByText('已复制 MCP 配置', { exact: true }).count()) > 0;
    record('E2E-C2', 'Copy Config restart path includes the persisted token', url === `http://127.0.0.1:${mcpPort}/mcp` && auth === `Bearer ${mcpToken}` ? 'PASS' : 'FAIL',
      { url: `http://127.0.0.1:${mcpPort}/mcp`, auth: `Bearer ${mcpToken}` }, { url, auth, toastVisible });
    record('E2E-C3', 'Copy Config shows the success toast', toastVisible ? 'PASS' : 'FAIL', 'toast 已复制 MCP 配置', toastVisible);

    // Disable MCP → Copy Config disabled with a clear reason.
    await win.locator('[data-testid="mcp-enabled"]').uncheck();
    await win.locator('[data-testid="mcp-save"]').click();
    await win.waitForTimeout(1200);
    const offDisabled = await copyBtn.isDisabled();
    const offReason = await reason.innerText();
    record('E2E-C4', 'Copy Config disabled when MCP is off', offDisabled && offReason.includes('未启用') ? 'PASS' : 'FAIL',
      { disabled: true, reason: 'MCP Server 未启用' }, { offDisabled, offReason });

    // Re-enable → the persisted token is preserved (field untouched).
    await win.locator('[data-testid="mcp-enabled"]').check();
    await win.locator('[data-testid="mcp-save"]').click();
    await win.waitForTimeout(1500);
    const onAgain = await copyBtn.isEnabled();
    record('E2E-C5', 'Copy Config re-enabled after saving MCP on', onAgain ? 'PASS' : 'FAIL', true, onAgain);

    // Dirty form → Copy Config disabled.
    const hostInput = win.locator('[data-testid="mcp-host"]');
    const savedHost = await hostInput.inputValue();
    await hostInput.fill('127.0.0.2');
    await win.waitForTimeout(200);
    const dirtyDisabled = await copyBtn.isDisabled();
    const dirtyReason = await reason.innerText();
    record('E2E-C6', 'Copy Config disabled while the form is dirty', dirtyDisabled && dirtyReason.includes('未保存') ? 'PASS' : 'FAIL',
      { disabled: true, reason: '有未保存修改，请先保存' }, { dirtyDisabled, dirtyReason });
    await hostInput.fill(savedHost);
    await win.waitForTimeout(200);
    const cleanAgain = await copyBtn.isEnabled();
    record('E2E-C7', 'Copy Config re-enabled after reverting the dirty field', cleanAgain ? 'PASS' : 'FAIL', true, cleanAgain);

    const describedBy = await copyBtn.getAttribute('aria-describedby');
    record('E2E-C8', 'Copy Config disabled reason is associated for assistive tech', describedBy === 'mcp-copy-config-reason' ? 'PASS' : 'FAIL',
      'aria-describedby=mcp-copy-config-reason', describedBy);

    // ── TCP Control API token exposure (security blocker) ─────────────────
    const tcpGet = await tcpCommand(controlPort, 'mcpApi:getConfig');
    record('E2E-SEC-TCP-GET', 'TCP mcpApi:getConfig never returns the token',
      tcpGet.ok === true && !JSON.stringify(tcpGet).includes(mcpToken) ? 'PASS' : 'FAIL',
      { ok: true, tokenLeaked: false }, tcpGet);

    const tcpCopy = await tcpCommand(controlPort, 'mcpApi:getCopyConfig');
    record('E2E-SEC-TCP-COPY', 'TCP mcpApi:getCopyConfig is denied and leaks no token',
      tcpCopy.ok === false && !JSON.stringify(tcpCopy).includes(mcpToken) ? 'PASS' : 'FAIL',
      { ok: false, tokenLeaked: false }, tcpCopy);

    const tcpSetToken = await tcpCommand(controlPort, 'mcpApi:setConfig', [
      { enabled: true, host: '127.0.0.1', port: mcpPort, token: 'tcp-leak-attempt' },
    ]);
    record('E2E-SEC-TCP-SET', 'TCP token-bearing mcpApi:setConfig is denied and leaks no token',
      tcpSetToken.ok === false && !JSON.stringify(tcpSetToken).includes('tcp-leak-attempt') && !JSON.stringify(tcpSetToken).includes(mcpToken) ? 'PASS' : 'FAIL',
      { ok: false, tokenLeaked: false }, tcpSetToken);

    // The denied write must not change the live MCP token.
    const afterDeniedSet = await mcpRequest(mcpPort, mcpToken, 'tools/list', {});
    record('E2E-SEC-TOKEN-INTACT', 'Denied TCP token write did not change the MCP token',
      !!afterDeniedSet.result && !afterDeniedSet.error ? 'PASS' : 'FAIL',
      'tools/list succeeds with the original token', { error: afterDeniedSet.error?.message });

    // The MCP tool-call logger must redact the token. Passing the same token
    // is a no-op config change, but still exercises the logger.
    const logPath = path.join(home, '.seelelink', 'electron.log');
    await mcpRequest(mcpPort, mcpToken, 'tools/call', {
      name: 'mcp_api_set_config',
      arguments: { token: mcpToken },
    });
    await sleep(250);
    const logText = fs.existsSync(logPath) ? fs.readFileSync(logPath, 'utf8') : '';
    record('E2E-SEC-LOG-REDACT', 'MCP tool-call log redacts the token',
      logText.includes('mcp_api_set_config') && !logText.includes(mcpToken) ? 'PASS' : 'FAIL',
      { loggedTool: true, tokenLeaked: false }, { loggedTool: logText.includes('mcp_api_set_config'), tokenLeaked: logText.includes(mcpToken) });

    // ── Listening enforcement + restart/validation (conditions 3, 4) ──────
    const portInput = win.locator('[data-testid="mcp-port"]');
    const savedPort = await portInput.inputValue();
    // Point MCP at the Control API's busy port; the server cannot listen.
    await portInput.fill(String(controlPort));
    await win.locator('[data-testid="mcp-save"]').click();
    await win.waitForTimeout(1500);
    const stoppedCopy = await win.evaluate(() => window.electronAPI.mcpApiGetCopyConfig());
    const stoppedDisabled = await copyBtn.isDisabled();
    const stoppedReason = await reason.innerText();
    const saveErrorToast = (await win.getByText(/MCP Server 未运行（端口可能被占用或配置无效）/).count()) > 0;
    record('E2E-C9', 'getCopyConfig enforces listening (stopped server)',
      stoppedCopy && stoppedCopy.ok === false && String(stoppedCopy.error).includes('MCP Server 未运行') && stoppedDisabled && stoppedReason.includes('未运行') && saveErrorToast ? 'PASS' : 'FAIL',
      { error: 'MCP Server 未运行…', disabled: true, reason: 'MCP Server 未运行', saveErrorToast: true }, { stoppedCopy, stoppedDisabled, stoppedReason, saveErrorToast });

    // setConfig itself must return a real failure when an enabled server cannot listen.
    const listenFail = await win.evaluate((p) => window.electronAPI.mcpApiSetConfig({ enabled: true, host: '127.0.0.1', port: p }), controlPort);
    record('E2E-C9B', 'setConfig returns ok:false when the server cannot listen',
      listenFail && listenFail.ok === false && listenFail.saved === true && listenFail.listening === false && String(listenFail.error).includes('MCP Server 未运行') ? 'PASS' : 'FAIL',
      { ok: false, saved: true, listening: false }, listenFail);

    // Restart must refresh state and keep the failure visible.
    await win.locator('[data-testid="mcp-restart"]').click();
    await win.waitForTimeout(1000);
    const afterRestartStopped = await win.evaluate(() => window.electronAPI.mcpApiGetConfig());
    record('E2E-C10', 'Restart refreshes listening state (still stopped)',
      afterRestartStopped && afterRestartStopped.listening === false ? 'PASS' : 'FAIL',
      { listening: false }, afterRestartStopped);

    // Restore the original port via Save; listening/Copy Config must recover.
    await portInput.fill(savedPort);
    await win.locator('[data-testid="mcp-save"]').click();
    await win.waitForTimeout(1500);
    const restored = await win.evaluate(() => window.electronAPI.mcpApiGetConfig());
    const restoredCopy = await win.evaluate(() => window.electronAPI.mcpApiGetCopyConfig());
    const restoredEnabled = await copyBtn.isEnabled();
    record('E2E-C11', 'Save restores listening and Copy Config',
      restored && restored.listening === true && restoredCopy && restoredCopy.ok === true && restoredEnabled ? 'PASS' : 'FAIL',
      { listening: true, copyOk: true, enabled: true }, { restored, restoredCopy, restoredEnabled });

    // Restart button refreshes listening/token state for the restored config.
    await win.locator('[data-testid="mcp-restart"]').click();
    await win.waitForTimeout(1200);
    const afterRestartOk = await win.evaluate(() => window.electronAPI.mcpApiGetConfig());
    const afterRestartCopy = await win.evaluate(() => window.electronAPI.mcpApiGetCopyConfig());
    record('E2E-C12', 'Restart refreshes listening and Copy Config',
      afterRestartOk && afterRestartOk.listening === true && afterRestartCopy && afterRestartCopy.ok === true ? 'PASS' : 'FAIL',
      { listening: true, copyOk: true }, { afterRestartOk, afterRestartCopy });

    // Invalid host must be rejected before applying (persisted config unchanged).
    await hostInput.fill('http://bad');
    await win.locator('[data-testid="mcp-save"]').click();
    await win.waitForTimeout(600);
    const invalidToast = (await win.getByText('Host 无效', { exact: true }).count()) > 0;
    const persistedAfterInvalid = await win.evaluate(() => window.electronAPI.mcpApiGetConfig());
    record('E2E-C13', 'Invalid host is rejected before applying',
      invalidToast && persistedAfterInvalid.host === savedHost ? 'PASS' : 'FAIL',
      { toast: 'Host 无效', persistedHost: savedHost }, { invalidToast, persistedHost: persistedAfterInvalid.host });
    await hostInput.fill(savedHost);
    await win.waitForTimeout(200);

    // Port 0 must be rejected, not silently mapped to 9381.
    await portInput.fill('0');
    await win.locator('[data-testid="mcp-save"]').click();
    await win.waitForTimeout(600);
    const portZeroToast = (await win.getByText('Port 必须是 1-65535 的整数', { exact: true }).count()) > 0;
    const persistedAfterPortZero = await win.evaluate(() => window.electronAPI.mcpApiGetConfig());
    record('E2E-C14', 'Port 0 is rejected, not mapped to 9381',
      portZeroToast && Number(persistedAfterPortZero.port) === Number(savedPort) ? 'PASS' : 'FAIL',
      { toast: 'Port 必须是 1-65535 的整数', persistedPort: savedPort }, { portZeroToast, persistedPort: persistedAfterPortZero.port });
    await portInput.fill(savedPort);
    await win.waitForTimeout(200);

    // ── Shared automation gate (conditions 4, 5) ──────────────────────────
    // Focus a text input and select its content; if any keyboard tool ran, the
    // clipboard or the input value would change.
    const gateHost = win.locator('[data-testid="mcp-host"]');
    await gateHost.fill('GATE_SENTINEL');
    await gateHost.focus();
    await win.evaluate(() => {
      const el = document.querySelector('[data-testid="mcp-host"]');
      if (el) { el.focus(); el.select(); }
    });
    await writeClip('GATE_CLIP');

    const keyboardTools = [
      ['control_keyboard_type', { text: 'SHOULD_NOT_TYPE' }],
      ['control_keyboard_press', { key: 'Enter' }],
      ['control_keyboard_press_keys', { keys: ['Ctrl', 'a'] }],
      ['control_keyboard_copy', {}],
      ['control_keyboard_paste', {}],
      ['control_keyboard_cut', {}],
      ['control_keyboard_select_all', {}],
    ];
    const automationAllowed = process.platform === 'win32';
    const gateResponses = [];
    for (const [name, args] of keyboardTools) {
      const r = await mcpRequest(mcpPort, mcpToken, 'tools/call', { name, arguments: args });
      const text = (r.result?.content || []).map((c) => c.text || '').join('\n');
      const isError = !!r.result?.isError;
      if (automationAllowed) {
        // Windows allow path: the same tools must execute and return ok:true.
        const allowed = !isError && text.includes('"ok":true');
        gateResponses.push({ name, allowed, isError, text, rpcError: r.error?.message });
        record(`E2E-G-${name}`, `MCP ${name} is allowed on Windows`, allowed ? 'PASS' : 'FAIL',
          { isError: false, text: '{"ok":true}' }, { isError, text, rpcError: r.error?.message });
      } else {
        const gated = isError && text.includes(SHARED_ERROR);
        gateResponses.push({ name, gated, isError, text, rpcError: r.error?.message });
        record(`E2E-G-${name}`, `MCP ${name} is gated on macOS/Linux`, gated ? 'PASS' : 'FAIL',
          { isError: true, text: SHARED_ERROR }, { isError, text, rpcError: r.error?.message });
      }
    }

    const inputAfter = await gateHost.inputValue();
    const clipAfter = await readClip();
    if (automationAllowed) {
      const allAllowed = gateResponses.every((r) => r.allowed);
      record('E2E-G-ALLOW', 'Windows MCP keyboard tools execute (allow path)', allAllowed ? 'PASS' : 'FAIL',
        'all seven tools return ok:true', gateResponses);
    } else {
      record('E2E-G-NOEXEC', 'Gated MCP keyboard tools did not execute', inputAfter === 'GATE_SENTINEL' && clipAfter === 'GATE_CLIP' ? 'PASS' : 'FAIL',
        { input: 'GATE_SENTINEL', clipboard: 'GATE_CLIP' }, { input: inputAfter, clipboard: clipAfter });
    }

    const tcpGate = await tcpCommand(controlPort, 'control:keyboard:copy');
    record('E2E-G-TCP', 'Control API TCP keyboard gate matches MCP', tcpGate.ok === false && tcpGate.error === SHARED_ERROR ? 'PASS' : 'FAIL',
      { ok: false, error: SHARED_ERROR }, tcpGate);

    const wbGate = await wsInvoke(webPort, webToken, 'control:keyboard:copy');
    record('E2E-G-WEBRIDGE', 'WebBridge keyboard gate matches MCP/TCP', wbGate && wbGate.ok === false && wbGate.error === SHARED_ERROR ? 'PASS' : 'FAIL',
      { ok: false, error: SHARED_ERROR }, wbGate);

    // Restore the settings field (leave the form clean; no save needed).
    await gateHost.fill(savedHost);
    await win.waitForTimeout(200);

    // ── Ctrl+Tab focus + IME guard (condition 6) ──────────────────────────
    await win.evaluate(async () => {
      await window.electronAPI.saveConnection({ id: 'e2e-cmd', name: 'E2E_SHELL', type: 'cmd' });
      window.dispatchEvent(new Event('seelelink:connections-changed'));
    });
    await win.waitForTimeout(600);
    await win.click('[data-nav-tab="cmd"]');
    await win.waitForTimeout(300);
    await win.locator('[role="listitem"]', { hasText: 'E2E_SHELL' }).first().click();
    await waitFor(async () => (await sessionCount()) > 0, 6000);
    await waitFor(async () => /[%$#]/.test(await rows()), 8000);
    await win.click('[data-nav-tab="cmd"]');
    await win.waitForTimeout(200);
    await win.locator('[role="listitem"]', { hasText: 'E2E_SHELL' }).first().click();
    await waitFor(async () => (await sessionCount()) >= 2, 6000);
    await win.waitForTimeout(900);

    const focusTerm = async () => {
      const id = await activeTabId();
      await win.evaluate((tid) => {
        const m = window.__seelelinkTerminals;
        if (m && m.get(tid)) m.get(tid).focus();
      }, id);
      await win.waitForTimeout(150);
    };

    // Focus outside the terminal, then cycle once.
    await win.click('[data-nav-tab="cmd"]');
    await win.waitForTimeout(200);
    const beforeTab = await activeTabId();
    await win.keyboard.press('Control+Tab');
    await win.waitForTimeout(400);
    const afterTab = await activeTabId();
    record('E2E-D3-CYCLE', 'Ctrl+Tab switches tabs from outside the terminal', beforeTab !== afterTab ? 'PASS' : 'FAIL',
      'active tab changes', { beforeTab, afterTab });

    // Consecutive forward switching while the terminal has focus.
    await focusTerm();
    const f0 = await activeTabId();
    await win.keyboard.press('Control+Tab');
    await win.waitForTimeout(350);
    const f1 = await activeTabId();
    await focusTerm();
    await win.keyboard.press('Control+Tab');
    await win.waitForTimeout(350);
    const f2 = await activeTabId();
    record('E2E-D3-FWD2', 'Consecutive Ctrl+Tab from the terminal keeps switching', f1 !== f0 && f2 !== f1 ? 'PASS' : 'FAIL',
      'active tab changes on both presses', { f0, f1, f2 });

    // Consecutive backward switching while the terminal has focus.
    await focusTerm();
    const b0 = await activeTabId();
    await win.keyboard.press('Control+Shift+Tab');
    await win.waitForTimeout(350);
    const b1 = await activeTabId();
    await focusTerm();
    await win.keyboard.press('Control+Shift+Tab');
    await win.waitForTimeout(350);
    const b2 = await activeTabId();
    record('E2E-D3-BACK2', 'Consecutive Ctrl+Shift+Tab from the terminal keeps switching', b1 !== b0 && b2 !== b1 ? 'PASS' : 'FAIL',
      'active tab changes on both presses', { b0, b1, b2 });

    // The TerminalPanel focuses the terminal after a switch; typing must reach it.
    await focusTerm();
    const token = 'AFTER_SWITCH_' + Date.now();
    await win.keyboard.type(`echo ${token}`);
    await win.keyboard.press('Enter');
    const typedOk = await waitFor(async () => (await rows()).includes(token), 6000);
    const focusInTerminal = await win.evaluate(() => !!document.activeElement?.closest?.('.xterm'));
    record('E2E-D3-TYPE', 'Typing after Ctrl+Tab reaches xterm and focus stays usable', typedOk && focusInTerminal ? 'PASS' : 'FAIL',
      { typed: token, focusInTerminal: true }, { typedOk, focusInTerminal });

    // IME composition must not switch tabs. Playwright cannot inject a real
    // IME session, so this exercises the handler's isComposing branch with a
    // synthetic event; the pure routing guard is unit-tested separately.
    const beforeIme = await activeTabId();
    await win.evaluate(() => {
      document.dispatchEvent(new KeyboardEvent('keydown', {
        key: 'Tab', ctrlKey: true, isComposing: true, bubbles: true, cancelable: true,
      }));
    });
    await win.waitForTimeout(250);
    const afterIme = await activeTabId();
    record('E2E-D3-IME-SYNTHETIC', 'Ctrl+Tab during a synthetic composing event does not switch tabs', beforeIme === afterIme ? 'PASS' : 'FAIL',
      { beforeIme, afterIme }, { beforeIme, afterIme });
    record('E2E-D3-IME-REAL', 'Real IME composition', 'UNVERIFIED',
      'requires a real IME session', 'not injectable via Playwright; core guard unit-tested');

    // ── macOS terminal copy/paste + tab close (conditions 7, D-1/D-2) ─────
    if (process.platform === 'darwin') {
      const activeId = await activeTabId();
      await win.evaluate((tid) => {
        const m = window.__seelelinkTerminals;
        if (m && m.get(tid)) m.get(tid).focus();
      }, activeId);
      await win.waitForTimeout(250);

      await setSpy();
      await writeClip('PASTE_ONCE_TOKEN');
      await win.keyboard.press('Meta+v');
      await win.waitForTimeout(400);
      const spy1 = await readSpy();
      const pasteCount = spy1.filter((s) => s === 'PASTE_ONCE_TOKEN').length;
      const bracketLeak = spy1.some((s) => s.includes('\x1b[200~') || s.includes('\x1b[201~'));
      record('E2E-D2-META-V', 'Cmd+V pastes exactly once without bracketed escapes', pasteCount === 1 && !bracketLeak ? 'PASS' : 'FAIL',
        { pasteCount: 1, bracketLeak: false }, { pasteCount, bracketLeak, spy: spy1 });

      await setSpy();
      await writeClip('SHOULD_NOT_PASTE');
      await win.keyboard.press('Control+v');
      await win.waitForTimeout(300);
      const spy2 = await readSpy();
      const literalNext = spy2.some((s) => s.includes('\u0016'));
      const pastedClip = spy2.some((s) => s === 'SHOULD_NOT_PASTE');
      record('E2E-D2-CTRL-V', 'Ctrl+V stays literal-next on macOS', literalNext && !pastedClip ? 'PASS' : 'FAIL',
        { literalNext: true, pastedClip: false }, { literalNext, pastedClip, spy: spy2 });

      const countBefore = await sessionCount();
      await win.keyboard.press('Control+w');
      await win.waitForTimeout(350);
      const countAfterCtrlW = await sessionCount();
      record('E2E-D1-CTRL-W', 'Ctrl+W in the terminal does not close the tab', countAfterCtrlW === countBefore ? 'PASS' : 'FAIL',
        { before: countBefore, after: countBefore }, { before: countBefore, after: countAfterCtrlW });

      await win.keyboard.press('Meta+w');
      await win.waitForTimeout(500);
      const countAfterCmdW = await sessionCount();
      const windowAlive = app.windows().length > 0;
      record('E2E-D1-CMD-W', 'Cmd+W closes the active tab from the terminal', countAfterCmdW === countBefore - 1 && windowAlive ? 'PASS' : 'FAIL',
        { before: countBefore, after: countBefore - 1, windowAlive: true }, { before: countBefore, after: countAfterCmdW, windowAlive });
    } else {
      record('E2E-D1-D2', 'macOS terminal copy/paste checks', 'SKIP', 'darwin only', process.platform);
    }

    // ── Windows/Linux matrix evidence (condition 10) ──────────────────────
    if (process.platform !== 'darwin') {
      // These are the same cases the Tester must run on a Windows/Linux host.
      // The script includes them so a future runner can execute them; this run
      // cannot claim them verified on macOS.
      record('E2E-WIN-MATRIX', 'Windows/Linux Electron matrix', 'SKIP', 'requires win32/linux runner', process.platform);
    } else {
      record('E2E-WIN-MATRIX', 'Windows/Linux Electron matrix', 'UNVERIFIED', 'requires win32/linux runner', 'not run on macOS');
    }

    if (consoleLog.length) {
      fs.writeFileSync(path.join(os.tmpdir(), 'seelelink-followup-console.log'), consoleLog.join('\n'));
    }
  } catch (e) {
    record('E2E-FATAL', 'Electron follow-up harness', 'FAIL', 'no exception', e.stack || e.message);
  } finally {
    try { if (app) await app.close(); } catch { /* ignore */ }
  }

  const failed = results.filter((r) => r.status === 'FAIL').length;
  const unverified = results.filter((r) => r.status === 'UNVERIFIED' || r.status === 'SKIP').length;
  console.log('\n' + '='.repeat(60));
  console.log(`Results: ${results.length - failed - unverified} passed, ${failed} failed, ${unverified} skipped/unverified`);
  console.log('='.repeat(60));
  const out = process.env.SEELELINK_E2E_RESULTS || path.join(os.tmpdir(), 'seelelink-followup-results.json');
  fs.writeFileSync(out, JSON.stringify({ results, consoleLog }, null, 2));
  console.log(`Results written to ${out}`);
  process.exit(failed > 0 ? 1 : 0);
})();
