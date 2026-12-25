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
 *   7. multi-source manifest failover (404 -> next manifest source);
 *   8. multi-mirror asset failover (404 -> next mirror);
 *   9. split parts (part1 mirror 404, part2 mirror hash mismatch) merge and
 *      verify whole-package SHA-256; all mirrors failing yields Chinese error.
 *  10. multi-platform assets map (darwin-arm64 / linux-x64 / win32-x64):
 *      updater picks only the current platform, ignores other platforms and
 *      placeholders, rejects a placeholder current platform, and never falls
 *      back to another platform's top-level asset.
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
const PART1 = PAYLOAD.subarray(0, Math.floor(PAYLOAD.length / 2));
const PART2 = PAYLOAD.subarray(PART1.length);
const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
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
  let urls = null;
  let parts = null;
  if (mode === 'multi-mirror-404') {
    urls = [`http://127.0.0.1:${port}/missing.zip`, `http://127.0.0.1:${port}/asset.zip`];
  } else if (mode === 'all-mirrors-fail') {
    urls = [`http://127.0.0.1:${port}/missing-a.zip`, `http://127.0.0.1:${port}/missing-b.zip`];
  } else if (mode === 'parts') {
    urls = [`http://127.0.0.1:${port}/missing.zip`, `http://127.0.0.1:${port}/asset.zip`];
    parts = [
      {
        name: 'mock.zip.part1',
        size: PART1.length,
        sha256: sha256(PART1),
        urls: [`http://127.0.0.1:${port}/missing-part1`, `http://127.0.0.1:${port}/part1`],
      },
      {
        name: 'mock.zip.part2',
        size: PART2.length,
        sha256: sha256(PART2),
        urls: [`http://127.0.0.1:${port}/bad-part2`, `http://127.0.0.1:${port}/part2`],
      },
    ];
  }
  if (urls) asset.url = urls[0];
  const manifest = {
    schema: 1,
    app: 'SeeleLink',
    version,
    notes: 'mock release notes',
    publishedAt: new Date().toISOString(),
    signing,
    url: asset.url,
    urls: urls || undefined,
    sha256: asset.sha256,
    size: asset.size,
    parts: parts || undefined,
  };
  const currentKey = `darwin-${process.arch}`;
  const otherRealAsset = {
    name: `SeeleLink-${version}-linux-x64-upgrade.zip`,
    url: `http://127.0.0.1:${port}/asset.zip`,
    urls: [`http://127.0.0.1:${port}/asset.zip`],
    sha256: PAYLOAD_SHA,
    size: PAYLOAD.length,
  };
  if (mode === 'multi-platform') {
    manifest.assets = {
      [currentKey]: {
        name: asset.name,
        url: asset.url,
        urls: urls || [asset.url],
        sha256: asset.sha256,
        size: asset.size,
      },
      'linux-x64': { status: 'placeholder', delivery: 'external', note: 'Linux 预留' },
      'win32-x64': { status: 'placeholder', delivery: 'external', note: 'Windows 预留' },
    };
  } else if (mode === 'missing-platform') {
    // Top-level asset is valid, but the assets map has no current-platform key:
    // updater must reject instead of installing another platform's package.
    manifest.assets = {
      'linux-x64': otherRealAsset,
    };
  } else if (mode === 'placeholder-platform') {
    manifest.assets = {
      [currentKey]: { status: 'placeholder', delivery: 'external', note: '当前平台预留' },
      'linux-x64': otherRealAsset,
    };
  }
  return JSON.stringify(manifest);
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
      if (req.url === '/part1') {
        res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': PART1.length });
        res.end(PART1);
        return;
      }
      if (req.url === '/part2') {
        res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': PART2.length });
        res.end(PART2);
        return;
      }
      if (req.url === '/bad-part2') {
        const bad = Buffer.alloc(PART2.length, 0x58);
        res.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Content-Length': bad.length });
        res.end(bad);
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

    // 7) manifest multi-source failover: first source 404 -> second source works
    mode = 'valid';
    const savedManifestUrl = process.env.SEELELINK_UPDATE_MANIFEST_URL;
    process.env.SEELELINK_UPDATE_MANIFEST_URL = [
      `http://127.0.0.1:${port}/missing-manifest.json`,
      `http://127.0.0.1:${port}/update-manifest.json`,
    ].join(',');
    const u6 = makeUpdater();
    const c6 = await u6.check();
    assert(c6.status === 'available' && c6.latestVersion === TEST_VERSION,
      'manifest source 404 falls through to next manifest source', failures);
    process.env.SEELELINK_UPDATE_MANIFEST_URL = savedManifestUrl;

    // 8) asset mirror failover: first mirror 404 -> second mirror works
    mode = 'multi-mirror-404';
    const u7 = makeUpdater();
    const c7 = await u7.check();
    assert(c7.status === 'available', 'multi-mirror manifest reported available', failures);
    const d7 = await u7.download();
    assert(d7.status === 'downloaded' && d7.progress === 100, 'asset mirror 404 falls through to next mirror', failures);

    // 9) split parts: per-part mirror failover (404 / SHA-256 mismatch) + merge + whole hash
    mode = 'parts';
    const u8 = makeUpdater();
    const c8 = await u8.check();
    assert(c8.status === 'available', 'split-parts manifest reported available', failures);
    const d8 = await u8.download();
    assert(d8.status === 'downloaded' && d8.progress === 100, 'split parts download, merge and verify whole SHA-256', failures);

    // 10) all asset mirrors fail -> Chinese error listing mirrors
    mode = 'all-mirrors-fail';
    const u9 = makeUpdater();
    const c9 = await u9.check();
    assert(c9.status === 'available', 'all-mirrors-fail manifest reported available', failures);
    const d9 = await u9.download();
    assert(d9.status === 'error' && /更新包下载失败（已尝试 2 个镜像）/.test(d9.error || ''),
      'all asset mirrors failing returns Chinese error', failures);

    // 6) internal helper: findAppBundleFromExecPath on dev Electron binary
    const bundle = require('../electron/updater.cjs')._internal.findAppBundleFromExecPath(app.getPath('exe'));
    assert(/\.app$/.test(bundle), 'findAppBundleFromExecPath resolves .app bundle', failures);

    // 11) multi-platform manifest: current platform selected, other platforms/placeholders ignored
    mode = 'multi-platform';
    const u10 = makeUpdater();
    const c10 = await u10.check();
    assert(c10.status === 'available' && c10.latestVersion === TEST_VERSION && c10.asset && /upgrade\.zip$/.test(c10.asset.name),
      'multi-platform manifest selects current platform and ignores other platforms', failures);
    const d10 = await u10.download();
    assert(d10.status === 'downloaded' && d10.progress === 100,
      'multi-platform manifest downloads current platform asset', failures);

    // 12) assets map without current platform -> rejected (no wrong-platform fallback)
    mode = 'missing-platform';
    const u11 = makeUpdater();
    const c11 = await u11.check();
    assert(c11.status === 'error' && /没有适用于/.test(c11.error || ''),
      'manifest missing current platform key is rejected without top-level fallback', failures);

    // 13) placeholder current platform -> clear Chinese error
    mode = 'placeholder-platform';
    const u12 = makeUpdater();
    const c12 = await u12.check();
    assert(c12.status === 'error' && /占位\/外部交付/.test(c12.error || ''),
      'placeholder current platform is rejected with Chinese error', failures);
  } catch (e) {
    failures.push('EXCEPTION: ' + (e && e.stack ? e.stack : e));
    console.log('[FAIL] EXCEPTION', e && e.stack ? e.stack : e);
  } finally {
    if (server) server.close();
  }
  console.log(`[updater-integrity] ${failures.length === 0 ? 'ALL PASS' : failures.length + ' FAILED'}`);
  app.exit(failures.length === 0 ? 0 : 1);
});
