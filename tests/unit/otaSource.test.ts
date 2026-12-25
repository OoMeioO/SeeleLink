import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const policy = require('../../electron/update-policy.cjs');
const otaSource = require('../../electron/ota-source.cjs');

const sha256 = (buf: Buffer) => crypto.createHash('sha256').update(buf).digest('hex');

function httpError(status: number) {
  const err: any = new Error(`更新源返回 HTTP ${status}`);
  err.status = status;
  return err;
}

describe('ota-source: manifest multi-source failover', () => {
  const validRaw = { schema: 1, app: 'SeeleLink', version: '0.2.0' };

  it('falls through timeout, HTTP error and validation failure to the next source', async () => {
    const calls: string[] = [];
    const timeouts: number[] = [];
    const urls = [
      'http://10.18.224.106:8088/update-manifest.json',
      'http://10.18.224.177:8088/update-manifest.json',
      'https://gitee.com/OoMeioO/SeeleLink/raw/main/update-manifest.json',
    ];
    const out = await otaSource.fetchManifestWithFallback({
      urls,
      fetchJson: async (url: string, timeoutMs: number) => {
        calls.push(url);
        timeouts.push(timeoutMs);
        if (url === urls[0]) throw new Error('连接更新源超时（3 秒）');
        if (url === urls[1]) throw httpError(404);
        return validRaw;
      },
      timeoutForUrl: (u: string) => policy.mirrorTimeoutMs(u),
      validate: (raw: any, url: string) => {
        if (raw.version !== '0.2.0') throw new Error('清单校验失败');
        return { ...raw, manifestUrl: url };
      },
    });
    expect(calls).toEqual(urls);
    expect(timeouts).toEqual([3000, 3000, 15000]);
    expect(out.manifestUrl).toBe(urls[2]);
    expect(out.version).toBe('0.2.0');
  });

  it('switches source when manifest validation fails', async () => {
    const urls = ['https://a.example/m.json', 'https://b.example/m.json'];
    const out = await otaSource.fetchManifestWithFallback({
      urls,
      fetchJson: async (url: string) => ({ url }),
      validate: (raw: any, url: string) => {
        if (url === urls[0]) throw new Error('更新清单签名证书指纹不符');
        return { ...raw, manifestUrl: url };
      },
    });
    expect(out.manifestUrl).toBe(urls[1]);
  });

  it('reports a Chinese error listing every source when all fail', async () => {
    const urls = ['http://10.18.224.106:8088/update-manifest.json', 'https://gitee.com/OoMeioO/SeeleLink/raw/main/update-manifest.json'];
    await expect(otaSource.fetchManifestWithFallback({
      urls,
      fetchJson: async (url: string) => {
        if (url === urls[0]) throw new Error('连接更新源超时（3 秒）');
        throw httpError(404);
      },
      validate: (raw: any) => raw,
    })).rejects.toThrow(/所有更新源均不可用（已尝试 2 个源）[\s\S]*10\.18\.224\.106[\s\S]*gitee\.com/);
  });
});

describe('ota-source: asset mirror failover and split parts', () => {
  let tmp: string;
  const mkTmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'seelelink-ota-src-test-'));

  beforeEach(() => { tmp = mkTmp(); });
  afterEach(() => { try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* ignore */ } });

  const writeDownload = (url: string, dest: string, body: Buffer) => {
    fs.writeFileSync(dest, body);
  };

  it('fails over across mirrors on 404, size mismatch and SHA-256 mismatch', async () => {
    const payload = Buffer.from('seelelink-zip-payload-'.repeat(100));
    const asset = {
      name: 'pkg.zip',
      urls: ['http://10.18.224.106:8088/pkg.zip', 'http://10.18.224.177:8088/pkg.zip', 'https://gitee.com/x/pkg.zip'],
      size: payload.length,
      sha256: sha256(payload),
    };
    const calls: string[] = [];
    const result = await otaSource.downloadAsset({
      asset,
      destDir: tmp,
      zipPath: path.join(tmp, 'pkg.zip'),
      manifestUrl: 'http://10.18.224.106:8088/update-manifest.json',
      downloadOne: async (url: string, dest: string) => {
        calls.push(url);
        if (url.includes('106')) throw httpError(404);
        if (url.includes('177')) { writeDownload(url, dest, Buffer.from('corrupted')); return { size: 9 }; }
        writeDownload(url, dest, payload);
        return { size: payload.length };
      },
      sha256: async (file: string) => sha256(fs.readFileSync(file)),
    });
    expect(calls).toEqual([asset.urls[0], asset.urls[1], asset.urls[2]]);
    expect(result.source).toBe(asset.urls[2]);
    expect(fs.readFileSync(path.join(tmp, 'pkg.zip')).equals(payload)).toBe(true);
  });

  it('rejects when every mirror fails and removes partial files', async () => {
    const payload = Buffer.from('payload');
    const asset = {
      name: 'pkg.zip',
      urls: ['https://a.example/pkg.zip', 'https://b.example/pkg.zip'],
      size: payload.length,
      sha256: sha256(payload),
    };
    await expect(otaSource.downloadAsset({
      asset,
      destDir: tmp,
      zipPath: path.join(tmp, 'pkg.zip'),
      manifestUrl: 'https://a.example/update-manifest.json',
      downloadOne: async (url: string, dest: string) => {
        if (url.includes('a.example')) throw httpError(404);
        fs.writeFileSync(dest, Buffer.from('wrong'));
        return { size: 5 };
      },
      sha256: async (file: string) => sha256(fs.readFileSync(file)),
    })).rejects.toThrow(/更新包下载失败（已尝试 2 个镜像）[\s\S]*a\.example[\s\S]*b\.example/);
    expect(fs.existsSync(path.join(tmp, 'pkg.zip'))).toBe(false);
  });

  it('downloads split parts with per-part mirror failover, merges and verifies whole zip', async () => {
    const part1 = Buffer.from('A'.repeat(300));
    const part2 = Buffer.from('B'.repeat(180));
    const whole = Buffer.concat([part1, part2]);
    const asset = {
      name: 'pkg.zip',
      size: whole.length,
      sha256: sha256(whole),
      urls: ['http://10.18.224.106:8088/pkg.zip', 'http://10.18.224.177:8088/pkg.zip'],
      parts: [
        { name: 'pkg.zip.part1', size: part1.length, sha256: sha256(part1), urls: ['http://10.18.224.106:8088/pkg.zip.part1', 'http://10.18.224.177:8088/pkg.zip.part1'] },
        { name: 'pkg.zip.part2', size: part2.length, sha256: sha256(part2), urls: ['http://10.18.224.106:8088/pkg.zip.part2', 'http://10.18.224.177:8088/pkg.zip.part2'] },
      ],
    };
    const calls: string[] = [];
    const progress: number[] = [];
    // Manifest came from 177, so 177 mirrors should be preferred first.
    const result = await otaSource.downloadAsset({
      asset,
      destDir: tmp,
      zipPath: path.join(tmp, 'pkg.zip'),
      manifestUrl: 'http://10.18.224.177:8088/update-manifest.json',
      onProgress: (p: number) => progress.push(p),
      downloadOne: async (url: string, dest: string) => {
        calls.push(url);
        if (url.endsWith('.part1')) {
          if (url.includes('177')) { fs.writeFileSync(dest, part1); return { size: part1.length }; }
          throw httpError(404);
        }
        if (url.endsWith('.part2')) {
          if (url.includes('177')) { fs.writeFileSync(dest, Buffer.from('X'.repeat(part2.length))); return { size: part2.length }; }
          fs.writeFileSync(dest, part2);
          return { size: part2.length };
        }
        throw httpError(404);
      },
      sha256: async (file: string) => sha256(fs.readFileSync(file)),
    });
    expect(calls).toEqual([
      asset.parts[0].urls[1],
      asset.parts[1].urls[1],
      asset.parts[1].urls[0],
    ]);
    expect(result.source).toBe(asset.parts[0].urls[1]);
    expect(result.parts).toHaveLength(2);
    expect(result.sha256).toBe(sha256(whole));
    expect(fs.readFileSync(path.join(tmp, 'pkg.zip')).equals(whole)).toBe(true);
    expect(progress[progress.length - 1]).toBe(100);
    // Part files must be cleaned up after merging.
    expect(fs.readdirSync(tmp).filter((f) => f.startsWith('part-'))).toEqual([]);
  });

  it('rejects when a part fails on every mirror and when merged SHA-256 mismatches', async () => {
    const part1 = Buffer.from('1'.repeat(100));
    const part2 = Buffer.from('2'.repeat(100));
    const whole = Buffer.concat([part1, part2]);
    const makeAsset = (wholeSha: string) => ({
      name: 'pkg.zip',
      size: whole.length,
      sha256: wholeSha,
      urls: ['https://a.example/pkg.zip'],
      parts: [
        { name: 'p1', size: part1.length, sha256: sha256(part1), urls: ['https://a.example/p1'] },
        { name: 'p2', size: part2.length, sha256: sha256(part2), urls: ['https://a.example/p2', 'https://b.example/p2'] },
      ],
    });
    await expect(otaSource.downloadAsset({
      asset: makeAsset(sha256(whole)),
      destDir: tmp,
      zipPath: path.join(tmp, 'pkg.zip'),
      manifestUrl: 'https://a.example/update-manifest.json',
      downloadOne: async (url: string, dest: string) => {
        if (url.endsWith('/p1')) { fs.writeFileSync(dest, part1); return { size: part1.length }; }
        throw httpError(404);
      },
      sha256: async (file: string) => sha256(fs.readFileSync(file)),
    })).rejects.toThrow(/更新包分卷 2\/2 下载失败（已尝试 2 个镜像）[\s\S]*a\.example[\s\S]*b\.example/);
    expect(fs.existsSync(path.join(tmp, 'pkg.zip'))).toBe(false);
    expect(fs.readdirSync(tmp)).toEqual([]);

    await expect(otaSource.downloadAsset({
      asset: makeAsset('f'.repeat(64)),
      destDir: tmp,
      zipPath: path.join(tmp, 'pkg.zip'),
      manifestUrl: 'https://a.example/update-manifest.json',
      downloadOne: async (url: string, dest: string) => {
        if (url.endsWith('/p1')) { fs.writeFileSync(dest, part1); return { size: part1.length }; }
        if (url.endsWith('/p2')) { fs.writeFileSync(dest, part2); return { size: part2.length }; }
        throw httpError(404);
      },
      sha256: async (file: string) => sha256(fs.readFileSync(file)),
    })).rejects.toThrow(/合并后校验失败（SHA-256/);
    expect(fs.existsSync(path.join(tmp, 'pkg.zip'))).toBe(false);
    expect(fs.readdirSync(tmp)).toEqual([]);
  });
});
