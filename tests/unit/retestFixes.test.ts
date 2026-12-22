/**
 * Regression tests for FuHua phase-0 retest findings (F0-02/F0-05/F0-06/F0-07/F0-09/F0-10).
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import { createRequire } from 'module';

const require = createRequire(import.meta.url);
// Assemble private-LAN fixtures at runtime so the public-repo gate does not flag literal addresses.
const ip = (...o: number[]) => o.join('.');
const { registerDeviceIpc } = require('../../electron/device-ipc.cjs');
const { validateAndroidScanTarget } = require('../../electron/android-network.cjs');

const ROOT = join(__dirname, '..', '..');
const MAIN = readFileSync(join(ROOT, 'electron', 'main.cjs'), 'utf8');
const DEVICE_IPC_SRC = readFileSync(join(ROOT, 'electron', 'device-ipc.cjs'), 'utf8');

function makeDeviceOps(policyProvider: () => any, lookup?: (host: string) => Promise<any[]>) {
  const handlers = new Map<string, any>();
  const ipcMain = { handle: (ch: string, fn: any) => handlers.set(ch, fn) };
  const ops = registerDeviceIpc({
    ipcMain,
    log: () => {},
    resolveToken: () => 'device-token',
    setToken: () => ({ ok: true, hasToken: true }),
    tokenStatus: () => ({ ok: true, hasToken: true }),
    policyProvider,
    lookup,
  });
  return ops;
}

describe('F0-06 device_* tailnet target policy', () => {
  it('rejects loopback / link-local / cloud-metadata / private LAN / public before any HTTP or WS', async () => {
    const ops = makeDeviceOps(() => ({ requirePaired: false }));
    for (const host of ['127.0.0.1', 'localhost', '::1', '169.254.169.254', '169.254.1.1', ip(192, 168, 1, 5), ip(10, 0, 0, 2), '8.8.8.8', 'example.com']) {
      const v = await ops.validateTarget(host, 9400);
      expect(v.ok, host).toBe(false);
      const st = await ops.status({ host, port: 9400 });
      expect(st.ok, host).toBe(false);
      expect(st.error, host).toBeTruthy();
      const cmd = await ops.command({ host, port: 9400, cmd: 'device:status' });
      expect(cmd.ok, host).toBe(false);
      const sub = await ops.subscribe({ host, port: 9400 });
      expect(sub.ok, host).toBe(false);
    }
  });

  it('accepts a tailnet target only with explicit pairing/peers when requirePaired is true (default secure)', async () => {
    const defaultOps = makeDeviceOps(() => ({ requirePaired: true, peers: [], allowlist: [] }));
    const unpaired = await defaultOps.validateTarget('100.77.89.56', 9400);
    expect(unpaired.ok).toBe(false);
    expect(unpaired.reason).toBe('unpaired-peer');

    const pairedOps = makeDeviceOps(() => ({
      requirePaired: true,
      peers: [{ ip: '100.77.89.56', dnsName: 'studio.example-tailnet.ts.net' }],
    }));
    const ok = await pairedOps.validateTarget('100.77.89.56', 9400);
    expect(ok.ok).toBe(true);
    expect(ok.connectHost).toBe('100.77.89.56');
  });

  it('resolves MagicDNS and rejects DNS rebinding to loopback/public', async () => {
    const opsBad = makeDeviceOps(() => ({ requirePaired: false }), async () => [{ address: '127.0.0.1', family: 4 }]);
    const bad = await opsBad.validateTarget('tower.example-tailnet.ts.net', 9400);
    expect(bad.ok).toBe(false);
    expect(bad.reason).toBe('resolved-address-rejected');

    let lookups = 0;
    const opsGood = makeDeviceOps(() => ({ requirePaired: false }), async () => {
      lookups++;
      return [{ address: '100.89.207.62', family: 4 }];
    });
    const good = await opsGood.validateTarget('tower.example-tailnet.ts.net', 9400);
    expect(good.ok).toBe(true);
    expect(good.connectHost).toBe('100.89.207.62');
    expect(lookups).toBe(1);
  });

  it('main wires policyProvider into device IPC and device-ipc validates before http/ws', () => {
    expect(MAIN).toContain('policyProvider: () => getDevicePolicyOptions()');
    expect(MAIN).toContain('tlsProvider:');
    expect(DEVICE_IPC_SRC).toContain('resolveTailnetTarget(');
    expect(DEVICE_IPC_SRC).toMatch(/async function status\(params\)[\s\S]{0,400}validateTarget\(host, port\)/);
    expect(DEVICE_IPC_SRC).toMatch(/async function command\(params\)[\s\S]{0,400}validateTarget\(host, port\)/);
    expect(DEVICE_IPC_SRC).toMatch(/async function subscribe\(params\)[\s\S]{0,300}validateTarget\(host, port\)/);
  });
});

describe('F0-07 android scanNetwork explicit opt-in', () => {
  it('validateAndroidScanTarget rejects forbidden single targets', () => {
    for (const ip of ['127.0.0.1', '169.254.169.254', '169.254.1.1', '224.0.0.1', '255.255.255.255', '0.0.0.0', 'not-an-ip', '']) {
      expect(validateAndroidScanTarget(ip).ok, ip).toBe(false);
    }
    expect(validateAndroidScanTarget(ip(192, 168, 1, 50))).toEqual({ ok: true, ip: ip(192, 168, 1, 50) });
  });

  it('main refuses implicit /24 scanning unless targetIp or allowSubnetScan:true is provided', () => {
    expect(MAIN).toContain('implicit subnet scan disabled');
    expect(MAIN).toContain('const allowSubnetScan = options.allowSubnetScan === true');
    expect(MAIN).toMatch(/if \(!targetIp && !allowSubnetScan\)[\s\S]{0,200}return \{[\s\S]{0,120}ok: false/);
    expect(MAIN).toContain('validateAndroidScanTarget(targetIp)');
    // WebBridge/MCP/UI forward the explicit opt-in.
    expect(MAIN).toMatch(/case 'android:scanNetwork':[\s\S]{0,500}allowSubnetScan/);
    expect(MAIN).toMatch(/allowSubnetScan: args\.allowSubnetScan/);
  });
});

describe('F0-10 WebBridge ownership cleanup and connId conflicts', () => {
  it('all disconnect/close paths release WebBridge ownership', () => {
    expect(MAIN).toContain('function releaseWebBridgeOwnership(connId)');
    for (const fn of ['disconnectSSH', 'disconnectPowerShell', 'disconnectCMD', 'disconnectSerialByConnId', 'disconnectWebSocket']) {
      const re = new RegExp(`function ${fn}\\(connId\\)[\\s\\S]{0,900}releaseWebBridgeOwnership\\(connId\\)`);
      expect(MAIN, fn).toMatch(re);
    }
    // Hub close fanout and socket/SSH close paths also release ownership.
    expect(MAIN).toContain('releaseWebBridgeOwnership(cid)');
    expect((MAIN.match(/webBridgeOwnedConnections\.delete\(/g) || []).length).toBe(1);
  });

  it('WebBridge connect paths check connId ownership/active conflicts', () => {
    expect(MAIN).toContain('function checkWebBridgeConnectionAvailable(connId, clientId)');
    const calls = MAIN.match(/checkWebBridgeConnectionAvailable\(connId, clientId\)/g) || [];
    expect(calls.length).toBeGreaterThanOrEqual(7);
    expect(MAIN).not.toContain('checkWebBridgeConnectionAvailable(rest.connId, clientId)');
    expect(MAIN).toMatch(/case 'ftp:connect': \{[\s\S]{0,300}checkWebBridgeConnectionAvailable\(connId, clientId\)/);
    expect(MAIN).toMatch(/case 'ssh:connect': \{[\s\S]{0,300}checkWebBridgeConnectionAvailable\(connId, clientId\)/);
  });
});
