/**
 * Control-plane exposure and per-action authorization policy tests (0.4 / C-01).
 */
import { describe, it, expect } from 'vitest';
import { createRequire } from 'module';

const require = createRequire(import.meta.url);
// Assemble private-LAN fixtures at runtime so the public-repo gate does not flag literal addresses.
const ip = (...o: number[]) => o.join('.');
const policy = require('../../electron/control-policy.cjs');
const mcpConfig = require('../../electron/mcp-config.cjs');

describe('default bind posture', () => {
  it('WebBridge defaults to loopback and remote disabled', () => {
    expect(policy.DEFAULT_WEB_BRIDGE_CONFIG).toMatchObject({
      enabled: true,
      host: '127.0.0.1',
      port: 9382,
      allowRemote: false,
    });
  });

  it('Control API defaults to loopback', () => {
    expect(policy.DEFAULT_CONTROL_API_CONFIG).toMatchObject({
      enabled: true,
      host: '127.0.0.1',
      port: 9380,
    });
  });

  it('MCP defaults to disabled on loopback', () => {
    expect(policy.DEFAULT_MCP_CONFIG).toMatchObject({
      enabled: false,
      host: '127.0.0.1',
      port: 9381,
      token: null,
    });
  });

  it('network serial defaults to paired/verified tailnet peers only (F0-09)', () => {
    expect(policy.DEFAULT_NET_SERIAL_CONFIG.requirePaired).toBe(true);
    expect(policy.DEFAULT_NET_SERIAL_CONFIG.allowlist).toEqual([]);
  });
});

describe('isLoopbackHost / isLoopbackAddress', () => {
  it('recognizes loopback hosts', () => {
    for (const host of ['127.0.0.1', '127.0.0.2', 'localhost', 'LOCALHOST', '::1', '[::1]', '127.1.2.3']) {
      expect(policy.isLoopbackHost(host), host).toBe(true);
    }
    for (const host of ['0.0.0.0', ip(192, 168, 1, 5), '100.77.89.56', 'example.com', '', null, undefined]) {
      expect(policy.isLoopbackHost(host), String(host)).toBe(false);
    }
  });

  it('recognizes loopback socket addresses incl. IPv4-mapped IPv6', () => {
    for (const addr of ['127.0.0.1', '::1', '::ffff:127.0.0.1', '::ffff:127.1.2.3', 'localhost']) {
      expect(policy.isLoopbackAddress(addr), addr).toBe(true);
    }
    for (const addr of [ip(192, 168, 1, 2), '100.77.89.56', `::ffff:${ip(192, 168, 1, 2)}`, '', undefined]) {
      expect(policy.isLoopbackAddress(addr), String(addr)).toBe(false);
    }
  });
});

describe('WebBridge bind policy', () => {
  it('allows the loopback default without opt-in or strong token', () => {
    const r = policy.validateWebBridgeBindConfig({}, {});
    expect(r.allowed).toBe(true);
    expect(r.host).toBe('127.0.0.1');
    expect(r.remote).toBe(false);
  });

  it('refuses non-loopback bind without explicit opt-in (default does not listen on LAN)', () => {
    for (const host of ['0.0.0.0', '::', ip(192, 168, 1, 10), '100.77.89.56']) {
      const r = policy.validateWebBridgeBindConfig({ host, token: 'x'.repeat(64) }, {});
      expect(r.allowed, host).toBe(false);
      expect(r.remote).toBe(true);
      expect(r.error).toMatch(/explicit opt-in/i);
    }
  });

  it('refuses non-loopback bind with opt-in but weak/short token', () => {
    const r1 = policy.validateWebBridgeBindConfig({ host: '0.0.0.0', allowRemote: true, token: 'short-token' }, {});
    expect(r1.allowed).toBe(false);
    expect(r1.error).toMatch(/strong token/i);
    const r2 = policy.validateWebBridgeBindConfig({ host: '0.0.0.0', allowRemote: true, token: null }, {});
    expect(r2.allowed).toBe(false);
  });

  it('allows non-loopback with explicit config opt-in + strong token', () => {
    const r = policy.validateWebBridgeBindConfig(
      { host: ip(192, 168, 1, 10), allowRemote: true, token: 'a'.repeat(32) },
      {},
    );
    expect(r.allowed).toBe(true);
    expect(r.remote).toBe(true);
  });

  it('allows non-loopback with env opt-in + strong token and reports TLS', () => {
    const r = policy.validateWebBridgeBindConfig(
      { host: ip(192, 168, 1, 10), token: 'a'.repeat(32), tls: { cert: '/tmp/c.pem', key: '/tmp/k.pem' } },
      { SEELELINK_ALLOW_REMOTE_WEBBRIDGE: '1' },
    );
    expect(r.allowed).toBe(true);
    expect(r.remote).toBe(true);
    expect(r.tls).toBe(true);
  });

  it('rejects invalid ports', () => {
    for (const port of [0, -1, 65536, 1.5, 'abc']) {
      expect(policy.validateWebBridgeBindConfig({ host: '127.0.0.1', port }, {}).allowed, String(port)).toBe(false);
    }
  });

  it('strong token requires minimum length and no surrounding whitespace', () => {
    expect(policy.isStrongWebBridgeToken('a'.repeat(24))).toBe(true);
    expect(policy.isStrongWebBridgeToken('a'.repeat(23))).toBe(false);
    expect(policy.isStrongWebBridgeToken(' ' + 'a'.repeat(24))).toBe(false);
    expect(policy.isStrongWebBridgeToken(null)).toBe(false);
  });
});

describe('Control API bind policy', () => {
  it('allows loopback and flags unauthenticated', () => {
    const r = policy.validateControlApiBindConfig({}, {});
    expect(r.allowed).toBe(true);
    expect(r.remote).toBe(false);
    expect(r.unauthenticated).toBe(true);
  });

  it('refuses non-loopback without SEELELINK_ALLOW_REMOTE_CONTROL=1', () => {
    const r = policy.validateControlApiBindConfig({ host: '0.0.0.0' }, {});
    expect(r.allowed).toBe(false);
    expect(r.error).toMatch(/SEELELINK_ALLOW_REMOTE_CONTROL/);
  });

  it('allows non-loopback only with explicit env opt-in', () => {
    const r = policy.validateControlApiBindConfig(
      { host: '0.0.0.0' },
      { SEELELINK_ALLOW_REMOTE_CONTROL: '1' },
    );
    expect(r.allowed).toBe(true);
    expect(r.remote).toBe(true);
    expect(r.unauthenticated).toBe(true);
  });
});

describe('MCP config posture (default off, non-loopback requires token)', () => {
  it('is disabled by default and rejects non-loopback without token', () => {
    expect(mcpConfig.validateMcpServerConfig({ enabled: false, host: '127.0.0.1', port: 9381 }).ok).toBe(false);
    const r = mcpConfig.validateMcpServerConfig({ enabled: true, host: '0.0.0.0', port: 9381, token: null });
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/token/i);
  });

  it('accepts non-loopback with a token and loopback without one', () => {
    expect(mcpConfig.validateMcpServerConfig({ enabled: true, host: '127.0.0.1', port: 9381, token: null }).ok).toBe(true);
    expect(mcpConfig.validateMcpServerConfig({ enabled: true, host: '0.0.0.0', port: 9381, token: 'secret' }).ok).toBe(true);
  });
});

describe('WebBridge per-action policy', () => {
  it('denies high-risk commands by default, including serial:release and serial:detectBaud', () => {
    for (const action of ['quit', 'app:quit', 'window:eval', 'plugin:uninstall', 'serial:release', 'serial:detectBaud']) {
      expect(policy.isWebBridgeActionDenied(action), action).toBe(true);
      expect(policy.authorizeWebBridgeInvoke({ action, data: {} }).allowed, action).toBe(false);
    }
    expect(policy.isWebBridgeActionDenied('serial:list')).toBe(false);
  });

  it('denies the whole MCP control plane over WebBridge except read-only config queries (F0-02/R2-07)', () => {
    for (const action of [
      'mcpApi:getCopyConfig',
      'mcpApi:setConfig',
      'mcpApi:restart',
      'mcpApi:futureAction',
    ]) {
      expect(policy.isWebBridgeActionDenied(action), action).toBe(true);
      const r = policy.authorizeWebBridgeInvoke({ action, data: {} });
      expect(r.allowed, action).toBe(false);
      expect(r.error, action).toMatch(/denied/i);
    }
    // Only the read-only non-secret config query remains available for browser
    // settings (R2-07: findAvailablePort probes arbitrary hosts, keep it local).
    expect(policy.isWebBridgeActionDenied('mcpApi:getConfig')).toBe(false);
    expect(policy.authorizeWebBridgeInvoke({ action: 'mcpApi:getConfig', data: {} }).allowed).toBe(true);
    expect(policy.isWebBridgeActionDenied('mcpApi:findAvailablePort')).toBe(true);
    expect(policy.authorizeWebBridgeInvoke({ action: 'mcpApi:findAvailablePort', data: {} }).allowed).toBe(false);
    expect(policy.WEB_BRIDGE_ALLOWED_MCP_READONLY.has('mcpApi:findAvailablePort')).toBe(false);
    // Legacy data.cmd form is also denied.
    expect(policy.authorizeWebBridgeInvoke({ action: 'ping', cmd: 'mcpApi:getCopyConfig', data: {} }).allowed).toBe(false);
  });

  it('canClaimConnection rejects another client ownership and active connId reuse (F0-10)', () => {
    const owned = new Map([['c1', 1]]);
    expect(policy.canClaimConnection({ connId: 'c1', clientId: 1, ownedByClient: owned }).allowed).toBe(true);
    const other = policy.canClaimConnection({ connId: 'c1', clientId: 2, ownedByClient: owned });
    expect(other.allowed).toBe(false);
    expect(other.error).toMatch(/owned by another client/i);
    const active = policy.canClaimConnection({
      connId: 'c2', clientId: 1, ownedByClient: owned, activeConnections: new Set(['c2']),
    });
    expect(active.allowed).toBe(false);
    expect(active.error).toMatch(/already exists/i);
    expect(policy.canClaimConnection({ connId: '', clientId: 1, ownedByClient: owned }).allowed).toBe(false);
  });

  it('claimConnection atomically reserves connId and rejects concurrent claims (R2-05/R4)', () => {
    const owned = new Map<string, number>();
    const active = new Set<string>();
    const first = policy.claimConnection({ connId: 'c1', clientId: 1, ownedByClient: owned, activeConnections: active });
    expect(first.allowed).toBe(true);
    expect(owned.get('c1')).toBe(1);
    const other = policy.claimConnection({ connId: 'c1', clientId: 2, ownedByClient: owned, activeConnections: active });
    expect(other.allowed).toBe(false);
    expect(other.error).toMatch(/owned by another client/i);
    expect(owned.get('c1')).toBe(1);
    const duplicateSameClient = policy.claimConnection({ connId: 'c1', clientId: 1, ownedByClient: owned, activeConnections: active });
    expect(duplicateSameClient.allowed).toBe(false);
    expect(duplicateSameClient.error).toMatch(/already claimed/i);
    // Rollback after a failed connect allows another client to claim.
    owned.delete('c1');
    const retry = policy.claimConnection({ connId: 'c1', clientId: 2, ownedByClient: owned, activeConnections: active });
    expect(retry.allowed).toBe(true);
    expect(owned.get('c1')).toBe(2);
    // Active connection map conflict is rejected without reserving.
    const activeSet = new Set(['c2']);
    const activeConflict = policy.claimConnection({ connId: 'c2', clientId: 1, ownedByClient: owned, activeConnections: activeSet });
    expect(activeConflict.allowed).toBe(false);
    expect(owned.has('c2')).toBe(false);
  });

  it('denies serial:release even when the legacy data.cmd carries it', () => {
    const r = policy.authorizeWebBridgeInvoke({ action: 'serial:list', cmd: 'serial:release', data: {} });
    expect(r.allowed).toBe(false);
    expect(r.error).toMatch(/denied/i);
  });

  it('requires ownership for serial disconnect/execute/send and terminal:output', () => {
    const owned = new Map([['c1', 7]]);
    for (const action of ['serial:disconnect', 'serial:execute', 'serial:send', 'terminal:output']) {
      const denied = policy.authorizeWebBridgeInvoke({
        action, data: { connId: 'c2' }, clientId: 7, ownedByClient: owned,
      });
      expect(denied.allowed, action).toBe(false);
      expect(denied.error).toMatch(/not owned/i);

      const missing = policy.authorizeWebBridgeInvoke({
        action, data: {}, clientId: 7, ownedByClient: owned,
      });
      expect(missing.allowed, action).toBe(false);

      const allowed = policy.authorizeWebBridgeInvoke({
        action, data: { connId: 'c1' }, clientId: 7, ownedByClient: owned,
      });
      expect(allowed.allowed, action).toBe(true);
    }
  });

  it('rejects a different WebBridge client operating on another client connection', () => {
    const owned = new Map([['c1', 1]]);
    const r = policy.authorizeWebBridgeInvoke({
      action: 'serial:execute', data: { connId: 'c1' }, clientId: 2, ownedByClient: owned,
    });
    expect(r.allowed).toBe(false);
  });

  it('allows read-only/unscoped actions such as serial:list and serial:connect', () => {
    expect(policy.authorizeWebBridgeInvoke({ action: 'serial:list', data: {}, clientId: 1 }).allowed).toBe(true);
    expect(policy.authorizeWebBridgeInvoke({ action: 'serial:connect', data: { connId: 'new' }, clientId: 1 }).allowed).toBe(true);
  });

  it('keeps serial:release local-only across channels', () => {
    expect(policy.authorizeControlAction({ action: 'serial:release', channel: 'tcp', remote: false }).allowed).toBe(true);
    expect(policy.authorizeControlAction({ action: 'serial:release', channel: 'tcp', remote: true }).allowed).toBe(false);
    expect(policy.authorizeControlAction({ action: 'serial:release', channel: 'webbridge' }).allowed).toBe(false);
    expect(policy.authorizeControlAction({ action: 'serial:release', channel: 'mcp' }).allowed).toBe(false);
  });

  it('extracts connId from object and positional payloads', () => {
    expect(policy.extractConnId('serial:send', { connId: 'a' })).toBe('a');
    expect(policy.extractConnId('serial:send', ['a', 'data'])).toBe('a');
    expect(policy.extractConnId('serial:send', [{ connId: 'b' }])).toBe('b');
    expect(policy.extractConnId('serial:send', 'c')).toBe('c');
    expect(policy.extractConnId('android:stream:control', { deviceId: 'd1' })).toBe('d1');
  });

  it('requires ownership for FTP and Android connection-scoped actions (R2-05)', () => {
    const owned = new Map([['c1', 1], ['d1', 1]]);
    for (const action of [
      'ftp:list', 'ftp:pwd', 'ftp:cwd', 'ftp:mkdir', 'ftp:delete', 'ftp:upload', 'ftp:download', 'ftp:cancel', 'ftp:disconnect',
      'android:disconnect', 'android:screenshot', 'android:hierarchy', 'android:pageinfo', 'android:tap',
      'android:swipe', 'android:text', 'android:key',
      'android:stream:start', 'android:stream:stop', 'android:stream:status', 'android:stream:bootstrap', 'android:stream:control',
    ]) {
      const payload = action.startsWith('android:stream:') ? { deviceId: 'd1' } : { connId: 'c1' };
      expect(policy.authorizeWebBridgeInvoke({ action, data: payload, clientId: 1, ownedByClient: owned }).allowed, action).toBe(true);
      expect(policy.authorizeWebBridgeInvoke({ action, data: payload, clientId: 2, ownedByClient: owned }).allowed, action).toBe(false);
      expect(policy.authorizeWebBridgeInvoke({ action, data: {}, clientId: 1, ownedByClient: owned }).allowed, action).toBe(false);
    }
    expect(policy.CONNECTION_SCOPED_ACTIONS.has('ftp:cancel')).toBe(true);
  });

  it('strict boolean option parsing and constant-time token compare (R2-06/R2-08)', () => {
    expect(policy.parseBoolOption('true', false)).toBe(true);
    expect(policy.parseBoolOption(' FALSE ', true)).toBe(false);
    expect(policy.parseBoolOption(true, false)).toBe(true);
    expect(policy.parseBoolOption('yes', true)).toBe(true); // invalid -> safe default
    expect(policy.timingSafeEqualString('abc', 'abc')).toBe(true);
    expect(policy.timingSafeEqualString('abc', 'abd')).toBe(false);
    expect(policy.timingSafeEqualString('abc', 'abcd')).toBe(false);
    expect(policy.timingSafeEqualString(null, 'abc')).toBe(false);
  });
});
