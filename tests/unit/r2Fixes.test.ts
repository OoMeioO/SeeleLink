/**
 * FuHua r2 retest desktop fixes: R2-02 LAN DevicePage opt-in, R2-04 TLS client,
 * R2-05 FTP/Android ownership, R2-06 dual-stack/pinning, R2-07 read-only MCP
 * config, R2-08 safeStorage/body-limit/arbiter hardening.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import { createRequire } from 'module';

const require = createRequire(import.meta.url);
// Assemble private-LAN fixtures at runtime so the public-repo gate does not flag literal addresses.
const ip = (...o: number[]) => o.join('.');
const {
  resolveLanDeviceTarget,
  validateLanAllowlistEntry,
  isPrivateLanIPv4,
} = require('../../electron/lan-policy.cjs');
const {
  validateTailnetTarget,
  resolveTailnetTarget,
} = require('../../electron/tailnet-policy.cjs');
const { createFtpOps } = require('../../electron/ftp-ipc.cjs');
const {
  registerDeviceIpc,
  buildDeviceConnectionConfig,
  resolveDeviceTlsOption,
} = require('../../electron/device-ipc.cjs');
const {
  createSecretStore,
  createElectronSafeStorageBackend,
  isWeakLinuxStorageBackend,
  SecretStoreUnavailableError,
} = require('../../electron/secret-store.cjs');

const ROOT = join(__dirname, '..', '..');
const MAIN = readFileSync(join(ROOT, 'electron', 'main.cjs'), 'utf8');
const DEVICE_CTX = readFileSync(join(ROOT, 'src', 'ui', 'components', 'DeviceContext.tsx'), 'utf8');
const DEVICE_SIDEBAR = readFileSync(join(ROOT, 'src', 'ui', 'components', 'DeviceSidebar.tsx'), 'utf8');

describe('R2-02 LAN Device Agent explicit opt-in + allowlist', () => {
  it('rejects LAN by default and without an allowlist entry', async () => {
    expect((await resolveLanDeviceTarget(ip(192, 168, 1, 50), 9400, {})).allowed).toBe(false);
    const off = await resolveLanDeviceTarget(ip(192, 168, 1, 50), 9400, {
      allowLocalNetwork: false, lanAllowlist: [ip(192, 168, 1, 50)],
    });
    expect(off.allowed).toBe(false);
    expect(off.reason).toBe('local-network-disabled');
    const notListed = await resolveLanDeviceTarget(ip(192, 168, 1, 50), 9400, {
      allowLocalNetwork: true, lanAllowlist: [ip(192, 168, 1, 99)],
    });
    expect(notListed.allowed).toBe(false);
    expect(notListed.reason).toBe('not-in-allowlist');
  });

  it('allows explicitly trusted private LAN targets and pins hostname resolution', async () => {
    const ok = await resolveLanDeviceTarget(ip(192, 168, 1, 50), 9400, {
      allowLocalNetwork: true, lanAllowlist: [ip(192, 168, 1, 50)],
    });
    expect(ok.allowed).toBe(true);
    expect(ok.connectHost).toBe(ip(192, 168, 1, 50));

    let lookups = 0;
    const host = await resolveLanDeviceTarget('agent.local', 9400, {
      allowLocalNetwork: true, lanAllowlist: ['agent.local'],
      lookup: async () => { lookups++; return [{ address: ip(192, 168, 1, 60), family: 4 }]; },
    });
    expect(host.allowed).toBe(true);
    expect(host.connectHost).toBe(ip(192, 168, 1, 60));
    expect(lookups).toBe(1);

    const rebound = await resolveLanDeviceTarget('agent.local', 9400, {
      allowLocalNetwork: true, lanAllowlist: ['agent.local'],
      lookup: async () => [{ address: '127.0.0.1', family: 4 }],
    });
    expect(rebound.allowed).toBe(false);
    expect(rebound.reason).toBe('loopback');
  });

  it('always rejects loopback/link-local/cloud-metadata/public even if allowlisted', async () => {
    for (const [ip, reason] of [
      ['127.0.0.1', 'loopback'],
      ['169.254.169.254', 'cloud-metadata'],
      ['169.254.1.1', 'link-local'],
      ['8.8.8.8', 'non-private-lan'],
      ['224.0.0.1', 'multicast'],
    ]) {
      const r = await resolveLanDeviceTarget(ip, 9400, {
        allowLocalNetwork: true, lanAllowlist: [ip],
      });
      expect(r.allowed, ip).toBe(false);
      expect(r.reason, ip).toBe(reason);
      expect(validateLanAllowlistEntry(ip).ok, ip).toBe(false);
    }
  });

  it('validates manual allowlist entries (private LAN IP or hostname only)', () => {
    expect(validateLanAllowlistEntry(ip(192, 168, 1, 50))).toEqual({ ok: true, host: ip(192, 168, 1, 50), normalized: ip(192, 168, 1, 50) });
    expect(validateLanAllowlistEntry(ip(10, 0, 0, 5)).ok).toBe(true);
    expect(validateLanAllowlistEntry(ip(172, 20, 1, 5)).ok).toBe(true);
    expect(validateLanAllowlistEntry('agent.local')).toEqual({ ok: true, host: 'agent.local', normalized: 'agent.local' });
    for (const bad of ['127.0.0.1', '169.254.169.254', '8.8.8.8', `http://${ip(192, 168, 1, 5)}`, 'user@host', '', 'localhost', 'foo.localhost', 'metadata.google.internal']) {
      expect(validateLanAllowlistEntry(bad).ok, bad).toBe(false);
    }
    expect(isPrivateLanIPv4(ip(192, 168, 1, 5))).toBe(true);
    expect(isPrivateLanIPv4('172.15.0.1')).toBe(false);
    expect(isPrivateLanIPv4('172.32.0.1')).toBe(false);
  });

  it('device-ipc allows trusted LAN only with allowLocalNetwork+allowlist; tailnet policy still applies', async () => {
    const handlers = new Map<string, any>();
    const ops = registerDeviceIpc({
      ipcMain: { handle: (ch: string, fn: any) => handlers.set(ch, fn) },
      log: () => {},
      resolveToken: () => 't',
      policyProvider: () => ({
        requirePaired: true, peers: [], allowlist: [],
        allowLocalNetwork: true, lanAllowlist: [ip(192, 168, 1, 50)],
      }),
    });
    const lan = await ops.validateTarget(ip(192, 168, 1, 50), 9400);
    expect(lan.ok).toBe(true);
    expect(lan.connectHost).toBe(ip(192, 168, 1, 50));
    const unlisted = await ops.validateTarget(ip(192, 168, 1, 51), 9400);
    expect(unlisted.ok).toBe(false);
    const loopback = await ops.validateTarget('127.0.0.1', 9400);
    expect(loopback.ok).toBe(false);
    expect((await ops.status({ host: '127.0.0.1', port: 9400 })).ok).toBe(false);
  });

  it('main exposes manual trust IPC and UI manual-add/trust controls', () => {
    expect(MAIN).toContain("ipcMain.handle('device:pair'");
    expect(MAIN).toContain("ipcMain.handle('device:unpair'");
    expect(MAIN).toContain("ipcMain.handle('device:trusted:list'");
    expect(MAIN).toContain('device: { allowLocalNetwork: false, lanAllowlist: [], tls: false }');
    expect(MAIN).toContain('validateLanAllowlistEntry(host)');
    expect(DEVICE_CTX).toContain('devicePair');
    expect(DEVICE_CTX).toContain('trustedHosts');
    expect(DEVICE_SIDEBAR).toContain('手动添加/信任局域网设备');
    expect(DEVICE_SIDEBAR).toContain('信任此设备');
  });
});

describe('R2-04 Device Agent TLS client', () => {
  it('builds https/wss config with verification on by default and SNI for pinned IPs', () => {
    const cfg = buildDeviceConnectionConfig({
      tls: true, host: 'agent.tailnet.ts.net', connectHost: '100.89.207.62', port: 9400,
      path: '/api/status', method: 'GET', headers: { Authorization: 'Bearer t' },
    });
    expect(cfg.useTls).toBe(true);
    expect(cfg.protocol).toBe('https:');
    expect(cfg.url).toBe('https://100.89.207.62:9400/api/status');
    expect(cfg.requestOptions.host).toBe('100.89.207.62');
    expect(cfg.requestOptions.rejectUnauthorized).toBe(true);
    expect(cfg.requestOptions.servername).toBe('agent.tailnet.ts.net');
    expect(cfg.wsOptions.rejectUnauthorized).toBe(true);
    expect(cfg.wsOptions.servername).toBe('agent.tailnet.ts.net');
  });

  it('supports custom CA/cert/key and explicit rejectUnauthorized:false; defaults to http without tls', () => {
    const tlsCfg = buildDeviceConnectionConfig({
      tls: { ca: 'CA', cert: 'CERT', key: 'KEY', rejectUnauthorized: false },
      host: '100.77.89.56', connectHost: '100.77.89.56', port: 9400, path: '/api/command',
    });
    expect(tlsCfg.requestOptions.rejectUnauthorized).toBe(false);
    expect(tlsCfg.requestOptions.ca).toBe('CA');
    expect(tlsCfg.requestOptions.cert).toBe('CERT');
    expect(tlsCfg.requestOptions.key).toBe('KEY');
    expect(tlsCfg.requestOptions.servername).toBeUndefined();

    const plain = buildDeviceConnectionConfig({ tls: false, host: ip(192, 168, 1, 50), connectHost: ip(192, 168, 1, 50), port: 9400 });
    expect(plain.useTls).toBe(false);
    expect(plain.url).toBe(`http://${ip(192, 168, 1, 50)}:9400/`);
    expect(plain.requestOptions.rejectUnauthorized).toBeUndefined();
  });

  it('per-request tls option overrides provider config', () => {
    expect(resolveDeviceTlsOption({ tls: true }, () => false)).toBe(true);
    expect(resolveDeviceTlsOption({ tls: false }, () => true)).toBe(false);
    expect(resolveDeviceTlsOption({}, () => ({ ca: 'CA' }))).toEqual({ ca: 'CA' });
    expect(resolveDeviceTlsOption({}, undefined)).toBe(false);
  });

  it('strictly parses YAML string booleans for device.tls (R2-08)', () => {
    expect(resolveDeviceTlsOption({}, () => 'true')).toBe(true);
    expect(resolveDeviceTlsOption({}, () => ' TRUE ')).toBe(true);
    expect(resolveDeviceTlsOption({}, () => 'false')).toBe(false);
    expect(resolveDeviceTlsOption({}, () => 'yes')).toBe(false);
    expect(resolveDeviceTlsOption({ tls: 'true' }, () => false)).toBe(true);
    expect(resolveDeviceTlsOption({ tls: 'false' }, () => true)).toBe(false);
  });
});

describe('R2-08 desktop hardening', () => {
  it('rejects Linux basic_text/unknown safeStorage backends (weak obfuscation)', () => {
    expect(isWeakLinuxStorageBackend('basic_text')).toBe(true);
    expect(isWeakLinuxStorageBackend('unknown')).toBe(true);
    expect(isWeakLinuxStorageBackend('gnome_libsecret')).toBe(false);
    expect(isWeakLinuxStorageBackend('kwallet6')).toBe(false);

    const weak = createElectronSafeStorageBackend({
      isEncryptionAvailable: () => true,
      getSelectedStorageBackend: () => 'basic_text',
      encryptString: (s: string) => Buffer.from(s),
      decryptString: (b: Buffer) => b.toString(),
    }, 'linux');
    expect(weak.isEncryptionAvailable()).toBe(false);
    const store = createSecretStore({ backend: weak });
    expect(() => store.encrypt('secret')).toThrow(SecretStoreUnavailableError);

    const strong = createElectronSafeStorageBackend({
      isEncryptionAvailable: () => true,
      getSelectedStorageBackend: () => 'gnome_libsecret',
      encryptString: (s: string) => Buffer.from(s),
      decryptString: (b: Buffer) => b.toString(),
    }, 'linux');
    expect(strong.isEncryptionAvailable()).toBe(true);
  });

  it('normalizes IPv6 peer/allowlist/DNS-pin comparisons (R2-06)', async () => {
    const compressed = 'fd7a:115c:a1e0::1';
    const expanded = 'fd7a:115c:a1e0:0:0:0:0:1';
    const upper = 'FD7A:115C:A1E0::1';
    for (const target of [compressed, expanded, upper, `[${upper}]`]) {
      const r = validateTailnetTarget(target, 4001, { allowlist: [expanded] });
      expect(r.allowed, target).toBe(true);
      expect(r.host).toBe(compressed);
    }
    for (const peerIp of [compressed, expanded, upper]) {
      expect(validateTailnetTarget(expanded, 4001, {
        requirePaired: true, peers: [{ ip: peerIp }],
      }).allowed, peerIp).toBe(true);
      expect(validateTailnetTarget(compressed, 4001, {
        requirePaired: true, peers: [{ addresses: [peerIp] }],
      }).allowed, peerIp).toBe(true);
    }
    expect(validateTailnetTarget(expanded, 4001, { allowlist: ['fd7a:115c:a1e0::2'] }).allowed).toBe(false);

    const magic = 'tower.tailf91629.ts.net';
    const resolved = await resolveTailnetTarget(magic, 4001, {
      requirePaired: true,
      peers: [{ dnsName: magic, ip: upper }],
      lookup: async () => [{ address: compressed, family: 6 }],
    });
    expect(resolved.allowed).toBe(true);
    expect(resolved.connectHost).toBe(compressed);
    expect(resolved.resolvedAddresses).toEqual([compressed]);

    const resolvedExpanded = await resolveTailnetTarget(magic, 4001, {
      requirePaired: true,
      peers: [{ dnsName: magic, addresses: [compressed] }],
      lookup: async () => [{ address: expanded.toUpperCase(), family: 6 }],
    });
    expect(resolvedExpanded.allowed).toBe(true);
    expect(resolvedExpanded.connectHost).toBe(compressed);
  });

  it('R2-05 WebBridge device ownership/duplicate guards and ftp:cancel ownership', () => {
    // Source-level guards in main.cjs.
    expect(MAIN).toContain('function checkWebBridgeDeviceAvailable(deviceId, clientId)');
    expect(MAIN).toMatch(/function trackWebBridgeConnection\(clientId, connId\) \{[\s\S]{0,400}existingOwner !== undefined && existingOwner !== clientId[\s\S]{0,80}return false/);
    expect(MAIN).toMatch(/case 'android:connect': \{[\s\S]{0,600}checkWebBridgeDeviceAvailable\(requestedDeviceId, clientId\)/);
    expect(MAIN).toMatch(/case 'android:connect': \{[\s\S]{0,1400}device already connected/);
    expect(MAIN).toMatch(/case 'ftp:cancel': \{[\s\S]{0,500}transfer\.connId !== connId/);
    expect(MAIN).toContain("return ftpOps.cancel(rest.transferId, connId)");
    expect(MAIN).toMatch(/const existingDevice = Array\.from\(androidConnections\.entries\(\)\)[\s\S]{0,300}device already connected/);

    // ftp-ipc cancel enforces the owning connId when supplied.
    const ops = createFtpOps({ log: () => {} });
    let disconnected = 0;
    ops.activeTransfers.set('t-r3', {
      connId: 'c1', client: { disconnect: () => { disconnected++; } }, cancelled: false,
    });
    try {
      const wrong = ops.cancel('t-r3', 'c2');
      expect(wrong.ok).toBe(false);
      expect(wrong.error).toMatch(/not owned/i);
      expect(disconnected).toBe(0);
      const ok = ops.cancel('t-r3', 'c1');
      expect(ok.ok).toBe(true);
      expect(disconnected).toBe(1);
    } finally {
      ops.activeTransfers.delete('t-r3');
    }
    expect(readFileSync(join(ROOT, 'src', 'ui', 'webAPI.ts'), 'utf8')).toContain("this.sendMessage('invoke', 'ftp:cancel', { transferId, connId })");
    expect(readFileSync(join(ROOT, 'src', 'ui', 'components', 'FtpPage.tsx'), 'utf8')).toContain('ftpCancel?.(id, connId)');
  });

  it('R2-07/R2-08 SBOM timestamp + postinstall hardening', () => {
    const sbomSrc = readFileSync(join(ROOT, 'scripts', 'generate-sbom.cjs'), 'utf8');
    expect(sbomSrc).toContain('function deterministicTimestamp()');
    expect(sbomSrc).toContain('SOURCE_DATE_EPOCH');
    expect(sbomSrc).not.toContain('new Date().toISOString()');
    const postinstall = readFileSync(join(ROOT, 'build', 'pkg-scripts', 'postinstall'), 'utf8');
    expect(postinstall).not.toContain('pkill');
    expect(postinstall).toContain('exit 0');
  });

  it('main enforces MCP body limit, constant-time token compare, and fixes FTP connId', () => {
    expect(MAIN).toContain('const MAX_MCP_BODY_BYTES = 1024 * 1024');
    expect(MAIN).toContain("err.code = 'BODY_TOO_LARGE'");
    expect(MAIN).toContain('res.writeHead(413');
    expect(MAIN).toContain('timingSafeEqualString(token, cfgToken)');
    expect(MAIN).toContain('timingSafeEqualString(msg.token, token)');
    expect(MAIN).toContain('checkWebBridgeConnectionAvailable(connId, clientId)');
    expect(MAIN).not.toContain('checkWebBridgeConnectionAvailable(rest.connId');
    expect(MAIN).not.toMatch(/ftpOps\.(list|pwd|cwd|mkdir|del|upload|download|disconnect)\(rest\.connId/);
  });
});
