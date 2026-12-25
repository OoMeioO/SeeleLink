import { describe, it, expect } from 'vitest';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const policy = require('../../electron/update-policy.cjs');

const VALID_SHA = 'a'.repeat(64);

describe('update-policy: source overrides', () => {
  it('uses built-in GitHub source in packaged builds', () => {
    const cfg = policy.resolveUpdateConfig({}, true);
    expect(cfg.repo).toBe(policy.DEFAULT_REPO);
    expect(cfg.apiBase).toBe('https://api.github.com');
    expect(cfg.feedUrl).toBeNull();
    expect(cfg.forceUpdate).toBe(false);
    expect(cfg.overridesAllowed).toBe(false);
    expect(cfg.ignoredOverrides).toEqual([]);
  });

  it('ignores env source overrides in packaged builds without opt-in', () => {
    const env = {
      SEELELINK_GITHUB_REPO: 'evil/repo',
      SEELELINK_UPDATE_API: 'https://evil.example',
      SEELELINK_UPDATE_BASE: 'https://evil.example/feed',
      SEELELINK_FORCE_UPDATE: '1',
    };
    const cfg = policy.resolveUpdateConfig(env, true);
    expect(cfg.repo).toBe(policy.DEFAULT_REPO);
    expect(cfg.apiBase).toBe('https://api.github.com');
    expect(cfg.feedUrl).toBeNull();
    expect(cfg.forceUpdate).toBe(false);
    expect(cfg.ignoredOverrides.sort()).toEqual([
      'SEELELINK_FORCE_UPDATE',
      'SEELELINK_GITHUB_REPO',
      'SEELELINK_UPDATE_API',
      'SEELELINK_UPDATE_BASE',
    ]);
  });

  it('honours overrides in packaged builds only with explicit controlled opt-in', () => {
    const env = {
      SEELELINK_ALLOW_UPDATE_OVERRIDE: '1',
      SEELELINK_GITHUB_REPO: 'https://github.com/acme/SeeleLink.git',
      SEELELINK_UPDATE_API: 'https://updates.example/api/',
      SEELELINK_UPDATE_BASE: 'https://updates.example/feed/',
    };
    const cfg = policy.resolveUpdateConfig(env, true);
    expect(cfg.repo).toBe('acme/SeeleLink');
    expect(cfg.apiBase).toBe('https://updates.example/api');
    expect(cfg.feedUrl).toBe('https://updates.example/feed');
    expect(cfg.overridesAllowed).toBe(true);
  });

  it('allows overrides in unpackaged dev runs, including loopback http mocks', () => {
    const env = {
      SEELELINK_GITHUB_REPO: 'test/repo',
      SEELELINK_UPDATE_API: 'http://127.0.0.1:9099/',
      SEELELINK_FORCE_UPDATE: '1',
    };
    const cfg = policy.resolveUpdateConfig(env, false);
    expect(cfg.repo).toBe('test/repo');
    expect(cfg.apiBase).toBe('http://127.0.0.1:9099');
    expect(cfg.forceUpdate).toBe(true);
  });

  it('rejects insecure non-loopback http override URLs', () => {
    expect(() => policy.resolveUpdateConfig({ SEELELINK_UPDATE_API: 'http://example.com' }, false)).toThrow(/https/);
    expect(() => policy.resolveUpdateConfig({ SEELELINK_UPDATE_BASE: 'http://example.com/feed' }, false)).toThrow(/https/);
  });

  it('rejects malformed repository slugs', () => {
    expect(() => policy.normalizeRepoSlug('not a repo')).toThrow();
    expect(() => policy.normalizeRepoSlug('owner/repo/extra')).toThrow();
    expect(() => policy.normalizeRepoSlug('https://evil.example/owner/repo')).toThrow();
  });
});

describe('update-policy: asset verification', () => {
  const goodAsset = {
    name: 'SeeleLink-0.2.0-mac-arm64.pkg',
    browser_download_url: 'https://github.com/OoMeioO/SeeleLink/releases/download/v0.2.0/SeeleLink-0.2.0-mac-arm64.pkg',
    digest: `sha256:${VALID_SHA}`,
    size: 12345,
  };

  it('accepts a trusted https asset with a sha256 digest', () => {
    const asset = policy.validateUpdateAsset(goodAsset, { isPackaged: true });
    expect(asset.sha256).toBe(VALID_SHA);
    expect(asset.size).toBe(12345);
    expect(asset.url).toContain('github.com');
  });

  it('rejects assets without a digest (no unverified installs)', () => {
    const { digest, ...noDigest } = goodAsset;
    expect(() => policy.validateUpdateAsset(noDigest, { isPackaged: true })).toThrow(/digest/);
    expect(() => policy.validateUpdateAsset({ ...goodAsset, digest: '' }, { isPackaged: true })).toThrow(/digest/);
    expect(() => policy.validateUpdateAsset({ ...goodAsset, digest: `sha256:${'z'.repeat(64)}` }, { isPackaged: true })).toThrow(/digest/);
    expect(() => policy.validateUpdateAsset({ ...goodAsset, digest: `md5:${VALID_SHA}` }, { isPackaged: true })).toThrow(/digest/);
  });

  it('rejects non-https or untrusted hosts in packaged builds', () => {
    expect(() => policy.validateUpdateAsset({
      ...goodAsset,
      browser_download_url: 'http://github.com/a/b.pkg',
    }, { isPackaged: true })).toThrow(/https/);
    expect(() => policy.validateUpdateAsset({
      ...goodAsset,
      browser_download_url: 'https://evil.example/a.pkg',
    }, { isPackaged: true })).toThrow(/主机/);
    expect(() => policy.validateUpdateAsset({
      ...goodAsset,
      browser_download_url: 'https://user:pass@github.com/a/b.pkg',
    }, { isPackaged: true })).toThrow(/凭据/);
  });

  it('allows loopback http assets only for unpackaged dev runs', () => {
    const devAsset = { ...goodAsset, browser_download_url: 'http://127.0.0.1:9099/pkg' };
    expect(policy.validateUpdateAsset(devAsset, { isPackaged: false }).url).toBe('http://127.0.0.1:9099/pkg');
    expect(() => policy.validateUpdateAsset(devAsset, { isPackaged: true })).toThrow();
  });

  it('validates optional size bounds', () => {
    expect(() => policy.validateUpdateAsset({ ...goodAsset, size: 0 }, { isPackaged: true })).toThrow(/大小/);
    expect(() => policy.validateUpdateAsset({ ...goodAsset, size: -1 }, { isPackaged: true })).toThrow(/大小/);
    expect(() => policy.validateUpdateAsset({ ...goodAsset, size: '12' }, { isPackaged: true })).not.toThrow();
  });
});

describe('update-policy: helpers', () => {
  it('parses sha256 digests case-insensitively', () => {
    expect(policy.parseSha256Digest(`sha256:${'AB'.repeat(32)}`)).toBe('ab'.repeat(32));
    expect(policy.parseSha256Digest('sha512:abc')).toBeNull();
    expect(policy.parseSha256Digest(null)).toBeNull();
  });

  it('recognises loopback hostnames', () => {
    for (const h of ['localhost', '127.0.0.1', '::1', '[::1]']) {
      expect(policy.isLoopbackHostname(h)).toBe(true);
    }
    for (const h of ['example.com', '127.0.0.2', '203.0.113.1']) {
      expect(policy.isLoopbackHostname(h)).toBe(false);
    }
  });
});

describe('update-policy: manifest source config', () => {
  it('uses default manifest order 106 -> 177 -> Gitee raw -> GitHub in packaged builds', () => {
    const cfg = policy.resolveUpdateConfig({}, true);
    expect(cfg.manifestUrl).toBeNull();
    expect(cfg.manifestUrlSource).toBe('default');
    expect(cfg.manifestUrls).toEqual([
      'http://10.18.224.106:8088/update-manifest.json',
      'http://10.18.224.177:8088/update-manifest.json',
      'https://gitee.com/OoMeioO/SeeleLink/raw/main/update-manifest.json',
      'https://github.com/OoMeioO/SeeleLink/releases/latest/download/update-manifest.json',
    ]);
    // Owner decision: first three sources must be 106 -> 177 -> Gitee raw;
    // Gitee only serves manifest/checksum, never Release package bodies.
    expect(cfg.manifestUrls.slice(0, 3)).toEqual([
      'http://10.18.224.106:8088/update-manifest.json',
      'http://10.18.224.177:8088/update-manifest.json',
      'https://gitee.com/OoMeioO/SeeleLink/raw/main/update-manifest.json',
    ]);
    expect(cfg.manifestUrls.some((u: string) => /gitee\.com.*releases\/download/.test(u))).toBe(false);
    expect(policy.mirrorTimeoutMs(cfg.manifestUrls[0])).toBe(3000);
    expect(policy.mirrorTimeoutMs(cfg.manifestUrls[2])).toBe(15000);
  });

  it('ignores SEELELINK_UPDATE_MANIFEST_URL in packaged builds without opt-in', () => {
    const cfg = policy.resolveUpdateConfig({ SEELELINK_UPDATE_MANIFEST_URL: 'https://evil.example/update.json' }, true);
    expect(cfg.manifestUrl).toBeNull();
    expect(cfg.ignoredOverrides).toContain('SEELELINK_UPDATE_MANIFEST_URL');
    expect(cfg.manifestUrls[0]).toContain('10.18.224.106:8088');
  });

  it('honours manifest URL override in dev / controlled env including loopback http', () => {
    const dev = policy.resolveUpdateConfig({ SEELELINK_UPDATE_MANIFEST_URL: 'http://127.0.0.1:9099/update-manifest.json' }, false);
    expect(dev.manifestUrl).toBe('http://127.0.0.1:9099/update-manifest.json');
    expect(dev.manifestUrlSource).toBe('env');
    const controlled = policy.resolveUpdateConfig({
      SEELELINK_ALLOW_UPDATE_OVERRIDE: '1',
      SEELELINK_UPDATE_MANIFEST_URL: 'https://updates.example/update-manifest.json',
    }, true);
    expect(controlled.manifestUrl).toBe('https://updates.example/update-manifest.json');
  });

  it('accepts multiple manifest URLs (comma/space separated) from the env override', () => {
    const dev = policy.resolveUpdateConfig({
      SEELELINK_UPDATE_MANIFEST_URL: 'http://127.0.0.1:9099/m.json, https://updates.example/m.json',
    }, false);
    expect(dev.manifestUrls).toEqual(['http://127.0.0.1:9099/m.json', 'https://updates.example/m.json']);
    expect(dev.manifestUrl).toBe('http://127.0.0.1:9099/m.json');
  });

  it('accepts explicit config manifest URL (https or private LAN http) and rejects public http', () => {
    const httpsCfg = policy.resolveUpdateConfig({}, true, { manifestUrl: 'https://updates.example/manifest.json' });
    expect(httpsCfg.manifestUrl).toBe('https://updates.example/manifest.json');
    expect(httpsCfg.manifestUrlSource).toBe('config');
    const lanHost = ['192', '168', '1', '20'].join('.');
    const lanCfg = policy.resolveUpdateConfig({}, true, { manifestUrl: `http://${lanHost}:8080/seelelink/update-manifest.json` });
    expect(lanCfg.manifestUrl).toBe(`http://${lanHost}:8080/seelelink/update-manifest.json`);
    expect(() => policy.resolveUpdateConfig({}, true, { manifestUrl: 'http://updates.example/manifest.json' })).toThrow(/https/);
    expect(() => policy.resolveUpdateConfig({}, true, { manifestUrl: 'https://user:pass@updates.example/m.json' })).toThrow(/用户名|密码/);
  });

  it('recognises private LAN hostnames', () => {
    const ip = (...parts: string[]) => parts.join('.');
    for (const h of ['127.0.0.1', 'localhost', ip('10', '0', '0', '5'), ip('172', '16', '4', '2'), ip('192', '168', '0', '9'), 'printer.local']) {
      expect(policy.isPrivateHostname(h)).toBe(true);
    }
    for (const h of ['example.com', '8.8.8.8', ip('172', '32', '0', '1'), ip('192', '169', '1', '1')]) {
      expect(policy.isPrivateHostname(h)).toBe(false);
    }
  });

  it('orders asset mirrors with the manifest origin first', () => {
    const mirrors = [
      'http://10.18.224.106:8088/a.zip',
      'http://10.18.224.177:8088/a.zip',
    ];
    expect(policy.orderMirrors(mirrors, 'http://10.18.224.177:8088/update-manifest.json')[0])
      .toBe('http://10.18.224.177:8088/a.zip');
    expect(policy.orderMirrors(mirrors, 'https://gitee.com/OoMeioO/SeeleLink/raw/main/update-manifest.json')[0])
      .toBe('http://10.18.224.106:8088/a.zip');
    expect(policy.orderMirrors(mirrors, 'https://gitee.com/OoMeioO/SeeleLink/raw/main/update-manifest.json'))
      .toEqual(mirrors);
    expect(policy.orderMirrors(mirrors, 'https://example.com/m.json')).toEqual(mirrors);
  });
});

describe('update-policy: manifest validation', () => {
  const sha = 'b'.repeat(64);
  const baseManifest = () => ({
    schema: 1,
    app: 'SeeleLink',
    version: '0.2.0',
    notes: '修复问题并改进体验',
    publishedAt: '2026-12-25T00:00:00.000Z',
    signing: {
      bundleId: policy.PINNED_SIGNING.bundleId,
      identityName: policy.PINNED_SIGNING.identityName,
      authority: policy.PINNED_SIGNING.authority,
      certificateSha1: policy.PINNED_SIGNING.certificateSha1.toUpperCase(),
      designatedRequirement: policy.PINNED_SIGNING.designatedRequirement,
    },
    url: 'SeeleLink-0.2.0-mac-arm64-upgrade.zip',
    sha256: sha,
    size: 1234,
    asarSha256: 'c'.repeat(64),
  });

  it('validates a manifest and resolves a relative asset URL', () => {
    const out = policy.validateManifest(baseManifest(), {
      manifestUrl: 'https://gitee.com/OoMeioO/SeeleLink/raw/main/update-manifest.json',
      platform: 'darwin',
      arch: 'arm64',
    });
    expect(out.version).toBe('0.2.0');
    expect(out.notes).toContain('修复');
    expect(out.asset.url).toBe('https://gitee.com/OoMeioO/SeeleLink/raw/main/SeeleLink-0.2.0-mac-arm64-upgrade.zip');
    expect(out.asset.sha256).toBe(sha);
    expect(out.asset.size).toBe(1234);
    expect(out.asset.asarSha256).toBe('c'.repeat(64));
    expect(out.signing.certificateSha1).toBe(policy.PINNED_SIGNING.certificateSha1);
  });

  it('selects per-arch assets map and array', () => {
    const m = baseManifest();
    delete (m as any).url; delete (m as any).sha256; delete (m as any).size; delete (m as any).asarSha256;
    (m as any).assets = {
      'darwin-arm64': { url: 'https://updates.example/a.zip', sha256: sha, size: 10 },
      'darwin-x64': { url: 'https://updates.example/x.zip', sha256: 'd'.repeat(64), size: 11 },
    };
    const arm = policy.validateManifest(m, { manifestUrl: 'https://updates.example/update-manifest.json', platform: 'darwin', arch: 'arm64' });
    expect(arm.asset.url).toBe('https://updates.example/a.zip');
    const x64 = policy.validateManifest(m, { manifestUrl: 'https://updates.example/update-manifest.json', platform: 'darwin', arch: 'x64' });
    expect(x64.asset.url).toBe('https://updates.example/x.zip');
    const arr = baseManifest();
    delete (arr as any).url; delete (arr as any).sha256;
    (arr as any).assets = [{ platform: 'darwin', arch: 'arm64', url: 'https://updates.example/arr.zip', sha256: sha }];
    expect(policy.validateManifest(arr, { manifestUrl: 'https://updates.example/m.json', platform: 'darwin', arch: 'arm64' }).asset.url)
      .toBe('https://updates.example/arr.zip');
  });

  it('rejects mismatched signing identity / cert / DR', () => {
    const badCert = baseManifest(); badCert.signing.certificateSha1 = 'f'.repeat(40);
    expect(() => policy.validateManifest(badCert, { manifestUrl: 'https://x.example/m.json' })).toThrow(/证书/);
    const badAuthority = baseManifest(); badAuthority.signing.authority = 'Evil Signing';
    expect(() => policy.validateManifest(badAuthority, { manifestUrl: 'https://x.example/m.json' })).toThrow(/签名身份/);
    const badBundle = baseManifest(); badBundle.signing.bundleId = 'com.evil.app';
    expect(() => policy.validateManifest(badBundle, { manifestUrl: 'https://x.example/m.json' })).toThrow(/应用标识/);
    const badDr = baseManifest(); badDr.signing.designatedRequirement = 'identifier "com.evil.app"';
    expect(() => policy.validateManifest(badDr, { manifestUrl: 'https://x.example/m.json' })).toThrow(/designated requirement/);
    const noSigning = baseManifest(); delete (noSigning as any).signing;
    expect(() => policy.validateManifest(noSigning, { manifestUrl: 'https://x.example/m.json' })).toThrow(/签名信息/);
  });

  it('rejects missing/invalid sha256, bad schema/app/version, and insecure public http asset', () => {
    const noSha = baseManifest(); delete (noSha as any).sha256;
    expect(() => policy.validateManifest(noSha, { manifestUrl: 'https://x.example/m.json' })).toThrow(/SHA-256/);
    const badSha = baseManifest(); badSha.sha256 = 'xyz';
    expect(() => policy.validateManifest(badSha, { manifestUrl: 'https://x.example/m.json' })).toThrow(/SHA-256/);
    expect(() => policy.validateManifest({ ...baseManifest(), schema: 2 }, { manifestUrl: 'https://x.example/m.json' })).toThrow(/schema/);
    expect(() => policy.validateManifest({ ...baseManifest(), app: 'Other' }, { manifestUrl: 'https://x.example/m.json' })).toThrow(/SeeleLink/);
    expect(() => policy.validateManifest({ ...baseManifest(), version: 'latest' }, { manifestUrl: 'https://x.example/m.json' })).toThrow(/版本号/);
    const httpAsset = baseManifest(); httpAsset.url = 'http://updates.example/a.zip';
    expect(() => policy.validateManifest(httpAsset, { manifestUrl: 'https://x.example/m.json' })).toThrow(/https/);
    const lanHost = ['192', '168', '1', '5'].join('.');
    const lanAsset = baseManifest(); lanAsset.url = `http://${lanHost}/a.zip`;
    expect(policy.validateManifest(lanAsset, {
      manifestUrl: `http://${lanHost}/update-manifest.json`,
      allowInsecureAssetHttp: true,
    }).asset.url).toBe(`http://${lanHost}/a.zip`);
  });

  it('compares versions and detects downgrades', () => {
    expect(policy.isNewerVersion('0.2.0', '0.1.0')).toBe(true);
    expect(policy.isNewerVersion('v0.1.0', '0.1.0')).toBe(false);
    expect(policy.isDowngradeVersion('0.1.0', '0.2.0')).toBe(true);
    expect(policy.compareVersions('1.0.0', '1.0.0-beta.1')).toBe(1);
    expect(policy.compareVersions('1.0.0-beta.1', '1.0.0')).toBe(-1);
  });

  it('accepts ordered asset mirrors (url + urls) and de-duplicates them', () => {
    const m = baseManifest();
    (m as any).urls = [
      'http://10.18.224.177:8088/a.zip',
      'http://10.18.224.106:8088/a.zip',
    ];
    const out = policy.validateManifest(m, {
      manifestUrl: 'http://10.18.224.106:8088/update-manifest.json',
      allowInsecureAssetHttp: true,
    });
    expect(out.asset.url).toBe('http://10.18.224.106:8088/SeeleLink-0.2.0-mac-arm64-upgrade.zip');
    expect(out.asset.urls).toEqual([
      'http://10.18.224.106:8088/SeeleLink-0.2.0-mac-arm64-upgrade.zip',
      'http://10.18.224.177:8088/a.zip',
      'http://10.18.224.106:8088/a.zip',
    ]);
    const badMirror = baseManifest();
    (badMirror as any).urls = ['http://updates.example/a.zip'];
    expect(() => policy.validateManifest(badMirror, {
      manifestUrl: 'https://x.example/m.json',
      allowInsecureAssetHttp: true,
    })).toThrow(/https/);
  });

  it('validates split parts (per-part url/urls/sha256/size) and rejects malformed parts', () => {
    const shaA = 'a'.repeat(64);
    const shaB = 'b'.repeat(64);
    const m = baseManifest();
    (m as any).size = 300;
    (m as any).parts = [
      { name: 'pkg.zip.part1', size: 200, sha256: shaA, urls: ['http://10.18.224.106:8088/pkg.zip.part1', 'http://10.18.224.177:8088/pkg.zip.part1'] },
      { name: 'pkg.zip.part2', size: 100, sha256: shaB, url: 'http://10.18.224.177:8088/pkg.zip.part2' },
    ];
    const out = policy.validateManifest(m, {
      manifestUrl: 'http://10.18.224.106:8088/update-manifest.json',
      allowInsecureAssetHttp: true,
    });
    expect(out.asset.parts).toHaveLength(2);
    expect(out.asset.parts![0].urls).toEqual([
      'http://10.18.224.106:8088/pkg.zip.part1',
      'http://10.18.224.177:8088/pkg.zip.part1',
    ]);
    expect(out.asset.parts![1].url).toBe('http://10.18.224.177:8088/pkg.zip.part2');
    expect(out.asset.parts![0].sha256).toBe(shaA);

    const sumMismatch = baseManifest();
    (sumMismatch as any).size = 999;
    (sumMismatch as any).parts = [{ name: 'p1', size: 200, sha256: shaA, url: 'https://x.example/p1' }];
    expect(() => policy.validateManifest(sumMismatch, { manifestUrl: 'https://x.example/m.json' })).toThrow(/分卷大小之和/);

    const noSha = baseManifest();
    (noSha as any).size = 200;
    (noSha as any).parts = [{ name: 'p1', size: 200, url: 'https://x.example/p1' }];
    expect(() => policy.validateManifest(noSha, { manifestUrl: 'https://x.example/m.json' })).toThrow(/分卷.*SHA-256/);

    const noSize = baseManifest();
    (noSize as any).size = 200;
    (noSize as any).parts = [{ name: 'p1', sha256: shaA, url: 'https://x.example/p1' }];
    expect(() => policy.validateManifest(noSize, { manifestUrl: 'https://x.example/m.json' })).toThrow(/分卷.*大小/);

    const dup = baseManifest();
    (dup as any).size = 200;
    (dup as any).parts = [
      { name: 'p1', size: 100, sha256: shaA, url: 'https://x.example/p1' },
      { name: 'p1', size: 100, sha256: shaB, url: 'https://x.example/p1b' },
    ];
    expect(() => policy.validateManifest(dup, { manifestUrl: 'https://x.example/m.json' })).toThrow(/重复/);
  });
});

describe('update-policy: multi-platform assets (three-platform reservation)', () => {
  const sha = 'a'.repeat(64);
  const linuxSha = 'b'.repeat(64);
  const signing = {
    bundleId: policy.PINNED_SIGNING.bundleId,
    identityName: policy.PINNED_SIGNING.identityName,
    authority: policy.PINNED_SIGNING.authority,
    certificateSha1: policy.PINNED_SIGNING.certificateSha1,
    designatedRequirement: policy.PINNED_SIGNING.designatedRequirement,
  };
  const base = () => ({
    schema: 1,
    app: 'SeeleLink',
    version: '0.2.0',
    notes: 'multi-platform',
    publishedAt: '2026-12-25T00:00:00.000Z',
    signing,
    url: 'http://10.18.224.106:8088/SeeleLink-0.2.0-mac-arm64-upgrade.zip',
    urls: [
      'http://10.18.224.106:8088/SeeleLink-0.2.0-mac-arm64-upgrade.zip',
      'http://10.18.224.177:8088/SeeleLink-0.2.0-mac-arm64-upgrade.zip',
    ],
    sha256: sha,
    size: 1234,
    assets: {
      'darwin-arm64': {
        name: 'SeeleLink-0.2.0-mac-arm64-upgrade.zip',
        url: 'http://10.18.224.106:8088/SeeleLink-0.2.0-mac-arm64-upgrade.zip',
        urls: [
          'http://10.18.224.106:8088/SeeleLink-0.2.0-mac-arm64-upgrade.zip',
          'http://10.18.224.177:8088/SeeleLink-0.2.0-mac-arm64-upgrade.zip',
        ],
        sha256: sha,
        size: 1234,
      },
      'linux-x64': { status: 'placeholder', delivery: 'external', note: 'Linux 预留' },
      'win32-x64': { status: 'placeholder', delivery: 'external', note: 'Windows 预留' },
    },
  });

  it('exposes the three reserved platform keys', () => {
    expect(policy.SUPPORTED_PLATFORMS).toEqual(['darwin-arm64', 'linux-x64', 'win32-x64']);
  });

  it('selects only the current platform and ignores other platforms/placeholders', () => {
    const m = base();
    const out = policy.validateManifest(m, {
      manifestUrl: 'https://gitee.com/OoMeioO/SeeleLink/raw/main/update-manifest.json',
      platform: 'darwin',
      arch: 'arm64',
      allowInsecureAssetHttp: true,
    });
    expect(out.asset.name).toBe('SeeleLink-0.2.0-mac-arm64-upgrade.zip');
    // Manifest came from Gitee; asset mirrors stay 106 -> 177 (no Gitee Release).
    expect(out.asset.urls).toEqual([
      'http://10.18.224.106:8088/SeeleLink-0.2.0-mac-arm64-upgrade.zip',
      'http://10.18.224.177:8088/SeeleLink-0.2.0-mac-arm64-upgrade.zip',
    ]);
    expect(policy.isPlaceholderAsset((m.assets as any)['win32-x64'])).toBe(true);
    expect(policy.isPlaceholderAsset((m.assets as any)['darwin-arm64'])).toBe(false);
  });

  it('selects a real linux-x64 asset while ignoring mac/win entries', () => {
    const m = base();
    (m.assets as any)['linux-x64'] = {
      name: 'SeeleLink-0.2.0-linux-x64-upgrade.zip',
      urls: [
        'http://10.18.224.106:8088/SeeleLink-0.2.0-linux-x64-upgrade.zip',
        'http://10.18.224.177:8088/SeeleLink-0.2.0-linux-x64-upgrade.zip',
      ],
      sha256: linuxSha,
      size: 4321,
    };
    const out = policy.validateManifest(m, {
      manifestUrl: 'http://10.18.224.106:8088/update-manifest.json',
      platform: 'linux',
      arch: 'x64',
      allowInsecureAssetHttp: true,
    });
    expect(out.asset.name).toBe('SeeleLink-0.2.0-linux-x64-upgrade.zip');
    expect(out.asset.sha256).toBe(linuxSha);
    expect(out.asset.size).toBe(4321);
  });

  it('rejects a placeholder current platform with a clear Chinese error', () => {
    const m = base();
    expect(() => policy.validateManifest(m, {
      manifestUrl: 'http://10.18.224.106:8088/update-manifest.json',
      platform: 'win32',
      arch: 'x64',
      allowInsecureAssetHttp: true,
    })).toThrow(/占位\/外部交付/);
    expect(() => policy.validateManifest(m, {
      manifestUrl: 'http://10.18.224.106:8088/update-manifest.json',
      platform: 'linux',
      arch: 'x64',
      allowInsecureAssetHttp: true,
    })).toThrow(/linux-x64/);
  });

  it('does not fall back to another platform when assets map lacks the current key', () => {
    const m = base();
    delete (m.assets as any)['darwin-arm64'];
    expect(() => policy.validateManifest(m, {
      manifestUrl: 'http://10.18.224.106:8088/update-manifest.json',
      platform: 'darwin',
      arch: 'arm64',
      allowInsecureAssetHttp: true,
    })).toThrow(/没有适用于 darwin-arm64 的安装包/);
  });

  it('keeps legacy top-level fallback only when no assets map is present', () => {
    const legacy = {
      schema: 1,
      app: 'SeeleLink',
      version: '0.2.0',
      notes: '',
      publishedAt: '2026-12-25T00:00:00.000Z',
      signing,
      url: 'SeeleLink-0.2.0-mac-arm64-upgrade.zip',
      sha256: sha,
      size: 1234,
    };
    const out = policy.validateManifest(legacy as any, {
      manifestUrl: 'http://10.18.224.106:8088/update-manifest.json',
      platform: 'darwin',
      arch: 'arm64',
      allowInsecureAssetHttp: true,
    });
    expect(out.asset.url).toBe('http://10.18.224.106:8088/SeeleLink-0.2.0-mac-arm64-upgrade.zip');
  });
});

describe('update-policy: codesign parsing and candidate identity', () => {
  const validInfo = {
    identifier: policy.PINNED_SIGNING.bundleId,
    signature: 'cms',
    authority: policy.PINNED_SIGNING.authority,
    designatedRequirement: policy.PINNED_SIGNING.designatedRequirement,
    version: '0.2.0',
    asarSha256: 'e'.repeat(64),
  };

  it('parses codesign -dv output and designated requirement', () => {
    const dv = policy.parseCodesignDv('Identifier=com.seelelink.app\nFormat=app bundle\nSignature=cms\nAuthority=SeeleLink Local Signing\nTeamIdentifier=not set\n');
    expect(dv.Identifier).toBe('com.seelelink.app');
    expect(dv.Authority).toBe('SeeleLink Local Signing');
    expect(policy.parseDesignatedRequirement('# designated => identifier "com.seelelink.app" and certificate leaf = H"1a6a"\n'))
      .toBe('identifier "com.seelelink.app" and certificate leaf = H"1a6a"');
  });

  it('accepts a candidate matching pinned identity/version/asar', () => {
    const out = policy.validateCandidateIdentity(validInfo, {
      expectedVersion: '0.2.0',
      expectedAsarSha256: 'e'.repeat(64),
    });
    expect(out.authority).toBe(policy.PINNED_SIGNING.authority);
  });

  it('rejects ad-hoc, wrong authority/DR, version mismatch and asar mismatch', () => {
    expect(() => policy.validateCandidateIdentity({ ...validInfo, signature: 'adhoc' })).toThrow(/ad-hoc/);
    expect(() => policy.validateCandidateIdentity({ ...validInfo, authority: 'Other' })).toThrow(/签名证书/);
    expect(() => policy.validateCandidateIdentity({ ...validInfo, designatedRequirement: 'cdhash H"abc"' })).toThrow(/designated requirement/);
    expect(() => policy.validateCandidateIdentity({ ...validInfo, identifier: 'com.evil.app' })).toThrow(/应用标识/);
    expect(() => policy.validateCandidateIdentity(validInfo, { expectedVersion: '0.3.0' })).toThrow(/版本/);
    expect(() => policy.validateCandidateIdentity(validInfo, { expectedAsarSha256: '0'.repeat(64) })).toThrow(/app\.asar/);
  });

  it('allows ad-hoc migration once but rejects other identity changes', () => {
    const oldAdhoc = { signature: 'adhoc', designatedRequirement: 'cdhash H"abc"' };
    expect(policy.validateUpgradeIdentity(oldAdhoc, validInfo)).toEqual({ identityChanged: true, migratedFromAdhoc: true });
    expect(policy.validateUpgradeIdentity(validInfo, validInfo)).toEqual({ identityChanged: false, migratedFromAdhoc: false });
    expect(() => policy.validateUpgradeIdentity(
      { signature: 'cms', designatedRequirement: 'identifier "com.seelelink.app" and certificate leaf = H"ffff"' },
      validInfo,
    )).toThrow(/签名身份不一致/);
  });
});
