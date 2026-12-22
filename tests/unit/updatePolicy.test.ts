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
