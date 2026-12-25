/**
 * updater.cjs — 应用更新服务
 *
 * 平台策略：
 *   Windows — electron-updater + NSIS：静默下载，quitAndInstall() 原地替换
 *             安装目录（%LOCALAPPDATA%\Programs\SeeleLink），无需管理员权限。
 *   macOS   — 应用内 OTA：读取 update-manifest.json（版本、更新说明、签名信息、
 *             对应架构 zip 的 URL/SHA-256）→ 比较版本（拒绝降级）→ 下载 zip 到
 *             临时目录 → 校验 SHA-256/大小 → 解压到 /Applications 同卷暂存目录 →
 *             校验 codesign（固定签名身份/证书指纹/DR/版本/app.asar 哈希）→
 *             备份旧版并原子替换 SeeleLink.app（失败自动回滚）→ 自动重启到新版。
 *             全程不修改 ~/.seelelink 与钥匙串条目（密码/Token 继续可解密）。
 *   Linux   — 只检查版本，提供 Release 页链接。
 *
 * 更新源：默认按顺序尝试 106/177 内网只读静态服务上的 update-manifest.json，
 * 再回退到 Gitee raw main（仅放清单与 SHA256SUMS，不放包体）与 GitHub Release
 * （可选末位回退）；包体只走 106/177，清单内资产可带多个镜像 URL（urls）与
 * 分卷列表（parts，每卷独立 url/sha256/size）。超时/404/校验失败会自动切到
 * 下一个源或镜像，全部失败给出中文错误。清单 assets 按 platform-arch 键
 * （darwin-arm64 / linux-x64 / win32-x64）预留三平台，更新器只选择当前平台，
 * 其它平台（含占位/外部交付条目）忽略。也可在设置页配置自定义更新 URL
 * （本地/内网静态目录，支持 https 或回环/内网 http），或通过
 * SEELELINK_UPDATE_MANIFEST_URL 覆盖（仅未打包开发环境或显式
 * SEELELINK_ALLOW_UPDATE_OVERRIDE=1 的受控环境）。
 * 策略与纯校验逻辑见 update-policy.cjs。
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { spawn, spawnSync } = require('child_process');
const { Readable } = require('stream');
const { pipeline } = require('stream/promises');
const { app, shell, ipcMain, net } = require('electron');
const updatePolicy = require('./update-policy.cjs');
const otaSource = require('./ota-source.cjs');

// Electron patches `fs` so paths ending in .asar are treated as archives; use
// original-fs to hash/read the raw app.asar file inside a bundle.
let rawFs = fs;
try { rawFs = require('original-fs'); } catch { /* plain Node/tests */ }

const CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;
const STARTUP_DELAY_MS = 15 * 1000;
const KEYCHAIN_SERVICE = 'seelelink Safe Storage';
const MANIFEST_TIMEOUT_MS = 20 * 1000;

const normalizeVersion = updatePolicy.normalizeVersion;
const compareVersions = updatePolicy.compareVersions;
const isNewer = updatePolicy.isNewerVersion;

// 用 Electron 的 net.fetch 而不是 Node https：它会自动走系统代理，
// 国内用户开着 Clash/系统代理时也能正常检查更新。
async function requestJson(url, timeoutMs = MANIFEST_TIMEOUT_MS) {
  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; controller.abort(); }, timeoutMs);
  try {
    const res = await net.fetch(url, {
      headers: {
        'User-Agent': `SeeleLink/${app.getVersion()}`,
        Accept: 'application/json, application/vnd.github+json',
        'Cache-Control': 'no-cache',
      },
      signal: controller.signal,
    });
    if (!res.ok) {
      const err = new Error(`更新源返回 HTTP ${res.status}`);
      err.status = res.status;
      throw err;
    }
    return await res.json();
  } catch (err) {
    if (timedOut) {
      throw new Error(`连接更新源超时（${Math.max(1, Math.round(timeoutMs / 1000))} 秒）`);
    }
    if (err && err.name === 'AbortError') throw new Error('连接更新源超时');
    if (!err || !err.status) {
      throw new Error(`无法连接更新源：${err && err.message ? err.message : String(err)}`);
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

async function downloadFile(url, dest, onProgress, expectedSize, timeoutMs) {
  const controller = new AbortController();
  let abortReason = '';
  let timer = null;
  const arm = (ms, reason) => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => { abortReason = reason; controller.abort(); }, Math.max(1, ms));
  };
  const connectTimeout = timeoutMs || updatePolicy.DEFAULT_PUBLIC_TIMEOUT_MS;
  const idleTimeout = 30000;
  arm(connectTimeout, `连接超时（${Math.max(1, Math.round(connectTimeout / 1000))} 秒）`);
  try {
    const res = await net.fetch(url, {
      headers: { 'User-Agent': `SeeleLink/${app.getVersion()}` },
      signal: controller.signal,
    });
    if (!res.ok) {
      const err = new Error(`下载失败（HTTP ${res.status}）`);
      err.status = res.status;
      throw err;
    }
    if (!res.body) throw new Error('下载失败（响应内容为空）');
    const headerTotal = Number.parseInt(res.headers.get('content-length') || '0', 10);
    const total = headerTotal > 0 ? headerTotal : (expectedSize || 0);
    let received = 0;
    const body = Readable.fromWeb(res.body);
    arm(idleTimeout, '下载中断超时');
    body.on('data', (chunk) => {
      received += chunk.length;
      arm(idleTimeout, '下载中断超时');
      if (total > 0 && typeof onProgress === 'function') {
        onProgress(Math.min(100, Math.floor((received / total) * 100)));
      }
    });
    await pipeline(body, fs.createWriteStream(dest));
    return { size: received };
  } catch (err) {
    if (abortReason) {
      const timeoutErr = new Error(`下载超时：${abortReason}`);
      timeoutErr.code = 'ETIMEDOUT';
      throw timeoutErr;
    }
    throw err;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function sha256File(file) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = rawFs.createReadStream(file);
    stream.on('data', (d) => hash.update(d));
    stream.on('end', () => resolve(hash.digest('hex')));
    stream.on('error', reject);
  });
}

function sha256FileSync(file) {
  return crypto.createHash('sha256').update(rawFs.readFileSync(file)).digest('hex');
}

function runCapture(cmd, args, opts = {}) {
  const res = spawnSync(cmd, args, { encoding: 'utf8', timeout: opts.timeout || 120000, maxBuffer: 16 * 1024 * 1024 });
  return {
    status: res.status,
    signal: res.signal,
    stdout: res.stdout || '',
    stderr: res.stderr || '',
    output: `${res.stdout || ''}${res.stderr || ''}`,
    error: res.error || null,
  };
}

function shellQuote(s) {
  return `'${String(s).replace(/'/g, `'\\''`)}'`;
}

function readAppBundleInfo(appPath) {
  const verify = runCapture('codesign', ['--verify', '--deep', '--strict', appPath]);
  if (verify.status !== 0) {
    const tail = verify.output.trim().split('\n').filter(Boolean).slice(-3).join(' | ');
    throw new Error(`应用签名校验失败：${tail || 'codesign 校验未通过'}`);
  }
  const dv = runCapture('codesign', ['-dv', '--verbose=4', appPath]);
  if (dv.status !== 0) throw new Error('无法读取应用签名信息（codesign -dv 失败）');
  const fields = updatePolicy.parseCodesignDv(dv.output);
  const drRun = runCapture('codesign', ['-d', '-r-', appPath]);
  if (drRun.status !== 0) throw new Error('无法读取应用 designated requirement');
  const designatedRequirement = updatePolicy.parseDesignatedRequirement(drRun.output);
  if (!designatedRequirement) throw new Error('无法解析应用 designated requirement');

  let version = null;
  const plist = runCapture('/usr/libexec/PlistBuddy', [
    '-c', 'Print :CFBundleShortVersionString',
    path.join(appPath, 'Contents', 'Info.plist'),
  ]);
  if (plist.status === 0) version = plist.stdout.trim();

  let asarSha256 = null;
  const asarPath = path.join(appPath, 'Contents', 'Resources', 'app.asar');
  if (rawFs.existsSync(asarPath)) asarSha256 = sha256FileSync(asarPath);

  return {
    identifier: fields.Identifier || null,
    signature: fields.Signature || null,
    authority: fields.Authority || null,
    teamIdentifier: fields.TeamIdentifier || null,
    cdhash: fields.CDHash || null,
    designatedRequirement,
    version,
    asarSha256,
  };
}

function findAppBundleFromExecPath(execPath) {
  let cur = path.resolve(execPath || process.execPath);
  for (let i = 0; i < 8; i++) {
    if (cur.toLowerCase().endsWith('.app')) return cur;
    const parent = path.dirname(cur);
    if (parent === cur) break;
    cur = parent;
  }
  throw new Error('无法定位当前 SeeleLink.app 安装路径');
}

function findAppsInDir(dir, maxDepth = 2) {
  const found = [];
  const walk = (d, depth) => {
    let entries = [];
    try { entries = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const full = path.join(d, entry.name);
      if (entry.name.toLowerCase().endsWith('.app')) { found.push(full); continue; }
      if (entry.name === '__MACOSX') continue;
      if (depth < maxDepth) walk(full, depth + 1);
    }
  };
  walk(dir, 1);
  return found;
}

function extractZip(zipPath, destDir) {
  fs.mkdirSync(destDir, { recursive: true });
  const res = runCapture('ditto', ['-x', '-k', zipPath, destDir], { timeout: 180000 });
  if (res.status !== 0) {
    throw new Error(`解压更新包失败：${res.output.trim().split('\n').pop() || 'ditto 返回错误'}`);
  }
  const apps = findAppsInDir(destDir);
  if (apps.length !== 1) {
    throw new Error(apps.length === 0 ? '更新包内没有找到 .app 应用' : `更新包内应只包含一个 .app，实际找到 ${apps.length} 个`);
  }
  return apps[0];
}

function snapshotUserState() {
  const home = os.homedir();
  const configFile = path.join(home, '.seelelink', 'config.yaml');
  const configHash = rawFs.existsSync(configFile) ? sha256FileSync(configFile) : null;
  const kc = runCapture('security', ['find-generic-password', '-s', KEYCHAIN_SERVICE]);
  return { configHash, keychainPresent: kc.status === 0 };
}

function copyDirDitto(src, dest) {
  const res = runCapture('ditto', [src, dest], { timeout: 180000 });
  if (res.status !== 0) throw new Error(`备份旧版本失败：${res.output.trim().split('\n').pop() || 'ditto 返回错误'}`);
}

/**
 * Extract, verify and atomically install the downloaded upgrade zip.
 * Never touches ~/.seelelink or the Keychain; rolls back on failure.
 */
function installMacApp({ zipPath, manifest, asset, log }) {
  const targetApp = findAppBundleFromExecPath(app.getPath('exe') || process.execPath);
  const targetParent = path.dirname(targetApp);
  try {
    fs.accessSync(targetParent, fs.constants.W_OK);
  } catch {
    throw new Error(`无法写入应用安装目录 ${targetParent}，请检查权限后重试`);
  }

  let stageRoot = '';
  let extractDir = '';
  let oldInStage = '';
  let backupPath = '';
  let keepStage = false;
  try {
    stageRoot = fs.mkdtempSync(path.join(targetParent, '.seelelink-ota-'));
    extractDir = path.join(stageRoot, 'extract');
    const candidateApp = extractZip(zipPath, extractDir);

    // Verify extracted app signature/identity/hash/version before touching the installed app.
    const candidateRaw = readAppBundleInfo(candidateApp);
    const candidate = updatePolicy.validateCandidateIdentity(candidateRaw, {
      expectedSigning: updatePolicy.PINNED_SIGNING,
      expectedVersion: manifest.version,
      expectedAsarSha256: asset.asarSha256,
    });

    const targetExists = fs.existsSync(targetApp);
    let oldInfo = null;
    let migration = { identityChanged: false, migratedFromAdhoc: false };
    if (targetExists) {
      oldInfo = readAppBundleInfo(targetApp);
      migration = updatePolicy.validateUpgradeIdentity(oldInfo, candidate, { expectedSigning: updatePolicy.PINNED_SIGNING });
    }

    const before = snapshotUserState();
    const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 14);
    const backupDir = path.join(os.homedir(), 'Library', 'Application Support', 'seelelink-backup');
    fs.mkdirSync(backupDir, { recursive: true });
    const backupCandidate = path.join(
      backupDir,
      `SeeleLink-${(oldInfo && oldInfo.version) || 'unknown'}-${((oldInfo && oldInfo.asarSha256) || 'unknown').slice(0, 8)}-${stamp}.app`,
    );

    // Swap in place on the same volume: rename old aside, rename new in, verify, rollback on failure.
    if (targetExists) {
      oldInStage = path.join(stageRoot, 'old.app');
      fs.renameSync(targetApp, oldInStage);
      try {
        fs.renameSync(candidateApp, targetApp);
      } catch (err) {
        try { fs.renameSync(oldInStage, targetApp); } catch { /* best effort */ }
        throw new Error(`替换应用失败，已回滚到旧版本：${err && err.message ? err.message : err}`);
      }
      try {
        const installed = readAppBundleInfo(targetApp);
        if (!candidate.asarSha256 || installed.asarSha256 !== candidate.asarSha256) {
          throw new Error('app.asar SHA-256 不一致');
        }
        if (installed.version !== manifest.version) {
          throw new Error(`版本不一致（${installed.version}）`);
        }
      } catch (err) {
        try { fs.rmSync(targetApp, { recursive: true, force: true }); } catch { /* ignore */ }
        try { fs.renameSync(oldInStage, targetApp); } catch { /* best effort */ }
        throw new Error(`安装后校验失败，已回滚到旧版本：${err && err.message ? err.message : err}`);
      }
      // Preserve old version in the backup dir (rename on same volume, ditto fallback).
      try {
        fs.renameSync(oldInStage, backupCandidate);
        backupPath = backupCandidate;
      } catch {
        try {
          copyDirDitto(oldInStage, backupCandidate);
          const backupAsar = path.join(backupCandidate, 'Contents', 'Resources', 'app.asar');
          if (!rawFs.existsSync(backupAsar) || sha256FileSync(backupAsar) !== oldInfo.asarSha256) {
            throw new Error('备份校验失败');
          }
          backupPath = backupCandidate;
        } catch (err) {
          keepStage = true;
          backupPath = oldInStage;
          log('[Updater] backup copy failed, keeping old app in staging dir:', err && err.message ? err.message : err);
        }
      }
    } else {
      try {
        fs.renameSync(candidateApp, targetApp);
        const installed = readAppBundleInfo(targetApp);
        if (!candidate.asarSha256 || installed.asarSha256 !== candidate.asarSha256) {
          throw new Error('app.asar SHA-256 不一致');
        }
      } catch (err) {
        try { fs.rmSync(targetApp, { recursive: true, force: true }); } catch { /* ignore */ }
        throw new Error(`安装失败：${err && err.message ? err.message : err}`);
      }
    }

    const after = snapshotUserState();
    const preserved = {
      configHashBefore: before.configHash,
      configHashAfter: after.configHash,
      configUnchanged: before.configHash === after.configHash,
      keychainPresentBefore: before.keychainPresent,
      keychainPresentAfter: after.keychainPresent,
    };
    if (log) {
      log('[Updater] installed', `target=${targetApp}`, `version=${manifest.version}`,
        `asar=${candidate.asarSha256}`, `backup=${backupPath}`,
        `configUnchanged=${preserved.configUnchanged}`,
        `keychainPresent=${preserved.keychainPresentBefore}->${preserved.keychainPresentAfter}`,
        `migratedFromAdhoc=${migration.migratedFromAdhoc}`);
    }
    return { targetApp, oldInfo, newInfo: candidate, backupPath, preserved, migratedFromAdhoc: migration.migratedFromAdhoc };
  } finally {
    if (extractDir) { try { fs.rmSync(extractDir, { recursive: true, force: true }); } catch { /* ignore */ } }
    if (stageRoot && !keepStage) { try { fs.rmSync(stageRoot, { recursive: true, force: true }); } catch { /* ignore */ } }
  }
}

function spawnRelauncher(targetApp, log) {
  const oldPid = process.pid;
  const exeName = path.basename(process.execPath || 'SeeleLink');
  const exePath = path.join(targetApp, 'Contents', 'MacOS', exeName);
  const args = process.argv.slice(1).filter((a) => typeof a === 'string');
  const cmd = [
    `i=0`,
    `while kill -0 ${oldPid} 2>/dev/null && [ "$i" -lt 300 ]; do sleep 0.1; i=$((i+1)); done`,
    `exec ${shellQuote(exePath)}${args.length ? ' ' + args.map(shellQuote).join(' ') : ''}`,
  ].join('; ');
  try {
    const child = spawn('/bin/sh', ['-c', cmd], {
      detached: true,
      stdio: 'ignore',
      env: process.env,
      cwd: '/',
    });
    child.unref();
    if (log) log('[Updater] relauncher scheduled', `exe=${exePath}`);
  } catch (err) {
    if (log) log('[Updater] relauncher spawn failed:', err && err.message ? err.message : err);
  }
}

function createUpdater({ log, getWindow, onBeforeInstall, currentVersion, getManifestUrl }) {
  const platform = process.platform;
  const isPackaged = app.isPackaged;
  const logger = typeof log === 'function' ? log : () => {};

  let configError = null;
  let config;
  const loadConfig = () => {
    const opts = typeof getManifestUrl === 'function' ? { manifestUrl: getManifestUrl() } : {};
    try {
      config = updatePolicy.resolveUpdateConfig(process.env, isPackaged, opts);
      configError = null;
    } catch (err) {
      configError = err;
      try {
        config = updatePolicy.resolveUpdateConfig({}, isPackaged, {});
      } catch {
        config = {
          repo: updatePolicy.DEFAULT_REPO,
          apiBase: updatePolicy.DEFAULT_API_BASE,
          feedUrl: null,
          forceUpdate: false,
          overridesAllowed: false,
          ignoredOverrides: [],
          manifestUrl: null,
          manifestUrlSource: 'default',
          manifestUrls: [...updatePolicy.DEFAULT_MANIFEST_URLS],
        };
      }
      logger('[Updater] invalid update override config:', err.message);
    }
    if (config.ignoredOverrides && config.ignoredOverrides.length) {
      logger('[Updater] ignored update env overrides in packaged build:', config.ignoredOverrides.join(', '));
    }
    state.repo = config.repo;
    state.manifestUrl = config.manifestUrl || (config.manifestUrls && config.manifestUrls[0]) || null;
    state.manifestSource = config.manifestUrlSource;
    return config;
  };

  const state = {
    supported: true,
    platform,
    canAutoInstall: platform === 'win32' || platform === 'darwin',
    installMode: platform === 'win32' ? 'silent' : platform === 'darwin' ? 'ota' : 'link',
    currentVersion: currentVersion || app.getVersion(),
    latestVersion: null,
    status: 'idle', // idle | dev | checking | available | not-available | downloading | verifying | installing | restarting | downloaded | error
    stage: 'idle',
    progress: 0,
    releaseUrl: null,
    notes: '',
    error: null,
    checkedAt: null,
    repo: updatePolicy.DEFAULT_REPO,
    manifestUrl: null,
    manifestSource: 'default',
    signing: null,
    asset: null,
    installedVersion: null,
    backupPath: null,
    preserved: null,
  };
  loadConfig();

  let electronUpdater = null;
  let pending = null; // { manifest, asset }
  let downloaded = null; // { zipPath, tmpDir, asset, manifest }
  let checkTimer = null;
  let intervalTimer = null;

  const emit = () => {
    const win = typeof getWindow === 'function' ? getWindow() : null;
    try {
      if (win && !win.isDestroyed()) win.webContents.send('update:status', { ...state });
    } catch (e) { /* 渲染进程可能已退出 */ }
  };

  const setState = (patch) => {
    const prevStatus = state.status;
    Object.assign(state, patch);
    if (patch.status && patch.status !== prevStatus) {
      logger(`[Updater] status=${patch.status}`, state.latestVersion ? `latest=${state.latestVersion}` : '',
        patch.progress !== undefined ? `progress=${patch.progress}` : '');
    }
    emit();
    return { ...state };
  };

  const handleError = (err) => {
    const message = err && err.message ? err.message : String(err);
    logger('[Updater] error:', message);
    return setState({ status: 'error', stage: 'error', error: message });
  };

  const cleanupDownloaded = () => {
    if (downloaded && downloaded.tmpDir) {
      try { fs.rmSync(downloaded.tmpDir, { recursive: true, force: true }); } catch { /* ignore */ }
    }
    downloaded = null;
  };

  // ── Windows：electron-updater（懒加载，macOS 上不要求该模块可用）──
  function ensureElectronUpdater() {
    if (electronUpdater) return electronUpdater;
    const mod = require('electron-updater');
    electronUpdater = mod.autoUpdater;
    electronUpdater.autoDownload = false;
    electronUpdater.autoInstallOnAppQuit = false;
    electronUpdater.logger = {
      info: (m) => logger('[Updater]', m),
      warn: (m) => logger('[Updater]', m),
      error: (m) => logger('[Updater]', m),
      debug: () => {},
    };
    electronUpdater.on('update-available', (info) => {
      setState({ status: 'available', stage: 'available', latestVersion: info.version, notes: info.releaseNotes || '' });
    });
    electronUpdater.on('update-not-available', () => {
      setState({ status: 'not-available', stage: 'not-available', latestVersion: state.currentVersion, progress: 0 });
    });
    electronUpdater.on('download-progress', (p) => {
      setState({ status: 'downloading', stage: 'downloading', progress: Math.round(p.percent || 0) });
    });
    electronUpdater.on('update-downloaded', (info) => {
      setState({ status: 'downloaded', stage: 'downloaded', latestVersion: info.version, progress: 100 });
    });
    electronUpdater.on('error', (err) => handleError(err));
    return electronUpdater;
  }

  // ── Linux：GitHub Releases API（保持原行为）──
  async function fetchLatestRelease() {
    const data = await requestJson(`${config.apiBase}/repos/${config.repo}/releases/latest`);
    const tag = normalizeVersion(data.tag_name || data.name || '');
    if (!tag) throw new Error('无法解析最新 Release 版本号');
    const assets = Array.isArray(data.assets) ? data.assets : [];
    const candidates = assets.filter((a) => /\.(AppImage)$/i.test(a.name || ''));
    const arch = process.arch;
    const picked = candidates.find((a) => new RegExp(arch, 'i').test(a.name)) || candidates[0] || null;
    return {
      version: tag,
      releaseUrl: data.html_url,
      notes: data.body || '',
      asset: picked,
    };
  }

  // ── macOS：update-manifest.json ──
  async function fetchManifest() {
    if (configError) throw configError;
    const urls = Array.isArray(config.manifestUrls) ? config.manifestUrls : [];
    // Manifest sources are tried in order; timeout/HTTP error/validation
    // failure falls through to the next source. Intranet http asset mirrors
    // are allowed because the manifest itself is pinned by signing identity.
    // validateManifest selects only the current platform-arch key from
    // `assets` and ignores the other reserved platforms.
    return otaSource.fetchManifestWithFallback({
      urls,
      fetchJson: requestJson,
      timeoutForUrl: (url) => updatePolicy.mirrorTimeoutMs(url),
      validate: (raw, url) => updatePolicy.validateManifest(raw, {
        manifestUrl: url,
        platform,
        arch: process.arch,
        expectedSigning: updatePolicy.PINNED_SIGNING,
        allowInsecureAssetHttp: true,
      }),
    });
  }

  async function check() {
    if (configError) return handleError(configError);
    // SEELELINK_FORCE_UPDATE=1 仅供本地联调（仅未打包环境生效）
    if (!isPackaged && !config.forceUpdate) {
      return setState({ status: 'dev', stage: 'dev', error: null, checkedAt: Date.now() });
    }
    setState({ status: 'checking', stage: 'checking', error: null, progress: 0 });
    try {
      if (platform === 'win32') {
        const feed = config.feedUrl;
        const updater = ensureElectronUpdater();
        if (feed) updater.setFeedURL({ provider: 'generic', url: feed });
        const result = await updater.checkForUpdates();
        if (result && result.updateInfo && !isNewer(result.updateInfo.version, state.currentVersion)) {
          setState({ status: 'not-available', stage: 'not-available', latestVersion: state.currentVersion, checkedAt: Date.now() });
        }
        return { ...state };
      }

      if (platform === 'darwin') {
        const manifest = await fetchManifest();
        pending = manifest;
        const basePatch = {
          latestVersion: manifest.version,
          notes: manifest.notes,
          releaseUrl: manifest.manifestUrl,
          signing: manifest.signing,
          asset: {
            name: manifest.asset.name,
            url: manifest.asset.url,
            urls: manifest.asset.urls || [manifest.asset.url],
            sha256: manifest.asset.sha256,
            size: manifest.asset.size,
            asarSha256: manifest.asset.asarSha256,
            parts: manifest.asset.parts
              ? manifest.asset.parts.map((p) => ({ name: p.name, size: p.size, sha256: p.sha256, urls: p.urls }))
              : null,
          },
          checkedAt: Date.now(),
          error: null,
        };
        if (updatePolicy.isDowngradeVersion(manifest.version, state.currentVersion)) {
          return setState({
            ...basePatch,
            status: 'error',
            stage: 'error',
            error: `更新源版本 v${manifest.version} 低于当前版本 v${state.currentVersion}，已拒绝降级`,
          });
        }
        if (!isNewer(manifest.version, state.currentVersion)) {
          return setState({ ...basePatch, status: 'not-available', stage: 'not-available', progress: 0 });
        }
        return setState({ ...basePatch, status: 'available', stage: 'available', progress: 0 });
      }

      const latest = await fetchLatestRelease();
      setState({
        latestVersion: latest.version,
        releaseUrl: latest.releaseUrl,
        notes: latest.notes,
        checkedAt: Date.now(),
        status: isNewer(latest.version, state.currentVersion) ? 'available' : 'not-available',
        stage: isNewer(latest.version, state.currentVersion) ? 'available' : 'not-available',
      });
      return { ...state };
    } catch (err) {
      return handleError(err);
    }
  }

  async function download() {
    if (configError) return handleError(configError);
    try {
      if (platform === 'win32') {
        if (state.status !== 'available' && state.status !== 'error') return { ...state };
        setState({ status: 'downloading', stage: 'downloading', progress: 0, error: null });
        await ensureElectronUpdater().downloadUpdate();
        return { ...state };
      }

      if (platform !== 'darwin') {
        if (state.status !== 'available' && state.status !== 'error') return { ...state };
        if (state.releaseUrl) await shell.openExternal(state.releaseUrl);
        return { ...state };
      }

      if (!pending || !isNewer(pending.version, state.currentVersion)) {
        const checked = await check();
        if (checked.status !== 'available' || !pending) return { ...state };
      }
      const manifest = pending;
      const asset = manifest.asset;
      if (updatePolicy.isDowngradeVersion(manifest.version, state.currentVersion)) {
        throw new Error(`更新源版本 v${manifest.version} 低于当前版本 v${state.currentVersion}，已拒绝降级`);
      }
      cleanupDownloaded();
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'seelelink-ota-'));
      const zipPath = path.join(tmpDir, path.basename(asset.name || 'SeeleLink-upgrade.zip'));
      setState({
        status: 'downloading',
        stage: 'downloading',
        progress: 0,
        latestVersion: manifest.version,
        notes: manifest.notes,
        releaseUrl: manifest.manifestUrl,
        signing: manifest.signing,
        error: null,
      });
      let result;
      try {
        result = await otaSource.downloadAsset({
          asset,
          destDir: tmpDir,
          zipPath,
          manifestUrl: manifest.manifestUrl,
          downloadOne: (url, dest, opts) => downloadFile(url, dest, opts.onProgress, opts.expectedSize, opts.timeoutMs),
          sha256File,
          onProgress: (p) => setState({ progress: p }),
          onAttempt: () => setState({ status: 'downloading', stage: 'downloading' }),
          onVerify: () => setState({ status: 'verifying', stage: 'verifying', progress: 100 }),
          timeoutForUrl: (url) => updatePolicy.mirrorTimeoutMs(url, { privateMs: 4000, publicMs: 15000 }),
        });
      } catch (err) {
        try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* ignore */ }
        throw err;
      }

      setState({ status: 'verifying', stage: 'verifying', progress: 100 });
      const mergedStat = fs.statSync(zipPath);
      if (asset.size && mergedStat.size !== asset.size) {
        try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* ignore */ }
        throw new Error('更新包校验失败（文件大小与更新清单不一致），已拒绝安装');
      }
      const actual = await sha256File(zipPath);
      if (actual !== asset.sha256) {
        try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* ignore */ }
        throw new Error('更新包校验失败（SHA-256 与更新清单不一致），已拒绝安装');
      }

      downloaded = { zipPath, tmpDir, asset, manifest, source: result.source || asset.url };
      return setState({ status: 'downloaded', stage: 'downloaded', progress: 100, error: null, notes: manifest.notes });
    } catch (err) {
      return handleError(err);
    }
  }

  async function install() {
    if (configError) return handleError(configError);
    try {
      if (platform === 'win32') {
        if (state.status !== 'downloaded') return { ...state };
        if (typeof onBeforeInstall === 'function') onBeforeInstall();
        ensureElectronUpdater().quitAndInstall(true, true);
        return { ...state };
      }
      if (platform !== 'darwin') {
        if (state.releaseUrl) await shell.openExternal(state.releaseUrl);
        return { ...state };
      }
      if (state.status !== 'downloaded' || !downloaded) return { ...state };
      const { zipPath, asset, manifest } = downloaded;
      if (!fs.existsSync(zipPath)) {
        cleanupDownloaded();
        throw new Error('更新包临时文件不存在，请重新下载');
      }
      setState({ status: 'verifying', stage: 'verifying', progress: 100, error: null });
      const actual = await sha256File(zipPath);
      if (actual !== asset.sha256) {
        cleanupDownloaded();
        throw new Error('更新包校验失败（文件在下载后被修改），已拒绝安装');
      }
      setState({ status: 'installing', stage: 'installing', progress: 100, error: null });
      const result = installMacApp({ zipPath, manifest, asset, log: logger });
      const tmpDir = downloaded.tmpDir;
      downloaded = null;
      try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* ignore */ }
      setState({
        status: 'restarting',
        stage: 'restarting',
        progress: 100,
        installedVersion: manifest.version,
        backupPath: result.backupPath,
        preserved: result.preserved,
        error: null,
      });
      spawnRelauncher(result.targetApp, logger);
      // Let the IPC response/status event reach the renderer, then quit so the
      // relauncher can start the newly installed version.
      setTimeout(() => {
        try {
          if (typeof onBeforeInstall === 'function') onBeforeInstall();
          app.quit();
          setTimeout(() => app.exit(0), 1000);
        } catch {
          try { app.exit(0); } catch { /* ignore */ }
        }
      }, 900);
      return { ...state };
    } catch (err) {
      cleanupDownloaded();
      const message = err && err.message ? err.message : String(err);
      return handleError(new Error(message.startsWith('安装') || message.includes('更新包') || message.includes('签名') || message.includes('回滚') || message.includes('权限')
        ? message
        : `安装失败：${message}`));
    }
  }

  async function upgrade() {
    if (state.status === 'downloaded') return install();
    if (platform === 'win32') {
      if (state.status !== 'available' && state.status !== 'error' && state.status !== 'downloaded') {
        const checked = await check();
        if (checked.status !== 'available' && checked.status !== 'downloaded') return { ...state };
      }
      const dl = await download();
      if (dl.status === 'downloaded') return install();
      return { ...state };
    }
    if (platform !== 'darwin') return download();
    if (state.status !== 'available' && state.status !== 'error') {
      const checked = await check();
      if (checked.status !== 'available') return { ...state };
    }
    const dl = await download();
    if (dl.status !== 'downloaded') return { ...state };
    return install();
  }

  function startAutoCheck({ autoCheck }) {
    if (!app.isPackaged || !autoCheck) return;
    checkTimer = setTimeout(() => { check().catch((e) => logger('[Updater] auto check failed:', e.message)); }, STARTUP_DELAY_MS);
    checkTimer.unref?.();
    intervalTimer = setInterval(() => {
      check().catch((e) => logger('[Updater] interval check failed:', e.message));
    }, CHECK_INTERVAL_MS);
    intervalTimer.unref?.();
  }

  function stopAutoCheck() {
    if (checkTimer) { clearTimeout(checkTimer); checkTimer = null; }
    if (intervalTimer) { clearInterval(intervalTimer); intervalTimer = null; }
  }

  function reloadConfig() {
    loadConfig();
    pending = null;
    cleanupDownloaded();
    emit();
    return { ...state };
  }

  function registerIpc() {
    ipcMain.handle('update:getState', () => ({ ...state }));
    ipcMain.handle('update:check', () => check());
    ipcMain.handle('update:download', () => download());
    ipcMain.handle('update:install', () => install());
    ipcMain.handle('update:upgrade', () => upgrade());
  }

  return { state, check, download, install, upgrade, registerIpc, startAutoCheck, stopAutoCheck, reloadConfig };
}

module.exports = {
  createUpdater,
  compareVersions,
  isNewer,
  isDowngrade: updatePolicy.isDowngradeVersion,
  // Exported for tests/diagnostics only.
  _internal: {
    findAppBundleFromExecPath,
    findAppsInDir,
    readAppBundleInfo,
    installMacApp,
    spawnRelauncher,
    snapshotUserState,
  },
};
