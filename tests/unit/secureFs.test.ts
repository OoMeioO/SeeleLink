/**
 * Private file/dir permission tests (0.2 / 0.6: config 0600, dir 0700, logs 0600).
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { createRequire } from 'module';
import fs from 'fs';
import os from 'os';
import path from 'path';

const require = createRequire(import.meta.url);
const {
  ensurePrivateDir,
  writePrivateFile,
  appendPrivateFile,
  hardenFile,
  hardenTree,
  createPrivateWriteStream,
  modeOf,
  DIR_MODE,
  FILE_MODE,
} = require('../../electron/secure-fs.cjs');

let tmp: string;

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sl-securefs-'));
});

afterEach(() => {
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch { /* ignore */ }
});

describe('secure-fs permissions', () => {
  it('ensurePrivateDir creates nested dirs with 0700', () => {
    const dir = path.join(tmp, 'a', 'b', 'c');
    ensurePrivateDir(dir);
    expect(modeOf(dir)).toBe(DIR_MODE);
    expect(modeOf(path.join(tmp, 'a'))).toBe(DIR_MODE);
    // Tightens an existing world-readable dir.
    fs.chmodSync(dir, 0o755);
    ensurePrivateDir(dir);
    expect(modeOf(dir)).toBe(DIR_MODE);
  });

  it('writePrivateFile writes content with 0600 and tightens existing files', () => {
    const file = path.join(tmp, 'sub', 'config.yaml');
    writePrivateFile(file, 'hello', 'utf8');
    expect(fs.readFileSync(file, 'utf8')).toBe('hello');
    expect(modeOf(file)).toBe(FILE_MODE);
    fs.chmodSync(file, 0o644);
    writePrivateFile(file, 'world', 'utf8');
    expect(modeOf(file)).toBe(FILE_MODE);
  });

  it('appendPrivateFile creates new files 0600 and keeps them 0600 on append', () => {
    const file = path.join(tmp, 'logs', 'electron.log');
    appendPrivateFile(file, 'line1\n');
    appendPrivateFile(file, 'line2\n');
    expect(fs.readFileSync(file, 'utf8')).toBe('line1\nline2\n');
    expect(modeOf(file)).toBe(FILE_MODE);
  });

  it('hardenFile tightens an existing file', () => {
    const file = path.join(tmp, 'f');
    fs.writeFileSync(file, 'x', { mode: 0o644 });
    fs.chmodSync(file, 0o644);
    hardenFile(file);
    expect(modeOf(file)).toBe(FILE_MODE);
  });

  it('hardenTree recursively tightens dirs (0700) and files (0600)', () => {
    const root = path.join(tmp, 'tree');
    fs.mkdirSync(path.join(root, 'd1', 'd2'), { recursive: true });
    const f1 = path.join(root, 'd1', 'a.log');
    const f2 = path.join(root, 'd1', 'd2', 'b.log');
    fs.writeFileSync(f1, 'a');
    fs.writeFileSync(f2, 'b');
    fs.chmodSync(f1, 0o644);
    fs.chmodSync(f2, 0o644);
    fs.chmodSync(path.join(root, 'd1'), 0o755);
    fs.chmodSync(path.join(root, 'd1', 'd2'), 0o755);
    hardenTree(root);
    expect(modeOf(root)).toBe(DIR_MODE);
    expect(modeOf(path.join(root, 'd1'))).toBe(DIR_MODE);
    expect(modeOf(path.join(root, 'd1', 'd2'))).toBe(DIR_MODE);
    expect(modeOf(f1)).toBe(FILE_MODE);
    expect(modeOf(f2)).toBe(FILE_MODE);
  });

  it('createPrivateWriteStream creates a 0600 file', async () => {
    const file = path.join(tmp, 'logs', 'session.log');
    const stream = createPrivateWriteStream(file, { flags: 'w' });
    await new Promise<void>((resolve, reject) => {
      stream.on('error', reject);
      stream.end('data\n', () => resolve());
    });
    expect(modeOf(file)).toBe(FILE_MODE);
    expect(fs.readFileSync(file, 'utf8')).toBe('data\n');
  });
});
