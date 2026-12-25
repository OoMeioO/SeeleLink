/**
 * ota-source.cjs — multi-source manifest / mirror / split-part helpers for OTA
 *
 * Kept free of Electron imports so the failover logic can be unit-tested with
 * injected fetch/download functions. `updater.cjs` wires in Electron `net.fetch`.
 *
 * Rules:
 *   - Manifest sources are tried in order. Timeout, HTTP error (e.g. 404) or
 *     manifest validation failure falls through to the next source; if every
 *     source fails, a single Chinese error lists each source and reason.
 *   - Asset mirrors (`asset.urls`) are tried in order; each mirror's download
 *     must match the manifest size and SHA-256 before it is accepted. A failed
 *     mirror is deleted and the next one is tried.
 *   - When `asset.parts` is present, every part is downloaded (with per-part
 *     mirror failover), verified, merged in order, and the merged zip is
 *     verified against the whole-package size and SHA-256.
 */
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { pipeline } = require('stream/promises');
const policy = require('./update-policy.cjs');

function errMessage(err) {
  return err && err.message ? err.message : String(err);
}

function formatFailures(failures) {
  return failures
    .map((f, i) => `[${i + 1}] ${f.url}：${f.message}`)
    .join('；');
}

function sha256File(file) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(file);
    stream.on('data', (d) => hash.update(d));
    stream.on('end', () => resolve(hash.digest('hex')));
    stream.on('error', reject);
  });
}

/**
 * Try each manifest URL in order; validate each response before accepting it.
 * @returns validated manifest extended with `manifestUrl`.
 */
async function fetchManifestWithFallback({
  urls,
  fetchJson,
  validate,
  timeoutForUrl,
  publicTimeoutMs = policy.DEFAULT_PUBLIC_TIMEOUT_MS,
  privateTimeoutMs = policy.DEFAULT_PRIVATE_TIMEOUT_MS,
}) {
  const list = Array.isArray(urls) ? urls : [];
  if (!list.length) throw new Error('未配置更新源地址');
  const failures = [];
  for (const url of list) {
    try {
      const timeoutMs = typeof timeoutForUrl === 'function'
        ? timeoutForUrl(url)
        : policy.mirrorTimeoutMs(url, { privateMs: privateTimeoutMs, publicMs: publicTimeoutMs });
      const raw = await fetchJson(url, timeoutMs);
      const validated = validate(raw, url);
      return { ...validated, manifestUrl: url };
    } catch (err) {
      failures.push({ url, message: errMessage(err), status: err && err.status });
    }
  }
  throw new Error(`所有更新源均不可用（已尝试 ${list.length} 个源）：${formatFailures(failures)}`);
}

function buildMirrorList(item, manifestUrl) {
  const raw = Array.isArray(item && item.urls) && item.urls.length
    ? item.urls
    : (item && item.url ? [item.url] : []);
  return policy.orderMirrors(raw, manifestUrl);
}

/**
 * Try each mirror for one file. A mirror only succeeds after the downloaded
 * file matches the expected size and SHA-256.
 */
async function tryDownloadMirrors({
  mirrors,
  destPath,
  expectedSize,
  expectedSha256,
  label,
  downloadOne,
  sha256,
  onProgress,
  onAttempt,
  onVerify,
  timeoutForUrl,
  publicTimeoutMs = policy.DEFAULT_PUBLIC_TIMEOUT_MS,
  privateTimeoutMs = policy.DEFAULT_PRIVATE_TIMEOUT_MS,
}) {
  const failures = [];
  for (const url of mirrors) {
    try {
      if (typeof onAttempt === 'function') onAttempt(url);
      try { fs.rmSync(destPath, { force: true }); } catch { /* ignore */ }
      const timeoutMs = typeof timeoutForUrl === 'function'
        ? timeoutForUrl(url)
        : policy.mirrorTimeoutMs(url, { privateMs: privateTimeoutMs, publicMs: publicTimeoutMs });
      await downloadOne(url, destPath, { expectedSize, onProgress, timeoutMs });
      const stat = fs.existsSync(destPath) ? fs.statSync(destPath) : null;
      if (!stat) throw new Error('下载文件不存在');
      if (expectedSize && stat.size !== Number(expectedSize)) {
        throw new Error(`文件大小不一致（期望 ${expectedSize}，实际 ${stat.size}）`);
      }
      if (typeof onVerify === 'function') onVerify(url);
      const actualSha = await sha256(destPath);
      if (expectedSha256 && actualSha !== expectedSha256) {
        throw new Error('SHA-256 校验失败');
      }
      return { url, size: stat.size, sha256: actualSha };
    } catch (err) {
      failures.push({ url, message: errMessage(err) });
      try { fs.rmSync(destPath, { force: true }); } catch { /* ignore */ }
    }
  }
  throw new Error(`${label}失败（已尝试 ${mirrors.length} 个镜像）：${formatFailures(failures)}`);
}

/**
 * Download an asset (single zip or split parts) to `zipPath`, verifying size
 * and SHA-256. Parts are merged in manifest order and cleaned up afterwards.
 */
async function downloadAsset({
  asset,
  destDir,
  zipPath,
  manifestUrl,
  downloadOne,
  sha256 = sha256File,
  onProgress,
  onAttempt,
  onVerify,
  timeoutForUrl,
  publicTimeoutMs,
  privateTimeoutMs,
}) {
  if (!asset || typeof asset !== 'object') throw new Error('更新清单缺少安装包信息');
  fs.mkdirSync(destDir, { recursive: true });
  const parts = Array.isArray(asset.parts) && asset.parts.length ? asset.parts : null;
  const report = (pct) => {
    if (typeof onProgress === 'function') onProgress(Math.max(0, Math.min(100, Math.floor(pct))));
  };

  if (!parts) {
    const mirrors = buildMirrorList(asset, manifestUrl);
    if (!mirrors.length) throw new Error('更新清单缺少安装包下载地址');
    const out = await tryDownloadMirrors({
      mirrors,
      destPath: zipPath,
      expectedSize: asset.size,
      expectedSha256: asset.sha256,
      label: '更新包下载',
      downloadOne,
      sha256,
      onProgress: report,
      onAttempt,
      onVerify,
      timeoutForUrl,
      publicTimeoutMs,
      privateTimeoutMs,
    });
    report(100);
    return { zipPath, size: out.size, sha256: out.sha256, parts: null, source: out.url };
  }

  const partPaths = [];
  const partResults = [];
  const totalSize = Number(asset.size) || parts.reduce((acc, p) => acc + (Number(p.size) || 0), 0);
  let completedBytes = 0;
  try {
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      const mirrors = buildMirrorList(part, manifestUrl);
      if (!mirrors.length) throw new Error(`更新清单第 ${i + 1} 个分卷缺少下载地址`);
      const partPath = path.join(destDir, `part-${i + 1}-${String(part.name || `part${i + 1}`).replace(/[\\/]/g, '_')}`);
      const partSize = Number(part.size) || 0;
      const partProgress = (pct) => {
        if (!totalSize) return;
        const within = partSize * (Math.max(0, Math.min(100, Number(pct) || 0)) / 100);
        report(((completedBytes + within) / totalSize) * 100);
      };
      const out = await tryDownloadMirrors({
        mirrors,
        destPath: partPath,
        expectedSize: part.size,
        expectedSha256: part.sha256,
        label: `更新包分卷 ${i + 1}/${parts.length} 下载`,
        downloadOne,
        sha256,
        onProgress: partProgress,
        onAttempt,
        timeoutForUrl,
        publicTimeoutMs,
        privateTimeoutMs,
      });
      partPaths.push(partPath);
      partResults.push({ name: part.name, size: out.size, sha256: out.sha256, source: out.url });
      completedBytes += out.size;
    }

    try { fs.rmSync(zipPath, { force: true }); } catch { /* ignore */ }
    fs.writeFileSync(zipPath, Buffer.alloc(0));
    for (const p of partPaths) {
      await pipeline(fs.createReadStream(p), fs.createWriteStream(zipPath, { flags: 'a' }));
    }

    const mergedSize = fs.statSync(zipPath).size;
    if (asset.size && mergedSize !== Number(asset.size)) {
      throw new Error(`更新包合并后大小校验失败（期望 ${asset.size}，实际 ${mergedSize}）`);
    }
    if (typeof onVerify === 'function') onVerify();
    const mergedSha = await sha256(zipPath);
    if (mergedSha !== asset.sha256) {
      throw new Error('更新包合并后校验失败（SHA-256 与更新清单不一致），已拒绝安装');
    }
    report(100);
    return { zipPath, size: mergedSize, sha256: mergedSha, parts: partResults, source: partResults[0] ? partResults[0].source : null };
  } catch (err) {
    try { fs.rmSync(zipPath, { force: true }); } catch { /* ignore */ }
    throw err;
  } finally {
    for (const p of partPaths) {
      try { fs.rmSync(p, { force: true }); } catch { /* ignore */ }
    }
  }
}

module.exports = {
  sha256File,
  fetchManifestWithFallback,
  tryDownloadMirrors,
  downloadAsset,
};
