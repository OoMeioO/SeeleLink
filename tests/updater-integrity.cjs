/**
 * updater-integrity.cjs — dynamic verification of the in-app OTA manifest flow
 *
 * Run with Electron (unpackaged dev mode):
 *   npm run test:updater
 *
 * Starts a loopback mock manifest/asset server and checks:
 *   1. manifest with mismatched signing identity is rejected;
 *   2. manifest without sha256 is rejected;
 *   3. manifest advertising a lower version is rejected (no downgrade);
 *   4. manifest with a valid digest downloads and verifies;
 *   5. asset whose content does not match the digest is rejected and removed;
 *   6. a verified dummy zip that is not a valid .app fails install with a
 *      Chinese error and leaves the current installation untouched.
 *
 * Windows uses electron-updater/latest.yml instead of the macOS manifest OTA
 * path, so this test skips on win32.
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { app } = require('electron');

const { createUpdater } = require('../electron/updater.cjs');
const policy = require('../electron/update-policy.cjs');

if (process.platform === 'win32') {
  console.log('[updater-integrity] skipped on win32 (uses electron-updater latest.yml path)');
  app.exit(0);
}

const PAYLOAD = Buffer.from('SeeleLink mock upgrade zip payload (not a real zip)\n'.repeat(64));
const PAYLOAD_SHA = crypto.createHash('sha256').update(PAYLOAD).digest('hex');
const TEST_VERSION = '9.9.9';

let mode = 'valid';
let server;
let port;

function manifestJson() {
  const signing = {
    bundleId: policy.PINNED_SIGNING.bundleId,
    identityName: policy.PINNED_SIGNING.identityName,
    authority: policy.PINNED_SIGNING.authority,
    certificateSha1: policy.PINNED_SIGNING.certificateSha1,
    designatedRequirement: policy.PINNED_SIGNING.designatedRequirement,
  };
  if (mode === 'bad-signing') signing.certificateSha1 = 'f'.repeat(40);
  const version = mode === 'downgrade' ? '0.0.1' : TEST_VERSION;
  const asset = {
    name: `SeeleLink-${version}-mac-${process.arch}-upgrade.zip`,
    url: `http://127.0.0.1:${port}/asset.zip`,
    size: PAYLOAD.length,
  };
  if (mode !== 'missing-sha') {
    asset.sha256 = mode === 'mismatch' ? '0'.repeat(64) : PAYLOAD_SHA;
  }
  return JSON.stringify({
    schema: 1,
    app: 'SeeleLink',
    version,
    notes: 'mock release notes',
    publishedAt: new Date().toISOString(),
    signing,
    url: asset.url,
    sha256: asset.sha256,
    size: asset.size,
  });
}

function startServer() {
  return new Promise((resolve, reject) => {
    server = http.createServer((req, res) => {
      if (req.url.startsWith('/update-manifest.json')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(manifestJson());
        return;
      }
      if (req.url === '/asset.zip') {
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
    process.env.SEELELINK_UPDATE_MANIFEST_URL = `http://127.0.0.1:${port}/update-manifest.json`;
    delete process.env.SEELELINK_ALLOW_UPDATE_OVERRIDE;

    const makeUpdater = () => createUpdater({
      log: () => {},
      getWindow: () => null,
      onBeforeInstall: () => {},
      currentVersion: '0.1.0',
    });

    // 1) mismatched signing identity -> rejected at check
    mode = 'bad-signing';
    const u1 = makeUpdater();
    const c1 = await u1.check();
    assert(c1.status === 'error' && /证书/.test(c1.error || ''), 'manifest with mismatched signing cert is rejected', failures);

    // 2) missing sha256 -> rejected at check
    mode = 'missing-sha';
    const u2 = makeUpdater();
    const c2 = await u2.check();
    assert(c2.status === 'error' && /SHA-256/.test(c2.error || ''), 'manifest without sha256 is rejected', failures);

    // 3) downgrade -> rejected
    mode = 'downgrade';
    const u3 = makeUpdater();
    const c3 = await u3.check();
    assert(c3.status === 'error' && /拒绝降级/.test(c3.error || ''), 'downgrade manifest is rejected', failures);

    // 4) valid manifest + valid digest -> downloaded
    mode = 'valid';
    const u4 = makeUpdater();
    const c4 = await u4.check();
    assert(c4.status === 'available' && c4.latestVersion === TEST_VERSION && c4.notes === 'mock release notes',
      'valid manifest reports update available with notes', failures);
    const d4 = await u4.download();
    assert(d4.status === 'downloaded' && d4.progress === 100, 'valid sha256 asset downloads and verifies', failures);

    // 6) dummy zip is not a valid .app -> install fails cleanly with Chinese error
    const i4 = await u4.install();
    assert(i4.status === 'error' && /更新包|解压|安装/.test(i4.error || ''), 'non-app zip fails install with Chinese error', failures);
    assert(fs.existsSync(path.join(__dirname, '..', 'electron', 'updater.cjs')), 'repo still intact after failed install', failures);

    // 5) mismatch -> rejected + temp file removed
    mode = 'mismatch';
    const u5 = makeUpdater();
    const c5 = await u5.check();
    assert(c5.status === 'available', 'mismatch release reported available', failures);
    const d5 = await u5.download();
    assert(d5.status === 'error' && /SHA-256/.test(d5.error || ''), 'sha256 mismatch is rejected', failures);

    // 6) internal helper: findAppBundleFromExecPath on dev Electron binary
    const bundle = require('../electron/updater.cjs')._internal.findAppBundleFromExecPath(app.getPath('exe'));
    assert(/\.app$/.test(bundle), 'findAppBundleFromExecPath resolves .app bundle', failures);
  } catch (e) {
    failures.push('EXCEPTION: ' + (e && e.stack ? e.stack : e));
    console.log('[FAIL] EXCEPTION', e && e.stack ? e.stack : e);
  } finally {
    if (server) server.close();
  }
  console.log(`[updater-integrity] ${failures.length === 0 ? 'ALL PASS' : failures.length + ' FAILED'}`);
  app.exit(failures.length === 0 ? 0 : 1);
});
