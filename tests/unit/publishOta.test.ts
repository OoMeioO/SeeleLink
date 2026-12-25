import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const policy = require('../../electron/update-policy.cjs');
const publishOta = require('../../scripts/publish-ota.cjs');

const sha256 = (buf: Buffer | string) => crypto.createHash('sha256').update(buf).digest('hex');

const SIGNING = {
  bundleId: policy.PINNED_SIGNING.bundleId,
  identityName: policy.PINNED_SIGNING.identityName,
  authority: policy.PINNED_SIGNING.authority,
  certificateSha1: policy.PINNED_SIGNING.certificateSha1,
  designatedRequirement: policy.PINNED_SIGNING.designatedRequirement,
};

const BASE_URLS = [
  'http://10.18.224.106:8088',
  'http://10.18.224.177:8088',
];

function macPackage(overrides: any = {}) {
  const part1 = Buffer.from('A'.repeat(300));
  const part2 = Buffer.from('B'.repeat(120));
  const whole = Buffer.concat([part1, part2]);
  return {
    platformKey: 'darwin-arm64',
    zipName: 'SeeleLink-0.1.0-mac-arm64-upgrade.zip',
    zipSize: whole.length,
    zipSha: sha256(whole),
    asarSha256: 'c'.repeat(64),
    parts: [
      { name: 'SeeleLink-0.1.0-mac-arm64-upgrade.zip.part1', size: part1.length, sha256: sha256(part1) },
      { name: 'SeeleLink-0.1.0-mac-arm64-upgrade.zip.part2', size: part2.length, sha256: sha256(part2) },
    ],
    ...overrides,
  };
}

describe('publish-ota: manifest generation (Owner decision 2026-12-25)', () => {
  it('writes 106/177-only asset urls, three-platform keys and placeholders for missing platforms', () => {
    const manifest = publishOta.buildManifest({
      version: '0.1.0',
      notes: 'test notes',
      publishedAt: '2026-12-25T00:00:00.000Z',
      signing: SIGNING,
      packages: [macPackage()],
      baseUrls: BASE_URLS,
    });
    expect(manifest.schema).toBe(1);
    expect(manifest.app).toBe('SeeleLink');
    expect(manifest.version).toBe('0.1.0');
    expect(Object.keys(manifest.assets)).toEqual(['darwin-arm64', 'linux-x64', 'win32-x64']);

    const mac = manifest.assets['darwin-arm64'];
    expect(mac.name).toBe('SeeleLink-0.1.0-mac-arm64-upgrade.zip');
    expect(mac.url).toBe('http://10.18.224.106:8088/SeeleLink-0.1.0-mac-arm64-upgrade.zip');
    expect(mac.urls).toEqual([
      'http://10.18.224.106:8088/SeeleLink-0.1.0-mac-arm64-upgrade.zip',
      'http://10.18.224.177:8088/SeeleLink-0.1.0-mac-arm64-upgrade.zip',
    ]);
    // No Gitee Release URLs anywhere in the manifest.
    expect(JSON.stringify(manifest)).not.toMatch(/gitee\.com.*releases/);
    // Parts point only to 106/177 too.
    expect(mac.parts).toHaveLength(2);
    for (const part of mac.parts) {
      expect(part.urls).toEqual([
        `http://10.18.224.106:8088/${part.name}`,
        `http://10.18.224.177:8088/${part.name}`,
      ]);
    }
    // Top-level flattened fields point at the mac asset for legacy readers.
    expect(manifest.url).toBe(mac.url);
    expect(manifest.sha256).toBe(mac.sha256);
    expect(manifest.asarSha256).toBe('c'.repeat(64));

    // Placeholders for reserved platforms.
    expect(manifest.assets['linux-x64']).toMatchObject({ status: 'placeholder', delivery: 'external' });
    expect(manifest.assets['win32-x64']).toMatchObject({ status: 'placeholder', delivery: 'external' });
    expect(manifest.assets['win32-x64'].note).toMatch(/Windows/);

    // Updater selects only the current platform; placeholders do not break mac validation.
    const selected = policy.validateManifest(manifest, {
      manifestUrl: 'https://gitee.com/OoMeioO/SeeleLink/raw/main/update-manifest.json',
      platform: 'darwin',
      arch: 'arm64',
      allowInsecureAssetHttp: true,
    });
    expect(selected.asset.name).toBe(mac.name);
    expect(selected.asset.urls).toEqual(mac.urls);
    expect(selected.asset.parts).toHaveLength(2);
    expect(() => policy.validateManifest(manifest, {
      manifestUrl: 'http://10.18.224.106:8088/update-manifest.json',
      platform: 'win32',
      arch: 'x64',
      allowInsecureAssetHttp: true,
    })).toThrow(/占位/);
  });

  it('supports multi-platform package input sharing one version', () => {
    const linuxZip = Buffer.from('linux-package-payload');
    const linuxPkg = {
      platformKey: 'linux-x64',
      zipName: 'SeeleLink-0.1.0-linux-x64-upgrade.zip',
      zipSize: linuxZip.length,
      zipSha: sha256(linuxZip),
      asarSha256: null,
      parts: [],
    };
    const manifest = publishOta.buildManifest({
      version: '0.1.0',
      notes: 'multi',
      signing: SIGNING,
      packages: [macPackage(), linuxPkg],
      baseUrls: BASE_URLS,
    });
    expect(Object.keys(manifest.assets)).toEqual(['darwin-arm64', 'linux-x64', 'win32-x64']);
    expect(manifest.assets['linux-x64'].name).toBe('SeeleLink-0.1.0-linux-x64-upgrade.zip');
    expect(manifest.assets['linux-x64'].urls).toEqual([
      'http://10.18.224.106:8088/SeeleLink-0.1.0-linux-x64-upgrade.zip',
      'http://10.18.224.177:8088/SeeleLink-0.1.0-linux-x64-upgrade.zip',
    ]);
    expect(manifest.assets['win32-x64']).toMatchObject({ status: 'placeholder', delivery: 'external' });
    // All platforms share the same version.
    expect(manifest.version).toBe('0.1.0');
    expect(manifest.assets['darwin-arm64'].name).toContain('-0.1.0-');
    expect(manifest.assets['linux-x64'].name).toContain('-0.1.0-');

    const selected = policy.validateManifest(manifest, {
      manifestUrl: 'http://10.18.224.177:8088/update-manifest.json',
      platform: 'linux',
      arch: 'x64',
      allowInsecureAssetHttp: true,
    });
    expect(selected.asset.name).toBe('SeeleLink-0.1.0-linux-x64-upgrade.zip');
  });

  it('rejects duplicate platform keys and missing signing metadata', () => {
    expect(() => publishOta.buildManifest({
      version: '0.1.0',
      notes: '',
      signing: SIGNING,
      packages: [macPackage(), macPackage()],
      baseUrls: BASE_URLS,
    })).toThrow(/平台键重复/);
    expect(() => publishOta.buildManifest({
      version: '0.1.0',
      notes: '',
      signing: { authority: '' },
      packages: [macPackage()],
      baseUrls: BASE_URLS,
    })).toThrow(/签名/);
  });
});

describe('publish-ota: SHA256SUMS generation and verification', () => {
  let tmp: string;
  beforeEach(() => { tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'seelelink-publish-ota-test-')); });
  afterEach(() => { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* ignore */ } });

  it('formats, parses and verifies manifest + asset checksums', () => {
    const manifestPath = path.join(tmp, 'update-manifest.json');
    const zipPath = path.join(tmp, 'SeeleLink-0.1.0-mac-arm64-upgrade.zip');
    fs.writeFileSync(manifestPath, '{"schema":1}\n');
    fs.writeFileSync(zipPath, Buffer.from('zip-body'));
    const entries = [
      { name: 'update-manifest.json', sha256: sha256(fs.readFileSync(manifestPath)) },
      { name: 'SeeleLink-0.1.0-mac-arm64-upgrade.zip', sha256: sha256(fs.readFileSync(zipPath)) },
    ];
    const text = publishOta.formatSha256Sums(entries);
    expect(text.split('\n')[0]).toMatch(/^[0-9a-f]{64}  update-manifest\.json$/);
    expect(publishOta.parseSha256Sums(text)).toEqual(entries);
    const verified = publishOta.verifySha256Sums(text, (name: string) => {
      if (name === 'update-manifest.json') return manifestPath;
      if (name === 'SeeleLink-0.1.0-mac-arm64-upgrade.zip') return zipPath;
      return null;
    });
    expect(verified).toHaveLength(2);

    // Tampered asset -> verification fails.
    fs.writeFileSync(zipPath, Buffer.from('tampered'));
    expect(() => publishOta.verifySha256Sums(text, (name: string) => (
      name === 'update-manifest.json' ? manifestPath : zipPath
    ))).toThrow(/SHA256SUMS 校验失败/);
    // Malformed lines are rejected.
    expect(() => publishOta.parseSha256Sums('not-a-checksum-line\n')).toThrow(/格式无效/);
  });

  it('collects manifest-referenced asset and part names, skipping placeholders', () => {
    const manifest = publishOta.buildManifest({
      version: '0.1.0',
      notes: '',
      signing: SIGNING,
      packages: [macPackage()],
      baseUrls: BASE_URLS,
    });
    const names = publishOta.collectManifestAssetNames(manifest).sort();
    expect(names).toEqual([
      'SeeleLink-0.1.0-mac-arm64-upgrade.zip',
      'SeeleLink-0.1.0-mac-arm64-upgrade.zip.part1',
      'SeeleLink-0.1.0-mac-arm64-upgrade.zip.part2',
    ]);
  });
});

describe('publish-ota: retention policy (keep latest 3 versions on 106/177)', () => {
  const files = [
    'SeeleLink-0.1.0-mac-arm64-upgrade.zip',
    'SeeleLink-0.1.0-mac-arm64-upgrade.zip.part1',
    'SeeleLink-0.1.0-mac-arm64-upgrade.zip.part2',
    'SeeleLink-0.2.0-mac-arm64-upgrade.zip',
    'SeeleLink-0.2.0-mac-arm64-upgrade.zip.part1',
    'SeeleLink-0.3.0-mac-arm64-upgrade.zip',
    'SeeleLink-0.4.0-mac-arm64-upgrade.zip',
    'SeeleLink-0.4.0-linux-x64-upgrade.zip',
    'update-manifest.json',
    'SHA256SUMS',
    'ota-static-server.py',
    'server.log',
  ];

  it('keeps current + previous 2 versions and removes older packages/parts', () => {
    const plan = publishOta.planPrune({ files, keepVersions: 3 });
    expect(plan.keptVersions).toEqual(['0.4.0', '0.3.0', '0.2.0']);
    expect(plan.remove.sort()).toEqual([
      'SeeleLink-0.1.0-mac-arm64-upgrade.zip',
      'SeeleLink-0.1.0-mac-arm64-upgrade.zip.part1',
      'SeeleLink-0.1.0-mac-arm64-upgrade.zip.part2',
    ]);
    // Unrelated files are never touched.
    for (const keep of ['update-manifest.json', 'SHA256SUMS', 'ota-static-server.py', 'server.log']) {
      expect(plan.keep).toContain(keep);
    }
    expect(plan.keep).toContain('SeeleLink-0.4.0-linux-x64-upgrade.zip');
    expect(plan.keep).toContain('SeeleLink-0.2.0-mac-arm64-upgrade.zip.part1');
  });

  it('never deletes assets referenced by the latest manifest and always keeps currentVersion', () => {
    const plan = publishOta.planPrune({
      files,
      keepVersions: 1,
      keepNames: ['SeeleLink-0.1.0-mac-arm64-upgrade.zip.part2'],
      currentVersion: '0.2.0',
    });
    expect(plan.keptVersions).toEqual(['0.4.0', '0.2.0']);
    expect(plan.keep).toContain('SeeleLink-0.1.0-mac-arm64-upgrade.zip.part2');
    expect(plan.keep).toContain('SeeleLink-0.2.0-mac-arm64-upgrade.zip');
    expect(plan.remove).toContain('SeeleLink-0.1.0-mac-arm64-upgrade.zip.part1');
    expect(plan.remove).toContain('SeeleLink-0.3.0-mac-arm64-upgrade.zip');
  });

  it('handles prerelease versions and rejects invalid keepVersions', () => {
    const plan = publishOta.planPrune({
      files: [
        'SeeleLink-0.4.0-beta.1-mac-arm64-upgrade.zip',
        'SeeleLink-0.3.0-mac-arm64-upgrade.zip',
        'SeeleLink-0.2.0-mac-arm64-upgrade.zip',
        'SeeleLink-0.1.0-mac-arm64-upgrade.zip',
      ],
      keepVersions: 3,
    });
    expect(plan.keptVersions).toEqual(['0.4.0-beta.1', '0.3.0', '0.2.0']);
    expect(plan.remove).toEqual(['SeeleLink-0.1.0-mac-arm64-upgrade.zip']);
    expect(() => publishOta.planPrune({ files, keepVersions: 0 })).toThrow(/正整数/);
  });
});

describe('publish-ota: CLI parsing and platform keys', () => {
  it('parses multi-package input, --platform filter, retention options, and rejects Gitee upload flags', () => {
    const opts = publishOta.parseArgs([
      '--package', 'darwin-arm64=release/a.zip',
      '--package', 'linux-x64=release/b.zip',
      '--platform', 'linux-x64',
      '--keep-versions', '4',
      '--notes', 'hello',
    ]);
    expect(opts.packages).toEqual([
      { platformKey: 'darwin-arm64', zipPath: 'release/a.zip' },
      { platformKey: 'linux-x64', zipPath: 'release/b.zip' },
    ]);
    expect(opts.platform).toEqual(['linux-x64']);
    expect(opts.keepVersions).toBe(4);
    expect(opts.prune).toBe(true);
    expect(() => publishOta.parseArgs(['--gitee-upload'])).toThrow(/未知参数/);
    expect(() => publishOta.parseArgs(['--package', 'badkey=a.zip'])).toThrow(/无效的平台键/);
    expect(() => publishOta.parseArgs(['--keep-versions', '0'])).toThrow(/正整数/);
    expect(() => publishOta.parseArgs(['--zip', 'a.zip', '--package', 'linux-x64=b.zip'])).toThrow(/不能同时使用/);
  });

  it('parses prune-only and no-prune switches', () => {
    const opts = publishOta.parseArgs(['--prune-only', '--dry-run', '--no-prune']);
    expect(opts.pruneOnly).toBe(true);
    expect(opts.dryRun).toBe(true);
    expect(opts.prune).toBe(false);
  });

  it('derives platform keys and validates the three reserved keys', () => {
    expect(publishOta.derivePlatformKey({ arch: 'arm64' })).toBe('darwin-arm64');
    expect(publishOta.derivePlatformKey({ platform: 'linux-x64', arch: 'x64' })).toBe('linux-x64');
    expect(publishOta.derivePlatformKey({ platform: 'win32-x64', arch: 'x64' })).toBe('win32-x64');
    expect(() => publishOta.derivePlatformKey({ platform: 'freebsd-x64' })).toThrow(/无效的平台键/);
    expect(publishOta.STANDARD_PLATFORMS).toEqual(['darwin-arm64', 'linux-x64', 'win32-x64']);
  });
});
