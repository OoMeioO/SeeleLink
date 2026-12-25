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
 *
 * macOS in-app OTA (manifest + zip):
 *   - A small JSON manifest (version, notes, signing info, per-arch zip URL +
 *     SHA-256) is fetched from the default Gitee raw manifest URL, or from a
 *     user-configured URL (https, or http on loopback/private LAN for
 *     self-hosted/intranet static directories).
 *   - The manifest's signing block and the extracted app's code signature must
 *     both match the pinned local signing identity (bundle id + certificate
 *     SHA-1 + designated requirement). Ad-hoc packages are rejected.
 *   - Version comparison rejects downgrades; SHA-256 and optional asar hash
 *     are verified before installation.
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

// Default macOS OTA manifest sources (public, no auth). The Gitee raw URL is
// primary because it is reachable from mainland China; GitHub is a fallback.
const DEFAULT_MANIFEST_URLS = Object.freeze([
  'https://gitee.com/OoMeioO/SeeleLink/raw/main/update-manifest.json',
  'https://github.com/OoMeioO/SeeleLink/releases/latest/download/update-manifest.json',
]);

// Pinned local code-signing identity (created by scripts/macos-signing-setup.sh).
// Update manifests and candidate app bundles must both match this identity.
const PINNED_SIGNING = Object.freeze({
  bundleId: 'com.seelelink.app',
  identityName: 'SeeleLink Local Signing',
  authority: 'SeeleLink Local Signing',
  certificateSha1: '1a6a9395183e9b97c3f86b07b73fd3a0b730ee2e',
  designatedRequirement: 'identifier "com.seelelink.app" and certificate leaf = H"1a6a9395183e9b97c3f86b07b73fd3a0b730ee2e"',
});

function isLoopbackHostname(hostname) {
  const h = String(hostname || '').toLowerCase();
  return h === 'localhost' || h === '127.0.0.1' || h === '::1' || h === '[::1]';
}

/** RFC1918 / link-local / mDNS hosts allowed for self-hosted intranet update dirs. */
function isPrivateHostname(hostname) {
  const h = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '');
  if (isLoopbackHostname(h)) return true;
  if (h.endsWith('.local') || h.endsWith('.lan')) return true;
  const m = h.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (!m) return false;
  const octets = m.slice(1).map(Number);
  if (octets.some((n) => n < 0 || n > 255)) return false;
  const [a, b] = octets;
  if (a === 10) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 169 && b === 254) return true;
  return false;
}

function normalizeSha1(raw) {
  if (typeof raw !== 'string') return null;
  const hex = raw.trim().replace(/^sha1:/i, '').replace(/[^0-9a-fA-F]/g, '').toLowerCase();
  return hex.length === 40 ? hex : null;
}

function normalizeSha256(raw) {
  if (typeof raw !== 'string') return null;
  const m = raw.trim().match(/^(?:sha256:)?([0-9a-fA-F]{64})$/);
  return m ? m[1].toLowerCase() : null;
}

function normalizeManifestUrl(raw, label = '更新源地址', { allowInsecurePrivate = false } = {}) {
  let url;
  try {
    url = new URL(String(raw || '').trim());
  } catch {
    throw new Error(`${label} 不是合法 URL`);
  }
  if (url.username || url.password) throw new Error(`${label} 不得包含用户名或密码`);
  if (url.hash) throw new Error(`${label} 不得包含 fragment`);
  if (url.protocol === 'https:') {
    // ok
  } else if (url.protocol === 'http:' && (isLoopbackHostname(url.hostname) || (allowInsecurePrivate && isPrivateHostname(url.hostname)))) {
    // loopback mock or explicitly configured intranet static directory
  } else {
    throw new Error(`${label} 必须使用 https://（http 仅允许本机回环或显式配置的内网地址）`);
  }
  return url.href;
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

function normalizeVersion(v) {
  return String(v || '').trim().replace(/^v/i, '');
}

/** Compare semantic versions; prerelease sorts before the matching release. */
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

function isNewerVersion(latest, current) {
  return compareVersions(latest, current) > 0;
}

function isDowngradeVersion(latest, current) {
  return compareVersions(latest, current) < 0;
}

function normalizeSigning(signing, expected = PINNED_SIGNING) {
  if (!signing || typeof signing !== 'object') {
    throw new Error('更新清单缺少签名信息（signing）');
  }
  const bundleId = typeof signing.bundleId === 'string' ? signing.bundleId.trim() : '';
  if (bundleId !== expected.bundleId) {
    throw new Error(`更新清单签名应用标识不符（期望 ${expected.bundleId}，实际 ${bundleId || '缺失'}）`);
  }
  const certRaw = signing.certificateSha1 ?? signing.certSha1 ?? signing.identitySha1;
  const certSha1 = normalizeSha1(certRaw);
  if (!certSha1 || certSha1 !== expected.certificateSha1) {
    throw new Error('更新清单签名证书指纹不符，拒绝使用该更新源');
  }
  const authority = String(signing.authority ?? signing.identityName ?? '').trim();
  if (authority !== expected.authority) {
    throw new Error(`更新清单签名身份不符（期望 ${expected.authority}，实际 ${authority || '缺失'}）`);
  }
  let designatedRequirement = expected.designatedRequirement;
  if (signing.designatedRequirement !== undefined && signing.designatedRequirement !== null && String(signing.designatedRequirement).trim() !== '') {
    const dr = String(signing.designatedRequirement).trim();
    if (dr.toLowerCase() !== expected.designatedRequirement.toLowerCase()) {
      throw new Error('更新清单 designated requirement 与固定签名身份不符');
    }
    designatedRequirement = dr;
  }
  return {
    bundleId,
    identityName: String(signing.identityName || authority).trim(),
    authority,
    certificateSha1: certSha1,
    designatedRequirement,
  };
}

function pickManifestAsset(manifest, { platform, arch }) {
  const assets = manifest.assets;
  let raw = null;
  if (assets && typeof assets === 'object' && !Array.isArray(assets)) {
    raw = assets[`${platform}-${arch}`] || assets[arch] || null;
  } else if (Array.isArray(assets)) {
    raw = assets.find((a) => a && a.platform === platform && a.arch === arch)
      || assets.find((a) => a && !a.platform && a.arch === arch)
      || (assets.length === 1 ? assets[0] : null)
      || null;
  }
  if (!raw && manifest.url) {
    raw = {
      name: manifest.name,
      url: manifest.url,
      sha256: manifest.sha256,
      size: manifest.size,
      asarSha256: manifest.asarSha256,
    };
  }
  if (!raw || typeof raw !== 'object') {
    throw new Error(`更新清单没有适用于 ${platform}-${arch} 的安装包`);
  }
  return raw;
}

/**
 * Validate an update manifest and resolve the asset for this platform/arch.
 * Throws Chinese user-facing errors on any mismatch.
 */
function validateManifest(manifest, {
  manifestUrl,
  platform = process.platform,
  arch = process.arch,
  expectedSigning = PINNED_SIGNING,
  allowInsecureAssetHttp = false,
} = {}) {
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
    throw new Error('更新清单不是有效的 JSON 对象');
  }
  if (manifest.schema !== 1) {
    throw new Error(`更新清单格式不支持（schema=${manifest.schema === undefined ? '缺失' : manifest.schema}）`);
  }
  if (manifest.app !== 'SeeleLink') {
    throw new Error('更新清单应用名称不是 SeeleLink，拒绝使用');
  }
  const version = normalizeVersion(manifest.version);
  if (!/^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/.test(version)) {
    throw new Error('更新清单缺少有效的版本号');
  }
  const notes = typeof manifest.notes === 'string' ? manifest.notes : '';
  const publishedAt = typeof manifest.publishedAt === 'string' ? manifest.publishedAt : null;
  const signing = normalizeSigning(manifest.signing, expectedSigning);
  const rawAsset = pickManifestAsset(manifest, { platform, arch });

  const rawUrl = typeof rawAsset.url === 'string' ? rawAsset.url.trim() : '';
  if (!rawUrl) throw new Error('更新清单缺少安装包下载地址');
  let resolved;
  try {
    resolved = manifestUrl ? new URL(rawUrl, manifestUrl) : new URL(rawUrl);
  } catch {
    throw new Error('更新清单中的安装包下载地址无效');
  }
  if (resolved.username || resolved.password) throw new Error('安装包下载地址不得包含凭据');
  if (resolved.hash) throw new Error('安装包下载地址不得包含 fragment');
  if (resolved.protocol !== 'https:') {
    const httpOk = resolved.protocol === 'http:'
      && (isLoopbackHostname(resolved.hostname) || (allowInsecureAssetHttp && isPrivateHostname(resolved.hostname)));
    if (!httpOk) throw new Error('安装包下载地址必须使用 https://（http 仅允许本机回环或显式配置的内网地址）');
  }
  const sha256 = normalizeSha256(rawAsset.sha256);
  if (!sha256) throw new Error('更新清单缺少有效的 SHA-256 校验值，拒绝下载安装');
  let size = null;
  if (rawAsset.size !== undefined && rawAsset.size !== null) {
    const n = Number(rawAsset.size);
    if (!Number.isSafeInteger(n) || n <= 0 || n > MAX_ASSET_BYTES) {
      throw new Error('更新清单中的安装包大小无效');
    }
    size = n;
  }
  let asarSha256 = null;
  if (rawAsset.asarSha256 !== undefined && rawAsset.asarSha256 !== null && rawAsset.asarSha256 !== '') {
    asarSha256 = normalizeSha256(rawAsset.asarSha256);
    if (!asarSha256) throw new Error('更新清单中的 app.asar SHA-256 无效');
  }
  const name = typeof rawAsset.name === 'string' && rawAsset.name.trim()
    ? rawAsset.name.trim()
    : (resolved.pathname.split('/').pop() || 'SeeleLink-upgrade.zip');
  return {
    version,
    notes,
    publishedAt,
    signing,
    asset: { name, url: resolved.href, sha256, size, asarSha256 },
  };
}

function parseCodesignDv(output) {
  const info = {};
  for (const line of String(output || '').split('\n')) {
    const idx = line.indexOf('=');
    if (idx <= 0) continue;
    const key = line.slice(0, idx).trim();
    const value = line.slice(idx + 1).trim();
    if (key && !(key in info)) info[key] = value;
  }
  return info;
}

function parseDesignatedRequirement(output) {
  for (const line of String(output || '').split('\n')) {
    const m = line.trim().match(/^#?\s*designated\s*=>\s*(.+)$/);
    if (m) return m[1].trim();
  }
  return '';
}

/**
 * Validate an extracted candidate .app against the pinned signing identity,
 * manifest version and optional app.asar hash.
 */
function validateCandidateIdentity(info, {
  expectedSigning = PINNED_SIGNING,
  expectedVersion,
  expectedAsarSha256,
} = {}) {
  if (!info || typeof info !== 'object') throw new Error('无法读取更新包应用签名信息');
  const identifier = String(info.identifier || '').trim();
  if (identifier !== expectedSigning.bundleId) {
    throw new Error(`更新包应用标识不符（期望 ${expectedSigning.bundleId}，实际 ${identifier || '缺失'}）`);
  }
  // codesign -dv only prints `Signature=adhoc` for ad-hoc builds; CMS-signed
  // apps omit the Signature line, so authority/DR are the positive checks.
  const signature = String(info.signature || '').trim();
  if (signature.toLowerCase() === 'adhoc') {
    throw new Error('更新包未使用固定签名身份（拒绝 ad-hoc 包）');
  }
  const authority = String(info.authority || '').trim();
  if (authority !== expectedSigning.authority) {
    throw new Error(`更新包签名证书不符（期望 ${expectedSigning.authority}，实际 ${authority || '缺失'}）`);
  }
  const dr = String(info.designatedRequirement || '').trim();
  if (dr.toLowerCase() !== expectedSigning.designatedRequirement.toLowerCase()) {
    throw new Error('更新包 designated requirement 与固定签名身份不符，拒绝安装');
  }
  if (expectedVersion && String(info.version || '').trim() !== String(expectedVersion).trim()) {
    throw new Error(`更新包版本与更新清单不一致（清单 v${expectedVersion}，包内 v${info.version || '未知'}）`);
  }
  if (expectedAsarSha256 && String(info.asarSha256 || '').trim().toLowerCase() !== expectedAsarSha256) {
    throw new Error('更新包内容校验失败（app.asar SHA-256 与清单不一致）');
  }
  return {
    identifier,
    signature,
    authority,
    designatedRequirement: dr,
    version: info.version ? String(info.version).trim() : null,
    asarSha256: info.asarSha256 ? String(info.asarSha256).trim().toLowerCase() : null,
  };
}

/** Allow ad-hoc -> stable certificate migration once; reject other DR changes. */
function validateUpgradeIdentity(oldInfo, newInfo, { expectedSigning = PINNED_SIGNING } = {}) {
  if (!oldInfo || !oldInfo.designatedRequirement) return { identityChanged: false, migratedFromAdhoc: false };
  const oldDr = String(oldInfo.designatedRequirement).trim();
  const newDr = String(newInfo.designatedRequirement || expectedSigning.designatedRequirement).trim();
  if (oldDr.toLowerCase() === newDr.toLowerCase()) return { identityChanged: false, migratedFromAdhoc: false };
  if (String(oldInfo.signature || '').trim().toLowerCase() === 'adhoc') {
    return { identityChanged: true, migratedFromAdhoc: true };
  }
  throw new Error('签名身份不一致，拒绝安装（请使用同一固定签名身份构建更新包）');
}

function resolveUpdateConfig(env = process.env, isPackaged = true, options = {}) {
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

  const manifestEnvRaw = takeOverride('SEELELINK_UPDATE_MANIFEST_URL');
  let manifestUrl = null;
  let manifestUrlSource = 'default';
  if (manifestEnvRaw) {
    manifestUrl = normalizeManifestUrl(manifestEnvRaw, 'SEELELINK_UPDATE_MANIFEST_URL', { allowInsecurePrivate: overridesAllowed });
    manifestUrlSource = 'env';
  } else if (options && typeof options.manifestUrl === 'string' && options.manifestUrl.trim()) {
    manifestUrl = normalizeManifestUrl(options.manifestUrl, '自定义更新源地址', { allowInsecurePrivate: true });
    manifestUrlSource = 'config';
  }
  const manifestUrls = manifestUrl ? [manifestUrl] : [...DEFAULT_MANIFEST_URLS];

  return {
    repo,
    apiBase,
    feedUrl,
    forceUpdate: forceRequested && !isPackaged,
    overridesAllowed,
    ignoredOverrides,
    manifestUrl,
    manifestUrlSource,
    manifestUrls,
  };
}

module.exports = {
  DEFAULT_REPO,
  DEFAULT_API_BASE,
  ALLOWED_RELEASE_HOSTS,
  DEFAULT_MANIFEST_URLS,
  PINNED_SIGNING,
  isLoopbackHostname,
  isPrivateHostname,
  isOverrideAllowed,
  normalizeRepoSlug,
  normalizeBaseUrl,
  normalizeManifestUrl,
  normalizeSha1,
  normalizeSha256,
  parseSha256Digest,
  validateUpdateAsset,
  normalizeVersion,
  compareVersions,
  isNewerVersion,
  isDowngradeVersion,
  normalizeSigning,
  validateManifest,
  parseCodesignDv,
  parseDesignatedRequirement,
  validateCandidateIdentity,
  validateUpgradeIdentity,
  resolveUpdateConfig,
};
