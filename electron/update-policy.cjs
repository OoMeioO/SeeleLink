/**
 * update-policy.cjs — pure policy helpers for the application updater
 *
 * Kept free of Electron imports so the policy can be unit-tested under Node.
 * Rules:
 *   - Packaged builds use the built-in GitHub repository unless the
 *     controlled-environment opt-in SEELELINK_ALLOW_UPDATE_OVERRIDE=1 is set.
 *   - Override URLs must be https:// (http:// only for loopback mock servers).
 *   - Downloaded update assets must be https and carry a valid sha256 digest;
 *     an asset without a digest is rejected rather than installed unverified.
 *   - SEELELINK_FORCE_UPDATE is honoured only in unpackaged development runs.
 */

const DEFAULT_REPO = 'OoMeioO/SeeleLink';
const DEFAULT_API_BASE = 'https://api.github.com';
const ALLOWED_RELEASE_HOSTS = new Set([
  'github.com',
  'api.github.com',
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com',
]);
const MAX_ASSET_BYTES = 2 * 1024 * 1024 * 1024;

function isLoopbackHostname(hostname) {
  const h = String(hostname || '').toLowerCase();
  return h === 'localhost' || h === '127.0.0.1' || h === '::1' || h === '[::1]';
}

function isOverrideAllowed(env = process.env, isPackaged = true) {
  if (!isPackaged) return true;
  return env.SEELELINK_ALLOW_UPDATE_OVERRIDE === '1';
}

function normalizeRepoSlug(raw) {
  const slug = String(raw || '')
    .trim()
    .replace(/^https?:\/\/github\.com\//i, '')
    .replace(/\.git$/i, '')
    .replace(/\/+$/, '');
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(slug)) {
    throw new Error('SEELELINK_GITHUB_REPO 必须是 owner/repo 格式');
  }
  return slug;
}

function normalizeBaseUrl(raw, label, { allowLoopbackHttp = true } = {}) {
  let url;
  try {
    url = new URL(String(raw).trim());
  } catch {
    throw new Error(`${label} 不是合法 URL`);
  }
  if (url.username || url.password) {
    throw new Error(`${label} 不得包含用户名或密码`);
  }
  if (url.hash) {
    throw new Error(`${label} 不得包含 fragment`);
  }
  if (url.protocol === 'https:') {
    // ok
  } else if (url.protocol === 'http:' && allowLoopbackHttp && isLoopbackHostname(url.hostname)) {
    // loopback mock server only
  } else {
    throw new Error(`${label} 必须使用 https://（http 仅允许本机回环 mock）`);
  }
  return url.toString().replace(/\/+$/, '');
}

function parseSha256Digest(digest) {
  if (typeof digest !== 'string') return null;
  const m = digest.trim().match(/^sha256:([0-9a-fA-F]{64})$/);
  return m ? m[1].toLowerCase() : null;
}

function validateUpdateAsset(asset, { isPackaged = true, allowCustomHosts = false } = {}) {
  if (!asset || typeof asset !== 'object') {
    throw new Error('Release 缺少安装包资产');
  }
  const name = typeof asset.name === 'string' ? asset.name.trim() : '';
  if (!name) throw new Error('安装包资产缺少名称');

  let url;
  try {
    url = new URL(String(asset.browser_download_url || ''));
  } catch {
    throw new Error(`安装包下载地址无效: ${name}`);
  }
  if (url.username || url.password) {
    throw new Error(`安装包下载地址不得包含凭据: ${name}`);
  }
  const loopbackHttpAllowed = !isPackaged && isLoopbackHostname(url.hostname);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopbackHttpAllowed)) {
    throw new Error(`安装包下载地址必须使用 https://: ${name}`);
  }
  if (isPackaged && !allowCustomHosts && !ALLOWED_RELEASE_HOSTS.has(url.hostname.toLowerCase())) {
    throw new Error(`安装包下载地址主机不受信任: ${url.hostname}`);
  }

  const sha256 = parseSha256Digest(asset.digest);
  if (!sha256) {
    throw new Error(`安装包缺少有效的 sha256 digest，拒绝下载: ${name}`);
  }

  let size = null;
  if (asset.size !== undefined && asset.size !== null) {
    const n = Number(asset.size);
    if (!Number.isSafeInteger(n) || n <= 0 || n > MAX_ASSET_BYTES) {
      throw new Error(`安装包大小字段无效: ${name}`);
    }
    size = n;
  }

  return { name, url: url.href, sha256, size };
}

function resolveUpdateConfig(env = process.env, isPackaged = true) {
  const overridesAllowed = isOverrideAllowed(env, isPackaged);
  const ignoredOverrides = [];
  const takeOverride = (name) => {
    const raw = env[name];
    if (raw === undefined || raw === null || String(raw).trim() === '') return null;
    if (!overridesAllowed) {
      ignoredOverrides.push(name);
      return null;
    }
    return String(raw).trim();
  };

  const repoRaw = takeOverride('SEELELINK_GITHUB_REPO');
  const repo = repoRaw ? normalizeRepoSlug(repoRaw) : DEFAULT_REPO;

  const apiRaw = takeOverride('SEELELINK_UPDATE_API');
  const apiBase = apiRaw ? normalizeBaseUrl(apiRaw, 'SEELELINK_UPDATE_API') : DEFAULT_API_BASE;

  const feedRaw = takeOverride('SEELELINK_UPDATE_BASE');
  const feedUrl = feedRaw ? normalizeBaseUrl(feedRaw, 'SEELELINK_UPDATE_BASE') : null;

  const forceRequested = env.SEELELINK_FORCE_UPDATE === '1';
  if (forceRequested && isPackaged) ignoredOverrides.push('SEELELINK_FORCE_UPDATE');

  return {
    repo,
    apiBase,
    feedUrl,
    forceUpdate: forceRequested && !isPackaged,
    overridesAllowed,
    ignoredOverrides,
  };
}

module.exports = {
  DEFAULT_REPO,
  DEFAULT_API_BASE,
  ALLOWED_RELEASE_HOSTS,
  isLoopbackHostname,
  isOverrideAllowed,
  normalizeRepoSlug,
  normalizeBaseUrl,
  parseSha256Digest,
  validateUpdateAsset,
  resolveUpdateConfig,
};
