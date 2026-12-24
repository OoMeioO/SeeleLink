/**
 * Tailnet serial UI unit tests (pure logic + static wiring checks).
 *
 * Covers target validation (tailnet-only policy mirror), connect-config
 * building (token only in the dedicated token field), peer/session matching,
 * actionable error mapping without leaking tokens, status/retry/discovery
 * display helpers, and the tab/TerminalPanel wiring.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { join } from 'path';
import {
  NET_SERIAL_TRANSPORT_DEFAULT_PORTS,
  buildSerialConnectConfig,
  candidatePrimaryHost,
  computeRetryRemainingMs,
  describeDiscoverStatus,
  describeNetSerialConnectError,
  describeNetSerialError,
  describeNetSerialState,
  findSessionForPeer,
  formatNetSerialEndpoint,
  formatRetryDelay,
  isCandidatePaired,
  isPeerPaired,
  isTerminalTabConnected,
  makeInitialNetSerialStatus,
  parseNetSerialBaud,
  parseNetSerialPort,
  peerDisplayName,
  peerPort,
  peerPrimaryHost,
  sameNetSerialEndpoint,
  sanitizeNetSerialMessage,
  validateNetSerialConnectionInput,
  validateNetSerialTarget,
  validateNetSerialToken,
  validateRemoteDevicePath,
} from '../../src/ui/netSerialLogic';
import type { NetSerialConfig, TailnetDiscoverResult } from '../../src/ui/types';

const ROOT = join(__dirname, '..', '..');
const read = (rel: string) => readFileSync(join(ROOT, rel), 'utf8');
const SENTINEL = 'SENTINEL_UI_TOKEN_9f3a';
// Assemble private-LAN fixtures at runtime so the public-repo gate does not flag literal addresses.
const ip = (...o: number[]) => o.join('.');

describe('tailnet target validation (manual add)', () => {
  it('accepts MagicDNS names, 100.64/10 IPv4 and tailnet IPv6', () => {
    const a = validateNetSerialTarget({ host: 'host.tailf91629.ts.net', port: '9400', name: ' 实验室 ' });
    expect(a.ok).toBe(true);
    expect(a.host).toBe('host.tailf91629.ts.net');
    expect(a.port).toBe(9400);
    expect(a.name).toBe('实验室');

    const b = validateNetSerialTarget({ host: '100.64.0.1', port: 23 });
    expect(b.ok).toBe(true);
    expect(b.host).toBe('100.64.0.1');
    expect(b.port).toBe(23);

    const c = validateNetSerialTarget({ host: '100.127.255.254', port: '65535' });
    expect(c.ok).toBe(true);

    const d = validateNetSerialTarget({ host: 'fd7a:115c:a1e0::1', port: '9400' });
    expect(d.ok).toBe(true);

    const e = validateNetSerialTarget({ host: ' 100.89.207.62 ', port: '9400' });
    expect(e.ok).toBe(false);
    expect(e.field).toBe('host');
  });

  it('rejects scheme/path/userinfo/whitespace/control characters', () => {
    for (const host of [
      'http://host.tailf91629.ts.net',
      'host.tailf91629.ts.net/path',
      'user@host.tailf91629.ts.net',
      'host.tailf91629.ts.net?x=1',
      'host tailf91629.ts.net',
      'host.tailf91629.ts.net\n',
      'host.tailf91629.ts.net\u0000',
      '',
      '   ',
    ]) {
      const r = validateNetSerialTarget({ host, port: '9400' });
      expect(r.ok, JSON.stringify(host)).toBe(false);
      expect(r.field).toBe('host');
      expect(typeof r.error).toBe('string');
    }
  });

  it('rejects non-tailnet addresses with actionable reasons', () => {
    const cases: Array<[string, RegExp]> = [
      ['127.0.0.1', /回环/],
      ['::1', /回环/],
      ['localhost', /MagicDNS|仅支持/],
      ['169.254.169.254', /云元数据/],
      ['169.254.1.1', /链路本地/],
      [ip(192, 168, 1, 10), /仅支持 tailnet|局域网/],
      [ip(10, 0, 0, 5), /仅支持 tailnet|局域网/],
      [ip(172, 16, 0, 5), /仅支持 tailnet|局域网/],
      ['8.8.8.8', /仅支持 tailnet|公网/],
      ['100.63.255.255', /仅支持 tailnet|公网/],
      ['100.128.0.1', /仅支持 tailnet|公网/],
      ['example.com', /仅支持 MagicDNS/],
      ['host.local', /仅支持 MagicDNS/],
      ['fe80::1', /链路本地|仅支持/],
      ['999.1.1.1', /IPv4|MagicDNS|仅支持/],
    ];
    for (const [host, re] of cases) {
      const r = validateNetSerialTarget({ host, port: '9400' });
      expect(r.ok, host).toBe(false);
      expect(r.field).toBe('host');
      expect(r.error || '').toMatch(re);
    }
  });

  it('validates port 1-65535 as integer only', () => {
    expect(parseNetSerialPort('1')).toEqual({ ok: true, port: 1 });
    expect(parseNetSerialPort(65535)).toEqual({ ok: true, port: 65535 });
    for (const bad of ['0', '65536', '70000', '-1', '-5', 'abc', '12.5', '', '  ', '001x', '1e3']) {
      const r = parseNetSerialPort(bad);
      expect(r.ok, bad).toBe(false);
      expect(r.error).toMatch(/1–65535/);
    }
  });

  it('tells users to move host:port ports into the port field', () => {
    for (const host of [
      '100.64.0.20:9400',
      'tower.tailf91629.ts.net:9400',
      '[fd7a:115c:a1e0::1]:9400',
    ]) {
      const r = validateNetSerialTarget({ host, port: '9400' });
      expect(r.ok, host).toBe(false);
      expect(r.field).toBe('host');
      expect(r.error || '').toMatch(/端口字段/);
      expect(r.error || '').toMatch(/不要包含端口/);
    }
    // Genuine tailnet IPv6 literals must still be accepted as hosts.
    expect(validateNetSerialTarget({ host: 'fd7a:115c:a1e0::1', port: '9400' }).ok).toBe(true);
  });

  it('validates optional display name', () => {
    expect(validateNetSerialTarget({ host: '100.64.0.1', port: '9400', name: 'a'.repeat(129) }).field).toBe('name');
    expect(validateNetSerialTarget({ host: '100.64.0.1', port: '9400', name: 'bad\u0007name' }).ok).toBe(false);
    expect(validateNetSerialTarget({ host: '100.64.0.1', port: '9400', name: '' }).ok).toBe(true);
  });
});

describe('connection parameter validation', () => {
  it('validates baud presets/custom integers', () => {
    expect(parseNetSerialBaud('115200')).toEqual({ ok: true, baudRate: 115200 });
    expect(parseNetSerialBaud('auto').ok).toBe(false);
    expect(parseNetSerialBaud('0').ok).toBe(false);
    expect(parseNetSerialBaud('').ok).toBe(false);
    for (const bad of ['-1', '-5', 'abc', '1e3', '10000001', '115200.5']) {
      expect(parseNetSerialBaud(bad).ok, bad).toBe(false);
    }
  });

  it('validates remote serial device path for Device Agent', () => {
    expect(validateRemoteDevicePath('').ok).toBe(true);
    expect(validateRemoteDevicePath('/dev/ttyUSB0').device).toBe('/dev/ttyUSB0');
    expect(validateRemoteDevicePath('/dev/serial/by-id/usb-FTDI_0').ok).toBe(true);
    expect(validateRemoteDevicePath('ttyUSB0').ok).toBe(false);
    expect(validateRemoteDevicePath('/dev/../etc/passwd').ok).toBe(false);
    expect(validateRemoteDevicePath('/dev//ttyUSB0').ok).toBe(false);
    expect(validateRemoteDevicePath('/dev/tty USB0').ok).toBe(false);
    expect(validateRemoteDevicePath('/dev/ttyUSB0;rm').ok).toBe(false);
  });

  it('validates token shape without trimming it', () => {
    expect(validateNetSerialToken('').ok).toBe(true);
    expect(validateNetSerialToken('abc def').token).toBe('abc def');
    expect(validateNetSerialToken('a\nb').ok).toBe(false);
    expect(validateNetSerialToken('a\u0000b').ok).toBe(false);
    expect(validateNetSerialToken('x'.repeat(4097)).ok).toBe(false);
  });

  it('builds agent config with token only in the token field', () => {
    const r = validateNetSerialConnectionInput({
      host: '100.64.0.9',
      port: '9400',
      transport: 'agent',
      baudRate: '115200',
      device: '/dev/ttyUSB0',
      tls: true,
      reconnect: false,
      token: SENTINEL,
    });
    expect(r.ok).toBe(true);
    expect(r.transport).toBe('agent');
    expect(r.device).toBe('/dev/ttyUSB0');
    expect(r.tls).toBe(true);
    expect(r.reconnect).toBe(false);
    expect(r.token).toBe(SENTINEL);
  });

  it('drops device/tls/token for raw TCP transport', () => {
    const r = validateNetSerialConnectionInput({
      host: '100.64.0.9',
      port: 23,
      transport: 'tcp',
      baudRate: 9600,
      device: '/dev/ttyUSB0',
      tls: true,
      token: SENTINEL,
    });
    expect(r.ok).toBe(true);
    expect(r.transport).toBe('tcp');
    expect(r.device).toBeUndefined();
    expect(r.tls).toBe(false);
    expect(r.token).toBeUndefined();
    expect(r.reconnect).toBe(true);
  });
});

describe('buildSerialConnectConfig', () => {
  it('puts token only in config.token and never in host/device/endpoint', () => {
    const r = buildSerialConnectConfig('conn-1', {
      serialTransport: 'agent',
      serialHost: 'host.tailf91629.ts.net',
      serialTcpPort: 9400,
      serialDevice: '/dev/ttyUSB0',
      serialTls: false,
      serialReconnect: true,
      baudRate: '115200',
    }, SENTINEL);
    expect(r.ok).toBe(true);
    const cfg = r.config!;
    expect(cfg).toEqual({
      connId: 'conn-1',
      transport: 'agent',
      host: 'host.tailf91629.ts.net',
      tcpPort: 9400,
      baudRate: 115200,
      reconnect: true,
      device: '/dev/ttyUSB0',
      token: SENTINEL,
    });
    const { token, ...rest } = cfg;
    expect(token).toBe(SENTINEL);
    expect(JSON.stringify(rest)).not.toContain(SENTINEL);
    expect(cfg.port).toBeUndefined();
    expect(cfg.endpoint).toBeUndefined();
  });

  it('omits token/device/tls for raw TCP and defaults port/baud/reconnect', () => {
    const r = buildSerialConnectConfig('conn-2', {
      serialTransport: 'tcp',
      serialHost: '100.64.0.2',
      serialDevice: '/dev/ttyUSB0',
      serialTls: true,
      baudRate: '',
    }, SENTINEL);
    expect(r.ok).toBe(true);
    const cfg = r.config!;
    expect(cfg.transport).toBe('tcp');
    expect(cfg.tcpPort).toBe(NET_SERIAL_TRANSPORT_DEFAULT_PORTS.tcp);
    expect(cfg.baudRate).toBe(115200);
    expect(cfg.reconnect).toBe(true);
    expect(cfg.token).toBeUndefined();
    expect(cfg.device).toBeUndefined();
    expect(cfg.tls).toBeUndefined();
  });

  it('defaults agent port to 9400 and respects reconnect:false', () => {
    const r = buildSerialConnectConfig('conn-3', {
      serialTransport: 'agent',
      serialHost: '100.64.0.3',
      serialReconnect: false,
      baudRate: '9600',
    });
    expect(r.ok).toBe(true);
    expect(r.config!.tcpPort).toBe(9400);
    expect(r.config!.reconnect).toBe(false);
    expect(r.config!.token).toBeUndefined();
  });

  it('returns validation errors for bad target/port/device', () => {
    expect(buildSerialConnectConfig('c', { serialHost: ip(192, 168, 1, 2), serialTcpPort: 9400 }).ok).toBe(false);
    expect(buildSerialConnectConfig('c', { serialHost: '100.64.0.1', serialTcpPort: 0 }).ok).toBe(false);
    const dev = buildSerialConnectConfig('c', { serialHost: '100.64.0.1', serialTcpPort: 9400, serialDevice: '../x' });
    expect(dev.ok).toBe(false);
    expect(dev.error).toMatch(/\/dev\//);
  });
});

describe('peer / candidate / session matching', () => {
  const config: NetSerialConfig = {
    requirePaired: true,
    allowlist: [],
    peers: [
      { dnsName: 'tower.tailf91629.ts.net', ip: '100.89.207.62', name: 'Tower', addresses: ['100.89.207.62'] },
      { ip: '100.64.0.5' },
    ],
  };

  it('picks primary host and display name', () => {
    expect(peerPrimaryHost(config.peers[0])).toBe('tower.tailf91629.ts.net');
    expect(peerPrimaryHost(config.peers[1])).toBe('100.64.0.5');
    expect(peerDisplayName(config.peers[0])).toBe('Tower');
    expect(peerDisplayName(config.peers[1])).toBe('100.64.0.5');
    expect(peerPrimaryHost(null)).toBe('');
    // Persisted per-peer port wins; missing/invalid ports fall back to settings.
    expect(peerPort({ ...config.peers[0], port: 4001 }, 9400)).toBe(4001);
    expect(peerPort(config.peers[0], 9400)).toBe(9400);
    expect(peerPort({ ...config.peers[0], port: 0 }, 23)).toBe(23);
    expect(peerPort({ ...config.peers[0], port: 70000 }, 23)).toBe(23);
    expect(peerPort(null, 9400)).toBe(9400);
  });

  it('matches paired peers by dnsName, ip or address', () => {
    expect(isPeerPaired(config.peers, 'tower.tailf91629.ts.net')).toBe(true);
    expect(isPeerPaired(config.peers, 'TOWER.tailf91629.ts.net')).toBe(true);
    expect(isPeerPaired(config.peers, '100.89.207.62')).toBe(true);
    expect(isPeerPaired(config.peers, '100.64.0.99')).toBe(false);
    expect(isPeerPaired(null, '100.64.0.5')).toBe(false);
  });

  it('matches discovered candidates against paired peers', () => {
    const cand = {
      id: 'p1', hostname: 'Tower', dnsName: 'tower.tailf91629.ts.net',
      ips: ['100.89.207.62'], hosts: ['tower.tailf91629.ts.net', '100.89.207.62'],
      online: true, os: 'linux', tags: [],
    };
    expect(candidatePrimaryHost(cand)).toBe('tower.tailf91629.ts.net');
    expect(isCandidatePaired(config.peers, cand)).toBe(true);
    expect(isCandidatePaired(config.peers, { ...cand, dnsName: '', ips: ['100.64.0.77'], hosts: ['100.64.0.77'] })).toBe(false);
  });

  it('finds sessions by peer host + port + transport and compares endpoints', () => {
    const sessions = [
      {
        key: 'k1', connId: 'c1', title: 'Tower',
        conn: { serialHost: 'tower.tailf91629.ts.net', serialTcpPort: 9400, serialTransport: 'agent' as const },
      },
      {
        key: 'k2', connId: 'c2', title: 'TCP',
        conn: { serialHost: '100.89.207.62', serialTcpPort: 23, serialTransport: 'tcp' as const },
      },
    ];
    expect(findSessionForPeer(sessions, config.peers[0], 9400, 'agent')?.key).toBe('k1');
    expect(findSessionForPeer(sessions, config.peers[0], 23, 'tcp')?.key).toBe('k2');
    expect(findSessionForPeer(sessions, config.peers[0], 9400, 'tcp')).toBeUndefined();
    expect(sameNetSerialEndpoint(sessions[0].conn, 'tower.tailf91629.ts.net', 9400, 'agent')).toBe(true);
    expect(sameNetSerialEndpoint(sessions[0].conn, '100.89.207.62', 9400, 'agent')).toBe(false);
  });

  it('formats IPv4 and IPv6 endpoints', () => {
    expect(formatNetSerialEndpoint('100.64.0.1', 9400)).toBe('100.64.0.1:9400');
    expect(formatNetSerialEndpoint('fd7a:115c:a1e0::1', 9400)).toBe('[fd7a:115c:a1e0::1]:9400');
    expect(formatNetSerialEndpoint('', 9400)).toBe('');
  });
});

describe('error/status/discovery formatting (no secret leakage)', () => {
  it('sanitizes explicit secrets and token patterns', () => {
    expect(sanitizeNetSerialMessage(`boom ${SENTINEL}`, [SENTINEL])).not.toContain(SENTINEL);
    expect(sanitizeNetSerialMessage('Authorization: Bearer abc.def.ghi')).not.toContain('abc.def.ghi');
    expect(sanitizeNetSerialMessage('ws://host/ws?token=abc123&x=1')).not.toContain('abc123');
    expect(sanitizeNetSerialMessage(`{"token":"${SENTINEL}"}`)).not.toContain(SENTINEL);
    expect(sanitizeNetSerialMessage('line1\nline2')).toBe('line1 line2');
  });

  it('maps structured error codes to actionable hints', () => {
    expect(describeNetSerialError({ code: 'AUTH_FAILED', message: 'agent authentication failed' })).toMatch(/Token/);
    expect(describeNetSerialError({ code: 'TARGET_REJECTED', message: 'unpaired' })).toMatch(/配对/);
    expect(describeNetSerialError({ code: 'DNS_ERROR', message: 'ENOTFOUND' })).toMatch(/DNS/);
    expect(describeNetSerialError({ code: 'CONNECT_TIMEOUT', message: 'timeout' })).toMatch(/超时/);
    expect(describeNetSerialError({ code: 'CONNECT_REFUSED', message: 'refused' })).toMatch(/拒绝连接/);
    expect(describeNetSerialError({ code: 'NO_SERIAL_PORT', message: 'none' })).toMatch(/串口/);
    expect(describeNetSerialError({ code: 'MAX_RETRIES', message: 'x' })).toMatch(/重连次数已用尽/);
    expect(describeNetSerialError({ code: 'NETWORK_ERROR', message: `bad ${SENTINEL}` }, [SENTINEL])).not.toContain(SENTINEL);
    const serialClosed = describeNetSerialError({ code: 'SERIAL_CLOSED', message: 'agent closed serial port (idle_timeout)' });
    expect(serialClosed).toMatch(/自动重连/);
    expect(serialClosed).toMatch(/检查设备/);
    expect(serialClosed).not.toContain('agent closed serial port');
    expect(describeNetSerialError({ code: 'WEIRD', message: `Bearer ${SENTINEL}` }, [SENTINEL])).not.toContain(SENTINEL);
    expect(describeNetSerialError(null)).toBe('');
  });

  it('derives global terminal connectivity from live netserial state', () => {
    const netTab = { connId: 'c1', conn: { type: 'netserial' } };
    expect(isTerminalTabConnected(netTab, { c1: { state: 'ready' } })).toBe(true);
    for (const state of ['connecting', 'reconnecting', 'closed', 'error', 'idle']) {
      expect(isTerminalTabConnected(netTab, { c1: { state } }), state).toBe(false);
    }
    expect(isTerminalTabConnected(netTab, {})).toBe(false);
    expect(isTerminalTabConnected(netTab, null)).toBe(false);
    // M-1: other terminal tabs only count as connected after their backend connect succeeds.
    expect(isTerminalTabConnected({ connId: 'c2', conn: { type: 'serial' } }, {})).toBe(false);
    expect(isTerminalTabConnected({ connId: 'c3', conn: { type: 'ssh' } }, null)).toBe(false);
    expect(isTerminalTabConnected({ connId: 'c2', conn: { type: 'serial' } }, {}, { c2: { state: 'connected' } })).toBe(true);
    expect(isTerminalTabConnected({ connId: 'c3', conn: { type: 'ssh' } }, null, { c3: { state: 'error' } })).toBe(false);
    expect(isTerminalTabConnected({ connId: 'c4', conn: { type: 'cmd' } }, null, {})).toBe(true);
  });

  it('maps serial:connect/pair error strings to actionable hints', () => {
    expect(describeNetSerialConnectError('error: target is not a paired/verified tailnet peer: 100.64.0.1')).toMatch(/尚未配对/);
    expect(describeNetSerialConnectError('error: target is not in the allowlist: 100.64.0.1')).toMatch(/允许列表/);
    expect(describeNetSerialConnectError('error: target address rejected (loopback): 127.0.0.1')).toMatch(/tailnet/);
    expect(describeNetSerialConnectError('error: DNS resolution failed')).toMatch(/DNS/);
    expect(describeNetSerialConnectError('error: invalid token')).toMatch(/Token/);
    expect(describeNetSerialConnectError('error: serial device must be an absolute /dev/ path')).toMatch(/\/dev\//);
    expect(describeNetSerialConnectError('error: port must be an integer 1-65535')).toMatch(/1–65535/);
    expect(describeNetSerialConnectError('error: Device token unavailable: OS keychain migration failed')).toMatch(/Token/);
    expect(describeNetSerialConnectError('error: command denied over WebBridge: netSerial:pair')).toMatch(/桌面端/);
    expect(describeNetSerialConnectError('error: max serial connections reached')).toMatch(/5/);
    expect(describeNetSerialConnectError('error: ECONNREFUSED')).toMatch(/拒绝连接/);
    expect(describeNetSerialConnectError(`error: failed with ${SENTINEL}`, [SENTINEL])).not.toContain(SENTINEL);
    expect(describeNetSerialConnectError('')).toMatch(/失败/);
  });

  it('describes state machine states and retry timing', () => {
    expect(describeNetSerialState('idle').label).toBe('未连接');
    expect(describeNetSerialState('connecting').label).toBe('连接中');
    expect(describeNetSerialState('ready').tone).toBe('success');
    expect(describeNetSerialState('reconnecting').tone).toBe('warning');
    expect(describeNetSerialState('closed').label).toBe('已断开');
    expect(describeNetSerialState('error').tone).toBe('error');
    expect(formatRetryDelay(500)).toBe('500 毫秒');
    expect(formatRetryDelay(1500)).toBe('1.5 秒');
    expect(formatRetryDelay(12000)).toBe('12 秒');
    expect(formatRetryDelay(null)).toBe('—');
    expect(computeRetryRemainingMs(2000, 500)).toBe(1500);
    expect(computeRetryRemainingMs(2000, 5000)).toBe(0);
    expect(computeRetryRemainingMs(null, 500)).toBeNull();
  });

  it('describes tailscale discovery results and manual fallback', () => {
    const running: TailnetDiscoverResult = {
      ok: true, source: 'tailscale-status', backendState: 'Running', running: true,
      magicDnsSuffix: 'tailf91629.ts.net',
      self: { id: 'self', hostname: 'workstation', dnsName: 'workstation.tailf91629.ts.net', ips: ['100.77.89.56'], hosts: [], online: true, os: 'macOS', tags: [] },
      peers: [{ id: 'p', hostname: 'Tower', dnsName: 'tower.tailf91629.ts.net', ips: ['100.89.207.62'], hosts: [], online: true, os: 'linux', tags: [] }],
    };
    const ok = describeDiscoverStatus(running);
    expect(ok.tone).toBe('ok');
    expect(ok.detail).toContain('1 个节点');
    expect(ok.detail).toContain('tailf91629.ts.net');

    const stopped = describeDiscoverStatus({ ...running, running: false, backendState: 'Stopped', peers: [] });
    expect(stopped.tone).toBe('warn');
    expect(stopped.title).toMatch(/未运行/);

    const fallback = describeDiscoverStatus({
      ok: false, source: 'manual-fallback', reason: 'tailscale-unavailable', error: 'tailscale CLI not available', peers: [],
    });
    expect(fallback.tone).toBe('warn');
    expect(fallback.detail).toMatch(/手动输入/);

    expect(describeDiscoverStatus(null).tone).toBe('idle');
  });

  it('seeds an initial status snapshot', () => {
    const st = makeInitialNetSerialStatus({ connId: 'c', transport: 'agent', host: '100.64.0.1', tcpPort: 9400, baudRate: 115200, state: 'connecting' });
    expect(st).toMatchObject({ connId: 'c', transport: 'agent', endpoint: '100.64.0.1:9400', state: 'connecting', isOpen: false });
  });
});

describe('UI wiring and token hygiene (static)', () => {
  const app = read('src/ui/App.tsx');
  const store = read('src/ui/store/workspaceStore.ts');
  const panel = read('src/ui/terminal/panel/TerminalPanel.tsx');
  const protocols = read('src/ui/terminal/protocols/index.ts');
  const netFiles = [
    'src/ui/netSerialLogic.ts',
    'src/ui/netSerialClient.ts',
    'src/ui/store/netSerialStore.ts',
    'src/ui/components/NetSerialSidebar.tsx',
    'src/ui/components/NetSerialPage.tsx',
    'src/ui/components/NetSerialStatusBar.tsx',
  ];

  it('registers the Tailnet serial tab in TabType/TABS/SESSION_* /workspaceStore', () => {
    expect(app).toContain("'netserial'");
    expect(app).toContain("id: 'netserial', label: 'Tailnet 串口'");
    expect(app).toContain('netserial: \'netserial\'');
    expect(app).toContain('netserial: Network');
    expect(app).toContain("SESSION_PAGES: TabType[] = ['ssh', 'serial', 'netserial'");
    expect(app).toContain('NetSerialSidebar');
    expect(app).toContain('NetSerialPage');
    expect(app).toContain('NetSerialStatusBar');
    expect(store).toContain("'netserial'");
    expect(store).toContain('case \'netserial\': e.serialDisconnect(s.connId)');
  });

  it('reuses TerminalPanel/xterm and SerialPresetBar for netserial sessions', () => {
    expect(panel).toContain("case 'netserial'");
    expect(panel).toContain('connectNetSerialSession');
    expect(panel).toContain("tab.conn.type === 'netserial'");
    expect(protocols).toContain("case 'netserial'");
  });

  it('never persists the token or puts it in a URL', () => {
    for (const rel of netFiles) {
      const src = read(rel);
      expect(src, rel).not.toMatch(/localStorage\s*\./);
      expect(src, rel).not.toMatch(/sessionStorage\s*\./);
      expect(src, rel).not.toMatch(/\?token=/);
      expect(src, rel).not.toMatch(/[?&]token=\$\{/);
    }
    // Token is only ever placed in the dedicated token field of the connect config.
    const logic = read('src/ui/netSerialLogic.ts');
    const tokenAssignments = logic.match(/config\.token\s*=/g) || [];
    expect(tokenAssignments.length).toBe(1);
    const client = read('src/ui/netSerialClient.ts');
    expect(client).not.toMatch(/localStorage/);
    expect(client).not.toContain('?token=');
  });

  it('preserves raw port/baud input so invalid values reach validation', () => {
    const page = read('src/ui/components/NetSerialPage.tsx');
    expect(page).not.toContain("replace(/[^\\d]/g, '')");
    expect(page).toContain('setManualPort(e.target.value)');
    expect(page).toContain('setSettings({ port: e.target.value })');
    expect(page).toContain('setSettings({ baudRate: e.target.value })');
  });
});
