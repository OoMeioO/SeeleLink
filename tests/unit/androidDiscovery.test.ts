/**
 * Android LAN/mDNS discovery regression tests.
 *
 * Covers the reported "Android 一直没有设备 / 自动发现没反应" defects:
 *  - automatic UI scan used to send allowSubnetScan:false and silently fail;
 *  - modern Android 11+ Wireless Debugging (_adb-tls-connect._tcp, random port)
 *    was never discovered because only TCP 5555 was scanned;
 *  - macOS utun/VPN/link-local interfaces were scanned and netmask ignored;
 *  - unauthorized/offline devices were mislabeled connected because `device:`
 *    in `adb devices -l` is a product codename, not the adb state.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import fs from 'fs';
import net from 'net';
import path from 'path';
import { createRequire } from 'module';

const require = createRequire(import.meta.url);
const ROOT = path.resolve(__dirname, '..', '..');
const {
  planAndroidScanTargets,
  parseAdbMdnsServices,
  scanAndroidNetworkCore,
  probeTcpPort,
  isPrivateLanIPv4,
  netmaskToPrefix,
  validateAndroidScanTarget,
} = require('../../electron/android-network.cjs');

type AdbReply = { err?: Error | null; stdout?: string; stderr?: string };

function fakeAdb(handler: (args: string[]) => AdbReply) {
  const calls: string[][] = [];
  const execFile = (file: string, args: string[], _opts: any, cb: any) => {
    calls.push([file, ...args]);
    const r = handler(args) || {};
    process.nextTick(() => cb(r.err || null, r.stdout || '', r.stderr || ''));
  };
  return { execFile, calls };
}

const IFACES = {
  lo0: [{ address: '127.0.0.1', netmask: '255.0.0.0', family: 'IPv4', internal: true }],
  en0: [{ address: '192.168.1.10', netmask: '255.255.255.0', family: 'IPv4', internal: false }],
  utun3: [{ address: '100.64.0.5', netmask: '255.255.255.0', family: 'IPv4', internal: false }],
  awdl0: [{ address: '169.254.1.2', netmask: '255.255.0.0', family: 'IPv4', internal: false }],
};

function makeFakeStoreEnv(overrides: any = {}) {
  const store: Record<string, string> = {};
  const calls: any = { scanNetwork: [], adb: [] };
  const api: any = {
    execAdb: async (args: string[]) => {
      calls.adb.push(args);
      if (overrides.execAdb) return overrides.execAdb(args);
      return { ok: true, stdout: 'List of devices attached\n', stderr: '', code: 0 };
    },
    androidGetLocalIp: async () => {
      if (overrides.getLocalIp) return overrides.getLocalIp();
      return { ok: true, ips: [{ name: 'en0', ip: '192.168.1.10', netmask: '255.255.255.0', mac: '00:00:00:00:00:00' }] };
    },
    androidScanNetwork: async (opts: any) => {
      calls.scanNetwork.push(opts);
      if (overrides.scanNetwork) return overrides.scanNetwork(opts);
      return { ok: true, devices: [], scanned: 254 };
    },
  };
  vi.stubGlobal('localStorage', {
    getItem: (k: string) => (k in store ? store[k] : null),
    setItem: (k: string, v: string) => { store[k] = String(v); },
    removeItem: (k: string) => { delete store[k]; },
  });
  vi.stubGlobal('window', { electronAPI: api });
  return { calls, store };
}

describe('planAndroidScanTargets', () => {
  it('requires explicit opt-in when no targetIp is provided', () => {
    const r = planAndroidScanTargets(IFACES, {});
    expect(r.ok).toBe(false);
    expect(r.error).toContain('implicit subnet scan disabled');
    expect(r.targets).toEqual([]);
  });

  it('keeps explicit single-target scans validated and bounded', () => {
    expect(planAndroidScanTargets(IFACES, { targetIp: '192.168.1.50' }).targets).toEqual(['192.168.1.50']);
    expect(planAndroidScanTargets(IFACES, { targetIp: '127.0.0.1' }).ok).toBe(false);
    expect(validateAndroidScanTarget('192.168.1.50').ok).toBe(true);
  });

  it('scans only private LAN interfaces (skips tailscale utun/link-local/loopback)', () => {
    const r = planAndroidScanTargets(IFACES, { allowSubnetScan: true });
    expect(r.ok).toBe(true);
    expect(r.targets).toHaveLength(254);
    expect(r.targets[0]).toBe('192.168.1.1');
    expect(r.targets[r.targets.length - 1]).toBe('192.168.1.254');
    expect(r.targets).not.toContain('100.64.0.5');
    expect(r.targets).not.toContain('169.254.1.2');
    expect(r.interfaces.map((i: any) => i.name)).toEqual(['en0']);
  });

  it('respects a /25 netmask instead of blindly scanning the whole /24', () => {
    const ifaces = {
      en0: [{ address: '192.168.1.130', netmask: '255.255.255.128', family: 'IPv4', internal: false }],
    };
    const r = planAndroidScanTargets(ifaces, { allowSubnetScan: true });
    expect(r.ok).toBe(true);
    expect(r.targets[0]).toBe('192.168.1.129');
    expect(r.targets[r.targets.length - 1]).toBe('192.168.1.254');
    expect(r.targets).toHaveLength(126);
    expect(netmaskToPrefix('255.255.255.128')).toBe(25);
  });

  it('caps a large /16 LAN to the /24 around the local address', () => {
    const ifaces = {
      en0: [{ address: '10.0.5.10', netmask: '255.255.0.0', family: 'IPv4', internal: false }],
    };
    const r = planAndroidScanTargets(ifaces, { allowSubnetScan: true });
    expect(r.ok).toBe(true);
    expect(r.targets).toHaveLength(254);
    expect(r.targets[0]).toBe('10.0.5.1');
    expect(r.targets[r.targets.length - 1]).toBe('10.0.5.254');
  });

  it('fails clearly when only VPN/loopback interfaces exist', () => {
    const r = planAndroidScanTargets({
      lo0: [{ address: '127.0.0.1', netmask: '255.0.0.0', family: 'IPv4', internal: true }],
      utun3: [{ address: '10.8.0.2', netmask: '255.255.255.0', family: 'IPv4', internal: false }],
    }, { allowSubnetScan: true });
    expect(r.ok).toBe(false);
    expect(r.error).toContain('No private LAN IPv4 interface');
  });

  it('classifies private LAN addresses', () => {
    expect(isPrivateLanIPv4('192.168.1.1')).toBe(true);
    expect(isPrivateLanIPv4('10.1.2.3')).toBe(true);
    expect(isPrivateLanIPv4('172.16.0.1')).toBe(true);
    expect(isPrivateLanIPv4('172.32.0.1')).toBe(false);
    expect(isPrivateLanIPv4('100.64.0.1')).toBe(false);
    expect(isPrivateLanIPv4('8.8.8.8')).toBe(false);
  });
});

describe('parseAdbMdnsServices', () => {
  it('parses standard adb mdns services output for _adb-tls-connect._tcp', () => {
    const out = [
      'List of discovered mdns services',
      'adb-R58M-abc123\t_adb-tls-connect._tcp\t192.168.1.50:41235',
      'adb-R58M-pair\t_adb-tls-pairing._tcp\t192.168.1.50:37000',
      'adb-OTHER._adb-tls-connect._tcp\t192.168.1.51:38000',
      'adb-DOT\t_adb-tls-connect._tcp.\t192.168.1.52:39000',
    ].join('\n');
    expect(parseAdbMdnsServices(out)).toEqual([
      { id: '192.168.1.50:41235', ip: '192.168.1.50', port: 41235 },
      { id: '192.168.1.51:38000', ip: '192.168.1.51', port: 38000 },
      { id: '192.168.1.52:39000', ip: '192.168.1.52', port: 39000 },
    ]);
  });

  it('parses legacy _adb._tcp services (adb tcpip 5555, e.g. Android TV)', () => {
    const out = [
      'List of discovered mdns services',
      'adb-8087B351874408009038\t_adb._tcp\t192.168.137.87:5555',
      'adb-pair\t_adb-tls-pairing._tcp\t192.168.137.88:37000',
    ].join('\n');
    expect(parseAdbMdnsServices(out)).toEqual([
      { id: '192.168.137.87:5555', ip: '192.168.137.87', port: 5555 },
    ]);
  });

  it('rejects loopback/link-local/public and malformed endpoints', () => {
    const out = [
      'List of discovered mdns services',
      'bad1\t_adb-tls-connect._tcp\t127.0.0.1:5555',
      'bad2\t_adb-tls-connect._tcp\t169.254.1.2:5555',
      'bad3\t_adb-tls-connect._tcp\t8.8.8.8:5555',
      'bad4\t_adb-tls-connect._tcp\tnot-an-ip',
      'bad5\t_adb-tls-connect._tcp\t192.168.1.50:99999',
    ].join('\n');
    expect(parseAdbMdnsServices(out)).toEqual([]);
  });
});

describe('scanAndroidNetworkCore', () => {
  const baseOptions = (overrides: any = {}) => ({
    allowSubnetScan: true,
    interfaces: IFACES,
    adbPath: 'adb',
    timeout: 500,
    ...overrides,
  });

  it('discovers legacy TCP 5555 devices and pulls getprop metadata', async () => {
    const adb = fakeAdb((args) => {
      if (args[0] === 'connect') return { stdout: `connected to ${args[1]}\n` };
      if (args[0] === '-s' && args[2] === 'get-state') return { stdout: 'device\n' };
      if (args[0] === '-s' && args.includes('getprop')) {
        const key = args[args.length - 1];
        const map: Record<string, string> = {
          'ro.product.model': 'Pixel 8\n',
          'ro.product.manufacturer': 'Google\n',
          'ro.build.version.release': '14\n',
        };
        return { stdout: map[key] || '\n' };
      }
      if (args[0] === 'mdns') return { stdout: 'List of discovered mdns services\n' };
      return {};
    });
    const probed: string[] = [];
    const r = await scanAndroidNetworkCore(baseOptions({
      execFile: adb.execFile,
      probeTcpPort: async (ip: string) => {
        probed.push(ip);
        return { open: ip === '192.168.1.50', timedOut: false };
      },
    }));
    expect(r.ok).toBe(true);
    expect(r.scanned).toBe(254);
    expect(probed).toHaveLength(254);
    expect(r.openPorts).toBe(1);
    expect(r.devices).toHaveLength(1);
    expect(r.devices[0]).toMatchObject({
      id: '192.168.1.50:5555',
      ip: '192.168.1.50',
      port: 5555,
      status: 'discovered',
      model: 'Pixel 8',
      manufacturer: 'Google',
      version: '14',
      source: 'tcp',
    });
    expect(adb.calls.some((c) => c[1] === 'connect' && c[2] === '192.168.1.50:5555')).toBe(true);
  });

  it('discovers Android 11+ wireless debugging devices via adb mdns services', async () => {
    const adb = fakeAdb((args) => {
      if (args[0] === 'mdns') {
        return { stdout: 'List of discovered mdns services\nadb-MOCK\t_adb-tls-connect._tcp\t192.168.1.60:41234\n' };
      }
      if (args[0] === 'connect') return { stdout: `connected to ${args[1]}\n` };
      if (args[0] === '-s' && args[2] === 'get-state') return { stdout: 'device\n' };
      if (args[0] === '-s' && args.includes('getprop')) {
        return { stdout: args[args.length - 1] === 'ro.product.model' ? 'TV Box\n' : 'Acme\n' };
      }
      return {};
    });
    const r = await scanAndroidNetworkCore(baseOptions({
      execFile: adb.execFile,
      probeTcpPort: async () => ({ open: false, timedOut: false }),
    }));
    expect(r.ok).toBe(true);
    expect(r.openPorts).toBe(0);
    expect(r.mdnsServices).toBe(1);
    expect(r.devices).toHaveLength(1);
    expect(r.devices[0]).toMatchObject({
      id: '192.168.1.60:41234',
      ip: '192.168.1.60',
      port: 41234,
      status: 'discovered',
      model: 'TV Box',
      source: 'mdns',
    });
    expect(adb.calls.some((c) => c[1] === 'connect' && c[2] === '192.168.1.60:41234')).toBe(true);
  });

  it('reports unauthorized devices instead of pretending they are connected', async () => {
    const adb = fakeAdb((args) => {
      if (args[0] === 'connect') return { stdout: 'connected to 192.168.1.50:5555\n' };
      if (args[0] === '-s' && args[2] === 'get-state') {
        return { err: new Error('exit 1'), stderr: 'error: device unauthorized.\n' };
      }
      if (args[0] === 'mdns') return { stdout: 'List of discovered mdns services\n' };
      return {};
    });
    const r = await scanAndroidNetworkCore(baseOptions({
      execFile: adb.execFile,
      probeTcpPort: async (ip: string) => ({ open: ip === '192.168.1.50', timedOut: false }),
    }));
    expect(r.devices).toHaveLength(1);
    expect(r.devices[0].status).toBe('unauthorized');
    expect(r.devices[0].error).toContain('未授权');
    expect(adb.calls.some((c) => c.includes('getprop'))).toBe(false);
  });

  it('skips failed adb connect results', async () => {
    const adb = fakeAdb((args) => {
      if (args[0] === 'connect') return { err: new Error('exit 1'), stderr: `failed to connect to '${args[1]}'\n` };
      if (args[0] === 'mdns') return { stdout: 'List of discovered mdns services\n' };
      return {};
    });
    const r = await scanAndroidNetworkCore(baseOptions({
      execFile: adb.execFile,
      probeTcpPort: async (ip: string) => ({ open: ip === '192.168.1.50', timedOut: false }),
    }));
    expect(r.ok).toBe(true);
    expect(r.devices).toEqual([]);
  });

  it('returns a macOS Local Network permission hint when most probes time out', async () => {
    const adb = fakeAdb((args) => {
      if (args[0] === 'mdns') return { stdout: 'List of discovered mdns services\n' };
      return {};
    });
    const r = await scanAndroidNetworkCore(baseOptions({
      execFile: adb.execFile,
      probeTcpPort: async () => ({ open: false, timedOut: true }),
    }));
    expect(r.ok).toBe(true);
    expect(r.devices).toEqual([]);
    expect(r.hint).toContain('本地网络');
    expect(r.timeouts).toBe(254);
  });

  it('keeps explicit targetIp single-target and skips mDNS', async () => {
    const adb = fakeAdb((args) => {
      if (args[0] === 'connect') return { stdout: `connected to ${args[1]}\n` };
      if (args[0] === '-s' && args[2] === 'get-state') return { stdout: 'device\n' };
      if (args[0] === '-s' && args.includes('getprop')) return { stdout: 'Pixel\n' };
      return {};
    });
    const probed: string[] = [];
    const r = await scanAndroidNetworkCore(baseOptions({
      targetIp: '192.168.1.50',
      allowSubnetScan: false,
      execFile: adb.execFile,
      probeTcpPort: async (ip: string) => {
        probed.push(ip);
        return { open: true, timedOut: false };
      },
    }));
    expect(probed).toEqual(['192.168.1.50']);
    expect(r.scanned).toBe(1);
    expect(r.devices).toHaveLength(1);
    expect(adb.calls.some((c) => c.includes('mdns'))).toBe(false);
  });

  it('treats old adb without mdns support as non-fatal', async () => {
    const adb = fakeAdb((args) => {
      if (args[0] === 'mdns') return { err: new Error('unknown command'), stderr: 'unknown command mdns\n' };
      if (args[0] === 'connect') return { stdout: `connected to ${args[1]}\n` };
      if (args[0] === '-s' && args[2] === 'get-state') return { stdout: 'device\n' };
      if (args[0] === '-s' && args.includes('getprop')) return { stdout: 'Pixel\n' };
      return {};
    });
    const r = await scanAndroidNetworkCore(baseOptions({
      execFile: adb.execFile,
      probeTcpPort: async (ip: string) => ({ open: ip === '192.168.1.50', timedOut: false }),
    }));
    expect(r.ok).toBe(true);
    expect(r.devices).toHaveLength(1);
  });
});

describe('probeTcpPort', () => {
  it('detects an open loopback port and a closed one', async () => {
    const server = net.createServer((s) => s.end());
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    const port = (server.address() as net.AddressInfo).port;
    const open = await probeTcpPort('127.0.0.1', port, 800);
    expect(open.open).toBe(true);
    await new Promise<void>((resolve) => server.close(() => resolve()));
    const closed = await probeTcpPort('127.0.0.1', port, 800);
    expect(closed.open).toBe(false);
  });
});

describe('androidStore discovery', () => {
  beforeEach(() => {
    vi.resetModules();
  });

  it('parses adb devices -l state from column 2, not the product device: codename', async () => {
    makeFakeStoreEnv();
    const { parseAdbDevicesOutput } = await import('../../src/ui/store/androidStore');
    const out = [
      'List of devices attached',
      'MOCK123\tdevice product:mock model:Pixel_8 device:mock usb:1-1 transport_id:1',
      '192.168.1.50:5555\tdevice product:tv model:Test_TV device:pig transport_id:2',
      '192.168.1.51:5555\tunauthorized',
      '192.168.1.52:5555\toffline',
      'ABC\tdevice product:x model:Codename_Trap device:offline transport_id:3',
    ].join('\n');
    const devices = parseAdbDevicesOutput(out);
    expect(devices).toHaveLength(5);
    expect(devices[0]).toMatchObject({ id: 'MOCK123', type: 'usb', status: 'connected', model: 'Pixel 8', product: 'mock', serial: '1-1' });
    expect(devices[1]).toMatchObject({ id: '192.168.1.50:5555', type: 'network', status: 'connected', ip: '192.168.1.50', port: 5555, model: 'Test TV' });
    expect(devices[2].status).toBe('unauthorized');
    expect(devices[3].status).toBe('disconnected');
    // `device:offline` is the product codename; state column is still `device`.
    expect(devices[4].status).toBe('connected');
  });

  it('automatic refreshDevices opts into subnet scan and discovers LAN devices', async () => {
    const env = makeFakeStoreEnv({
      execAdb: async (args: string[]) => {
        if (args[0] === 'devices') {
          return { ok: true, stdout: 'List of devices attached\nMOCK123\tdevice product:mock model:Pixel_8 device:mock\n', stderr: '', code: 0 };
        }
        return { ok: true, stdout: '', stderr: '', code: 0 };
      },
      scanNetwork: async () => ({
        ok: true,
        devices: [{ id: '192.168.1.50:5555', ip: '192.168.1.50', port: 5555, type: 'network', status: 'discovered', model: 'Pixel 8' }],
        scanned: 254,
      }),
    });
    const { useAndroidStore } = await import('../../src/ui/store/androidStore');
    await useAndroidStore.getState().refreshDevices(true);

    expect(env.calls.scanNetwork).toHaveLength(1);
    expect(env.calls.scanNetwork[0]).toMatchObject({ allowSubnetScan: true });
    const s = useAndroidStore.getState();
    expect(s.usbDevices.map(d => d.id)).toEqual(['MOCK123']);
    expect(s.lanDiscoveredDevices).toHaveLength(1);
    expect(s.lanDiscoveredDevices[0]).toMatchObject({ id: '192.168.1.50:5555', status: 'discovered', model: 'Pixel 8' });
    expect(s.discoveryNote).toContain('发现 1 台Android设备');
    expect(s.error).toBe('');
  });

  it('quiet auto-scan failures surface a discoveryNote instead of being swallowed', async () => {
    makeFakeStoreEnv({
      scanNetwork: async () => ({ ok: false, error: 'No private LAN IPv4 interface found (Wi-Fi/Ethernet)', devices: [], scanned: 0 }),
    });
    const { useAndroidStore } = await import('../../src/ui/store/androidStore');
    await useAndroidStore.getState().backgroundScan();
    const s = useAndroidStore.getState();
    expect(s.error).toBe('');
    expect(s.discoveryNote).toContain('No private LAN IPv4 interface');
    expect(s.lanDiscoveredDevices).toEqual([]);
  });

  it('manual handleLanDiscovery opts into subnet scan and reports progress/hint', async () => {
    const env = makeFakeStoreEnv({
      scanNetwork: async () => ({ ok: true, devices: [], scanned: 254, hint: '局域网探测全部超时：请检查本地网络权限' }),
    });
    const { useAndroidStore } = await import('../../src/ui/store/androidStore');
    await useAndroidStore.getState().handleLanDiscovery();
    const s = useAndroidStore.getState();
    expect(env.calls.scanNetwork[0]).toMatchObject({ allowSubnetScan: true });
    expect(s.lanScanning).toBe(false);
    expect(s.lanScanProgress).toContain('未发现Android设备');
    expect(s.discoveryNote).toContain('本地网络权限');
  });

  it('autoScan defaults on and toggleAutoScan persists the preference', async () => {
    const env = makeFakeStoreEnv();
    const { useAndroidStore } = await import('../../src/ui/store/androidStore');
    expect(useAndroidStore.getState().autoScan).toBe(true);
    useAndroidStore.getState().toggleAutoScan(false);
    expect(useAndroidStore.getState().autoScan).toBe(false);
    expect(env.store['seelelink-adb-autoscan']).toBe('0');
    useAndroidStore.getState().toggleAutoScan(true);
    expect(env.store['seelelink-adb-autoscan']).toBe('1');
  });

  it('connect rejects an unauthorized network device with a clear message', async () => {
    makeFakeStoreEnv({
      execAdb: async (args: string[]) => {
        if (args[0] === 'connect') return { ok: true, stdout: 'connected to 192.168.1.50:5555\n', stderr: '', code: 0 };
        if (args[0] === 'devices') {
          return { ok: true, stdout: 'List of devices attached\n192.168.1.50:5555\tunauthorized\n', stderr: '', code: 0 };
        }
        return { ok: true, stdout: '', stderr: '', code: 0 };
      },
    });
    const { useAndroidStore } = await import('../../src/ui/store/androidStore');
    await useAndroidStore.getState().connect({
      id: '192.168.1.50:5555',
      type: 'network',
      ip: '192.168.1.50',
      port: 5555,
      status: 'discovered',
    });
    const s = useAndroidStore.getState();
    expect(s.tabs).toHaveLength(0);
    expect(s.error).toContain('未授权');
  });
});

describe('discovery wiring invariants', () => {
  it('UI auto scan opts into subnet scanning while main keeps the remote-caller gate', () => {
    const store = fs.readFileSync(path.join(ROOT, 'src/ui/store/androidStore.ts'), 'utf8');
    const main = fs.readFileSync(path.join(ROOT, 'electron/main.cjs'), 'utf8');
    expect(store).toContain('allowSubnetScan: true');
    expect(store).not.toContain('allowSubnetScan: !quiet');
    expect(store).toContain('discoveryNote');
    expect(main).toContain('scanAndroidNetworkCore');
    expect(main).toContain('const allowSubnetScan = options.allowSubnetScan === true');
    expect(main).toContain('implicit subnet scan disabled');
  });

  it('both Android panels use the shared auto-scan scheduler and show diagnostics', () => {
    const classic = fs.readFileSync(path.join(ROOT, 'src/ui/components/AndroidDeviceSidebar.tsx'), 'utf8');
    const omni = fs.readFileSync(path.join(ROOT, 'src/ui/components/LibrarySidebar.tsx'), 'utf8');
    expect(classic).toContain('useAndroidAutoScan(true)');
    expect(classic).toContain('android-sidebar-discovery-note');
    expect(omni).toContain('useAndroidAutoScan(');
    expect(omni).toContain('android-domain-autoscan');
    expect(omni).toContain('android-discovery-note');
    expect(fs.existsSync(path.join(ROOT, 'src/ui/components/useAndroidAutoScan.ts'))).toBe(true);
  });

  it('macOS bundle declares local network usage and ADB mDNS Bonjour services', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
    const info = pkg.build.mac.extendInfo;
    expect(info.NSLocalNetworkUsageDescription).toContain('局域网');
    expect(info.NSBonjourServices).toEqual(expect.arrayContaining(['_adb-tls-connect._tcp', '_adb-tls-pairing._tcp']));
  });
});
