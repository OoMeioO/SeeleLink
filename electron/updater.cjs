/**
 * updater.cjs — 应用更新服务
 *
 * 平台策略：
 *   Windows — electron-updater + NSIS：静默下载，quitAndInstall() 原地替换
 *             安装目录（%LOCALAPPDATA%\Programs\SeeleLink），无需管理员权限。
 *   macOS   — 无代码签名，Squirrel 自动替换会被系统拒绝，因此走
 *             GitHub Releases API 查版本 → 下载 .pkg → 打开系统安装器；
 *             安装器把 /Applications/SeeleLink.app 替换为新版本，Dock 图标
 *             指向的仍是同一个路径，所以图标自动变成新版。
 *   Linux   — 只检查版本，提供 Release 页链接。
 *
 * 更新源：默认 GitHub 公开仓库（可通过 SEELELINK_GITHUB_REPO 覆盖）。
 * 版本比较：语义化版本三段数字比较，忽略 v 前缀与预发布后缀。
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { Readable } = require('stream');
const { pipeline } = require('stream/promises');
const { app, shell, ipcMain, net } = require('electron');

const DEFAULT_REPO = 'OoMeioO/SeeleLink';
const CHECK_INTERVAL_MS = 6 * 60 * 60 * 1000;
const STARTUP_DELAY_MS = 15 * 1000;

function repoSlug() {
  const raw = process.env.SEELELINK_GITHUB_REPO || DEFAULT_REPO;
  return raw.trim().replace(/^https?:\/\/github\.com\//i, '').replace(/\.git$/i, '').replace(/\/+$/, '');
}

function normalizeVersion(v) {
  return String(v || '').trim().replace(/^v/i, '');
}

/** 仅比较 major.minor.patch 的数字部分；预发布视为小于同版本正式版。 */
function compareVersions(a, b) {
  const parse = (v) => {
    const clean = normalizeVersion(v);
    const [core, pre] = clean.split('-', 2);
    const nums = core.split('.').map((n) => Number.parseInt(n, 10) || 0);
    while (nums.length < 3) nums.push(0);
    return { nums, pre: pre || '' };
  };
  const A = parse(a);
  const B = parse(b);
  for (let i = 0; i < 3; i++) {
    if (A.nums[i] !== B.nums[i]) return A.nums[i] > B.nums[i] ? 1 : -1;
  }
  if (A.pre === B.pre) return 0;
  if (!A.pre) return 1;
  if (!B.pre) return -1;
  return A.pre > B.pre ? 1 : -1;
}

function isNewer(latest, current) {
  return compareVersions(latest, current) > 0;
}

// 用 Electron 的 net.fetch 而不是 Node https：它会自动走系统代理，
// 国内用户开着 Clash/系统代理时也能正常检查更新。
async function requestJson(url) {
  const res = await net.fetch(url, {
    headers: {
      'User-Agent': `SeeleLink/${app.getVersion()}`,
      Accept: 'application/vnd.github+json',
    },
  });
  if (!res.ok) {
    const err = new Error(`GitHub API HTTP ${res.status}`);
    err.status = res.status;
    throw err;
  }
  return res.json();
}

async function downloadFile(url, dest, onProgress) {
  const res = await net.fetch(url, {
    headers: { 'User-Agent': `SeeleLink/${app.getVersion()}` },
  });
  if (!res.ok) throw new Error(`下载失败 HTTP ${res.status}`);
  const total = Number.parseInt(res.headers.get('content-length') || '0', 10);
  let received = 0;
  const body = Readable.fromWeb(res.body);
  body.on('data', (chunk) => {
    received += chunk.length;
    if (total > 0) onProgress(Math.floor((received / total) * 100));
  });
  await pipeline(body, fs.createWriteStream(dest));
  return { size: received };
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

function createUpdater({ log, getWindow, onBeforeInstall, currentVersion }) {
  const platform = process.platform;
  const repo = repoSlug();
  const assetRe = platform === 'win32'
    ? /\.exe$/i
    : platform === 'darwin'
      ? /\.pkg$/i
      : /\.(AppImage)$/i;

  const state = {
    supported: true,
    platform,
    canAutoInstall: platform === 'win32',
    installMode: platform === 'win32' ? 'silent' : 'installer',
    currentVersion: currentVersion || app.getVersion(),
    latestVersion: null,
    status: 'idle', // idle | dev | checking | available | not-available | downloading | downloaded | error
    progress: 0,
    releaseUrl: null,
    notes: '',
    error: null,
    checkedAt: null,
    repo,
  };

  let electronUpdater = null;
  let downloadedPkg = null;
  let checkTimer = null;
  let intervalTimer = null;

  const emit = () => {
    const win = typeof getWindow === 'function' ? getWindow() : null;
    try {
      if (win && !win.isDestroyed()) win.webContents.send('update:status', { ...state });
    } catch (e) { /* 渲染进程可能已退出 */ }
  };

  const setState = (patch) => {
    Object.assign(state, patch);
    if (['available', 'not-available', 'downloaded', 'error'].includes(patch.status)) {
      log(`[Updater] ${patch.status}`, state.latestVersion ? `latest=${state.latestVersion}` : '');
    }
    emit();
    return { ...state };
  };

  const handleError = (err) => {
    log('[Updater] error:', err && err.message ? err.message : String(err));
    return setState({ status: 'error', error: err && err.message ? err.message : String(err) });
  };

  // ── Windows：electron-updater（懒加载，macOS 上不要求该模块可用）──
  function ensureElectronUpdater() {
    if (electronUpdater) return electronUpdater;
    const mod = require('electron-updater');
    electronUpdater = mod.autoUpdater;
    electronUpdater.autoDownload = false;
    electronUpdater.autoInstallOnAppQuit = false;
    electronUpdater.logger = {
      info: (m) => log('[Updater]', m),
      warn: (m) => log('[Updater]', m),
      error: (m) => log('[Updater]', m),
      debug: () => {},
    };
    electronUpdater.on('update-available', (info) => {
      setState({ status: 'available', latestVersion: info.version, notes: info.releaseNotes || '' });
    });
    electronUpdater.on('update-not-available', () => {
      setState({ status: 'not-available', latestVersion: state.currentVersion, progress: 0 });
    });
    electronUpdater.on('download-progress', (p) => {
      setState({ status: 'downloading', progress: Math.round(p.percent || 0) });
    });
    electronUpdater.on('update-downloaded', (info) => {
      setState({ status: 'downloaded', latestVersion: info.version, progress: 100 });
    });
    electronUpdater.on('error', (err) => handleError(err));
    return electronUpdater;
  }

  // ── macOS / Linux：GitHub Releases API ──
  async function fetchLatestRelease() {
    // 默认走 GitHub 公开 API；本地联调可用 SEELELINK_UPDATE_API 指向 mock 服务
    const apiBase = (process.env.SEELELINK_UPDATE_API || 'https://api.github.com').replace(/\/+$/, '');
    const data = await requestJson(`${apiBase}/repos/${repo}/releases/latest`);
    const tag = normalizeVersion(data.tag_name || data.name || '');
    if (!tag) throw new Error('无法解析最新 Release 版本号');
    const assets = Array.isArray(data.assets) ? data.assets : [];
    const candidates = assets.filter((a) => assetRe.test(a.name || ''));
    // 同名多架构时优先当前架构
    const arch = process.arch;
    const picked = candidates.find((a) => new RegExp(arch, 'i').test(a.name)) || candidates[0] || null;
    return {
      version: tag,
      releaseUrl: data.html_url,
      notes: data.body || '',
      asset: picked,
    };
  }

  async function check() {
    // SEELELINK_FORCE_UPDATE=1 仅供本地联调（未打包也能跑检查/下载）
    const forced = process.env.SEELELINK_FORCE_UPDATE === '1';
    if (!app.isPackaged && !forced) {
      return setState({ status: 'dev', error: null, checkedAt: Date.now() });
    }
    setState({ status: 'checking', error: null, progress: 0 });
    try {
      if (platform === 'win32') {
        const feed = process.env.SEELELINK_UPDATE_BASE;
        const updater = ensureElectronUpdater();
        if (feed) updater.setFeedURL({ provider: 'generic', url: feed });
        const result = await updater.checkForUpdates();
        // 事件会推进状态；这里兜底返回当前状态
        if (result && result.updateInfo && !isNewer(result.updateInfo.version, state.currentVersion)) {
          setState({ status: 'not-available', latestVersion: state.currentVersion, checkedAt: Date.now() });
        }
        return { ...state };
      }

      const latest = await fetchLatestRelease();
      setState({
        latestVersion: latest.version,
        releaseUrl: latest.releaseUrl,
        notes: latest.notes,
        checkedAt: Date.now(),
        status: isNewer(latest.version, state.currentVersion) ? 'available' : 'not-available',
      });
      return { ...state };
    } catch (err) {
      // 仓库还没发过 Release：视为已是最新，而不是报错
      if (err && err.status === 404) {
        return setState({ status: 'not-available', latestVersion: state.currentVersion, checkedAt: Date.now(), error: null });
      }
      // 匿名访问 GitHub API 每小时 60 次，触发限流时给出明确提示
      if (err && err.status === 403) {
        return setState({
          status: 'error',
          error: 'GitHub API 限流，请稍后再试',
          checkedAt: Date.now(),
        });
      }
      return handleError(err);
    }
  }

  async function download() {
    if (state.status !== 'available' && state.status !== 'error') {
      return { ...state };
    }
    try {
      if (platform === 'win32') {
        setState({ status: 'downloading', progress: 0, error: null });
        await ensureElectronUpdater().downloadUpdate();
        return { ...state };
      }

      if (platform !== 'darwin') {
        if (state.releaseUrl) await shell.openExternal(state.releaseUrl);
        return { ...state };
      }

      const latest = await fetchLatestRelease();
      if (!isNewer(latest.version, state.currentVersion)) {
        return setState({ status: 'not-available', latestVersion: latest.version });
      }
      if (!latest.asset) throw new Error('该 Release 没有 .pkg 安装包');

      const dest = path.join(os.tmpdir(), `SeeleLink-${latest.version}-${process.arch}.pkg`);
      if (downloadedPkg && downloadedPkg !== dest) {
        try { fs.rmSync(downloadedPkg, { force: true }); } catch (e) { /* ignore */ }
      }
      setState({ status: 'downloading', progress: 0, latestVersion: latest.version, releaseUrl: latest.releaseUrl });
      await downloadFile(latest.asset.browser_download_url, dest, (p) => setState({ progress: p }));

      // 新版 GitHub API 会提供 sha256 digest，有就校验
      const digest = typeof latest.asset.digest === 'string' ? latest.asset.digest : '';
      if (digest.startsWith('sha256:')) {
        const actual = await sha256File(dest);
        if (actual !== digest.slice(7)) {
          fs.rmSync(dest, { force: true });
          throw new Error('安装包校验失败（sha256 不匹配）');
        }
      }

      downloadedPkg = dest;
      return setState({ status: 'downloaded', progress: 100, notes: latest.notes });
    } catch (err) {
      return handleError(err);
    }
  }

  async function install() {
    if (state.status !== 'downloaded') return { ...state };
    try {
      if (typeof onBeforeInstall === 'function') onBeforeInstall();
      if (platform === 'win32') {
        // 静默安装 + 安装完成后自动启动（NSIS 会覆盖原安装目录）
        ensureElectronUpdater().quitAndInstall(true, true);
        return { ...state };
      }
      if (platform === 'darwin' && downloadedPkg && fs.existsSync(downloadedPkg)) {
        const result = await shell.openPath(downloadedPkg);
        if (result) throw new Error(result);
        return { ...state };
      }
      if (state.releaseUrl) await shell.openExternal(state.releaseUrl);
      return { ...state };
    } catch (err) {
      return handleError(err);
    }
  }

  function startAutoCheck({ autoCheck }) {
    if (!app.isPackaged || !autoCheck) return;
    setTimeout(() => { check().catch((e) => log('[Updater] auto check failed:', e.message)); }, STARTUP_DELAY_MS).unref?.();
    intervalTimer = setInterval(() => {
      check().catch((e) => log('[Updater] interval check failed:', e.message));
    }, CHECK_INTERVAL_MS);
    intervalTimer.unref?.();
  }

  function stopAutoCheck() {
    if (checkTimer) { clearTimeout(checkTimer); checkTimer = null; }
    if (intervalTimer) { clearInterval(intervalTimer); intervalTimer = null; }
  }

  function registerIpc() {
    ipcMain.handle('update:getState', () => ({ ...state }));
    ipcMain.handle('update:check', () => check());
    ipcMain.handle('update:download', () => download());
    ipcMain.handle('update:install', () => install());
  }

  return { state, check, download, install, registerIpc, startAutoCheck, stopAutoCheck };
}

module.exports = { createUpdater, compareVersions, isNewer };
