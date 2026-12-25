#!/usr/bin/env node
/**
 * ota-upgrade.e2e.cjs — in-app macOS OTA upgrade E2E (fake password, isolated
 * temporary Keychain/HOME, never touches real ~/.seelelink or /Applications).
 *
 * Requires two locally signed packaged builds (same stable local signing
 * identity, different versions/asar):
 *   OTA_APP_A=/tmp/seelelink-ota-e2e/outA/mac-arm64/SeeleLink.app
 *   OTA_APP_B=/tmp/seelelink-ota-e2e/outB/mac-arm64/SeeleLink.app
 * Build them with:
 *   env -u ELECTRON_RUN_AS_NODE bash scripts/macos-build-upgrade.sh --out-dir /tmp/seelelink-ota-e2e/outA
 *   env -u ELECTRON_RUN_AS_NODE bash scripts/macos-build-upgrade.sh --out-dir /tmp/seelelink-ota-e2e/outB --skip-build --version 0.1.1
 *
 * Flow:
 *   1. Install old build A into a temp Applications dir; launch it, save a
 *      fake-password connection through real IPC, run the one-time partition
 *      fix (req:<DR>) on the temp keychain item.
 *   2. Mock OTA static server: first serve a manifest with a bad SHA-256, open
 *      Settings → 关于与更新, click 检查更新 → 立即升级, verify the Chinese error
 *      and that the old app/version is untouched.
 *   3. Switch the mock manifest to the valid build B; click 检查更新 → 立即升级;
 *      verify download/verify/install/restart, old process exits, new build
 *      (v0.1.1) is automatically relaunched (log + process), backup created,
 *      config/keychain preserved.
 *   4. Relaunch upgraded app via Playwright and verify the saved fake password
 *      still decrypts via the packaged app's secret-store + real safeStorage.
 */
'use strict';

const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const { execFileSync, spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..', '..');
const E2E_ROOT = process.env.OTA_E2E_ROOT || '/tmp/seelelink-ota-e2e';
const APP_A = process.env.OTA_APP_A || path.join(E2E_ROOT, 'outA', 'mac-arm64', 'SeeleLink.app');
const APP_B = process.env.OTA_APP_B || path.join(E2E_ROOT, 'outB', 'mac-arm64', 'SeeleLink.app');
const EVIDENCE = process.env.OTA_EVIDENCE_DIR || path.join(E2E_ROOT, 'evidence');
const WORK = path.join(E2E_ROOT, 'run');
const HOME_DIR = path.join(WORK, 'home');
const INSTALLED = path.join(WORK, 'Applications', 'SeeleLink.app');
const TEMP_KEYCHAIN = path.join(WORK, 'ota.keychain-db');
const TEMP_KEYCHAIN_PASS = 'testpass'; // test-only credential, not a real secret
const FAKE_PASSWORD = 'fake-password-OTA-E2E-20261225';
const CONN_ID = 'e2e-ota-conn';
const KEYCHAIN_SERVICE = 'seelelink Safe Storage';
const KEYCHAIN_ACCOUNT = 'seelelink Key';

const { _electron: electron } = require(path.join(ROOT, 'node_modules', 'playwright'));
const yaml = require(path.join(ROOT, 'node_modules', 'js-yaml'));
const policy = require(path.join(ROOT, 'electron', 'update-policy.cjs'));

const results = [];
const logLines = [];
let originalKeychains = null;
let searchListChanged = false;

function log(msg) { logLines.push(msg); console.log(msg); }
function record(id, ok, detail) {
  results.push({ id, ok, detail });
  log(`[${ok ? 'PASS' : 'FAIL'}] ${id}${detail ? ` :: ${detail}` : ''}`);
  if (!ok) throw new Error(`${id} failed: ${detail}`);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function sha256File(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}
function appField(app, key) {
  const r = spawnSync('codesign', ['-dv', '--verbose=4', app], { encoding: 'utf8' });
  const out = `${r.stdout || ''}${r.stderr || ''}`;
  for (const line of out.split('\n')) {
    if (line.startsWith(`${key}=`)) return line.slice(key.length + 1).trim();
  }
  return '';
}
function appDR(app) {
  const r = spawnSync('codesign', ['-d', '-r-', app], { encoding: 'utf8' });
  const out = `${r.stdout || ''}${r.stderr || ''}`;
  const line = out.split('\n').find((l) => /^#?\s*designated =>/.test(l.trim()));
  return line ? line.trim().replace(/^#?\s*designated =>\s*/, '') : '';
}
function appVersion(app) {
  return execFileSync('/usr/libexec/PlistBuddy', ['-c', 'Print :CFBundleShortVersionString', path.join(app, 'Contents', 'Info.plist')], { encoding: 'utf8' }).trim();
}
function appAsar(app) {
  return sha256File(path.join(app, 'Contents', 'Resources', 'app.asar'));
}
function readConfig() {
  const file = path.join(HOME_DIR, '.seelelink', 'config.yaml');
  return { file, doc: yaml.load(fs.readFileSync(file, 'utf8')) || {} };
}
function keychainItemExists(service, keychain) {
  const args = ['find-generic-password', '-s', service];
  if (keychain) args.push(keychain);
  return spawnSync('security', args, { encoding: 'utf8' }).status === 0;
}
function readOriginalKeychains() {
  const r = spawnSync('security', ['list-keychains', '-d', 'user'], { encoding: 'utf8' });
  const out = `${r.stdout || ''}`;
  const found = [];
  for (const line of out.split('\n')) {
    const m = line.match(/"([^"]+)"/);
    if (m) found.push(m[1]);
  }
  return found.length ? found : [path.join(process.env.HOME || '', 'Library', 'Keychains', 'login.keychain-db')];
}
function restoreKeychains() {
  if (!searchListChanged || !originalKeychains) return;
  spawnSync('security', ['list-keychains', '-d', 'user', '-s', ...originalKeychains], { encoding: 'utf8' });
  searchListChanged = false;
}
function listAppProcesses() {
  const r = spawnSync('ps', ['-axo', 'pid=,command='], { encoding: 'utf8' });
  const needle = path.join(INSTALLED, 'Contents', 'MacOS');
  return (r.stdout || '').split('\n').map((l) => l.trim()).filter((l) => l.includes(needle));
}
function killInstalledProcesses() {
  for (const line of listAppProcesses()) {
    const pid = Number.parseInt(line.split(/\s+/)[0], 10);
    if (!pid) continue;
    try { process.kill(pid, 'SIGTERM'); } catch { /* ignore */ }
  }
}
async function launchApp(appPath, userDataDir, env) {
  const mergedEnv = {
    ...process.env,
    HOME: HOME_DIR,
    USERPROFILE: HOME_DIR,
    ...(env || {}),
  };
  delete mergedEnv.ELECTRON_RUN_AS_NODE;
  for (const k of ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'http_proxy', 'https_proxy', 'all_proxy', 'NO_PROXY', 'no_proxy', 'NODE_USE_ENV_PROXY']) delete mergedEnv[k];
  return electron.launch({
    executablePath: path.join(appPath, 'Contents', 'MacOS', 'SeeleLink'),
    args: [
      `--user-data-dir=${userDataDir}`,
      '--hidden',
      '--disable-background-timer-throttling',
      '--disable-renderer-backgrounding',
      '--disable-backgrounding-occluded-windows',
    ],
    env: mergedEnv,
    timeout: 30000,
  });
}
async function waitFor(fn, timeoutMs, label, intervalMs = 150) {
  const start = Date.now();
  let last;
  while (Date.now() - start < timeoutMs) {
    try {
      last = await fn();
      if (last) return last;
    } catch (e) { last = e; }
    await sleep(intervalMs);
  }
  throw new Error(`timeout waiting for ${label} (last=${last && last.message ? last.message : JSON.stringify(last)})`);
}
async function clickTestId(win, id) {
  const ok = await win.evaluate((testId) => {
    const el = document.querySelector(`[data-testid="${testId}"]`);
    if (!el) return false;
    el.click();
    return true;
  }, id);
  if (!ok) throw new Error(`missing [data-testid="${id}"]`);
}
async function openAboutPanel(win) {
  await win.waitForFunction(() => !!document.querySelector('[data-testid="global-bar"]'), null, { timeout: 20000 });
  await win.evaluate(() => {
    if (document.querySelector('[data-testid="settings-page"]')) return;
    const btn = document.querySelector('[data-testid="global-settings-button"]');
    if (btn) btn.click();
  });
  await win.waitForSelector('[data-testid="settings-page"]', { timeout: 10000 });
  await clickTestId(win, 'settings-nav-about');
  await win.waitForSelector('[data-testid="update-check"]', { timeout: 10000 });
}
async function readUpdateUi(win) {
  return win.evaluate(() => {
    const q = (sel) => document.querySelector(sel);
    return {
      currentVersion: q('[data-testid="update-current-version"]')?.textContent?.trim() || '',
      statusText: q('[data-testid="update-status"]')?.textContent?.trim() || '',
      latestVersion: q('[data-testid="update-latest-version"]')?.textContent?.trim() || '',
      notes: q('[data-testid="update-notes"]')?.textContent?.trim() || '',
      signingInfo: q('[data-testid="update-signing-info"]')?.textContent?.trim() || '',
      upgradeBtn: !!q('[data-testid="update-upgrade"]'),
      checkDisabled: !!q('[data-testid="update-check"]')?.disabled,
      manifestInput: !!q('[data-testid="update-manifest-url"]'),
      seen: Array.isArray(window.__otaSeen) ? window.__otaSeen : [],
    };
  });
}
function startServer(zipPath, info) {
  const zipBuf = fs.readFileSync(zipPath);
  const zipSha = crypto.createHash('sha256').update(zipBuf).digest('hex');
  const state = {
    mode: 'bad-sha', // bad-sha | bad-asar | good
    version: info.version,
    notes: info.notes,
    signing: info.signing,
    zipName: path.basename(zipPath),
    zipSha,
    zipSize: zipBuf.length,
    asarSha256: info.asarSha256,
  };
  const manifest = () => {
    const sha = state.mode === 'bad-sha' ? '0'.repeat(64) : state.zipSha;
    const asarSha = state.mode === 'bad-asar' ? '0'.repeat(64) : state.asarSha256;
    return {
      schema: 1,
      app: 'SeeleLink',
      version: state.version,
      notes: state.notes,
      publishedAt: new Date().toISOString(),
      signing: state.signing,
      url: `http://127.0.0.1:${port}/asset.zip`,
      sha256: sha,
      size: state.zipSize,
      asarSha256: asarSha,
      assets: {
        [`darwin-${process.arch}`]: {
          name: state.zipName,
          url: `http://127.0.0.1:${port}/asset.zip`,
          sha256: sha,
          size: state.zipSize,
          asarSha256: asarSha,
        },
      },
    };
  };
  const server = http.createServer((req, res) => {
    if (req.url.startsWith('/update-manifest.json')) {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify(manifest()));
      return;
    }
    if (req.url.startsWith('/asset.zip')) {
      res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': zipBuf.length });
      res.end(zipBuf);
      return;
    }
    res.writeHead(404);
    res.end('not found');
  });
  let port = 0;
  return new Promise((resolve, reject) => {
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      port = server.address().port;
      resolve({ server, state, port, manifestUrl: `http://127.0.0.1:${port}/update-manifest.json` });
    });
  });
}

(async () => {
  fs.mkdirSync(EVIDENCE, { recursive: true });
  if (!fs.existsSync(APP_A) || !fs.existsSync(APP_B)) {
    throw new Error(`prebuilt apps missing: A=${fs.existsSync(APP_A)} B=${fs.existsSync(APP_B)} (see header for build commands)`);
  }
  killInstalledProcesses();
  await sleep(400);
  fs.rmSync(WORK, { recursive: true, force: true });
  fs.mkdirSync(HOME_DIR, { recursive: true });
  fs.mkdirSync(path.join(HOME_DIR, '.seelelink'), { recursive: true });
  fs.mkdirSync(path.join(HOME_DIR, 'Library', 'Keychains'), { recursive: true });
  fs.mkdirSync(path.dirname(INSTALLED), { recursive: true });

  // Isolated temp keychain + HOME symlink so Electron safeStorage uses it.
  originalKeychains = readOriginalKeychains();
  fs.symlinkSync(TEMP_KEYCHAIN, path.join(HOME_DIR, 'Library', 'Keychains', 'login.keychain-db'));
  execFileSync('security', ['create-keychain', '-p', TEMP_KEYCHAIN_PASS, TEMP_KEYCHAIN]);
  execFileSync('security', ['unlock-keychain', '-p', TEMP_KEYCHAIN_PASS, TEMP_KEYCHAIN]);
  execFileSync('security', ['list-keychains', '-d', 'user', '-s', TEMP_KEYCHAIN, ...originalKeychains]);
  searchListChanged = true;

  fs.writeFileSync(path.join(HOME_DIR, '.seelelink', 'config.yaml'), [
    'settings:',
    '  controlApi:',
    '    enabled: false',
    '  mcpApi:',
    '    enabled: false',
    '  webBridge:',
    '    enabled: false',
    '  serial:',
    '    autoProbe: false',
    '    irProbe: false',
    '  startup:',
    '    autoLaunch: false',
    '    launchHidden: true',
    '  update:',
    '    autoCheck: false',
    'connections: []',
    'data: {}',
    '',
  ].join('\n'));

  execFileSync('ditto', [APP_A, INSTALLED]);
  const oldAsar = appAsar(INSTALLED);
  const oldDr = appDR(INSTALLED);
  const oldCdhash = appField(INSTALLED, 'CDHash');
  const oldVersion = appVersion(INSTALLED);
  const newAsar = appAsar(APP_B);
  const newDr = appDR(APP_B);
  const newCdhash = appField(APP_B, 'CDHash');
  const newVersion = appVersion(APP_B);
  const newAuthority = appField(APP_B, 'Authority');
  const newCertMatch = newDr.match(/certificate leaf = H"([0-9a-fA-F]+)"/);
  const newCertSha1 = newCertMatch ? newCertMatch[1].toLowerCase() : '';
  log(`old_version=${oldVersion} old_asar=${oldAsar} old_cdhash=${oldCdhash}`);
  log(`new_version=${newVersion} new_asar=${newAsar} new_cdhash=${newCdhash}`);
  log(`old_dr=${oldDr}`);
  log(`new_dr=${newDr}`);

  record('prebuilt-versions', oldVersion === '0.1.0' && newVersion === '0.1.1', `${oldVersion} -> ${newVersion}`);
  record('prebuilt-asar-differs', oldAsar !== newAsar, `${oldAsar.slice(0, 12)} -> ${newAsar.slice(0, 12)}`);
  record('prebuilt-same-designated-requirement', oldDr === newDr && newDr.includes(policy.PINNED_SIGNING.certificateSha1), newDr);

  // Package build B as the upgrade zip served by the mock OTA server.
  const zipPath = path.join(WORK, `SeeleLink-${newVersion}-mac-${process.arch}-upgrade.zip`);
  execFileSync('ditto', ['-c', '-k', '--sequesterRsrc', '--keepParent', APP_B, zipPath]);
  const zipSha = sha256File(zipPath);
  const srv = await startServer(zipPath, {
    version: newVersion,
    notes: 'OTA E2E 新版本 0.1.1：应用内下载、校验、原子替换并自动重启，保留密码与钥匙串。',
    signing: {
      bundleId: policy.PINNED_SIGNING.bundleId,
      identityName: policy.PINNED_SIGNING.identityName,
      authority: newAuthority || policy.PINNED_SIGNING.authority,
      certificateSha1: newCertSha1 || policy.PINNED_SIGNING.certificateSha1,
      designatedRequirement: newDr,
    },
    asarSha256: newAsar,
  });
  const appEnv = {
    SEELELINK_ALLOW_UPDATE_OVERRIDE: '1',
    SEELELINK_UPDATE_MANIFEST_URL: srv.manifestUrl,
  };

  // ── 1. Old app A: save fake password via real IPC ─────────────────────────
  let app = await launchApp(INSTALLED, path.join(HOME_DIR, 'user-data-A'), appEnv);
  let win = await app.firstWindow({ timeout: 20000 });
  await win.waitForLoadState('domcontentloaded');
  const saveRes = await win.evaluate(async ({ conn }) => window.electronAPI.saveConnection(conn), {
    conn: {
      id: CONN_ID,
      name: 'e2e-ota-ftp',
      type: 'ftp',
      host: '127.0.0.1',
      port: '2121',
      username: 'fake-user',
      password: FAKE_PASSWORD,
    },
  });
  record('A-save-connection', saveRes === 'saved', `result=${saveRes}`);
  const pubA = await win.evaluate(async (id) => {
    const list = await window.electronAPI.loadConnections();
    return list.find((c) => c.id === id) || null;
  }, CONN_ID);
  record('A-public-view-hasPassword', !!pubA && pubA.hasPassword === true && pubA.password === undefined,
    `hasPassword=${pubA && pubA.hasPassword}`);
  record('A-temp-keychain-item-created', keychainItemExists(KEYCHAIN_SERVICE, TEMP_KEYCHAIN), KEYCHAIN_SERVICE);

  const cfgA = readConfig();
  const blobA = ((cfgA.doc.connections || []).find((c) => c.id === CONN_ID) || {}).password;
  const cfgTextA = fs.readFileSync(cfgA.file, 'utf8');
  record('A-config-has-safe-blob', typeof blobA === 'string' && blobA.startsWith('safe:v1:') && blobA.length > 20,
    `prefix=${String(blobA).slice(0, 8)} len=${blobA ? blobA.length : 0}`);
  record('A-no-plaintext-fake-password', !cfgTextA.includes(FAKE_PASSWORD), 'fake plaintext not persisted');
  const configHashBefore = sha256File(cfgA.file);

  // One-time partition fix (req:<DR>) on the temp keychain item so the new
  // build (different cdhash) can decrypt without a Keychain prompt.
  const fix = spawnSync('bash', [
    path.join(ROOT, 'scripts', 'macos-keychain-partition-fix.sh'),
    '--app', INSTALLED,
    '--keychain', TEMP_KEYCHAIN,
    '--service', KEYCHAIN_SERVICE,
    '--account', KEYCHAIN_ACCOUNT,
  ], { cwd: ROOT, env: { ...process.env, SEELELINK_KEYCHAIN_PASSWORD: TEMP_KEYCHAIN_PASS }, encoding: 'utf8' });
  record('partition-fix-exit-0', fix.status === 0 && /status=updated/.test(fix.stdout || ''), `exit=${fix.status}`);

  // ── 2. In-app UI: bad SHA-256 fails with Chinese error, old app intact ────
  await openAboutPanel(win);
  await win.evaluate(() => {
    window.__otaSeen = [];
    if (!window.__otaOff) {
      window.__otaOff = window.electronAPI.onUpdateStatus((s) => {
        const last = window.__otaSeen[window.__otaSeen.length - 1];
        if (!last || last.status !== s.status) {
          window.__otaSeen.push({ status: s.status, stage: s.stage, progress: s.progress, error: s.error });
        } else {
          last.progress = s.progress;
        }
      });
    }
  });
  const ui0 = await readUpdateUi(win);
  record('UI-entry-and-version', ui0.currentVersion.includes(`v${oldVersion}`) && ui0.manifestInput,
    `current=${ui0.currentVersion} manifestInput=${ui0.manifestInput}`);

  srv.state.mode = 'bad-sha';
  await clickTestId(win, 'update-check');
  await waitFor(async () => {
    const ui = await readUpdateUi(win);
    return ui.statusText.includes('发现新版本') && ui.statusText.includes(newVersion) && ui.upgradeBtn ? ui : false;
  }, 20000, 'available (bad-sha manifest)');
  const uiAvail = await readUpdateUi(win);
  record('UI-check-shows-latest-notes-signing',
    uiAvail.latestVersion.includes(`v${newVersion}`)
      && uiAvail.notes.includes('OTA E2E 新版本')
      && uiAvail.signingInfo.includes('SeeleLink Local Signing')
      && uiAvail.signingInfo.toLowerCase().includes(newCertSha1.slice(0, 8)),
    `latest=${uiAvail.latestVersion} notes=${uiAvail.notes.slice(0, 20)} signing=${uiAvail.signingInfo.slice(0, 60)}`);

  await clickTestId(win, 'update-upgrade');
  const uiErr = await waitFor(async () => {
    const ui = await readUpdateUi(win);
    return ui.statusText.includes('更新失败') ? ui : false;
  }, 30000, 'Chinese error after bad sha256');
  record('UI-bad-sha256-rejected-with-chinese-error',
    uiErr.statusText.includes('SHA-256') && /校验失败/.test(uiErr.statusText),
    uiErr.statusText);
  const seenFail = uiErr.seen.map((s) => s.status);
  record('UI-failure-progress-stages', seenFail.includes('downloading') && seenFail.includes('verifying') && seenFail.includes('error'),
    seenFail.join(' → '));
  const stillOldAsar = appAsar(INSTALLED);
  record('failed-upgrade-keeps-old-app', stillOldAsar === oldAsar && appVersion(INSTALLED) === oldVersion,
    `asar=${stillOldAsar.slice(0, 12)} version=${appVersion(INSTALLED)}`);

  // ── 2b. Valid zip SHA-256 but mismatched app.asar hash -> rejected after extraction ──
  srv.state.mode = 'bad-asar';
  await clickTestId(win, 'update-check');
  await waitFor(async () => {
    const ui = await readUpdateUi(win);
    return ui.statusText.includes('发现新版本') && ui.upgradeBtn && !ui.checkDisabled ? ui : false;
  }, 20000, 'available (bad-asar manifest)');
  await clickTestId(win, 'update-upgrade');
  const uiAsarErr = await waitFor(async () => {
    const ui = await readUpdateUi(win);
    return ui.statusText.includes('更新失败') ? ui : false;
  }, 30000, 'Chinese error after bad asar sha256');
  record('UI-bad-asar-rejected-with-chinese-error',
    /app\.asar|内容校验/.test(uiAsarErr.statusText),
    uiAsarErr.statusText);
  const seenAsarFail = uiAsarErr.seen.map((s) => s.status);
  record('UI-bad-asar-progress-stages',
    seenAsarFail.includes('downloading') && seenAsarFail.includes('verifying')
      && seenAsarFail.includes('installing') && seenAsarFail.includes('error'),
    seenAsarFail.join(' → '));
  record('failed-asar-upgrade-keeps-old-app', appAsar(INSTALLED) === oldAsar && appVersion(INSTALLED) === oldVersion,
    `asar=${appAsar(INSTALLED).slice(0, 12)} version=${appVersion(INSTALLED)}`);

  // ── 3. In-app UI: good manifest -> download/verify/install/restart ───────
  srv.state.mode = 'good';
  const oldPid = app.process().pid;
  const pidsBeforeUpgrade = new Set(listAppProcesses().map((l) => Number.parseInt(l.split(/\s+/)[0], 10)));
  record('no-stale-installed-process-before-upgrade', pidsBeforeUpgrade.size === 1 && pidsBeforeUpgrade.has(oldPid),
    `pids=${[...pidsBeforeUpgrade].join(',')}`);
  const logFile = path.join(HOME_DIR, '.seelelink', 'electron.log');
  const logOffsetBefore = fs.existsSync(logFile) ? fs.statSync(logFile).size : 0;
  await clickTestId(win, 'update-check');
  await waitFor(async () => {
    const ui = await readUpdateUi(win);
    return ui.statusText.includes('发现新版本') && ui.upgradeBtn && !ui.checkDisabled ? ui : false;
  }, 20000, 'available (good manifest)');
  const closedPromise = new Promise((resolve) => app.once('close', () => resolve(true)));
  await clickTestId(win, 'update-upgrade');
  const closed = await Promise.race([closedPromise, sleep(90000).then(() => false)]);
  record('old-app-exited-after-install', closed === true, `oldPid=${oldPid} closed=${closed}`);

  // New app must auto-relaunch from the installed path and log the new version.
  const newProc = await waitFor(async () => {
    const procs = listAppProcesses().filter((line) => {
      const pid = Number.parseInt(line.split(/\s+/)[0], 10);
      return pid && pid !== oldPid && !pidsBeforeUpgrade.has(pid);
    });
    return procs.length ? procs[0] : false;
  }, 30000, 'auto-relaunched new app process');
  const newPid = Number.parseInt(newProc.split(/\s+/)[0], 10);
  log(`auto_relaunched_pid=${newPid} cmd=${newProc}`);
  const logAppended = await waitFor(() => {
    if (!fs.existsSync(logFile)) return false;
    const buf = fs.readFileSync(logFile);
    const appended = buf.subarray(Math.min(logOffsetBefore, buf.length)).toString('utf8');
    return appended.includes(`SeeleLink version ${newVersion}`) ? appended : false;
  }, 30000, 'new app startup log line');
  record('new-app-auto-relaunched', newPid !== oldPid && /SeeleLink version 0\.1\.1/.test(logAppended),
    `newPid=${newPid} logHasNewVersion=true`);
  record('auto-relaunch-progress-stages-logged',
    /status=downloading/.test(logAppended)
      && /status=verifying/.test(logAppended)
      && /status=installing/.test(logAppended)
      && /status=restarting/.test(logAppended),
    'downloading/verifying/installing/restarting logged');
  record('auto-relaunch-install-summary-logged',
    /\] installed target=/.test(logAppended)
      && /configUnchanged=true/.test(logAppended)
      && /keychainPresent=true->true/.test(logAppended),
    'install summary logged with config/keychain preserved');

  // Stop the auto-relaunched hidden instance before Playwright verification.
  try { process.kill(newPid, 'SIGTERM'); } catch { /* ignore */ }
  await waitFor(() => listAppProcesses().length === 0, 10000, 'auto-relaunched app exit').catch(async () => {
    for (const line of listAppProcesses()) {
      const pid = Number.parseInt(line.split(/\s+/)[0], 10);
      try { process.kill(pid, 'SIGKILL'); } catch { /* ignore */ }
    }
    await sleep(500);
  });

  // Verify installed app on disk.
  const installedAsar = appAsar(INSTALLED);
  const installedVersion = appVersion(INSTALLED);
  const installedDr = appDR(INSTALLED);
  const verify = spawnSync('codesign', ['--verify', '--deep', '--strict', '--verbose=2', INSTALLED], { encoding: 'utf8' });
  record('installed-app-is-new-version', installedVersion === newVersion && installedAsar === newAsar,
    `version=${installedVersion} asar=${installedAsar.slice(0, 12)}`);
  record('installed-app-same-signing-identity', installedDr === oldDr && verify.status === 0,
    `dr=${installedDr}`);
  const backupRoot = path.join(HOME_DIR, 'Library', 'Application Support', 'seelelink-backup');
  const backups = fs.existsSync(backupRoot) ? fs.readdirSync(backupRoot).filter((n) => n.endsWith('.app')) : [];
  const backupOk = backups.some((name) => {
    try { return appAsar(path.join(backupRoot, name)) === oldAsar; } catch { return false; }
  });
  record('old-version-backup-kept', backupOk, `backups=${backups.join(',')}`);
  const cfgAfter = readConfig();
  const blobAfter = ((cfgAfter.doc.connections || []).find((c) => c.id === CONN_ID) || {}).password;
  record('config-hash-and-blob-unchanged', sha256File(cfgAfter.file) === configHashBefore && blobAfter === blobA,
    `hashSame=${sha256File(cfgAfter.file) === configHashBefore} blobSame=${blobAfter === blobA}`);
  record('temp-keychain-item-still-present', keychainItemExists(KEYCHAIN_SERVICE, TEMP_KEYCHAIN), KEYCHAIN_SERVICE);

  // ── 4. Upgraded app decrypts the fake password (no prompt) ───────────────
  app = await launchApp(INSTALLED, path.join(HOME_DIR, 'user-data-verify'), appEnv);
  win = await app.firstWindow({ timeout: 20000 });
  await win.waitForLoadState('domcontentloaded');
  const info = await win.evaluate(async () => window.electronAPI.appGetInfo());
  record('new-app-reports-new-version', info && info.version === newVersion, `version=${info && info.version}`);
  const pubB = await win.evaluate(async (id) => {
    const list = await window.electronAPI.loadConnections();
    return list.find((c) => c.id === id) || null;
  }, CONN_ID);
  record('B-public-view-hasPassword', !!pubB && pubB.hasPassword === true && pubB.password === undefined && !pubB.passwordUnavailable,
    `hasPassword=${pubB && pubB.hasPassword} unavailable=${pubB && pubB.passwordUnavailable}`);
  const decryptRes = await app.evaluate(async ({ app: electronApp, safeStorage }, arg) => {
    const getReq = () => {
      if (process.mainModule && process.mainModule.require) return process.mainModule.require.bind(process.mainModule);
      const mod = process.getBuiltinModule('module');
      return mod.createRequire(`${electronApp.getAppPath()}/package.json`);
    };
    const req = getReq();
    const p = req('path');
    const appPath = electronApp.getAppPath();
    const ss = req(p.join(appPath, 'electron', 'secret-store.cjs'));
    const cs = req(p.join(appPath, 'electron', 'connection-store.cjs'));
    const store = ss.createSecretStore({ backend: ss.createElectronSafeStorageBackend(safeStorage) });
    const connStore = cs.createConnectionStore({ secretStore: store });
    const resolved = connStore.resolvePassword({ id: arg.id, password: arg.blob }, 'e2e connection password');
    return { ok: resolved.ok, password: resolved.password, error: resolved.error || null };
  }, { id: CONN_ID, blob: blobAfter });
  record('B-saved-password-decrypts-after-in-app-ota',
    decryptRes.ok === true && decryptRes.password === FAKE_PASSWORD,
    `ok=${decryptRes.ok} matched=${decryptRes.password === FAKE_PASSWORD} error=${decryptRes.error || 'none'}`);
  await app.close();

  const configHashAfterLaunch = sha256File(path.join(HOME_DIR, '.seelelink', 'config.yaml'));
  record('config-hash-unchanged-after-upgrade-and-launch', configHashAfterLaunch === configHashBefore,
    `${configHashBefore.slice(0, 12)} -> ${configHashAfterLaunch.slice(0, 12)}`);

  const summary = {
    ok: results.every((r) => r.ok),
    fakePasswordUsed: true,
    tempKeychain: TEMP_KEYCHAIN,
    old: { version: oldVersion, asarSha: oldAsar, cdhash: oldCdhash, dr: oldDr },
    new: { version: newVersion, asarSha: newAsar, cdhash: newCdhash, dr: newDr, authority: newAuthority, certSha1: newCertSha1, zipSha },
    autoRelaunchedPid: newPid,
    configHashBefore,
    configHashAfterLaunch,
    checks: results,
  };
  fs.writeFileSync(path.join(EVIDENCE, 'ota-e2e-result.json'), JSON.stringify(summary, null, 2) + '\n');
  fs.writeFileSync(path.join(EVIDENCE, 'ota-e2e-log.txt'), logLines.join('\n') + '\n');
  fs.writeFileSync(path.join(EVIDENCE, 'ota-e2e-electron-log-appended.txt'), logAppended);
  srv.server.close();
  restoreKeychains();
  spawnSync('security', ['delete-keychain', TEMP_KEYCHAIN], { encoding: 'utf8' });
  log(`OTA_E2E_OK checks=${results.length}`);
})().catch((err) => {
  log(`OTA_E2E_FAIL ${err && err.message ? err.message : err}`);
  try { killInstalledProcesses(); } catch { /* ignore */ }
  try { restoreKeychains(); } catch { /* ignore */ }
  try { fs.writeFileSync(path.join(EVIDENCE, 'ota-e2e-log.txt'), logLines.join('\n') + '\n'); } catch { /* ignore */ }
  try {
    fs.writeFileSync(path.join(EVIDENCE, 'ota-e2e-result.json'), JSON.stringify({ ok: false, error: String(err && err.stack || err), checks: results }, null, 2) + '\n');
  } catch { /* ignore */ }
  process.exit(1);
});
