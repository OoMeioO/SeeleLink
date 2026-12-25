/**
 * interaction-helpers.cjs — shared utilities for the v4.3 interaction
 * coverage suites (tests/electron/interaction-*.e2e.cjs).
 *
 * Launching / isolation / hidden-offscreen enforcement / fake adb, tailscale
 * and serial ports are delegated to Bronya's committed harness
 * (tests/electron/support/hidden/hidden-harness.cjs). This file only adds
 * test-side conveniences: recorder, evidence screenshots/DOM, a small FTP
 * server for the transfer-queue journey, viewport helpers, control inventory
 * and the final cleanup audit.
 *
 * Test-only support code — never imported by the product.
 */
'use strict';

const fs = require('fs');
const os = require('os');
const net = require('net');
const path = require('path');
const { execFileSync } = require('child_process');

const { launchHidden, defaultConfig, defaultTailscaleStatus } = require('./support/hidden/hidden-harness.cjs');
const { buildTailscaleStatus } = require('../support/tailscale-fixtures.cjs');

const REPO = path.resolve(__dirname, '..', '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ensureDir = (dir) => fs.mkdirSync(dir, { recursive: true });

// ── Recorder ────────────────────────────────────────────────────────────────
function createRecorder(suite, evidenceDir) {
  const results = [];
  const observations = [];
  const inventories = [];
  function record(id, title, status, expected, actual, extra) {
    const entry = { id, title, status, expected, actual, ...(extra ? { extra } : {}) };
    results.push(entry);
    const tag = status === 'PASS' ? 'PASS' : status;
    console.log(`[${tag}] ${id} ${title}`);
    if (status !== 'PASS') {
      console.log(`        expected: ${JSON.stringify(expected)}`);
      console.log(`        actual:   ${JSON.stringify(actual)}`);
    }
    return entry;
  }
  function observe(id, view, note, severity = 'OBS') {
    const entry = { id, view, severity, note };
    observations.push(entry);
    console.log(`[${severity}] ${id} ${view}: ${note}`);
    return entry;
  }
  function writeSummary(errors, cleanup) {
    ensureDir(evidenceDir);
    const failed = results.filter((r) => r.status === 'FAIL').length;
    const skipped = results.filter((r) => r.status === 'SKIP').length;
    const payload = {
      suite,
      finishedAt: new Date().toISOString(),
      totals: { total: results.length, passed: results.length - failed - skipped, failed, skipped },
      results,
      observations,
      inventories,
      errors,
      cleanup,
    };
    fs.writeFileSync(path.join(evidenceDir, `results-${suite}.json`), JSON.stringify(payload, null, 2) + '\n');
    return payload;
  }
  return { results, observations, inventories, record, observe, writeSummary };
}

// ── Launch wrapper over Bronya's hidden harness ─────────────────────────────
function tailscaleStatus(kind = 'default') {
  if (kind === 'empty') return buildTailscaleStatus({ peers: [] });
  if (kind === 'stopped') return buildTailscaleStatus({ backendState: 'Stopped', peers: [] });
  if (kind === 'single') {
    return buildTailscaleStatus({ peers: [{ hostname: 'tower', dnsName: 'tower.example-tailnet.ts.net.', ips: ['100.64.0.20'], online: true, os: 'linux', tags: ['tag:serial'] }] });
  }
  return defaultTailscaleStatus();
}

function frontmostApp() {
  try {
    return execFileSync('osascript', ['-e', 'tell application "System Events" to get name of first process whose frontmost is true'], { encoding: 'utf8', timeout: 3000 }).trim();
  } catch (e) { return 'unknown'; }
}

function securityAgentProcesses() {
  try {
    const out = execFileSync('pgrep', ['-fl', 'SecurityAgent'], { encoding: 'utf8', timeout: 3000 }).trim();
    return out ? out.split('\n').filter(Boolean) : [];
  } catch (e) { return []; }
}

async function launchApp(opts = {}) {
  const {
    name = 'interaction',
    config = {},
    tailscale = 'default',
    viewport = { width: 1400, height: 900 },
    evidenceDir = process.env.INTERACTION_EVIDENCE_DIR || path.join(os.tmpdir(), 'seelelink-interaction-evidence'),
    env = {},
    fakeSerialPorts,
    runDir,
    prepare,
    waitForGlobalBar,
  } = opts;
  ensureDir(evidenceDir);
  ensureDir(path.join(evidenceDir, 'dom'));
  ensureDir(path.join(evidenceDir, 'screenshots'));

  const frontBefore = frontmostApp();
  const securityBefore = securityAgentProcesses();
  const mergedConfig = {
    ...config,
    settings: {
      ...(config.settings || {}),
      serial: { autoProbe: true, ...((config.settings && config.settings.serial) || {}) },
    },
  };
  let effectiveRunDir = runDir;
  if (typeof prepare === 'function') {
    const baseRun = effectiveRunDir || fs.mkdtempSync(path.join(os.tmpdir(), `seele-interaction-${name}-`));
    const baseHome = path.join(baseRun, 'home');
    ensureDir(path.join(baseHome, '.seelelink'));
    await prepare({ runDir: baseRun, homeDir: baseHome, seeleDir: path.join(baseHome, '.seelelink') });
    effectiveRunDir = baseRun;
  }
  const session = await launchHidden({
    config: mergedConfig,
    tailscaleStatus: tailscaleStatus(tailscale),
    env,
    ...(waitForGlobalBar !== undefined ? { waitForGlobalBar } : {}),
    ...(effectiveRunDir ? { runDir: effectiveRunDir } : {}),
    ...(fakeSerialPorts !== undefined ? { fakeSerialPorts } : {}),
  });
  const { app, win } = session;
  try {
    await app.evaluate(({ BrowserWindow }, size) => {
      const w = BrowserWindow.getAllWindows()[0];
      if (w) w.setSize(size.width, size.height);
    }, viewport);
    await sleep(350);
  } catch (e) { /* ignore */ }

  const errors = () => [
    ...session.pageErrors.map((e) => '[pageerror] ' + e.message),
    ...session.consoleEntries.filter((e) => e.type === 'error').map((e) => '[console] ' + e.text),
  ];

  const handle = {
    name, session, app, win, errors, evidenceDir, frontBefore, securityBefore,
    get runDir() { return session.runDir; },
    get seeleDir() { return session.seeleDir; },
    async shot(label) {
      try {
        const p = path.join(evidenceDir, 'screenshots', `${label}.png`);
        await win.screenshot({ path: p, fullPage: false });
        return p;
      } catch (e) { return ''; }
    },
    async saveDom(label) {
      try {
        const p = path.join(evidenceDir, 'dom', `${label}.html`);
        fs.writeFileSync(p, await win.content());
        return p;
      } catch (e) { return ''; }
    },
    async cleanup() {
      const before = { securityBefore, frontBefore };
      const closed = await session.close();
      await sleep(250);
      const report = {
        ...closed,
        ...before,
        securityAfter: securityAgentProcesses(),
        frontAfter: frontmostApp(),
      };
      return report;
    },
  };
  return handle;
}

// ── Minimal in-process FTP server (mirrors tests/ftp-e2e.cjs) ───────────────
function startFtpServer(rootDir) {
  ensureDir(rootDir);
  const server = net.createServer((sock) => {
    sock.setNoDelay(true);
    sock.on('error', () => {});
    let buf = '';
    let cwd = '/';
    let pendingClose = null;
    let dataConnPromise = null;
    sock.write('220 SeeleLink-Interaction FTP ready\r\n');
    const reply = (code, text) => { try { sock.write(code + ' ' + text + '\r\n'); } catch (e) { /* ignore */ } };
    const openPassive = () => new Promise((resolve) => {
      const srv = net.createServer((dataSock) => {
        dataSock.setNoDelay(true);
        dataSock.on('error', () => {});
        if (srv._resolve) { srv._resolve(dataSock); srv._resolve = null; }
      });
      srv.listen(0, '127.0.0.1', () => {
        const port = srv.address().port;
        dataConnPromise = new Promise((r) => { srv._resolve = r; });
        resolve({ port, close: () => { try { srv.close(); } catch (e) { /* ignore */ } } });
      });
    });
    const resolvePath = (arg) => path.resolve(path.join(rootDir, cwd), String(arg || '').replace(/^\/+/, ''));
    const handle = async (line) => {
      const cmd = line.split(' ')[0].toUpperCase();
      const arg = line.slice(cmd.length).trim();
      try {
        switch (cmd) {
          case 'USER': reply('331', 'Password required'); break;
          case 'PASS': reply('230', 'Logged in'); break;
          case 'PWD': reply('257', '"' + cwd + '" is the current directory'); break;
          case 'CWD': {
            if (arg === '/' || arg === '') { cwd = '/'; reply('250', 'OK'); break; }
            const next = path.resolve(path.join(rootDir, cwd), arg);
            if (next.startsWith(rootDir) && fs.existsSync(next) && fs.statSync(next).isDirectory()) {
              cwd = '/' + path.relative(rootDir, next).replace(/\\/g, '/');
              if (!cwd.startsWith('/')) cwd = '/' + cwd;
              reply('250', 'Directory changed to ' + cwd);
            } else reply('550', 'No such directory');
            break;
          }
          case 'CDUP': cwd = path.posix.dirname(cwd); if (cwd === '.') cwd = '/'; reply('250', 'OK'); break;
          case 'MKD': fs.mkdirSync(resolvePath(arg), { recursive: true }); reply('257', '"' + arg + '" created'); break;
          case 'RMD': try { fs.rmdirSync(resolvePath(arg)); reply('250', 'Directory removed'); } catch (e) { reply('550', 'No such dir'); } break;
          case 'TYPE': reply('200', 'Type set'); break;
          case 'SYST': reply('215', 'UNIX Type: L8'); break;
          case 'NOOP': reply('200', 'OK'); break;
          case 'FEAT': sock.write('211-Features:\r\n MLST type;size;modify;unix.mode;\r\n  MLSD\r\n SIZE\r\n211 End\r\n'); break;
          case 'OPTS': reply('200', 'OK'); break;
          case 'PASV': {
            const { port, close } = await openPassive();
            pendingClose = close;
            const p1 = Math.floor(port / 256);
            const p2 = port % 256;
            reply('227', 'Entering Passive Mode (127,0,0,1,' + p1 + ',' + p2 + ')');
            break;
          }
          case 'SIZE': {
            const p = resolvePath(arg);
            if (fs.existsSync(p)) reply('213', String(fs.statSync(p).size)); else reply('550', 'No such file');
            break;
          }
          case 'MLSD':
          case 'LIST': {
            const dirPath = cwd === '/' ? rootDir : path.resolve(rootDir, '.' + cwd);
            const list = fs.readdirSync(dirPath, { withFileTypes: true });
            reply('150', 'Opening data connection');
            const dataSock = await dataConnPromise;
            const lines = list.map((d) => {
              const full = path.join(dirPath, d.name);
              const st = fs.statSync(full);
              if (cmd === 'MLSD') {
                return 'type=' + (d.isDirectory() ? 'dir' : 'file') + ';size=' + st.size + ';modify=20260102030405; ' + d.name;
              }
              const perms = d.isDirectory() ? 'drwxr-xr-x' : '-rw-r--r--';
              const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
              const ts = MONTHS[st.mtime.getMonth()] + ' ' + String(st.mtime.getDate()).padStart(2, '0') + ' ' +
                String(st.mtime.getHours()).padStart(2, '0') + ':' + String(st.mtime.getMinutes()).padStart(2, '0');
              return perms + ' 1 owner group ' + st.size + ' ' + ts + ' ' + d.name;
            });
            dataSock.write(lines.join('\r\n') + (lines.length ? '\r\n' : ''));
            dataSock.end();
            reply('226', 'Directory send OK');
            break;
          }
          case 'STOR': {
            const filePath = resolvePath(arg);
            reply('150', 'Ok to send data');
            const dataSock = await dataConnPromise;
            const ws = fs.createWriteStream(filePath);
            dataSock.pipe(ws);
            dataSock.on('close', () => { try { reply('226', 'Transfer complete'); } catch (e) {} });
            break;
          }
          case 'RETR': {
            const filePath = resolvePath(arg);
            if (!fs.existsSync(filePath)) { reply('550', 'No such file'); break; }
            const st = fs.statSync(filePath);
            reply('150', 'Opening data connection (' + st.size + ' bytes)');
            const dataSock = await dataConnPromise;
            const rs = fs.createReadStream(filePath);
            rs.pipe(dataSock);
            rs.on('end', () => dataSock.end());
            dataSock.on('close', () => { try { reply('226', 'Transfer complete'); } catch (e) {} });
            break;
          }
          case 'DELE': {
            const p = resolvePath(arg);
            if (fs.existsSync(p)) { fs.unlinkSync(p); reply('250', 'File deleted'); } else reply('550', 'No such file');
            break;
          }
          case 'QUIT':
            reply('221', 'Goodbye');
            try { if (pendingClose) pendingClose(); } catch (e) {}
            sock.end();
            break;
          default: reply('502', 'Command not implemented: ' + cmd);
        }
      } catch (e) {
        try { sock.write('451 Local error: ' + e.message + '\r\n'); } catch (err) { /* ignore */ }
      }
    };
    sock.on('data', (d) => {
      buf += d.toString('utf8');
      let idx;
      while ((idx = buf.indexOf('\r\n')) !== -1) {
        const line = buf.slice(0, idx);
        buf = buf.slice(idx + 2);
        if (line.trim()) void handle(line.trim());
      }
    });
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve({
      port: server.address().port,
      root: rootDir,
      close: () => new Promise((r) => { try { server.close(() => r()); } catch (e) { r(); } }),
    }));
  });
}

// ── DOM / interaction utilities ─────────────────────────────────────────────
async function waitFor(fn, timeoutMs = 8000, interval = 120) {
  const end = Date.now() + timeoutMs;
  let lastErr = null;
  while (Date.now() < end) {
    try {
      const v = await fn();
      if (v) return v;
    } catch (e) { lastErr = e; }
    await sleep(interval);
  }
  if (lastErr) throw lastErr;
  return null;
}

async function press(win, combo) {
  await win.keyboard.press(combo);
  await sleep(140);
}

async function openPalette(win, query = '') {
  const already = await win.locator('[data-command-palette]').count();
  if (!already) {
    await press(win, 'Meta+k');
    await win.locator('[data-command-palette]').waitFor({ state: 'visible', timeout: 6000 });
    await sleep(160);
  }
  if (query) {
    await win.locator('[data-palette-input]').fill(query);
    await sleep(220);
  }
}

async function closePalette(win) {
  if (await win.locator('[data-command-palette]').count()) {
    await press(win, 'Escape');
    await waitFor(async () => (await win.locator('[data-command-palette]').count()) === 0, 3000);
  }
}

async function goHome(win) {
  if (await win.locator('[data-testid="home-page"]').count()) return;
  const viewName = win.locator('[data-testid="global-view-name"]');
  if (await viewName.count()) {
    await viewName.click();
    await win.waitForSelector('[data-testid="home-page"]', { timeout: 6000 });
    await sleep(220);
  }
}

async function goSettings(win, section) {
  const visible = await win.evaluate(() => {
    const p = document.querySelector('[data-testid="settings-page"]');
    if (!p) return false;
    const r = p.getBoundingClientRect();
    return r.width > 0 && r.height > 0 && !document.querySelector('[data-omni-home-overlay="1"]');
  });
  if (!visible) {
    await win.click('[data-testid="global-settings-button"]');
    await win.waitForSelector('[data-testid="settings-page"]', { state: 'visible', timeout: 6000 });
    await sleep(240);
  }
  if (section) {
    await win.click(`[data-testid="settings-nav-${section}"]`);
    await sleep(260);
  }
}

async function paletteRows(win) {
  return win.evaluate(() => [...document.querySelectorAll('[data-palette-row]')].map((e) => ({
    id: e.getAttribute('data-palette-row'),
    kind: e.getAttribute('data-palette-kind'),
    text: (e.innerText || '').replace(/\s+/g, ' ').trim().slice(0, 200),
    active: e.getAttribute('data-active') === 'true',
  })));
}

async function getSessionKeys(win) {
  return win.evaluate(() => [...new Set([...document.querySelectorAll('[data-session-key]')].map((el) => el.getAttribute('data-session-key')))]);
}

function readConfig(seeleDir) {
  try {
    const yaml = require('js-yaml');
    return yaml.load(fs.readFileSync(path.join(seeleDir, 'config.yaml'), 'utf8')) || {};
  } catch (e) { return {}; }
}

function readJsonLines(file) {
  try {
    return fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch (e) { return null; } }).filter(Boolean);
  } catch (e) { return []; }
}

/**
 * Inventory every visible interactive control in the current view.
 */
async function inventory(win, label, recorder) {
  const data = await win.evaluate(() => {
    const selector = 'button, input, select, textarea, a[href], [role="button"], [role="tab"], [role="menuitem"], [data-lib-item], [data-discovery-item], [data-session-tab], [data-palette-row]';
    const isVisible = (el) => {
      const r = el.getBoundingClientRect();
      const s = getComputedStyle(el);
      if (r.width < 1 || r.height < 1) return false;
      if (s.visibility === 'hidden' || s.display === 'none' || Number(s.opacity) === 0) return false;
      if (r.bottom <= 0 || r.right <= 0 || r.top >= innerHeight || r.left >= innerWidth) return false;
      return true;
    };
    const accessibleName = (el) => {
      const aria = el.getAttribute('aria-label');
      if (aria && aria.trim()) return aria.trim();
      const text = (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim();
      if (text) return text.slice(0, 120);
      const title = el.getAttribute('title');
      if (title && title.trim()) return title.trim();
      const ph = el.getAttribute('placeholder');
      if (ph && ph.trim()) return ph.trim();
      if (el.tagName === 'INPUT' && (el.type === 'checkbox' || el.type === 'radio')) {
        const lab = el.closest('label');
        if (lab && lab.innerText.trim()) return lab.innerText.trim().slice(0, 120);
      }
      return '';
    };
    const controls = [];
    for (const el of document.querySelectorAll(selector)) {
      if (!isVisible(el)) continue;
      const r = el.getBoundingClientRect();
      const name = accessibleName(el);
      const tag = el.tagName.toLowerCase();
      const type = el.getAttribute('type') || '';
      controls.push({
        tag,
        type,
        testid: el.getAttribute('data-testid') || '',
        role: el.getAttribute('role') || '',
        name,
        disabled: !!el.disabled || el.getAttribute('aria-disabled') === 'true',
        rect: { left: Math.round(r.left), top: Math.round(r.top), right: Math.round(r.right), bottom: Math.round(r.bottom), width: Math.round(r.width), height: Math.round(r.height) },
        rightClipped: r.right > innerWidth + 1 && !el.closest('[style*="overflow"]'),
        belowFold: r.bottom > innerHeight + 1,
      });
    }
    const byName = new Map();
    for (const c of controls) {
      if (!c.name) continue;
      byName.set(c.name, (byName.get(c.name) || 0) + 1);
    }
    return {
      label: document.querySelector('[data-testid="global-view-name"]')?.textContent || '',
      url: location.hash || '',
      viewport: { innerWidth, innerHeight, scrollWidth: document.documentElement.scrollWidth, scrollHeight: document.documentElement.scrollHeight },
      controlCount: controls.length,
      controls,
      unnamed: controls.filter((c) => !c.name),
      rightClipped: controls.filter((c) => c.rightClipped),
      duplicateNames: [...byName.entries()].filter(([, n]) => n > 1).map(([n, count]) => ({ name: n, count })),
    };
  });
  if (recorder) recorder.inventories.push({ at: new Date().toISOString(), view: label, ...data });
  return data;
}

async function checkRightBounds(win, selectors) {
  return win.evaluate((sels) => {
    const out = { innerWidth, innerHeight, items: [] };
    for (const sel of sels) {
      for (const el of document.querySelectorAll(sel)) {
        const r = el.getBoundingClientRect();
        if (r.width < 1 || r.height < 1) continue;
        out.items.push({
          sel,
          testid: el.getAttribute('data-testid') || '',
          left: Math.round(r.left),
          right: Math.round(r.right),
          top: Math.round(r.top),
          bottom: Math.round(r.bottom),
          withinRight: r.right <= innerWidth + 1,
          withinLeft: r.left >= -1,
        });
      }
    }
    out.allWithinRight = out.items.length > 0 && out.items.every((i) => i.withinRight && i.withinLeft);
    return out;
  }, selectors);
}

function writeEvidence(evidenceDir, name, payload) {
  ensureDir(evidenceDir);
  const file = path.join(evidenceDir, name);
  fs.writeFileSync(file, JSON.stringify(payload, null, 2) + '\n');
  return file;
}

module.exports = {
  REPO,
  sleep,
  ensureDir,
  createRecorder,
  launchApp,
  waitFor,
  press,
  openPalette,
  closePalette,
  goHome,
  goSettings,
  paletteRows,
  getSessionKeys,
  readConfig,
  readJsonLines,
  inventory,
  checkRightBounds,
  writeEvidence,
  startFtpServer,
  frontmostApp,
  securityAgentProcesses,
  defaultConfig,
  tailscaleStatus,
};
