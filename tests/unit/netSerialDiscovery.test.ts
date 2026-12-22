/**
 * Tailnet network serial discovery/pairing + control-plane wiring
 * (phase 2 worker 1).
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import { createRequire } from 'module';

const require = createRequire(import.meta.url);
const { parseTailscaleStatus, discoverTailnetPeers } = require('../../electron/tailnet-discovery.cjs');
const { pairNetSerialTarget, unpairNetSerialTarget } = require('../../electron/net-serial-peers.cjs');
const policy = require('../../electron/control-policy.cjs');

const ROOT = join(__dirname, '..', '..');
const MAIN = readFileSync(join(ROOT, 'electron', 'main.cjs'), 'utf8');
const PRELOAD = readFileSync(join(ROOT, 'electron', 'preload.js'), 'utf8');
const WEBAPI = readFileSync(join(ROOT, 'src', 'ui', 'webAPI.ts'), 'utf8');

const HOST_A = '100.77.89.56';
const HOST_B = '100.89.207.62';

const STATUS_FIXTURE = {
  BackendState: 'Running',
  MagicDNSSuffix: 'tailf91629.ts.net',
  Self: {
    HostName: 'studio-host',
    DNSName: 'studio-host.tailf91629.ts.net.',
    TailscaleIPs: [HOST_A],
    Online: true,
    OS: 'macOS',
  },
  Peer: {
    'nodekey:1': {
      HostName: 'tower',
      DNSName: 'tower.tailf91629.ts.net.',
      TailscaleIPs: [HOST_B],
      Online: true,
      OS: 'linux',
      Tags: ['tag:serial'],
    },
    'nodekey:2': {
      HostName: 'offline-box',
      DNSName: 'offline-box.tailf91629.ts.net.',
      TailscaleIPs: ['100.64.0.9'],
      Online: false,
      OS: 'linux',
    },
    'nodekey:bad': {
      HostName: 'evil',
      DNSName: 'evil.example.com.',
      TailscaleIPs: ['8.8.8.8'],
      Online: true,
    },
  },
};

describe('tailnet discovery (manual + local tailscale status --json)', () => {
  it('parses peers, normalizes MagicDNS names and filters non-tailnet targets', () => {
    const r = parseTailscaleStatus(JSON.stringify(STATUS_FIXTURE));
    expect(r.ok).toBe(true);
    expect(r.backendState).toBe('Running');
    expect(r.running).toBe(true);
    expect(r.magicDnsSuffix).toBe('tailf91629.ts.net');
    expect(r.self.hostname).toBe('studio-host');
    expect(r.peers.length).toBe(2); // invalid "evil" peer dropped
    expect(r.peers[0]).toMatchObject({
      hostname: 'tower',
      dnsName: 'tower.tailf91629.ts.net',
      ips: [HOST_B],
      online: true,
      os: 'linux',
      tags: ['tag:serial'],
    });
    expect(r.peers[0].hosts).toContain('tower.tailf91629.ts.net');
    expect(r.peers[0].hosts).toContain(HOST_B);
    expect(r.peers[1].hostname).toBe('offline-box');
    expect(r.peers[1].online).toBe(false);
  });

  it('reports stopped backend state without inventing peers', () => {
    const r = parseTailscaleStatus({ BackendState: 'Stopped', Peer: {} });
    expect(r.ok).toBe(true);
    expect(r.running).toBe(false);
    expect(r.peers).toEqual([]);
  });

  it('fails closed on malformed JSON / invalid payloads', () => {
    expect(parseTailscaleStatus('{not json').ok).toBe(false);
    expect(parseTailscaleStatus('{not json').peers).toEqual([]);
    expect(parseTailscaleStatus('[]').ok).toBe(false);
    expect(parseTailscaleStatus(null).ok).toBe(false);
  });

  it('runs tailscale via execFile argv (no shell) and returns parsed peers', async () => {
    let called: any = null;
    const r = await discoverTailnetPeers({
      execFile: (cmd: string, args: string[], opts: any, cb: any) => {
        called = { cmd, args, opts };
        cb(null, JSON.stringify(STATUS_FIXTURE), '');
      },
    });
    expect(r.ok).toBe(true);
    expect(called.cmd).toBe('tailscale');
    expect(called.args).toEqual(['status', '--json']);
    expect(called.opts.timeout).toBeGreaterThan(0);
    expect(r.peers.length).toBe(2);
  });

  it('falls back to manual input when CLI is missing, times out or fails', async () => {
    const missing = await discoverTailnetPeers({
      execFile: (_c: string, _a: string[], _o: any, cb: any) => {
        const err: any = new Error('spawn tailscale ENOENT');
        err.code = 'ENOENT';
        cb(err, '', '');
      },
    });
    expect(missing).toMatchObject({ ok: false, reason: 'tailscale-unavailable', peers: [] });

    const timeout = await discoverTailnetPeers({
      execFile: (_c: string, _a: string[], _o: any, cb: any) => {
        const err: any = new Error('timeout');
        err.killed = true;
        cb(err, '', '');
      },
    });
    expect(timeout).toMatchObject({ ok: false, reason: 'tailscale-timeout', peers: [] });

    const badJson = await discoverTailnetPeers({
      execFile: (_c: string, _a: string[], _o: any, cb: any) => cb(null, 'not-json', ''),
    });
    expect(badJson.ok).toBe(false);
    expect(badJson.peers).toEqual([]);
  });
});

describe('net-serial peer pairing (manual MagicDNS / tailnet IP)', () => {
  it('pairs a tailnet IPv4 target and dedupes repeats', async () => {
    const first = await pairNetSerialTarget({ host: HOST_A, port: 9400 });
    expect(first.ok).toBe(true);
    expect(first.added).toBe(true);
    expect(first.peer).toEqual({ ip: HOST_A, port: 9400 });
    expect(first.peers).toEqual([{ ip: HOST_A, port: 9400 }]);

    const again = await pairNetSerialTarget({ host: HOST_A, port: 9400, peers: first.peers });
    expect(again.ok).toBe(true);
    expect(again.added).toBe(false);
    expect(again.peers.length).toBe(1);
  });

  it('pairs MagicDNS by resolving once and pins all tailnet addresses', async () => {
    let lookups = 0;
    const r = await pairNetSerialTarget({
      host: 'tower.tailf91629.ts.net',
      port: 9400,
      name: 'Tower Serial',
      lookup: async () => { lookups += 1; return [{ address: HOST_B, family: 4 }]; },
    });
    expect(r.ok).toBe(true);
    expect(lookups).toBe(1);
    expect(r.peer).toMatchObject({
      dnsName: 'tower.tailf91629.ts.net',
      ip: HOST_B,
      addresses: [HOST_B],
      port: 9400,
      name: 'Tower Serial',
    });
  });

  it('persists the pairing port (custom and default) and sanitizes invalid values', async () => {
    const custom = await pairNetSerialTarget({ host: HOST_A, port: 4001 });
    expect(custom.ok).toBe(true);
    expect(custom.peer).toEqual({ ip: HOST_A, port: 4001 });
    expect(custom.peers).toEqual([{ ip: HOST_A, port: 4001 }]);
    // Sanitizer keeps valid ports and drops invalid ones.
    const { sanitizePeerRecord } = require('../../electron/net-serial-peers.cjs');
    expect(sanitizePeerRecord({ ip: HOST_A, port: 9401 })).toEqual({ ip: HOST_A, port: 9401 });
    expect(sanitizePeerRecord({ ip: HOST_A, port: 0 })).toEqual({ ip: HOST_A });
    expect(sanitizePeerRecord({ ip: HOST_A, port: 70000 })).toEqual({ ip: HOST_A });
    expect(sanitizePeerRecord({ ip: HOST_A, port: 'abc' })).toEqual({ ip: HOST_A });
  });

  it('merges MagicDNS pairing onto an existing IP peer (both spellings paired)', async () => {
    const byIp = await pairNetSerialTarget({ host: HOST_B, port: 9400 });
    expect(byIp.peers).toEqual([{ ip: HOST_B, port: 9400 }]);
    const byName = await pairNetSerialTarget({
      host: 'tower.tailf91629.ts.net',
      port: 9400,
      peers: byIp.peers,
      lookup: async () => [{ address: HOST_B, family: 4 }],
    });
    expect(byName.ok).toBe(true);
    expect(byName.peers.length).toBe(1);
    expect(byName.peers[0]).toMatchObject({
      ip: HOST_B,
      dnsName: 'tower.tailf91629.ts.net',
      addresses: [HOST_B],
      port: 9400,
    });
  });

  it('rejects MagicDNS that resolves to a non-tailnet address', async () => {
    const r = await pairNetSerialTarget({
      host: 'tower.tailf91629.ts.net',
      port: 9400,
      lookup: async () => [{ address: '127.0.0.1', family: 4 }],
    });
    expect(r.ok).toBe(false);
    expect(r.reason).toBe('resolved-address-rejected');
  });

  it('rejects forbidden targets (loopback/link-local/metadata/public)', async () => {
    for (const host of ['127.0.0.1', 'localhost', '169.254.169.254', '8.8.8.8', 'example.com']) {
      const r = await pairNetSerialTarget({ host, port: 9400 });
      expect(r.ok, host).toBe(false);
    }
  });

  it('adds paired hosts to a non-empty allowlist only, and unpair removes them', async () => {
    const noList = await pairNetSerialTarget({ host: HOST_A, port: 9400, allowlist: [] });
    expect(noList.allowlist).toEqual([]);
    const withList = await pairNetSerialTarget({ host: HOST_A, port: 9400, allowlist: ['100.64.0.1'] });
    expect(withList.allowlist).toEqual(['100.64.0.1', HOST_A]);

    const removed = unpairNetSerialTarget({
      host: HOST_A,
      peers: withList.peers,
      allowlist: withList.allowlist,
    });
    expect(removed.ok).toBe(true);
    expect(removed.removed).toBe(true);
    expect(removed.peers).toEqual([]);
    expect(removed.allowlist).toEqual(['100.64.0.1']);
  });
});

describe('control-plane wiring and local-only trust ops', () => {
  it('netSerial pair/unpair/discover are local-only; list is read-only', () => {
    for (const action of ['netSerial:pair', 'netSerial:unpair', 'netSerial:discover']) {
      expect(policy.authorizeWebBridgeInvoke({ action, data: {}, clientId: 1 }).allowed, action).toBe(false);
      expect(policy.authorizeControlAction({ action, channel: 'tcp', remote: true }).allowed, action).toBe(false);
      expect(policy.authorizeControlAction({ action, channel: 'mcp' }).allowed, action).toBe(false);
      expect(policy.authorizeControlAction({ action, channel: 'tcp', remote: false }).allowed, action).toBe(true);
    }
    expect(policy.authorizeWebBridgeInvoke({ action: 'netSerial:list', data: {}, clientId: 1 }).allowed).toBe(true);
  });

  it('main.cjs wires Device Agent transport, structured status and tailnet pairing', () => {
    expect(MAIN).toContain('createAgentSerialTransport(');
    expect(MAIN).toContain("request.transport === 'tcp' || request.transport === 'agent'");
    expect(MAIN).toContain('resolveNetworkBaud(');
    expect(MAIN).toContain("case 'serial:status':");
    expect(MAIN).toContain("case 'netSerial:list':");
    expect(MAIN).toContain("case 'netSerial:pair':");
    expect(MAIN).toContain("case 'netSerial:unpair':");
    expect(MAIN).toContain("case 'netSerial:discover':");
    expect(MAIN).toContain("ipcMain.handle('serial:status'");
    expect(MAIN).toContain("ipcMain.handle('netSerial:pair'");
    expect(MAIN).toContain('onState: (cid, status, info)');
    expect(MAIN).toContain("webContents.send('serial:state:' + cid");
    expect(MAIN).toContain("sendToWebBridgeByConnId(cid, 'state', entry)");
    // Explicit disconnect publishes a terminal closed state event.
    expect(MAIN).toContain('function emitSerialStateClosed(');
    expect(MAIN).toContain("emitSerialStateClosed(connId, info)");
    expect(MAIN).toContain("mainWindow.webContents.send('serial:state:' + connId, entry)");
    expect(MAIN).toContain("sendToWebBridgeByConnId(connId, 'state', entry)");
    // serial:connect pre-validation failures carry a structured code.
    expect(MAIN).toMatch(/ipcMain\.handle\('serial:connect'[\s\S]{0,600}code: 'INVALID_REQUEST'/);
    expect(MAIN).toContain("code: request.code || 'INVALID_REQUEST'");
    // Token resolution goes through the OS keychain and is never logged/displayed.
    expect(MAIN).toContain('function resolveNetSerialAgentToken');
    expect(MAIN).toContain('getDeviceTokenResult()');
    expect(MAIN).toContain('resolveNetSerialAgentToken(request)');
    expect(MAIN).not.toMatch(/log\('Serial connect requested:'[^\n]*token/i);
    // MCP exposes agent transport and structured status.
    expect(MAIN).toContain("enum: ['local', 'tcp', 'agent']");
    expect(MAIN).toContain("name: 'serial_status'");
    expect(MAIN).toContain("case 'serial_status':");
    // P2-MED-04: all serial write entry points go through the awaitable helper
    // so network transport write failures reach IPC/Control/WebBridge/MCP.
    expect(MAIN).toContain('async function writeSerialData');
    expect(MAIN).toContain('info.port.writeAsync(payload)');
    expect((MAIN.match(/writeSerialData\(/g) || []).length).toBeGreaterThanOrEqual(5);
    expect(MAIN).not.toMatch(/port\.write\(encodeSerialOutbound/);
    // P2-BLK-01: status exposes both requested alias and Agent-reported device.
    expect(MAIN).toContain('requestedDevice: fields.requestedDevice || info.requestedDevice || null');
  });

  it('preload and webAPI expose status/state/pairing APIs (no UI component edits required)', () => {
    expect(PRELOAD).toContain("serialStatus: (connId) => ipcRenderer.invoke('serial:status'");
    expect(PRELOAD).toContain("onSerialState: (connId, callback)");
    expect(PRELOAD).toContain("ipcRenderer.invoke('netSerial:config:get'");
    expect(PRELOAD).toContain("ipcRenderer.invoke('netSerial:pair'");
    expect(PRELOAD).toContain("ipcRenderer.invoke('netSerial:unpair'");
    expect(PRELOAD).toContain("ipcRenderer.invoke('netSerial:discover'");
    expect(WEBAPI).toContain('async serialStatus(');
    expect(WEBAPI).toContain('onSerialState(connId: string');
    expect(WEBAPI).toContain("msg.type === 'state'");
    expect(WEBAPI).toContain("this.sendMessage('invoke', 'serial:status'");
    expect(WEBAPI).toContain("this.sendMessage('invoke', 'netSerial:list'");
  });
});
