#!/usr/bin/env node
/**
 * publish-ota.cjs — one-shot OTA release publisher (Owner decision 2026-12-25)
 *
 * Final distribution layout:
 *   - Gitee only hosts `update-manifest.json` + `SHA256SUMS` at the repo root
 *     (updated with main). Gitee Release attachments are NOT used for package
 *     bodies / parts and no GITEE_TOKEN is needed.
 *   - Package bodies (zip + optional parts) live on the 106 primary and 177
 *     mirror read-only static services. Each host keeps the latest 3 versions
 *     (current + previous 2); older packages/parts are pruned automatically.
 *   - Manifest `assets` is keyed by platform-arch: `darwin-arm64`,
 *     `linux-x64`, `win32-x64` (reserved; missing platforms are written as
 *     placeholders / external delivery notes). All platforms share one version.
 *   - Updater default source order: 106 -> 177 -> Gitee raw (manifest/checksum
 *     only) -> GitHub Release (optional last fallback).
 *
 * Steps:
 *   1. Read one or more signed upgrade zips + .meta.json produced by
 *      scripts/macos-build-upgrade.sh (re-verifying zip SHA-256/size).
 *   2. Split each zip into parts <= 95MB (kept for Gitee/other fallback
 *      compatibility; 106/177 can also serve the whole zip).
 *   3. Generate update-manifest.json (106/177 urls only, 3-platform assets map
 *      with placeholders) and SHA256SUMS (manifest + assets/parts).
 *   4. Sync assets + manifest + SHA256SUMS to the 106/177 read-only static
 *      services (assets first, manifest, then SHA256SUMS), then prune old
 *      versions beyond the retention window (never deleting assets referenced
 *      by the latest manifest).
 *   5. Commit and push update-manifest.json + SHA256SUMS to Gitee main so the
 *      Gitee raw fallback serves them.
 *
 * Usage: node scripts/publish-ota.cjs [options]
 */
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');
const policy = require('../electron/update-policy.cjs');

const ROOT = path.resolve(__dirname, '..');
const DEFAULT_PART_SIZE = 95000000; // 95 MB decimal
const DEFAULT_BASE_URLS = [
  'http://10.18.224.106:8088',
  'http://10.18.224.177:8088',
];
const DEFAULT_HOSTS = ['amax-106', 'dev-177'];
const DEFAULT_REMOTE_DIR = '~/seelelink-ota';
const DEFAULT_KEEP_VERSIONS = 3;
const STANDARD_PLATFORMS = ['darwin-arm64', 'linux-x64', 'win32-x64'];
const PLATFORM_KEY_RE = /^(darwin|linux|win32)-(arm64|x64)$/;
// Matches published package/parts files, e.g.
//   SeeleLink-0.1.0-mac-arm64-upgrade.zip
//   SeeleLink-0.1.0-mac-arm64-upgrade.zip.part1
//   SeeleLink-0.2.0-linux-x64-upgrade.zip
const ASSET_FILE_RE = /^SeeleLink-(\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?)-(?:mac|darwin|linux|win32)-(?:arm64|x64)-upgrade\.zip(?:\.part\d+)?$/;

const PLACEHOLDER_NOTES = {
  'darwin-arm64': 'macOS arm64 安装包预留：mac 本机构建后经 --package darwin-arm64=<zip> 发布',
  'linux-x64': 'Linux x64 安装包预留：106 上构建后经 --package linux-x64=<zip> 发布',
  'win32-x64': 'Windows x64 安装包预留：Bronya 侧局域网构建后外部交付，经 --package win32-x64=<zip> 发布',
};

function sha256File(file) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(file);
    stream.on('data', (d) => hash.update(d));
    stream.on('end', () => resolve(hash.digest('hex')));
    stream.on('error', reject);
  });
}

function sha256FileSync(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

function mb(bytes) {
  return `${(Number(bytes) / 1000000).toFixed(2)} MB`;
}

function validatePlatformKey(key) {
  const value = String(key || '').trim();
  if (!PLATFORM_KEY_RE.test(value)) {
    throw new Error(`无效的平台键：${key}（示例：darwin-arm64、linux-x64、win32-x64）`);
  }
  return value;
}

function derivePlatformKey(meta) {
  if (meta && typeof meta.platform === 'string' && meta.platform.trim()) {
    return validatePlatformKey(meta.platform);
  }
  const arch = (meta && meta.arch) || 'arm64';
  return validatePlatformKey(`darwin-${arch}`);
}

function splitFileIntoParts(file, partSize, outDir) {
  const base = path.basename(file);
  for (const name of fs.readdirSync(outDir)) {
    if (name.startsWith(`${base}.part`) && /^\d+$/.test(name.slice(base.length + 5))) {
      fs.rmSync(path.join(outDir, name), { force: true });
    }
  }
  const total = fs.statSync(file).size;
  if (total <= partSize) return [];
  const parts = [];
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.alloc(4 * 1024 * 1024);
    let offset = 0;
    let index = 0;
    while (offset < total) {
      index += 1;
      const size = Math.min(partSize, total - offset);
      const name = `${base}.part${index}`;
      const partPath = path.join(outDir, name);
      const outFd = fs.openSync(partPath, 'w');
      try {
        let written = 0;
        while (written < size) {
          const toRead = Math.min(buf.length, size - written);
          const n = fs.readSync(fd, buf, 0, toRead, offset + written);
          if (n <= 0) throw new Error(`读取升级包失败（${file}）`);
          fs.writeSync(outFd, buf, 0, n);
          written += n;
        }
      } finally {
        fs.closeSync(outFd);
      }
      parts.push({ name, path: partPath, size, sha256: sha256FileSync(partPath) });
      offset += size;
    }
  } finally {
    fs.closeSync(fd);
  }
  return parts;
}

function normalizeSigningFromMeta(meta) {
  const s = (meta && meta.signing) || {};
  return {
    bundleId: meta && meta.bundleId ? meta.bundleId : 'com.seelelink.app',
    identityName: s.identityName || '',
    authority: s.authority || s.identityName || '',
    certificateSha1: String(s.identitySha1 || s.certificateSha1 || '').toLowerCase(),
    designatedRequirement: s.designatedRequirement || '',
  };
}

/**
 * Build the multi-platform OTA manifest.
 *
 * `packages` entries: { platformKey, zipName, zipSize, zipSha, asarSha256, parts }
 * Missing standard platforms are emitted as placeholder entries (external
 * delivery) so the manifest structure is reserved for the three-platform plan.
 * Asset URLs point only to the 106/177 intranet mirrors (never Gitee Release).
 */
function buildManifest({
  version,
  notes,
  publishedAt,
  signing,
  packages,
  baseUrls,
  placeholders = STANDARD_PLATFORMS,
}) {
  if (!Array.isArray(baseUrls) || baseUrls.length === 0) throw new Error('缺少 106/177 镜像基础地址');
  if (!Array.isArray(packages) || packages.length === 0) throw new Error('至少需要一个平台升级包');
  if (!signing || !signing.certificateSha1 || !signing.authority || !signing.designatedRequirement) {
    throw new Error('缺少固定签名元数据（signing）');
  }
  const joinUrl = (base, name) => `${String(base).replace(/\/+$/, '')}/${encodeURIComponent(name)}`;
  const seen = new Set();
  const realAssets = new Map();
  for (const pkg of packages) {
    const key = validatePlatformKey(pkg.platformKey);
    if (seen.has(key)) throw new Error(`平台键重复：${key}`);
    seen.add(key);
    const urls = baseUrls.map((base) => joinUrl(base, pkg.zipName));
    const asset = {
      name: pkg.zipName,
      url: urls[0],
      urls,
      sha256: String(pkg.zipSha).toLowerCase(),
      size: Number(pkg.zipSize),
    };
    if (pkg.asarSha256) asset.asarSha256 = String(pkg.asarSha256).toLowerCase();
    if (Array.isArray(pkg.parts) && pkg.parts.length) {
      asset.parts = pkg.parts.map((p) => {
        const partUrls = baseUrls.map((base) => joinUrl(base, p.name));
        return {
          name: p.name,
          size: Number(p.size),
          sha256: String(p.sha256).toLowerCase(),
          url: partUrls[0],
          urls: partUrls,
        };
      });
    }
    realAssets.set(key, asset);
  }

  const assets = {};
  for (const key of STANDARD_PLATFORMS) {
    if (realAssets.has(key)) {
      assets[key] = realAssets.get(key);
    } else if (Array.isArray(placeholders) && placeholders.includes(key)) {
      assets[key] = {
        status: 'placeholder',
        delivery: 'external',
        note: PLACEHOLDER_NOTES[key] || `${key} 安装包预留（外部交付）`,
      };
    }
  }
  for (const [key, asset] of realAssets) {
    if (!Object.prototype.hasOwnProperty.call(assets, key)) assets[key] = asset;
  }

  const primaryKey = realAssets.has('darwin-arm64')
    ? 'darwin-arm64'
    : (packages.find((p) => realAssets.has(p.platformKey)) || {}).platformKey;
  const primary = realAssets.get(primaryKey);

  const manifest = {
    schema: 1,
    app: 'SeeleLink',
    version,
    notes,
    publishedAt: publishedAt || new Date().toISOString(),
    signing: {
      bundleId: signing.bundleId || 'com.seelelink.app',
      identityName: signing.identityName || signing.authority,
      authority: signing.authority,
      certificateSha1: String(signing.certificateSha1).toLowerCase(),
      designatedRequirement: signing.designatedRequirement,
    },
    url: primary.url,
    urls: primary.urls,
    sha256: primary.sha256,
    size: primary.size,
    assets,
  };
  if (primary.asarSha256) manifest.asarSha256 = primary.asarSha256;
  if (primary.parts) manifest.parts = primary.parts;
  return manifest;
}

function formatSha256Sums(entries) {
  const list = Array.isArray(entries) ? entries : [];
  if (!list.length) throw new Error('SHA256SUMS 条目为空');
  return list
    .map((e) => `${String(e.sha256).toLowerCase()}  ${e.name}`)
    .join('\n') + '\n';
}

function parseSha256Sums(text) {
  const entries = [];
  for (const rawLine of String(text || '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const m = rawLine.match(/^([0-9a-fA-F]{64})\s+\*?(.+)$/);
    if (!m) throw new Error(`SHA256SUMS 行格式无效：${rawLine}`);
    const name = m[2].trim();
    if (!name) throw new Error(`SHA256SUMS 缺少文件名：${rawLine}`);
    entries.push({ sha256: m[1].toLowerCase(), name });
  }
  if (!entries.length) throw new Error('SHA256SUMS 为空');
  return entries;
}

/**
 * Verify a SHA256SUMS file against local files. `resolveFile(name)` must
 * return the local path for an entry or null/undefined when unavailable.
 */
function verifySha256Sums(text, resolveFile) {
  const entries = parseSha256Sums(text);
  for (const entry of entries) {
    const file = typeof resolveFile === 'function' ? resolveFile(entry.name) : null;
    if (!file || !fs.existsSync(file)) {
      throw new Error(`SHA256SUMS 校验失败：找不到文件 ${entry.name}`);
    }
    const actual = sha256FileSync(file);
    if (actual !== entry.sha256) {
      throw new Error(`SHA256SUMS 校验失败：${entry.name} 期望 ${entry.sha256}，实际 ${actual}`);
    }
  }
  return entries;
}

/** Collect every asset/part filename referenced by a manifest (skips placeholders). */
function collectManifestAssetNames(manifest) {
  const names = new Set();
  const add = (n) => {
    if (typeof n !== 'string') return;
    const trimmed = n.trim();
    if (!trimmed) return;
    names.add(path.basename(trimmed));
  };
  const addFromUrl = (u) => {
    if (typeof u !== 'string' || !u.trim()) return;
    try {
      const pathname = new URL(u, 'http://manifest.invalid/').pathname;
      const last = pathname.split('/').filter(Boolean).pop();
      if (last) add(decodeURIComponent(last));
    } catch { /* ignore malformed */ }
  };
  const consider = (asset) => {
    if (!asset || typeof asset !== 'object' || Array.isArray(asset)) return;
    if (policy.isPlaceholderAsset(asset)) return;
    add(asset.name);
    addFromUrl(asset.url);
    if (Array.isArray(asset.urls)) asset.urls.forEach(addFromUrl);
    if (Array.isArray(asset.parts)) {
      for (const part of asset.parts) {
        if (!part || typeof part !== 'object') continue;
        add(part.name);
        addFromUrl(part.url);
        if (Array.isArray(part.urls)) part.urls.forEach(addFromUrl);
      }
    }
  };
  if (manifest && manifest.assets && typeof manifest.assets === 'object' && !Array.isArray(manifest.assets)) {
    for (const asset of Object.values(manifest.assets)) consider(asset);
  } else if (manifest && Array.isArray(manifest.assets)) {
    manifest.assets.forEach(consider);
  } else {
    consider(manifest);
  }
  return [...names];
}

/**
 * Retention policy: keep the newest `keepVersions` versions (default 3:
 * current + previous 2) of published package/parts files; never delete files
 * referenced by the latest manifest; leave unrelated files untouched.
 */
function planPrune({ files, keepVersions = DEFAULT_KEEP_VERSIONS, keepNames = [], currentVersion = null }) {
  if (!Number.isSafeInteger(keepVersions) || keepVersions < 1) {
    throw new Error('keepVersions 必须是正整数');
  }
  const list = [];
  for (const f of Array.isArray(files) ? files : []) {
    if (typeof f !== 'string' || !f.trim()) continue;
    const name = path.basename(f.trim());
    if (!list.includes(name)) list.push(name);
  }
  const keepNameSet = new Set(
    (Array.isArray(keepNames) ? keepNames : [])
      .map((n) => path.basename(String(n || '').trim()))
      .filter(Boolean),
  );
  const versionOf = new Map();
  for (const name of list) {
    const m = name.match(ASSET_FILE_RE);
    if (m) versionOf.set(name, m[1]);
  }
  const versions = [...new Set(versionOf.values())]
    .sort((a, b) => policy.compareVersions(b, a));
  const keptVersions = versions.slice(0, keepVersions);
  if (currentVersion) {
    const v = String(currentVersion).trim().replace(/^v/i, '');
    if (versionOf.size && [...versionOf.values()].includes(v) && !keptVersions.includes(v)) {
      keptVersions.push(v);
      keptVersions.sort((a, b) => policy.compareVersions(b, a));
    }
  }
  const keptSet = new Set(keptVersions);
  const keep = [];
  const remove = [];
  for (const name of list) {
    const ver = versionOf.get(name);
    if (!ver) { keep.push(name); continue; }
    if (keepNameSet.has(name) || keptSet.has(ver)) keep.push(name);
    else remove.push(name);
  }
  return { keep, remove, keptVersions };
}

function run(cmd, args, opts = {}) {
  const res = spawnSync(cmd, args, { encoding: 'utf8', timeout: opts.timeout || 600000, maxBuffer: 16 * 1024 * 1024 });
  if (res.error) throw res.error;
  if (res.status !== 0) {
    const tail = `${res.stdout || ''}${res.stderr || ''}`.trim().split('\n').slice(-4).join(' | ');
    throw new Error(`${cmd} 执行失败（exit ${res.status}）：${tail}`);
  }
  return res;
}

function resolveRemoteDir(host, remoteDir) {
  if (remoteDir === '~' || remoteDir.startsWith('~/')) {
    const home = run('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8', host, 'printf %s "$HOME"']).stdout.trim();
    if (!home) throw new Error(`无法解析 ${host} 的 HOME 目录`);
    return remoteDir.replace(/^~/, home);
  }
  return remoteDir;
}

function syncToHost({ host, remoteDir, assetFiles, manifestPath, manifestName, sumsPath, sumsName, log }) {
  const resolvedDir = resolveRemoteDir(host, remoteDir);
  log(`[sync] ${host}:${resolvedDir} — 上传 ${assetFiles.length + 2} 个文件`);
  run('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8', host, `mkdir -p ${JSON.stringify(resolvedDir)}`]);
  const uploadAtomic = (localPath) => {
    const name = path.basename(localPath);
    const tmpRemote = `${resolvedDir}/.${name}.uploading`;
    const finalRemote = `${resolvedDir}/${name}`;
    run('scp', ['-q', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8', localPath, `${host}:${tmpRemote}`]);
    run('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8', host, `mv -f ${JSON.stringify(tmpRemote)} ${JSON.stringify(finalRemote)}`]);
    log(`[sync] ${host} <- ${name} (${mb(fs.statSync(localPath).size)})`);
  };
  // Assets first, manifest next, SHA256SUMS last so clients never see a
  // manifest whose assets are missing.
  for (const file of assetFiles) uploadAtomic(file);
  uploadAtomic(manifestPath);
  uploadAtomic(sumsPath);
  run('ssh', [
    '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8', host,
    `chmod 644 ${JSON.stringify(`${resolvedDir}/${manifestName}`)} ${JSON.stringify(`${resolvedDir}/${sumsName}`)}`,
  ]);
  return resolvedDir;
}

function pruneRemoteHost({ host, remoteDir, keepVersions, keepNames, currentVersion, log, dryRun = false }) {
  const res = run('ssh', [
    '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8', host,
    `ls -1 ${JSON.stringify(remoteDir)} 2>/dev/null || true`,
  ]);
  const files = res.stdout.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  const plan = planPrune({ files, keepVersions, keepNames, currentVersion });
  const removed = [];
  for (const name of plan.remove) {
    if (dryRun) {
      log(`[prune] ${host} 将删除旧版本资产 ${name}`);
      removed.push(name);
      continue;
    }
    run('ssh', [
      '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8', host,
      `rm -f -- ${JSON.stringify(`${remoteDir}/${name}`)}`,
    ]);
    log(`[prune] ${host} 删除旧版本资产 ${name}`);
    removed.push(name);
  }
  const keptAssets = plan.keep.filter((f) => ASSET_FILE_RE.test(f)).length;
  log(`[prune] ${host} 保留版本：${plan.keptVersions.join(', ') || '无'}；保留资产 ${keptAssets} 个，清理 ${removed.length} 个（保留策略：最近 ${keepVersions} 版）`);
  return { host, remoteDir, removed, keptVersions: plan.keptVersions, keptAssets };
}

function parseArgs(argv) {
  const opts = {
    zip: null,
    meta: null,
    packages: [], // [{ platformKey, zipPath }]
    platform: [], // single-package override key or multi-package filter keys
    manifest: null,
    outDir: null,
    partSize: DEFAULT_PART_SIZE,
    hosts: DEFAULT_HOSTS,
    remoteDir: DEFAULT_REMOTE_DIR,
    baseUrls: DEFAULT_BASE_URLS,
    dryRun: false,
    sync: true,
    repoManifest: true,
    prune: true,
    pruneOnly: false,
    keepVersions: DEFAULT_KEEP_VERSIONS,
    notes: '',
    version: '',
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => {
      if (i + 1 >= argv.length) throw new Error(`${a} 需要一个参数`);
      return argv[++i];
    };
    switch (a) {
      case '--zip': opts.zip = next(); break;
      case '--meta': opts.meta = next(); break;
      case '--package': {
        const spec = next();
        const eq = spec.indexOf('=');
        if (eq <= 0 || eq === spec.length - 1) throw new Error('--package 需要 <platform-key>=<zip-path> 格式');
        opts.packages.push({
          platformKey: validatePlatformKey(spec.slice(0, eq).trim()),
          zipPath: spec.slice(eq + 1).trim(),
        });
        break;
      }
      case '--platform':
      case '--platforms':
        opts.platform = next().split(',').map((s) => s.trim()).filter(Boolean).map(validatePlatformKey);
        break;
      case '--manifest': opts.manifest = next(); break;
      case '--out-dir': opts.outDir = next(); break;
      case '--part-size': opts.partSize = Number(next()); break;
      case '--hosts': opts.hosts = next().split(',').map((s) => s.trim()).filter(Boolean); break;
      case '--remote-dir': opts.remoteDir = next(); break;
      case '--base-urls': opts.baseUrls = next().split(',').map((s) => s.trim().replace(/\/+$/, '')).filter(Boolean); break;
      case '--keep-versions': opts.keepVersions = Number(next()); break;
      case '--dry-run': opts.dryRun = true; break;
      case '--no-sync': opts.sync = false; break;
      case '--no-repo-manifest': opts.repoManifest = false; break;
      case '--no-prune': opts.prune = false; break;
      case '--prune-only': opts.pruneOnly = true; break;
      case '--notes': opts.notes = next(); break;
      case '--version': opts.version = next(); break;
      case '-h': case '--help':
        console.log(`Usage: node scripts/publish-ota.cjs [options]
  --zip <path>             single signed upgrade zip (default: newest release/SeeleLink-*-upgrade.zip)
  --meta <path>            build meta json for --zip (default: <zip>.meta.json)
  --package <platform>=<zip>  repeatable multi-platform package input, e.g.
                           --package darwin-arm64=release/a.zip --package linux-x64=release/b.zip
                           (meta defaults to <zip>.meta.json; all packages share one version)
  --platform <key[,key]>   single package: override platform key; multi-package: filter platforms
  --manifest <path>        manifest used by --prune-only (default: repo root update-manifest.json)
  --out-dir <dir>          where parts + update-manifest.json + SHA256SUMS are written (default: zip dir)
  --part-size <bytes>      max part size (default: ${DEFAULT_PART_SIZE} = 95MB)
  --hosts <a,b>            ssh hosts to sync/prune (default: ${DEFAULT_HOSTS.join(',')}; empty to skip)
  --remote-dir <dir>       remote static dir (default: ${DEFAULT_REMOTE_DIR})
  --base-urls <a,b>        intranet mirror base URLs (default: ${DEFAULT_BASE_URLS.join(',')})
  --keep-versions <n>      keep newest n versions on 106/177 (default: ${DEFAULT_KEEP_VERSIONS})
  --prune-only             only prune old versions on 106/177 using the current manifest
  --dry-run                print plan without writing/syncing/uploading/pruning
  --no-sync                skip ssh sync to 106/177
  --no-prune               skip remote retention cleanup
  --no-repo-manifest       do not update repo-root update-manifest.json / SHA256SUMS
  --notes <text>           release notes written into the manifest
  --version <x.y.z>        override version (default: meta.version)`);
        process.exit(0);
        break;
      default: throw new Error(`未知参数：${a}`);
    }
  }
  if (!Number.isFinite(opts.partSize) || opts.partSize < 1000000) throw new Error('--part-size 无效');
  if (!Number.isSafeInteger(opts.keepVersions) || opts.keepVersions < 1) throw new Error('--keep-versions 必须是正整数');
  if (opts.zip && opts.packages.length) throw new Error('--zip 与 --package 不能同时使用');
  if (opts.meta && opts.packages.length) throw new Error('--meta 只能与 --zip 一起使用');
  return opts;
}

async function loadPackages(opts, log) {
  let specs = [];
  if (opts.packages.length) {
    specs = opts.packages.map((p) => ({
      platformKey: p.platformKey,
      zipPath: path.resolve(p.zipPath),
      metaPath: `${path.resolve(p.zipPath)}.meta.json`,
    }));
    if (opts.platform.length) {
      const allowed = new Set(opts.platform);
      specs = specs.filter((s) => allowed.has(s.platformKey));
      if (!specs.length) throw new Error(`--platform 过滤后没有匹配的升级包：${opts.platform.join(',')}`);
    }
  } else {
    let zipPath = opts.zip ? path.resolve(opts.zip) : null;
    if (!zipPath) {
      const releaseDir = path.join(ROOT, 'release');
      const candidates = fs.existsSync(releaseDir)
        ? fs.readdirSync(releaseDir)
          .filter((f) => /^SeeleLink-.*-upgrade\.zip$/.test(f))
          .map((f) => path.join(releaseDir, f))
        : [];
      if (!candidates.length) throw new Error('未找到 release/SeeleLink-*-upgrade.zip，请先运行 npm run mac:build:upgrade');
      candidates.sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
      zipPath = candidates[0];
    }
    const metaPath = opts.meta ? path.resolve(opts.meta) : `${zipPath}.meta.json`;
    if (!fs.existsSync(zipPath)) throw new Error(`升级包不存在：${zipPath}`);
    if (!fs.existsSync(metaPath)) throw new Error(`构建元数据不存在：${metaPath}`);
    let platformKey = null;
    if (opts.platform.length) {
      if (opts.platform.length > 1) throw new Error('单个升级包只能指定一个 --platform');
      platformKey = opts.platform[0];
    }
    specs = [{ platformKey, zipPath, metaPath }];
  }

  const loaded = [];
  for (const spec of specs) {
    if (!fs.existsSync(spec.zipPath)) throw new Error(`升级包不存在：${spec.zipPath}`);
    if (!fs.existsSync(spec.metaPath)) throw new Error(`构建元数据不存在：${spec.metaPath}`);
    const meta = JSON.parse(fs.readFileSync(spec.metaPath, 'utf8'));
    const zipName = path.basename(spec.zipPath);
    const zipSize = fs.statSync(spec.zipPath).size;
    const zipSha = await sha256File(spec.zipPath);
    if (meta.zipSha256 && meta.zipSha256 !== zipSha) throw new Error(`${zipName} SHA-256 与 .meta.json 不一致`);
    if (meta.zipSize && Number(meta.zipSize) !== zipSize) throw new Error(`${zipName} 大小与 .meta.json 不一致`);
    const platformKey = spec.platformKey || derivePlatformKey(meta);
    loaded.push({ platformKey, zipPath: spec.zipPath, meta, zipName, zipSize, zipSha });
  }

  const seenKeys = new Set();
  const seenNames = new Set();
  for (const p of loaded) {
    if (seenKeys.has(p.platformKey)) throw new Error(`平台键重复：${p.platformKey}`);
    seenKeys.add(p.platformKey);
    if (seenNames.has(p.zipName)) throw new Error(`升级包文件名重复：${p.zipName}`);
    seenNames.add(p.zipName);
  }

  const version = String(opts.version || loaded[0].meta.version || '').trim().replace(/^v/i, '');
  if (!/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(version)) throw new Error('缺少有效的版本号（--version 或 .meta.json version）');
  for (const p of loaded) {
    if (p.meta.version && !opts.version && String(p.meta.version).trim().replace(/^v/i, '') !== version) {
      throw new Error(`多平台升级包版本号不一致：${p.zipName} 为 ${p.meta.version}，期望 ${version}`);
    }
  }

  // Signing block comes from the macOS package(s); non-mac packages may not
  // carry the macOS signing metadata. Multiple macOS packages must agree.
  const darwinPkgs = loaded.filter((p) => p.platformKey.startsWith('darwin-'));
  const signingPkgs = darwinPkgs.length ? darwinPkgs : loaded;
  let signing = null;
  for (const p of signingPkgs) {
    const s = normalizeSigningFromMeta(p.meta);
    if (!s.certificateSha1 || !s.designatedRequirement || !s.authority) continue;
    if (!signing) signing = s;
    else if (signing.certificateSha1 !== s.certificateSha1
      || signing.authority !== s.authority
      || signing.designatedRequirement !== s.designatedRequirement
      || signing.bundleId !== s.bundleId) {
      throw new Error(`多平台升级包签名身份不一致：${p.zipName}`);
    }
  }
  if (!signing) throw new Error('构建元数据缺少固定签名信息（signing）');

  log(`[plan] version=${version} platforms=${loaded.map((p) => p.platformKey).join(', ')}`);
  for (const p of loaded) {
    log(`[plan] ${p.platformKey}: zip=${p.zipName} size=${mb(p.zipSize)} sha256=${p.zipSha} asarSha256=${p.meta.asarSha256 || '-'}`);
  }
  return { loaded, version, signing };
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const log = (m) => console.log(m);

  if (opts.pruneOnly) {
    const manifestPath = opts.manifest
      ? path.resolve(opts.manifest)
      : path.join(ROOT, 'update-manifest.json');
    if (!fs.existsSync(manifestPath)) throw new Error(`找不到清单文件：${manifestPath}`);
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    const keepNames = collectManifestAssetNames(manifest);
    const currentVersion = manifest.version || null;
    log(`[prune] manifest=${manifestPath} version=${currentVersion || '未知'} keepVersions=${opts.keepVersions}`);
    log(`[prune] 清单引用资产（永不删除）：${keepNames.join(', ') || '无'}`);
    const results = [];
    if (!opts.hosts.length) {
      log('[prune] 未指定 ssh 主机，跳过');
    } else {
      for (const host of opts.hosts) {
        const resolved = resolveRemoteDir(host, opts.remoteDir);
        results.push(pruneRemoteHost({
          host,
          remoteDir: resolved,
          keepVersions: opts.keepVersions,
          keepNames,
          currentVersion,
          log,
          dryRun: opts.dryRun,
        }));
      }
    }
    log('');
    log('=== 清理摘要 ===');
    log(`保留策略：每个主机保留最近 ${opts.keepVersions} 个版本（当前版 + 前 ${opts.keepVersions - 1} 版）；清单引用资产永不删除`);
    for (const r of results) {
      log(`${r.host}: 保留版本 ${r.keptVersions.join(', ') || '无'}；保留资产 ${r.keptAssets} 个；清理 ${r.removed.length} 个${opts.dryRun ? '（dry-run 未实际删除）' : ''}`);
    }
    return;
  }

  const { loaded, version, signing } = await loadPackages(opts, log);
  const outDir = opts.outDir ? path.resolve(opts.outDir) : path.dirname(loaded[0].zipPath);
  fs.mkdirSync(outDir, { recursive: true });
  const notes = opts.notes || `SeeleLink ${version}`;
  const partSize = opts.partSize;

  log(`[plan] partSize=${mb(partSize)} mirrors=${opts.baseUrls.join(', ')} hosts=${opts.hosts.join(', ') || '无'}`);
  log(`[plan] keepVersions=${opts.keepVersions} prune=${opts.prune ? 'yes' : 'no'}`);
  if (opts.dryRun) {
    for (const p of loaded) {
      const count = Math.ceil(p.zipSize / partSize);
      log(`[plan] ${p.platformKey}: would split into ${count > 1 ? count + ' parts' : '1 file (no split needed)'}`);
    }
    log('[plan] dry-run：未写入文件、未同步、未清理');
    return;
  }

  const packages = [];
  const allAssetFiles = [];
  for (const p of loaded) {
    const parts = splitFileIntoParts(p.zipPath, partSize, outDir);
    if (parts.length) {
      log(`[split] ${p.zipName} -> ${parts.length} 个分卷（每卷 <= ${mb(partSize)}）`);
      for (const part of parts) log(`[split]   ${part.name} ${mb(part.size)} sha256=${part.sha256}`);
    } else {
      log(`[split] ${p.zipName} ${mb(p.zipSize)} <= ${mb(partSize)}，无需分卷`);
    }
    packages.push({
      platformKey: p.platformKey,
      zipName: p.zipName,
      zipSize: p.zipSize,
      zipSha: p.zipSha,
      asarSha256: p.meta.asarSha256 || null,
      parts,
      zipPath: p.zipPath,
    });
    allAssetFiles.push(p.zipPath, ...parts.map((part) => part.path));
  }

  const manifest = buildManifest({
    version,
    notes,
    signing,
    packages,
    baseUrls: opts.baseUrls,
    placeholders: STANDARD_PLATFORMS,
  });
  const manifestOut = path.join(outDir, 'update-manifest.json');
  fs.writeFileSync(manifestOut, JSON.stringify(manifest, null, 2) + '\n');
  log(`[manifest] 写入 ${manifestOut}`);

  const sumEntries = [{ name: 'update-manifest.json', sha256: sha256FileSync(manifestOut) }];
  const localFileByName = new Map([['update-manifest.json', manifestOut]]);
  for (const pkg of packages) {
    sumEntries.push({ name: pkg.zipName, sha256: pkg.zipSha });
    localFileByName.set(pkg.zipName, pkg.zipPath);
    for (const part of pkg.parts) {
      sumEntries.push({ name: part.name, sha256: part.sha256 });
      localFileByName.set(part.name, part.path);
    }
  }
  const orderedEntries = [sumEntries[0], ...sumEntries.slice(1).sort((a, b) => a.name.localeCompare(b.name))];
  const sumsText = formatSha256Sums(orderedEntries);
  verifySha256Sums(sumsText, (name) => localFileByName.get(name) || null);
  const sumsOut = path.join(outDir, 'SHA256SUMS');
  fs.writeFileSync(sumsOut, sumsText);
  log(`[checksums] 写入 ${sumsOut}（${orderedEntries.length} 个条目，本地校验通过）`);
  const manifestSha = sumEntries[0].sha256;
  log(`[checksums] update-manifest.json SHA-256=${manifestSha}`);

  if (opts.repoManifest) {
    const repoManifest = path.join(ROOT, 'update-manifest.json');
    const repoSums = path.join(ROOT, 'SHA256SUMS');
    fs.writeFileSync(repoManifest, JSON.stringify(manifest, null, 2) + '\n');
    fs.writeFileSync(repoSums, sumsText);
    log(`[manifest] 更新仓库根清单 ${repoManifest} 与 ${repoSums}`);
  }

  const keepNames = collectManifestAssetNames(manifest);
  const pruneResults = [];
  if (opts.sync && opts.hosts.length) {
    for (const host of opts.hosts) {
      const resolvedDir = syncToHost({
        host,
        remoteDir: opts.remoteDir,
        assetFiles: allAssetFiles,
        manifestPath: manifestOut,
        manifestName: 'update-manifest.json',
        sumsPath: sumsOut,
        sumsName: 'SHA256SUMS',
        log,
      });
      if (opts.prune) {
        pruneResults.push(pruneRemoteHost({
          host,
          remoteDir: resolvedDir,
          keepVersions: opts.keepVersions,
          keepNames,
          currentVersion: version,
          log,
        }));
      }
    }
  } else {
    log('[sync] 已跳过 106/177 同步');
  }

  log('');
  log('=== 发布摘要 ===');
  log(`版本：v${version}`);
  for (const pkg of packages) {
    log(`平台资产：${pkg.platformKey} — ${pkg.zipName} ${mb(pkg.zipSize)} sha256=${pkg.zipSha}${pkg.asarSha256 ? ` asarSha256=${pkg.asarSha256}` : ''}`);
    log(`  分卷：${pkg.parts.length ? pkg.parts.map((part) => `${part.name}(${mb(part.size)})`).join(', ') : '无（整包直传）'}`);
  }
  const placeholderKeys = Object.entries(manifest.assets)
    .filter(([, a]) => policy.isPlaceholderAsset(a))
    .map(([k]) => k);
  log(`预留平台占位：${placeholderKeys.length ? placeholderKeys.join(', ') : '无'}`);
  log(`106/177 清单：${opts.baseUrls.map((b) => `${b}/update-manifest.json`).join(' , ')}`);
  log(`106/177 校验：${opts.baseUrls.map((b) => `${b}/SHA256SUMS`).join(' , ')}`);
  log(`Gitee raw 清单：https://gitee.com/OoMeioO/SeeleLink/raw/main/update-manifest.json`);
  log(`Gitee raw 校验：https://gitee.com/OoMeioO/SeeleLink/raw/main/SHA256SUMS`);
  log(`保留策略：106/177 各保留最近 ${opts.keepVersions} 个版本（当前版 + 前 ${opts.keepVersions - 1} 版），清单引用资产永不删除`);
  for (const r of pruneResults) {
    log(`  ${r.host}: 保留版本 ${r.keptVersions.join(', ') || '无'}；清理 ${r.removed.length} 个旧资产`);
  }
  log('后续：提交并 push update-manifest.json + SHA256SUMS 到 Gitee main（无需 GITEE_TOKEN；Gitee Release 不传包体）。');
}

if (require.main === module) {
  main().catch((err) => {
    console.error(`[publish-ota] 失败：${err && err.message ? err.message : err}`);
    process.exit(1);
  });
}

module.exports = {
  DEFAULT_PART_SIZE,
  DEFAULT_BASE_URLS,
  DEFAULT_HOSTS,
  DEFAULT_REMOTE_DIR,
  DEFAULT_KEEP_VERSIONS,
  STANDARD_PLATFORMS,
  ASSET_FILE_RE,
  validatePlatformKey,
  derivePlatformKey,
  splitFileIntoParts,
  buildManifest,
  formatSha256Sums,
  parseSha256Sums,
  verifySha256Sums,
  collectManifestAssetNames,
  planPrune,
  parseArgs,
};
