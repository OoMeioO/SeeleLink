#!/usr/bin/env node
/**
 * publish-ota.cjs — one-shot macOS OTA release publisher
 *
 * Steps:
 *   1. Read the signed upgrade zip + .meta.json produced by
 *      scripts/macos-build-upgrade.sh (re-verifying zip SHA-256/size).
 *   2. Split the zip into parts <= 95MB (Gitee Release attachment limit is
 *      100MB per file; the Electron app zip is ~135MB) and hash each part.
 *   3. Generate update-manifest.json with ordered asset mirrors (106 primary,
 *      177 mirror, Gitee Release fallback) and per-part url/sha256/size.
 *   4. Sync zip/parts + manifest to the 106/177 read-only static services
 *      (uploaded atomically: assets first, manifest last).
 *   5. Optionally upload the parts to a Gitee Release (--gitee-upload).
 *      Gitee token is read ONLY from the GITEE_TOKEN environment variable and
 *      is never printed or written to disk. Without it a clear hint is shown.
 *
 * Usage: node scripts/publish-ota.cjs [options]
 */
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const DEFAULT_PART_SIZE = 95000000; // 95 MB decimal (< Gitee 100MB attachment limit)
const DEFAULT_BASE_URLS = [
  'http://10.18.224.106:8088',
  'http://10.18.224.177:8088',
];
const DEFAULT_HOSTS = ['amax-106', 'dev-177'];
const DEFAULT_REMOTE_DIR = '~/seelelink-ota';
const GITEE_API = 'https://gitee.com/api/v5';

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

function buildManifest({
  meta,
  zipName,
  zipSize,
  zipSha,
  parts,
  baseUrls,
  giteeBaseUrl,
  notes,
  version,
  arch,
  publishedAt,
}) {
  const joinUrl = (base, name) => `${String(base).replace(/\/+$/, '')}/${encodeURIComponent(name)}`;
  const fullUrls = [];
  for (const base of baseUrls) fullUrls.push(joinUrl(base, zipName));
  if (giteeBaseUrl) fullUrls.push(joinUrl(giteeBaseUrl, zipName));

  const signing = {
    bundleId: meta.bundleId || 'com.seelelink.app',
    identityName: meta.signing.identityName,
    authority: meta.signing.authority,
    certificateSha1: String(meta.signing.identitySha1 || '').toLowerCase(),
    designatedRequirement: meta.signing.designatedRequirement,
  };
  const asset = {
    name: zipName,
    url: fullUrls[0],
    urls: fullUrls,
    sha256: zipSha,
    size: Number(zipSize),
    asarSha256: meta.asarSha256,
  };
  if (parts && parts.length) {
    asset.parts = parts.map((p) => {
      const urls = [];
      for (const base of baseUrls) urls.push(joinUrl(base, p.name));
      if (giteeBaseUrl) urls.push(joinUrl(giteeBaseUrl, p.name));
      return { name: p.name, size: Number(p.size), sha256: p.sha256, url: urls[0], urls };
    });
  }
  return {
    schema: 1,
    app: 'SeeleLink',
    version,
    notes,
    publishedAt: publishedAt || new Date().toISOString(),
    signing,
    url: asset.url,
    urls: asset.urls,
    sha256: asset.sha256,
    size: asset.size,
    asarSha256: asset.asarSha256,
    assets: { [`darwin-${arch}`]: asset },
  };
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

function syncToHost({ host, remoteDir, files, manifestPath, manifestName, log }) {
  if (remoteDir === '~' || remoteDir.startsWith('~/')) {
    const home = run('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8', host, 'printf %s "$HOME"']).stdout.trim();
    if (!home) throw new Error(`无法解析 ${host} 的 HOME 目录`);
    remoteDir = remoteDir.replace(/^~/, home);
  }
  log(`[sync] ${host}:${remoteDir} — 上传 ${files.length + 1} 个文件`);
  run('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8', host, `mkdir -p ${JSON.stringify(remoteDir)}`]);
  const uploadAtomic = (localPath) => {
    const name = path.basename(localPath);
    const tmpRemote = `${remoteDir}/.${name}.uploading`;
    const finalRemote = `${remoteDir}/${name}`;
    run('scp', ['-q', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8', localPath, `${host}:${tmpRemote}`]);
    run('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8', host, `mv -f ${JSON.stringify(tmpRemote)} ${JSON.stringify(finalRemote)}`]);
    log(`[sync] ${host} <- ${name} (${mb(fs.statSync(localPath).size)})`);
  };
  // Assets first, manifest last so clients never see a manifest whose assets are missing.
  for (const file of files) uploadAtomic(file);
  uploadAtomic(manifestPath);
  run('ssh', ['-o', 'BatchMode=yes', '-o', 'ConnectTimeout=8', host, `chmod 644 ${JSON.stringify(`${remoteDir}/${manifestName}`)}`]);
}

function redact(text, token) {
  let out = String(text || '');
  if (token) out = out.split(token).join('***');
  return out.replace(/access_token=[^&\s"']+/g, 'access_token=***');
}

async function giteeJson(url, { token, method = 'GET', body, headers = {} } = {}) {
  const res = await fetch(url, {
    method,
    headers,
    body,
    signal: AbortSignal.timeout(120000),
  });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = null; }
  if (!res.ok) {
    const err = new Error(`Gitee API HTTP ${res.status}：${redact(text.slice(0, 300), token)}`);
    err.status = res.status;
    throw err;
  }
  return data;
}

async function ensureGiteeRelease({ repo, tag, notes, token, log }) {
  const base = `${GITEE_API}/repos/${repo}`;
  try {
    const rel = await giteeJson(`${base}/releases/tags/${encodeURIComponent(tag)}?access_token=${encodeURIComponent(token)}`, { token });
    if (rel && rel.id) {
      log(`[gitee] 复用 Release ${tag} (id=${rel.id})`);
      return rel;
    }
  } catch (err) {
    if (err.status !== 404) throw err;
  }
  log(`[gitee] 创建 Release ${tag}`);
  const form = new URLSearchParams({
    access_token: token,
    tag_name: tag,
    name: `SeeleLink ${tag}`,
    body: notes || `SeeleLink ${tag}`,
    target_commitish: 'main',
    prerelease: 'false',
  });
  return giteeJson(`${base}/releases`, {
    token,
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: form.toString(),
  });
}

async function uploadToGitee({ repo, tag, notes, files, token, log }) {
  if (!token) {
    log('[gitee] 未检测到环境变量 GITEE_TOKEN，已跳过 Gitee Release 上传。');
    log('[gitee] 如需上传，请设置 GITEE_TOKEN（需仓库写权限）后重新运行 --gitee-upload，或手动把下列文件上传到 Gitee Release：');
    for (const f of files) log(`[gitee]   - ${path.basename(f)} (${mb(fs.statSync(f).size)})`);
    return { uploaded: false, reason: 'no-token', files: files.map((f) => path.basename(f)) };
  }
  const base = `${GITEE_API}/repos/${repo}`;
  const release = await ensureGiteeRelease({ repo, tag, notes, token, log });
  let existing = [];
  try {
    existing = await giteeJson(`${base}/releases/${release.id}/attach_files?access_token=${encodeURIComponent(token)}`, { token }) || [];
  } catch { existing = []; }
  const uploaded = [];
  for (const file of files) {
    const name = path.basename(file);
    const size = fs.statSync(file).size;
    if (size >= 100 * 1000 * 1000) {
      throw new Error(`文件 ${name} 为 ${mb(size)}，超过 Gitee Release 单附件 100MB 限制；请先分卷`);
    }
    const dup = (Array.isArray(existing) ? existing : []).find((a) => a && a.name === name);
    if (dup && dup.id) {
      log(`[gitee] 删除同名旧附件 ${name}`);
      await giteeJson(`${base}/releases/attach_files/${dup.id}?access_token=${encodeURIComponent(token)}`, { token, method: 'DELETE' });
    }
    log(`[gitee] 上传 ${name} (${mb(size)}) …`);
    const form = new FormData();
    form.append('access_token', token);
    form.append('file', new Blob([fs.readFileSync(file)]), name);
    const res = await fetch(`${base}/releases/${release.id}/attach_files`, {
      method: 'POST',
      body: form,
      signal: AbortSignal.timeout(900000),
    });
    const text = await res.text();
    if (!res.ok) {
      throw new Error(`Gitee 上传 ${name} 失败（HTTP ${res.status}）：${redact(text.slice(0, 300), token)}`);
    }
    let data = null;
    try { data = JSON.parse(text); } catch { data = null; }
    const url = data && data.browser_download_url ? data.browser_download_url : (data && data.url ? data.url : null);
    log(`[gitee] 已上传 ${name}${url ? ` -> ${url}` : ''}`);
    uploaded.push({ name, size, url, id: data && data.id });
  }
  return { uploaded: true, reason: null, files: uploaded };
}

function parseArgs(argv) {
  const opts = {
    zip: null,
    meta: null,
    outDir: null,
    partSize: DEFAULT_PART_SIZE,
    hosts: DEFAULT_HOSTS,
    remoteDir: DEFAULT_REMOTE_DIR,
    baseUrls: DEFAULT_BASE_URLS,
    giteeBaseUrl: null,
    giteeRepo: 'OoMeioO/SeeleLink',
    giteeUpload: false,
    dryRun: false,
    sync: true,
    repoManifest: true,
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
      case '--out-dir': opts.outDir = next(); break;
      case '--part-size': opts.partSize = Number(next()); break;
      case '--hosts': opts.hosts = next().split(',').map((s) => s.trim()).filter(Boolean); break;
      case '--remote-dir': opts.remoteDir = next(); break;
      case '--base-urls': opts.baseUrls = next().split(',').map((s) => s.trim().replace(/\/+$/, '')).filter(Boolean); break;
      case '--gitee-base-url': opts.giteeBaseUrl = next(); break;
      case '--gitee-repo': opts.giteeRepo = next(); break;
      case '--gitee-upload': opts.giteeUpload = true; break;
      case '--dry-run': opts.dryRun = true; break;
      case '--no-sync': opts.sync = false; break;
      case '--no-repo-manifest': opts.repoManifest = false; break;
      case '--notes': opts.notes = next(); break;
      case '--version': opts.version = next(); break;
      case '-h': case '--help':
        console.log(`Usage: node scripts/publish-ota.cjs [options]
  --zip <path>            signed upgrade zip (default: newest release/SeeleLink-*-upgrade.zip)
  --meta <path>           build meta json (default: <zip>.meta.json)
  --out-dir <dir>         where parts + update-manifest.json are written (default: zip dir)
  --part-size <bytes>     max part size (default: ${DEFAULT_PART_SIZE} = 95MB)
  --hosts <a,b>           ssh hosts to sync (default: ${DEFAULT_HOSTS.join(',')}; empty to skip)
  --remote-dir <dir>      remote static dir (default: ${DEFAULT_REMOTE_DIR})
  --base-urls <a,b>       intranet mirror base URLs (default: ${DEFAULT_BASE_URLS.join(',')})
  --gitee-base-url <url>  Gitee release download base (default: .../releases/download/v<version>)
  --gitee-repo <owner/repo> (default: OoMeioO/SeeleLink)
  --gitee-upload          upload parts to Gitee Release (token only from GITEE_TOKEN env)
  --dry-run               print plan without writing/syncing/uploading
  --no-sync               skip ssh sync to 106/177
  --no-repo-manifest      do not update repo-root update-manifest.json
  --notes <text>          release notes written into the manifest
  --version <x.y.z>       override version (default: meta.version)`);
        process.exit(0);
        break;
      default: throw new Error(`未知参数：${a}`);
    }
  }
  if (!Number.isFinite(opts.partSize) || opts.partSize < 1000000) throw new Error('--part-size 无效');
  return opts;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const log = (m) => console.log(m);
  let zipPath = opts.zip ? path.resolve(opts.zip) : null;
  if (!zipPath) {
    const releaseDir = path.join(ROOT, 'release');
    const candidates = fs.existsSync(releaseDir)
      ? fs.readdirSync(releaseDir).filter((f) => /^SeeleLink-.*-upgrade\.zip$/.test(f)).map((f) => path.join(releaseDir, f))
      : [];
    if (!candidates.length) throw new Error('未找到 release/SeeleLink-*-upgrade.zip，请先运行 npm run mac:build:upgrade');
    candidates.sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
    zipPath = candidates[0];
  }
  if (!fs.existsSync(zipPath)) throw new Error(`升级包不存在：${zipPath}`);
  const metaPath = opts.meta ? path.resolve(opts.meta) : `${zipPath}.meta.json`;
  if (!fs.existsSync(metaPath)) throw new Error(`构建元数据不存在：${metaPath}`);
  const meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
  const zipName = path.basename(zipPath);
  const zipSize = fs.statSync(zipPath).size;
  const zipSha = await sha256File(zipPath);
  if (meta.zipSha256 && meta.zipSha256 !== zipSha) throw new Error('升级包 SHA-256 与 .meta.json 不一致');
  if (meta.zipSize && Number(meta.zipSize) !== zipSize) throw new Error('升级包大小与 .meta.json 不一致');

  const version = opts.version || meta.version;
  const arch = meta.arch || 'arm64';
  const outDir = opts.outDir ? path.resolve(opts.outDir) : path.dirname(zipPath);
  fs.mkdirSync(outDir, { recursive: true });
  const giteeBaseUrl = opts.giteeBaseUrl || `https://gitee.com/OoMeioO/SeeleLink/releases/download/v${version}`;
  const notes = opts.notes || `SeeleLink ${version}`;
  const partSize = opts.partSize;

  log(`[plan] zip=${zipPath}`);
  log(`[plan] version=${version} arch=${arch} size=${mb(zipSize)} sha256=${zipSha}`);
  log(`[plan] asarSha256=${meta.asarSha256}`);
  log(`[plan] partSize=${mb(partSize)} mirrors=${opts.baseUrls.join(', ')} gitee=${giteeBaseUrl}`);
  if (opts.dryRun) {
    const count = Math.ceil(zipSize / partSize);
    log(`[plan] would split into ${count > 1 ? count + ' parts' : '1 file (no split needed)'}`);
    log('[plan] dry-run：未写入文件、未同步、未上传');
    return;
  }

  const parts = splitFileIntoParts(zipPath, partSize, outDir);
  if (parts.length) {
    log(`[split] ${zipName} -> ${parts.length} 个分卷（每卷 <= ${mb(partSize)}）`);
    for (const p of parts) log(`[split]   ${p.name} ${mb(p.size)} sha256=${p.sha256}`);
  } else {
    log(`[split] ${mb(zipSize)} <= ${mb(partSize)}，无需分卷`);
  }

  const manifest = buildManifest({
    meta,
    zipName,
    zipSize,
    zipSha,
    parts,
    baseUrls: opts.baseUrls,
    giteeBaseUrl,
    notes,
    version,
    arch,
  });
  const manifestOut = path.join(outDir, 'update-manifest.json');
  fs.writeFileSync(manifestOut, JSON.stringify(manifest, null, 2) + '\n');
  log(`[manifest] 写入 ${manifestOut}`);
  if (opts.repoManifest) {
    const repoManifest = path.join(ROOT, 'update-manifest.json');
    fs.writeFileSync(repoManifest, JSON.stringify(manifest, null, 2) + '\n');
    log(`[manifest] 更新仓库根清单 ${repoManifest}`);
  }

  if (opts.sync && opts.hosts.length) {
    const assetFiles = [...parts.map((p) => p.path), zipPath];
    for (const host of opts.hosts) {
      syncToHost({
        host,
        remoteDir: opts.remoteDir,
        files: assetFiles,
        manifestPath: manifestOut,
        manifestName: 'update-manifest.json',
        log,
      });
    }
  } else {
    log('[sync] 已跳过 106/177 同步');
  }

  let giteeResult = { uploaded: false, reason: 'not-requested', files: [] };
  const giteeFiles = parts.length ? parts.map((p) => p.path) : [zipPath];
  if (opts.giteeUpload) {
    const token = process.env.GITEE_TOKEN || '';
    giteeResult = await uploadToGitee({
      repo: opts.giteeRepo,
      tag: `v${version}`,
      notes,
      files: giteeFiles,
      token,
      log,
    });
  } else {
    log('[gitee] 未指定 --gitee-upload，跳过 Gitee Release 上传');
  }

  const versionsIn1GB = Math.floor((1024 * 1024 * 1024) / zipSize);
  log('');
  log('=== 发布摘要 ===');
  log(`版本：v${version} (${arch})`);
  log(`升级包：${zipName} ${mb(zipSize)} sha256=${zipSha}`);
  log(`asar SHA-256：${meta.asarSha256}`);
  log(`分卷：${parts.length ? parts.map((p) => `${p.name}(${mb(p.size)})`).join(', ') : '无'}`);
  log(`内网清单：${opts.baseUrls.map((b) => `${b}/update-manifest.json`).join(' , ')}`);
  log(`Gitee 回退清单：https://gitee.com/OoMeioO/SeeleLink/raw/main/update-manifest.json`);
  log(`Gitee 1GB 附件配额估算：约 ${versionsIn1GB} 个完整版本（每版 ${mb(zipSize)}）`);
  if (opts.giteeUpload && !giteeResult.uploaded) {
    log(`Gitee 上传未完成：${giteeResult.reason === 'no-token' ? '缺少 GITEE_TOKEN（见上方提示）' : giteeResult.reason}`);
  }
  log('后续：提交并 push update-manifest.json 到 Gitee main（Gitee raw 回退源才会更新）；无 token 时请手动上传分卷到 Gitee Release。');
}

if (require.main === module) {
  main().catch((err) => {
    console.error(`[publish-ota] 失败：${err && err.message ? err.message : err}`);
    process.exit(1);
  });
}

module.exports = {
  DEFAULT_PART_SIZE,
  splitFileIntoParts,
  buildManifest,
  uploadToGitee,
  parseArgs,
};
