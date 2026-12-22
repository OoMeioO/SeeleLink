/**
 * updater-integrity.cjs — dynamic verification of update package hashing
 *
 * Run with Electron (unpackaged dev mode):
 *   npm run test:updater
 *
 * Starts a loopback mock Release API and checks:
 *   1. asset without sha256 digest is rejected (not downloaded/installed);
 *   2. asset with valid digest downloads and verifies;
 *   3. asset whose content does not match the digest is rejected and removed.
 *
 * Windows uses electron-updater/latest.yml instead of the macOS/Linux pkg
 * path, so this test skips on win32.
 */
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { app } = require('electron');

const { createUpdater } = require('../electron/updater.cjs');

if (process.platform === 'win32') {
  console.log('[updater-integrity] skipped on win32 (uses electron-updater latest.yml path)');
  app.exit(0);
}

const PAYLOAD = Buffer.from('SeeleLink mock installer payload\n'.repeat(64));
const PAYLOAD_SHA = crypto.createHash('sha256').update(PAYLOAD).digest('hex');
const TEST_VERSION = '9.9.9';
const ext = process.platform === 'darwin' ? 'pkg' : 'AppImage';
const ASSET_NAME = `SeeleLink-${TEST_VERSION}-mock-${process.arch}.${ext}`;
const DEST = path.join(os.tmpdir(), `SeeleLink-${TEST_VERSION}-${process.arch}.${ext}`);

let mode = 'missing-digest'; // missing-digest | valid | mismatch
let server;
let port;

function releaseJson() {
  const asset = {
    name: ASSET_NAME,
    browser_download_url: `http://127.0.0.1:${port}/asset`,
    size: PAYLOAD.length,
  };
  if (mode === 'valid') asset.digest = `sha256:${PAYLOAD_SHA}`;
  if (mode === 'mismatch') asset.digest = `sha256:${'0'.repeat(64)}`;
  return JSON.stringify({
    tag_name: `v${TEST_VERSION}`,
    name: `v${TEST_VERSION}`,
    html_url: `http://127.0.0.1:${port}/release`,
    body: 'mock release',
    assets: [asset],
  });
}

function startServer() {
  return new Promise((resolve, reject) => {
    server = http.createServer((req, res) => {
      if (req.url.startsWith('/repos/test/repo/releases/latest')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(releaseJson());
        return;
      }
      if (req.url === '/asset') {
        res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': PAYLOAD.length });
        res.end(PAYLOAD);
        return;
      }
      res.writeHead(404);
      res.end('not found');
    });
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      port = server.address().port;
      resolve();
    });
  });
}

function cleanupDest() {
  try { fs.rmSync(DEST, { force: true }); } catch { /* ignore */ }
}

function assert(cond, msg, failures) {
  if (cond) console.log(`[PASS] ${msg}`);
  else { console.log(`[FAIL] ${msg}`); failures.push(msg); }
}

app.disableHardwareAcceleration();

app.whenReady().then(async () => {
  const failures = [];
  try {
    await startServer();
    process.env.SEELELINK_FORCE_UPDATE = '1';
    process.env.SEELELINK_UPDATE_API = `http://127.0.0.1:${port}`;
    process.env.SEELELINK_GITHUB_REPO = 'test/repo';

    const makeUpdater = () => createUpdater({
      log: () => {},
      getWindow: () => null,
      onBeforeInstall: () => {},
      currentVersion: '0.1.0',
    });

    // 1) missing digest -> rejected
    cleanupDest();
    mode = 'missing-digest';
    const updater1 = makeUpdater();
    const checked1 = await updater1.check();
    assert(checked1.status === 'available', 'mock release reported available', failures);
    const dl1 = await updater1.download();
    assert(dl1.status === 'error' && /digest/i.test(dl1.error || ''), 'asset without digest is rejected', failures);
    assert(!fs.existsSync(DEST), 'no file left after missing-digest rejection', failures);

    // 2) valid digest -> downloaded + verified
    cleanupDest();
    mode = 'valid';
    const updater2 = makeUpdater();
    const checked2 = await updater2.check();
    assert(checked2.status === 'available', 'valid-digest release reported available', failures);
    const dl2 = await updater2.download();
    assert(dl2.status === 'downloaded', 'valid sha256 digest downloads successfully', failures);
    const onDisk = fs.existsSync(DEST) ? fs.readFileSync(DEST) : Buffer.alloc(0);
    const diskSha = crypto.createHash('sha256').update(onDisk).digest('hex');
    assert(diskSha === PAYLOAD_SHA, 'downloaded file matches expected sha256', failures);

    // 3) mismatch -> rejected + file removed
    cleanupDest();
    mode = 'mismatch';
    const updater3 = makeUpdater();
    const checked3 = await updater3.check();
    assert(checked3.status === 'available', 'mismatch release reported available', failures);
    const dl3 = await updater3.download();
    assert(dl3.status === 'error' && /sha256/i.test(dl3.error || ''), 'sha256 mismatch is rejected', failures);
    assert(!fs.existsSync(DEST), 'mismatched file is deleted', failures);
  } catch (e) {
    failures.push('EXCEPTION: ' + (e && e.stack ? e.stack : e));
    console.log('[FAIL] EXCEPTION', e && e.stack ? e.stack : e);
  } finally {
    cleanupDest();
    if (server) server.close();
  }
  console.log(`[updater-integrity] ${failures.length === 0 ? 'ALL PASS' : failures.length + ' FAILED'}`);
  app.exit(failures.length === 0 ? 0 : 1);
});
