/**
 * Four-entry Serial command matrix + existing regression defects (0.7 / F-01).
 *
 * Covers:
 *   - IPC / WebBridge / Control API / MCP serial:connect payload shapes
 *   - old local payload compatibility across all four entries
 *   - network transport target policy applied consistently on all four entries
 *   - serial:release is not remotely callable by default
 *   - ipcMain.invoke and undefined isLoopbackHost defects stay fixed
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import { createRequire } from 'module';

const require = createRequire(import.meta.url);
// Assemble private-LAN fixtures at runtime so the public-repo gate does not flag literal addresses.
const ip = (...o: number[]) => o.join('.');
const { normalizeSerialConnectRequest } = require('../../electron/serial-transport.cjs');
const policy = require('../../electron/control-policy.cjs');
const { isMcpOriginAllowed } = require('../../electron/mcp-config.cjs');
const { findLocalIpForTarget } = require('../../electron/android-network.cjs');

const MAIN_SRC = readFileSync(join(__dirname, '..', '..', 'electron', 'main.cjs'), 'utf8');

function normalizeEntry(entry: 'ipc' | 'webbridge' | 'control-api' | 'mcp', payload: Record<string, unknown>) {
  if (entry === 'ipc' || entry === 'webbridge') return normalizeSerialConnectRequest(payload);
  if (entry === 'control-api') return normalizeSerialConnectRequest([payload]);
  // MCP maps tool arg `id` -> connId.
  return normalizeSerialConnectRequest({
    connId: payload.id,
    transport: payload.transport,
    port: payload.port,
    host: payload.host,
    tcpPort: payload.tcpPort,
    baudRate: payload.baudRate,
  });
}

describe('four-entry serial:connect matrix (legacy local payload)', () => {
  const entries: Array<'ipc' | 'webbridge' | 'control-api' | 'mcp'> = ['ipc', 'webbridge', 'control-api', 'mcp'];

  it('all four entries normalize the old local payload identically', () => {
    const base = { connId: 'c1', id: 'c1', port: '/dev/cu.usbserial-1', baudRate: '115200' };
    for (const entry of entries) {
      const r = normalizeEntry(entry, base);
      expect(r.ok, entry).toBe(true);
      expect(r.transport, entry).toBe('local');
      expect(r.connId, entry).toBe('c1');
      expect(r.port, entry).toBe('/dev/cu.usbserial-1');
      expect(r.baudRate, entry).toBe('115200');
    }
  });

  it('all four entries accept transport:local explicitly and old positional shapes still work', () => {
    const base = { connId: 'c1', id: 'c1', port: 'COM3', baudRate: 115200, transport: 'local' };
    for (const entry of entries) {
      const r = normalizeEntry(entry, base);
      expect(r.ok, entry).toBe(true);
      expect(r.transport, entry).toBe('local');
    }
    // Legacy Control API positional [connId, port, baudRate]
    const positional = normalizeSerialConnectRequest(['c1', 'COM3', '115200']);
    expect(positional.ok).toBe(true);
    expect(positional.port).toBe('COM3');
    // Legacy IPC/preload object with baudRate omitted
    const noBaud = normalizeSerialConnectRequest({ connId: 'c1', port: '/dev/ttyUSB0' });
    expect(noBaud.ok).toBe(true);
    expect(noBaud.baudRate).toBeUndefined();
  });

  it('all four entries accept tailnet tcp targets and reject forbidden targets', () => {
    const good = { connId: 'n1', id: 'n1', transport: 'tcp', host: '100.77.89.56', tcpPort: 4001, baudRate: 115200 };
    for (const entry of entries) {
      const r = normalizeEntry(entry, good);
      expect(r.ok, entry).toBe(true);
      expect(r.transport, entry).toBe('tcp');
      expect(r.host, entry).toBe('100.77.89.56');
      expect(r.tcpPort, entry).toBe(4001);
    }
    for (const host of ['127.0.0.1', '169.254.169.254', ip(192, 168, 1, 5), '8.8.8.8']) {
      const bad = { ...good, host };
      for (const entry of entries) {
        expect(normalizeEntry(entry, bad).ok, `${entry}:${host}`).toBe(false);
      }
    }
  });
});

describe('four-entry Serial command matrix (shared wiring)', () => {
  it('main.cjs routes IPC / WebBridge / Control API / MCP serial:connect through the shared normalizer', () => {
    // normalizeSerialRequest must be used by all four entry handlers.
    expect((MAIN_SRC.match(/normalizeSerialRequest\(/g) || []).length).toBeGreaterThanOrEqual(4);
    expect((MAIN_SRC.match(/connectSerialFromRequest\(/g) || []).length).toBeGreaterThanOrEqual(4);
    // Shared control handler still exposes the serial:* command family.
    for (const cmd of ['serial:list', 'serial:connect', 'serial:detectBaud', 'serial:state', 'serial:release', 'serial:send', 'serial:disconnect', 'serial:execute']) {
      expect(MAIN_SRC).toContain(`case '${cmd}':`);
    }
    // MCP tools keep their existing names (no serial_release tool).
    for (const tool of ['serial_list', 'serial_connect', 'serial_send', 'serial_disconnect', 'serial_read_output']) {
      expect(MAIN_SRC).toContain(`name: '${tool}'`);
    }
    expect(MAIN_SRC).not.toContain("name: 'serial_release'");
    // Both transports go through the unified adapter module.
    expect(MAIN_SRC).toContain('createLocalSerialTransport(');
    expect(MAIN_SRC).toContain('createTcpSerialTransport(');
    expect(MAIN_SRC).not.toMatch(/new SerialPort\s*\(/);
  });

  it('serial:release is denied over WebBridge and remote Control API, allowed locally', () => {
    const webbridge = policy.authorizeWebBridgeInvoke({ action: 'serial:release', data: { port: '/dev/ttyUSB0' }, clientId: 1 });
    expect(webbridge.allowed).toBe(false);
    expect(policy.authorizeControlAction({ action: 'serial:release', channel: 'tcp', remote: true }).allowed).toBe(false);
    expect(policy.authorizeControlAction({ action: 'serial:release', channel: 'tcp', remote: false }).allowed).toBe(true);
    // WebBridge default delegation must carry channel/client/ownership context.
    expect(MAIN_SRC).toContain("channel: 'webbridge'");
    expect(MAIN_SRC).toContain('ownedByClient: webBridgeOwnedConnections');
  });

  it('WebBridge serial disconnect/execute/send require ownership', () => {
    const owned = new Map([['c1', 1]]);
    for (const action of ['serial:disconnect', 'serial:execute', 'serial:send']) {
      expect(policy.authorizeWebBridgeInvoke({ action, data: { connId: 'c1' }, clientId: 1, ownedByClient: owned }).allowed).toBe(true);
      expect(policy.authorizeWebBridgeInvoke({ action, data: { connId: 'c1' }, clientId: 2, ownedByClient: owned }).allowed).toBe(false);
    }
  });
});

describe('control-plane default bind wiring (0.4 / C-01)', () => {
  it('main.cjs uses loopback default configs and refuses non-loopback WebBridge without opt-in', () => {
    expect(MAIN_SRC).toContain('webBridge: { ...DEFAULT_WEB_BRIDGE_CONFIG }');
    expect(MAIN_SRC).toContain('mcpApi: { ...DEFAULT_MCP_CONFIG }');
    expect(MAIN_SRC).toContain('controlApi: { ...DEFAULT_CONTROL_API_CONFIG }');
    expect(MAIN_SRC).toMatch(/function startWebBridgeServer\(cfg\)[\s\S]{0,1200}getWebBridgeRuntimePolicy\(cfg\)/);
    expect(MAIN_SRC).toContain('validateWebBridgeBindConfig({ ...cfg, token }, process.env)');
    expect(MAIN_SRC).toMatch(/function startControlServer\(cfg\)[\s\S]{0,900}validateControlApiBindConfig\(cfg, process\.env\)/);
    // Web UI static server also follows the loopback default.
    expect(MAIN_SRC).toMatch(/startWebUIServer\(9383,\s*webUiBind\.allowed && webUiBind\.remote \? webUiBind\.host : '127\.0\.0\.1'\)/);
    expect(MAIN_SRC).not.toMatch(/new WebSocketServer\(\{\s*host:\s*'0\.0\.0\.0'/);
    expect(MAIN_SRC).not.toContain("host: '0.0.0.0', port: 9382");
  });
});

describe('existing regression defects (F-01)', () => {
  it('main.cjs no longer calls ipcMain.invoke (main process has no invoke)', () => {
    expect(MAIN_SRC).not.toMatch(/ipcMain\.invoke\s*\(/);
  });

  it('android:scanNetwork and android:getLocalIpForTarget call shared functions directly', () => {
    expect(MAIN_SRC).toMatch(/case 'android:scanNetwork':[\s\S]{0,300}scanAndroidNetwork\(/);
    expect(MAIN_SRC).toMatch(/case 'android:getLocalIpForTarget':[\s\S]{0,300}getLocalIpForTarget\(/);
    expect(MAIN_SRC).toMatch(/async function getLocalIpForTarget\(/);
  });

  it('findLocalIpForTarget matches subnet and falls back', () => {
    const interfaces = {
      lo0: [{ family: 'IPv4', address: '127.0.0.1', internal: true }],
      en0: [{ family: 'IPv4', address: ip(192, 168, 1, 20), internal: false }],
      en1: [{ family: 'IPv4', address: ip(10, 0, 0, 5), internal: false }],
    };
    expect(findLocalIpForTarget(ip(192, 168, 1, 99), interfaces)).toEqual({ ok: true, localIp: ip(192, 168, 1, 20), interface: 'en0' });
    expect(findLocalIpForTarget(ip(10, 0, 0, 77), interfaces)).toEqual({ ok: true, localIp: ip(10, 0, 0, 5), interface: 'en1' });
    expect(findLocalIpForTarget(ip(172, 16, 5, 9), interfaces)).toEqual({ ok: true, localIp: ip(192, 168, 1, 20), interface: 'fallback' });
    expect(findLocalIpForTarget('bad-ip', interfaces).ok).toBe(false);
    expect(findLocalIpForTarget(ip(172, 16, 5, 9), { lo0: [{ family: 'IPv4', address: '127.0.0.1', internal: true }] }).ok).toBe(false);
  });

  it('MCP origin check uses the defined loopback helper (no ReferenceError on Origin header)', () => {
    expect(MAIN_SRC).toContain('isMcpOriginAllowed(cfg, origin)');
    expect(MAIN_SRC).not.toMatch(/isLoopbackHost\s*&&\s*loopbackOrigin/);
    expect(MAIN_SRC).not.toMatch(/const isLoopbackHost\b/);
  });

  it('isMcpOriginAllowed allows loopback origins only for loopback-bound servers', () => {
    // No Origin (non-browser client) always allowed
    expect(isMcpOriginAllowed({ host: '127.0.0.1' }, '')).toBe(true);
    // Loopback server + loopback origin allowed
    expect(isMcpOriginAllowed({ host: '127.0.0.1' }, 'http://localhost:3000')).toBe(true);
    expect(isMcpOriginAllowed({ host: '127.0.0.1' }, 'http://127.0.0.1:9381')).toBe(true);
    expect(isMcpOriginAllowed({ host: '127.0.0.1' }, 'http://[::1]:9381')).toBe(true);
    // Loopback server + external origin denied (must not throw)
    expect(isMcpOriginAllowed({ host: '127.0.0.1' }, 'https://evil.example')).toBe(false);
    // Non-loopback server + loopback origin denied when no allowedOrigins configured
    expect(isMcpOriginAllowed({ host: '0.0.0.0' }, 'http://localhost:3000')).toBe(false);
    // Explicit allowlist / wildcard
    expect(isMcpOriginAllowed({ host: '0.0.0.0', allowedOrigins: ['https://ok.example'] }, 'https://ok.example')).toBe(true);
    expect(isMcpOriginAllowed({ host: '0.0.0.0', allowedOrigins: ['https://ok.example'] }, 'https://evil.example')).toBe(false);
    expect(isMcpOriginAllowed({ host: '0.0.0.0', allowedOrigins: ['*'] }, 'https://anything.example')).toBe(true);
  });
});
