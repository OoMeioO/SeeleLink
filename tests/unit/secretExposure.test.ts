/**
 * Secret-exposure / permissions regression checks (0.2 + 0.6).
 *
 * Static assertions on the wiring plus runtime checks for managed log
 * capture permissions and redaction.
 */
import { describe, it, expect, afterEach } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import { createRequire } from 'module';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { spawn } from 'child_process';

const require = createRequire(import.meta.url);
const { createLogSessionOps } = require('../../electron/log-session.cjs');
const { modeOf } = require('../../electron/secure-fs.cjs');

const ROOT = join(__dirname, '..', '..');
const MAIN = readFileSync(join(ROOT, 'electron', 'main.cjs'), 'utf8');
const DEVICE_IPC = readFileSync(join(ROOT, 'electron', 'device-ipc.cjs'), 'utf8');
const DEVICE_CTX = readFileSync(join(ROOT, 'src', 'ui', 'components', 'DeviceContext.tsx'), 'utf8');
const APP = readFileSync(join(ROOT, 'src', 'ui', 'App.tsx'), 'utf8');
const LOG_SESSION = readFileSync(join(ROOT, 'electron', 'log-session.cjs'), 'utf8');

describe('secret store wiring (A-03)', () => {
  it('main uses OS keychain secret store and secure fs helpers', () => {
    expect(MAIN).toContain('createSecretStore');
    expect(MAIN).toContain('createElectronSafeStorageBackend');
    expect(MAIN).toContain('migrateSecretsAtStartup()');
    expect(MAIN).toContain('writePrivateFile(');
    expect(MAIN).toContain('appendPrivateFile(');
    expect(MAIN).toContain('ensurePrivateDir(');
    expect(MAIN).toContain('hardenTree(');
  });

  it('tokens are stored as keychain blobs and never returned by generic config APIs', () => {
    // No plaintext token field in public WebBridge/MCP config responses.
    expect(MAIN).not.toMatch(/token:\s*appConfig\.webBridge\?\.token/);
    expect(MAIN).not.toMatch(/token:\s*cfg\.token\s*\?\?/);
    expect(MAIN).toContain('hasToken: !!(cfg.token || cfg.tokenUnavailable)');
    expect(MAIN).toContain('hasToken: !!(appConfig.webBridge?.token || appConfig.webBridge?.tokenUnavailable)');
    // No plaintext token write; setter encrypts through secret store.
    expect(MAIN).toMatch(/appConfig\.webBridge\.token\s*=\s*blob/);
    expect(MAIN).not.toMatch(/appConfig\.webBridge\.token\s*=\s*(newToken|t);/);
    // Generic connection APIs use publicConnection (strips password).
    expect(MAIN).toContain('function loadConnectionsPublic()');
    expect(MAIN).toContain('return loadConnectionsPublic();');
    expect(MAIN).not.toMatch(/return loadConnections\(\);/);
    // No plaintext password encryption via the old machine-AES helper.
    expect(MAIN).not.toContain('encryptPassword(');
  });

  it('device token is not kept in localStorage and is stored via main IPC', () => {
    expect(DEVICE_CTX).not.toContain('localStorage.setItem');
    expect(DEVICE_CTX).not.toMatch(/useState\(\(\)\s*=>\s*localStorage\.getItem/);
    // Legacy localStorage value is only read once for migration, then removed.
    expect(DEVICE_CTX).toContain("localStorage.removeItem('seelelink.deviceToken')");
    expect(DEVICE_CTX).toContain('deviceTokenSet');
    expect(DEVICE_CTX).toContain('deviceTokenStatus');
    expect(DEVICE_IPC).not.toContain('/ws?token=');
    expect(DEVICE_IPC).toContain('Authorization: `Bearer ${auth.token}`');
    expect(DEVICE_IPC).toContain('device:token:status');
    expect(MAIN).toContain('resolveToken:');
    expect(MAIN).toContain('setDeviceToken(');
  });
});

describe('token URL / clipboard / UI hygiene (D-02)', () => {
  it('no token query parameter is constructed in main or UI URLs', () => {
    expect(MAIN).not.toMatch(/\?token=\$\{/);
    expect(APP).not.toMatch(/\?token=\$\{/);
    expect(MAIN).not.toMatch(/copyLanHttp[\s\S]{0,500}\?token=/);
    // Browser mode must not read a token from the URL query.
    expect(APP).not.toMatch(/params\.get\('token'\)/);
  });

  it('WebBridge config UI no longer displays or copies the persisted token', () => {
    expect(APP).not.toContain('setWbToken(cfg.token');
    expect(APP).toContain('setHasToken');
    expect(APP).not.toContain('token 已包含在地址中');
  });
});

describe('log sink redaction + permissions (D-01)', () => {
  it('main log() redacts before writing to electron.log/debug.log', () => {
    expect(MAIN).toMatch(/function log\(\.\.\.args\)[\s\S]{0,400}redactText\(/);
    expect(MAIN).toContain("appendPrivateFile(path.join(dir, 'electron.log')");
    expect(MAIN).toContain("appendPrivateFile(path.join(dir, 'debug.log')");
  });

  it('payload logging is removed from execute paths; session logs use formatter', () => {
    expect(MAIN).not.toContain("log('Serial execute for', connId, ':', JSON.stringify(data))");
    expect(MAIN).not.toContain("log('PS execute for', connId, ':', JSON.stringify(cmd))");
    expect(MAIN).not.toContain("log('SSH execute for', connId, ':', JSON.stringify(cmd)");
    expect(MAIN).toContain('formatSessionLogEntry(');
    expect(MAIN).toContain('capturePayload');
    expect(MAIN).toContain('appConfig.log?.transcript === true');
  });

  it('managed log-session uses 0700 dirs, 0600 files and redacts lines', () => {
    expect(LOG_SESSION).toContain('ensurePrivateDir(');
    expect(LOG_SESSION).toContain('mode: 0o600');
    expect(LOG_SESSION).toContain('redactText(');
  });
});

describe('managed log capture runtime permissions + sentinel (D-01)', () => {
  const SENTINEL = 'SENTINEL_SECRET_LOG_0.6_abc';
  let tmpRoot = '';

  afterEach(() => {
    try { if (tmpRoot) fs.rmSync(tmpRoot, { recursive: true, force: true }); } catch { /* ignore */ }
  });

  it('creates logsRoot 0700 and log files 0600 without leaking sentinel', async () => {
    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sl-logsession-'));
    const logsRoot = path.join(tmpRoot, 'logs');
    const fakeSpawn = () => spawn(process.execPath, ['-e', `console.log('hello token=${SENTINEL} world')`]);
    const ops = createLogSessionOps({ log: () => {}, spawnAdb: fakeSpawn });
    ops.getSetConfig({ logsRoot, maxFileMb: 5, maxTotalMb: 50 });
    const started = ops.startLogcat('c1', { device: 'dev1' });
    expect(started.ok).toBe(true);
    await new Promise((r) => setTimeout(r, 400));
    ops.stopLogcat('c1');
    await new Promise((r) => setTimeout(r, 200));

    expect(modeOf(logsRoot)).toBe(0o700);
    const devDir = path.join(logsRoot, 'dev1');
    expect(modeOf(devDir)).toBe(0o700);
    const sessions = fs.readdirSync(devDir);
    expect(sessions.length).toBe(1);
    const sessionDir = path.join(devDir, sessions[0]);
    expect(modeOf(sessionDir)).toBe(0o700);
    const files = fs.readdirSync(sessionDir).filter((f) => f.endsWith('.log'));
    expect(files.length).toBeGreaterThan(0);
    const file = path.join(sessionDir, files[0]);
    expect(modeOf(file)).toBe(0o600);
    const content = fs.readFileSync(file, 'utf8');
    expect(content).not.toContain(SENTINEL);
    expect(content).toContain('hello');
  });
});
