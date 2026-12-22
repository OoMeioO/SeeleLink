import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const require = createRequire(import.meta.url);

describe('supply chain gates', () => {
  it('package-lock uses only the official registry with integrity hashes', () => {
    const lock = JSON.parse(fs.readFileSync(path.join(REPO, 'package-lock.json'), 'utf8'));
    const packages = lock.packages || {};
    const hosts = new Set<string>();
    for (const [key, entry] of Object.entries<any>(packages)) {
      if (key === '') continue;
      expect(entry.integrity, `${key} integrity`).toMatch(/^sha512-/);
      const url = new URL(entry.resolved);
      expect(url.protocol).toBe('https:');
      hosts.add(url.hostname);
    }
    expect([...hosts]).toEqual(['registry.npmjs.org']);
  });

  it('verify-dependencies gate passes', () => {
    const res = spawnSync(process.execPath, ['scripts/verify-dependencies.cjs'], {
      cwd: REPO,
      encoding: 'utf8',
    });
    expect(res.status, res.stderr || res.stdout).toBe(0);
    expect(res.stdout).toContain('OK');
  });

  it('generate-sbom emits a CycloneDX 1.5 document with all lock packages', () => {
    const res = spawnSync(process.execPath, ['scripts/generate-sbom.cjs', '--stdout'], {
      cwd: REPO,
      encoding: 'utf8',
      maxBuffer: 64 * 1024 * 1024,
    });
    expect(res.status, res.stderr).toBe(0);
    const bom = JSON.parse(res.stdout);
    const lock = JSON.parse(fs.readFileSync(path.join(REPO, 'package-lock.json'), 'utf8'));
    const expected = Object.keys(lock.packages).filter((k) => k !== '' && lock.packages[k].version).length;
    expect(bom.bomFormat).toBe('CycloneDX');
    expect(bom.specVersion).toBe('1.5');
    expect(bom.components.length).toBe(expected);
    expect(bom.components.every((c: any) => c.purl.startsWith('pkg:npm/'))).toBe(true);
    expect(bom.components.every((c: any) => Array.isArray(c.hashes) && c.hashes.some((h: any) => h.alg === 'SHA-512'))).toBe(true);
    expect(bom.components.every((c: any) => c.properties.some((p: any) => p.name === 'seelelink:resolved' && p.value.startsWith('https://registry.npmjs.org/')))).toBe(true);
  });

  it('postinstall does not patch node_modules in place', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(REPO, 'package.json'), 'utf8'));
    expect(pkg.scripts.postinstall).toBe('node scripts/fix-node-pty-permissions.cjs');
    expect(pkg.scripts.postinstall).not.toMatch(/patch-node-pty/);
    expect(fs.existsSync(path.join(REPO, 'scripts', 'patch-node-pty.cjs'))).toBe(false);
    const script = fs.readFileSync(path.join(REPO, 'scripts', 'fix-node-pty-permissions.cjs'), 'utf8');
    expect(script).not.toMatch(/writeFileSync/);
  });

  it('CI workflows are disabled (Owner decision) and still pin every action to a commit SHA', () => {
    expect(fs.existsSync(path.join(REPO, '.github', 'workflows'))).toBe(false);
    expect(fs.existsSync(path.join(REPO, '.github', 'workflows-disabled'))).toBe(true);
    for (const name of ['ci.yml', 'release.yml']) {
      const file = path.join(REPO, '.github', 'workflows-disabled', name);
      expect(fs.existsSync(file), `${name} should exist in workflows-disabled`).toBe(true);
      const text = fs.readFileSync(file, 'utf8');
      const uses = [...text.matchAll(/^\s*uses:\s*(\S+)/gm)].map((m) => m[1]);
      expect(uses.length).toBeGreaterThan(0);
      for (const ref of uses) {
        expect(ref, `${name}: ${ref} must be pinned to a 40-char commit SHA`).toMatch(/@[0-9a-f]{40}$/);
      }
      expect(text).not.toMatch(/uses:\s*[^\s@]+@(v\d+|main|master)/);
    }
  });

  it('disabled CI workflow definitions cover agent unittest and install/cache the Electron 45.8.2 binary', () => {
    const ci = fs.readFileSync(path.join(REPO, '.github', 'workflows-disabled', 'ci.yml'), 'utf8');
    expect(ci).toMatch(/agent-tests:/);
    expect(ci).toMatch(/scripts\/run-agent-tests\.cjs/);
    expect(ci).toMatch(/actions\/setup-python@[0-9a-f]{40}/);
    expect(ci).toMatch(/actions\/cache@[0-9a-f]{40}/);
    expect(ci).toMatch(/npm run electron:install/);
    expect(ci).toMatch(/npm run test:unit:electron/);
    expect(ci).toMatch(/npm run test:updater/);
    const release = fs.readFileSync(path.join(REPO, '.github', 'workflows-disabled', 'release.yml'), 'utf8');
    expect(release).toMatch(/npm run test:agent/);
    expect(release).toMatch(/electron-e2e:/);
    expect(release).toMatch(/needs:\s*\[[^\]]*electron-e2e[^\]]*\]/);
    expect(release).toMatch(/npm run electron:install/);
  });

  it('ensure-electron targets the lockfile Electron version (45.8.2)', () => {
    const ensure = require('../../scripts/ensure-electron.cjs');
    expect(ensure.expectedVersion()).toBe('45.8.2');
    const info = ensure.installedInfo();
    expect(typeof info.ok).toBe('boolean');
    if (info.ok) expect(info.version).toBe('45.8.2');
  });

  it('run-agent-tests fails closed when agent/tests is missing', () => {
    const emptyDir = fs.mkdtempSync(path.join(os.tmpdir(), 'seele-agent-empty-'));
    try {
      const res = spawnSync(process.execPath, ['scripts/run-agent-tests.cjs', '--agent-dir', emptyDir], {
        cwd: REPO,
        encoding: 'utf8',
      });
      expect(res.status).toBe(1);
      expect(res.stderr).toMatch(/agent tests directory not found/);
      expect(res.stdout).not.toMatch(/Ran \d+ tests/);
    } finally {
      fs.rmSync(emptyDir, { recursive: true, force: true });
    }
  });
});
