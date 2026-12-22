import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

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

  it('CI workflows are enabled and pin every action to a commit SHA', () => {
    for (const name of ['ci.yml', 'release.yml']) {
      const file = path.join(REPO, '.github', 'workflows', name);
      expect(fs.existsSync(file), `${name} should exist`).toBe(true);
      const text = fs.readFileSync(file, 'utf8');
      const uses = [...text.matchAll(/^\s*uses:\s*(\S+)/gm)].map((m) => m[1]);
      expect(uses.length).toBeGreaterThan(0);
      for (const ref of uses) {
        expect(ref, `${name}: ${ref} must be pinned to a 40-char commit SHA`).toMatch(/@[0-9a-f]{40}$/);
      }
      expect(text).not.toMatch(/uses:\s*[^\s@]+@(v\d+|main|master)/);
    }
    expect(fs.existsSync(path.join(REPO, '.github', 'workflows-disabled'))).toBe(false);
  });
});
