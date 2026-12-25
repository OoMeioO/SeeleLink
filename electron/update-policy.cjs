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
 *   - A small JSON manifest (version, notes, signing info, per-platform zip
 *     URLs + SHA-256) is fetched from the default 106/177 intranet static
 *     services, then Gitee raw main (manifest + SHA256SUMS only; Gitee Release
 *     never hosts packages), then optionally GitHub Release as a last resort,
 *     or from a user-configured URL (https, or http on loopback/private LAN
 *     for self-hosted/intranet static directories).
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

// Default OTA manifest sources (no auth). Order:
//   1. 106 intranet mirror (primary, fast, unlimited traffic)
//   2. 177 intranet mirror (secondary)
//   3. Gitee raw main (public manifest + SHA256SUMS fallback; no package
//      attachments on Gitee Release — packages stay on 106/177)
//   4. GitHub Release (optional last-resort fallback)
// Unreachable intranet hosts fail fast (see mirrorTimeoutMs) so off-LAN
// clients fall through to Gitee quickly.
const DEFAULT_MANIFEST_URLS = Object.freeze([
  'http://10.18.224.106:8088/update-manifest.json',
  'http://10.18.224.177:8088/update-manifest.json',
  'https://gitee.com/OoMeioO/SeeleLink/raw/main/update-manifest.json',
  'https://github.com/OoMeioO/SeeleLink/releases/latest/download/update-manifest.json',
]);

// Reserved platform keys for the three-platform release layout (macOS built
// locally, Linux on 106, Windows by Bronya on the LAN). A manifest may carry
// real assets for some keys and placeholder entries for the rest; the updater
// only ever selects the key matching the current platform/arch and ignores the
// other platforms.
const SUPPORTED_PLATFORMS = Object.freeze(['darwin-arm64', 'linux-x64', 'win32-x64']);

// Default mirror timeouts: intranet hosts fail fast when off-LAN; public
// sources get a normal connect timeout.
const DEFAULT_PRIVATE_TIMEOUT_MS = 3000;
const DEFAULT_PUBLIC_TIMEOUT_MS = 15000;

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

function isPlaceholderAsset(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return false;
  if (raw.placeholder === true) return true;
  const status = typeof raw.status === 'string' ? raw.status.trim().toLowerCase() : '';
  return status === 'placeholder';
}

/**
 * Pick the asset for the current platform/arch.
 *
 * Multi-platform manifests use an `assets` object keyed by `platform-arch`
 * (e.g. `darwin-arm64`, `linux-x64`, `win32-x64`). Non-current platform keys
 * are ignored. When `assets` is present but has no entry for the current
 * platform, we throw instead of falling back to the flattened top-level asset
 * (which belongs to another platform). The flattened top-level fields are only
 * used as a legacy fallback for manifests without an `assets` map.
 */
function pickManifestAsset(manifest, { platform, arch }) {
  const key = `${platform}-${arch}`;
  const assets = manifest.assets;
  let raw = null;
  let hasAssetsMap = false;
  if (assets && typeof assets === 'object' && !Array.isArray(assets)) {
    hasAssetsMap = Object.keys(assets).length > 0;
    if (Object.prototype.hasOwnProperty.call(assets, key)) raw = assets[key];
    else if (Object.prototype.hasOwnProperty.call(assets, arch)) raw = assets[arch];
  } else if (Array.isArray(assets)) {
    hasAssetsMap = assets.length > 0;
    raw = assets.find((a) => a && a.platform === platform && a.arch === arch)
      || assets.find((a) => a && !a.platform && a.arch === arch)
      || (assets.length === 1 && assets[0] && !assets[0].platform ? assets[0] : null)
      || null;
  }
  if (!raw && !hasAssetsMap && manifest.url) {
    raw = {
      name: manifest.name,
      url: manifest.url,
      urls: manifest.urls,
      sha256: manifest.sha256,
      size: manifest.size,
      asarSha256: manifest.asarSha256,
      parts: manifest.parts,
    };
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error(`更新清单没有适用于 ${key} 的安装包`);
  }
  if (isPlaceholderAsset(raw)) {
    const note = typeof raw.note === 'string' && raw.note.trim() ? `（${raw.note.trim()}）` : '';
    throw new Error(`更新清单中 ${key} 安装包为占位/外部交付，当前版本暂无可用安装包${note}`);
  }
  return raw;
}

function resolveAssetUrl(raw, manifestUrl, { allowInsecureAssetHttp = false } = {}) {
  const rawUrl = typeof raw === 'string' ? raw.trim() : '';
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
  return resolved.href;
}

/** Collect ordered, de-duplicated mirror URLs from `url` (primary) + `urls` (mirrors). */
function collectAssetUrls(rawAsset, manifestUrl, { allowInsecureAssetHttp = false } = {}) {
  const candidates = [];
  if (typeof rawAsset.url === 'string' && rawAsset.url.trim()) candidates.push(rawAsset.url);
  if (Array.isArray(rawAsset.urls)) {
    for (const u of rawAsset.urls) {
      if (typeof u === 'string' && u.trim()) candidates.push(u);
    }
  }
  if (!candidates.length) throw new Error('更新清单缺少安装包下载地址');
  const urls = [];
  for (const candidate of candidates) {
    const href = resolveAssetUrl(candidate, manifestUrl, { allowInsecureAssetHttp });
    if (!urls.includes(href)) urls.push(href);
  }
  return urls;
}

function normalizeAssetSize(rawSize, label) {
  if (rawSize === undefined || rawSize === null) return null;
  const n = Number(rawSize);
  if (!Number.isSafeInteger(n) || n <= 0 || n > MAX_ASSET_BYTES) {
    throw new Error(label);
  }
  return n;
}

function normalizeAssetParts(rawAsset, manifestUrl, { allowInsecureAssetHttp = false } = {}) {
  if (rawAsset.parts === undefined || rawAsset.parts === null) return null;
  if (!Array.isArray(rawAsset.parts) || rawAsset.parts.length === 0) {
    throw new Error('更新清单中的分卷列表（parts）无效');
  }
  const seenNames = new Set();
  return rawAsset.parts.map((part, idx) => {
    const n = idx + 1;
    if (!part || typeof part !== 'object' || Array.isArray(part)) {
      throw new Error(`更新清单第 ${n} 个分卷格式无效`);
    }
    const sha256 = normalizeSha256(part.sha256);
    if (!sha256) throw new Error(`更新清单第 ${n} 个分卷缺少有效的 SHA-256 校验值`);
    const size = normalizeAssetSize(part.size, `更新清单第 ${n} 个分卷大小无效`);
    if (!size) throw new Error(`更新清单第 ${n} 个分卷缺少有效的大小`);
    const urls = collectAssetUrls(part, manifestUrl, { allowInsecureAssetHttp });
    const rawName = typeof part.name === 'string' && part.name.trim()
      ? part.name.trim()
      : (urls[0].split('/').pop() || `part${n}`);
    const name = rawName.replace(/[\\/]/g, '_');
    if (seenNames.has(name)) throw new Error(`更新清单分卷名称重复：${name}`);
    seenNames.add(name);
    return { name, size, sha256, url: urls[0], urls };
  });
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
  const urls = collectAssetUrls(rawAsset, manifestUrl, { allowInsecureAssetHttp });
  const sha256 = normalizeSha256(rawAsset.sha256);
  if (!sha256) throw new Error('更新清单缺少有效的 SHA-256 校验值，拒绝下载安装');
  const size = normalizeAssetSize(rawAsset.size, '更新清单中的安装包大小无效');
  let asarSha256 = null;
  if (rawAsset.asarSha256 !== undefined && rawAsset.asarSha256 !== null && rawAsset.asarSha256 !== '') {
    asarSha256 = normalizeSha256(rawAsset.asarSha256);
    if (!asarSha256) throw new Error('更新清单中的 app.asar SHA-256 无效');
  }
  const parts = normalizeAssetParts(rawAsset, manifestUrl, { allowInsecureAssetHttp });
  if (parts && size) {
    const sum = parts.reduce((acc, p) => acc + p.size, 0);
    if (sum !== size) throw new Error('更新清单分卷大小之和与安装包大小不一致');
  }
  const name = typeof rawAsset.name === 'string' && rawAsset.name.trim()
    ? rawAsset.name.trim()
    : (new URL(urls[0]).pathname.split('/').pop() || 'SeeleLink-upgrade.zip');
  return {
    version,
    notes,
    publishedAt,
    signing,
    asset: { name, url: urls[0], urls, sha256, size, asarSha256, parts },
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

function urlOrigin(raw) {
  try {
    return new URL(String(raw)).origin;
  } catch {
    return '';
  }
}

/**
 * Order asset mirrors so the mirror on the same origin as the manifest that
 * was fetched is tried first, then the remaining mirrors in manifest order.
 */
function orderMirrors(urls, manifestUrl) {
  const list = [];
  for (const u of Array.isArray(urls) ? urls : []) {
    if (typeof u === 'string' && u && !list.includes(u)) list.push(u);
  }
  const preferred = urlOrigin(manifestUrl);
  if (!preferred) return list;
  const same = [];
  const other = [];
  for (const u of list) (urlOrigin(u) === preferred ? same : other).push(u);
  return [...same, ...other];
}

/** Shorter connect timeout for intranet hosts so off-LAN clients fail over fast. */
function mirrorTimeoutMs(url, { privateMs = DEFAULT_PRIVATE_TIMEOUT_MS, publicMs = DEFAULT_PUBLIC_TIMEOUT_MS } = {}) {
  try {
    const host = new URL(String(url)).hostname;
    return isPrivateHostname(host) ? privateMs : publicMs;
  } catch {
    return publicMs;
  }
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
  let manifestUrls = [...DEFAULT_MANIFEST_URLS];
  let manifestUrlSource = 'default';
  if (manifestEnvRaw) {
    const list = manifestEnvRaw.split(/[\s,]+/).map((s) => s.trim()).filter(Boolean);
    manifestUrls = list.map((u) => normalizeManifestUrl(u, 'SEELELINK_UPDATE_MANIFEST_URL', { allowInsecurePrivate: overridesAllowed }));
    manifestUrl = manifestUrls[0];
    manifestUrlSource = 'env';
  } else if (options && typeof options.manifestUrl === 'string' && options.manifestUrl.trim()) {
    manifestUrl = normalizeManifestUrl(options.manifestUrl, '自定义更新源地址', { allowInsecurePrivate: true });
    manifestUrls = [manifestUrl];
    manifestUrlSource = 'config';
  }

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
  SUPPORTED_PLATFORMS,
  DEFAULT_PRIVATE_TIMEOUT_MS,
  DEFAULT_PUBLIC_TIMEOUT_MS,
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
  isPlaceholderAsset,
  pickManifestAsset,
  resolveAssetUrl,
  collectAssetUrls,
  normalizeAssetParts,
  validateManifest,
  parseCodesignDv,
  parseDesignatedRequirement,
  validateCandidateIdentity,
  validateUpgradeIdentity,
  orderMirrors,
  mirrorTimeoutMs,
  resolveUpdateConfig,
};
