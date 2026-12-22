/**
 * Mock `tailscale status --json` / DNS fixtures + production tailnet-policy
 * integration (discovery-side tests; no real Tailscale or network required).
 */
import { describe, it, expect } from 'vitest';
import { createRequire } from 'module';

const require = createRequire(import.meta.url);
const {
  FIXTURES,
  buildTailscaleStatus,
  isRunningStatus,
  tailscalePeers,
  onlinePeers,
  normalizeDnsName,
  isTailnetIp,
  createMockLookup,
  createFakeTailscaleExec,
} = require('../support/tailscale-fixtures.cjs');
const {
  validateTailnetTarget,
  resolveTailnetTarget,
} = require('../../electron/tailnet-policy.cjs');
const {
  parseTailscaleStatus,
  discoverTailnetPeers,
} = require('../../electron/tailnet-discovery.cjs');
const { pairNetSerialTarget } = require('../../electron/net-serial-peers.cjs');

describe('tailscale status --json fixtures', () => {
  it('builds a realistic running status with online/offline peers', () => {
    const status = FIXTURES.runningStatus();
    expect(status.BackendState).toBe('Running');
    expect(status.MagicDNSEnabled).toBe(true);
    expect(status.MagicDNSSuffix).toBe('example-tailnet.ts.net');
    expect(status.Self.HostName).toBe('studio');
    expect(Object.keys(status.Peer).length).toBe(3);
    expect(isRunningStatus(status)).toBe(true);

    const peers = tailscalePeers(status);
    expect(peers.length).toBe(3);
    const tower = peers.find((p: any) => p.hostname === 'tower');
    expect(tower).toBeTruthy();
    expect(tower.ip).toBe('100.64.0.20');
    expect(tower.addresses).toEqual(['100.64.0.20', 'fd7a:115c:a1e0::20']);
    expect(tower.dnsName).toBe('tower.example-tailnet.ts.net');
    expect(tower.online).toBe(true);
    expect(tower.tags).toEqual(['tag:serial']);
    expect(tower.os).toBe('linux');

    const laptop = peers.find((p: any) => p.hostname === 'laptop');
    expect(laptop.online).toBe(false);
    expect(laptop.dnsName).toBe('laptop.example-tailnet.ts.net');

    const online = onlinePeers(status);
    expect(online.map((p: any) => p.hostname).sort()).toEqual(['relay', 'tower']);
    expect(online.some((p: any) => p.hostname === 'laptop')).toBe(false);
  });

  it('provides stopped / needs-login / no-MagicDNS / malformed fixtures', () => {
    const stopped = FIXTURES.stoppedStatus();
    expect(stopped.BackendState).toBe('Stopped');
    expect(isRunningStatus(stopped)).toBe(false);
    expect(onlinePeers(stopped)).toEqual([]);
    expect(tailscalePeers(stopped)).toEqual([]);

    const needsLogin = FIXTURES.needsLoginStatus();
    expect(needsLogin.BackendState).toBe('NeedsLogin');
    expect(isRunningStatus(needsLogin)).toBe(false);
    expect(needsLogin.AuthURL).toContain('login.tailscale.com');

    const noDns = FIXTURES.noMagicDnsStatus();
    expect(noDns.MagicDNSEnabled).toBe(false);
    expect(noDns.MagicDNSSuffix).toBe('');
    const peers = tailscalePeers(noDns);
    expect(peers.length).toBe(1);
    expect(peers[0].dnsName).toBe('tower');

    expect(() => JSON.parse(FIXTURES.malformedStatusJson())).toThrow();
    expect(JSON.parse(FIXTURES.runningStatusJson()).BackendState).toBe('Running');
    expect(JSON.parse(FIXTURES.stoppedStatusJson()).BackendState).toBe('Stopped');
    expect(JSON.parse(FIXTURES.needsLoginStatusJson()).BackendState).toBe('NeedsLogin');
  });

  it('normalizes peers and filters non-tailnet / missing addresses', () => {
    const status = buildTailscaleStatus({
      peers: [
        { hostname: 'bad', dnsName: 'bad.example-tailnet.ts.net.', ips: ['127.0.0.1', '8.8.8.8'], online: true },
        { hostname: 'v6only', dnsName: 'v6only.example-tailnet.ts.net.', ips: ['fd7a:115c:a1e0::25'], online: true },
        { hostname: 'mixed', dnsName: 'mixed.example-tailnet.ts.net.', ips: ['100.64.0.40', 'fd7a:115c:a1e0::40'], online: false },
      ],
    });
    const peers = tailscalePeers(status);
    expect(peers.some((p: any) => p.hostname === 'bad')).toBe(false);
    const v6 = peers.find((p: any) => p.hostname === 'v6only');
    expect(v6.ip).toBe('fd7a:115c:a1e0::25');
    expect(v6.addresses).toEqual(['fd7a:115c:a1e0::25']);
    const mixed = peers.find((p: any) => p.hostname === 'mixed');
    expect(mixed.ip).toBe('100.64.0.40');
    expect(mixed.addresses).toEqual(['100.64.0.40', 'fd7a:115c:a1e0::40']);

    const includeMissing = tailscalePeers(status, { requireAddress: false });
    const bad = includeMissing.find((p: any) => p.hostname === 'bad');
    expect(bad).toBeTruthy();
    expect(bad.ip).toBe(null);
    expect(bad.addresses).toEqual([]);

    expect(normalizeDnsName('Host.Example.TS.NET.')).toBe('host.example.ts.net');
    expect(isTailnetIp('100.64.0.1')).toBe(true);
    expect(isTailnetIp('100.128.0.1')).toBe(false);
    expect(isTailnetIp('fd7a:115c:a1e0::1')).toBe(true);
    expect(isTailnetIp('fd00::1')).toBe(false);
  });
});

describe('mock DNS lookup fixture', () => {
  it('resolves strings, arrays, objects, delays and records calls', async () => {
    const lookup = createMockLookup({
      'tower.example-tailnet.ts.net': { addresses: ['100.64.0.20', 'fd7a:115c:a1e0::20'] },
      'single.example-tailnet.ts.net': '100.64.0.21',
      'slow.example-tailnet.ts.net': { delayMs: 20, addresses: ['100.64.0.22'] },
      'down.example-tailnet.ts.net': { error: 'boom', code: 'ENOTFOUND' },
      'timeout.example-tailnet.ts.net': { timeout: true },
    });
    const multi = await lookup('tower.example-tailnet.ts.net');
    expect(multi).toEqual([
      { address: '100.64.0.20', family: 4 },
      { address: 'fd7a:115c:a1e0::20', family: 6 },
    ]);
    const single = await lookup('single.example-tailnet.ts.net');
    expect(single).toEqual([{ address: '100.64.0.21', family: 4 }]);
    const t0 = Date.now();
    const slow = await lookup('slow.example-tailnet.ts.net');
    expect(Date.now() - t0).toBeGreaterThanOrEqual(15);
    expect(slow[0].address).toBe('100.64.0.22');
    await expect(lookup('down.example-tailnet.ts.net')).rejects.toMatchObject({ code: 'ENOTFOUND' });
    await expect(lookup('timeout.example-tailnet.ts.net')).rejects.toMatchObject({ code: 'ETIMEOUT' });
    await expect(lookup('missing.example-tailnet.ts.net')).rejects.toMatchObject({ code: 'ENOTFOUND' });
    expect(lookup.calls.length).toBe(6);
    expect(lookup.calls[0].host).toBe('tower.example-tailnet.ts.net');
  });

  it('supports changing answers via sequence and function records', async () => {
    const lookup = createMockLookup({
      'flip.example-tailnet.ts.net': {
        sequence: [
          { addresses: ['100.64.0.20'] },
          { addresses: ['100.64.0.99'] },
          { error: 'gone', code: 'ENOTFOUND' },
        ],
      },
    });
    expect((await lookup('flip.example-tailnet.ts.net'))[0].address).toBe('100.64.0.20');
    expect((await lookup('flip.example-tailnet.ts.net'))[0].address).toBe('100.64.0.99');
    await expect(lookup('flip.example-tailnet.ts.net')).rejects.toMatchObject({ code: 'ENOTFOUND' });
    expect(lookup.calls.length).toBe(3);

    const fnLookup = createMockLookup((host: string) => (
      host === 'fn.example-tailnet.ts.net' ? { addresses: ['100.64.0.50'] } : undefined
    ));
    expect((await fnLookup('fn.example-tailnet.ts.net'))[0].address).toBe('100.64.0.50');
    await expect(fnLookup('nope.example-tailnet.ts.net')).rejects.toMatchObject({ code: 'ENOTFOUND' });
  });
});

describe('fake tailscale execFile fixture', () => {
  it('supports callback and promise styles and records invocations', async () => {
    const stdout = FIXTURES.runningStatusJson();
    const runner = createFakeTailscaleExec({ stdout });
    const fromCallback = await new Promise<string>((resolve, reject) => {
      runner('tailscale', ['status', '--json'], {}, (err: any, out: string) => (err ? reject(err) : resolve(out)));
    });
    expect(JSON.parse(fromCallback).BackendState).toBe('Running');
    const fromPromise = await runner('tailscale', ['status', '--json']);
    expect(JSON.parse(fromPromise.stdout).MagicDNSSuffix).toBe('example-tailnet.ts.net');
    expect(runner.calls.length).toBe(2);
    expect(runner.calls[0].file).toBe('tailscale');
    expect(runner.calls[0].args).toEqual(['status', '--json']);
  });

  it('simulates missing CLI, non-zero exit, and retry sequences', async () => {
    const enoent = Object.assign(new Error('spawn tailscale ENOENT'), { code: 'ENOENT' });
    const missing = createFakeTailscaleExec({ error: enoent });
    await expect(missing('tailscale', ['status', '--json'])).rejects.toMatchObject({ code: 'ENOENT' });

    const failing = createFakeTailscaleExec({ code: 1, stderr: 'not logged in' });
    await expect(failing('tailscale', ['status', '--json'])).rejects.toMatchObject({ code: 1, stderr: 'not logged in' });

    const sequence = createFakeTailscaleExec({
      sequence: [
        { code: 1, stderr: 'BackendState stopped' },
        { stdout: FIXTURES.runningStatusJson() },
      ],
    });
    await expect(sequence('tailscale', ['status', '--json'])).rejects.toMatchObject({ code: 1 });
    const ok = await sequence('tailscale', ['status', '--json']);
    expect(JSON.parse(ok.stdout).BackendState).toBe('Running');
    expect(sequence.calls.length).toBe(2);
  });
});

describe('tailnet discovery provider (production tailnet-discovery.cjs)', () => {
  it('parses fixture status JSON into normalized peers and self metadata', () => {
    const parsed = parseTailscaleStatus(FIXTURES.runningStatusJson());
    expect(parsed.ok).toBe(true);
    expect(parsed.source).toBe('tailscale-status');
    expect(parsed.backendState).toBe('Running');
    expect(parsed.running).toBe(true);
    expect(parsed.magicDnsSuffix).toBe('example-tailnet.ts.net');
    expect(parsed.self).toMatchObject({
      hostname: 'studio',
      dnsName: 'studio.example-tailnet.ts.net',
      online: true,
      os: 'macOS',
    });
    expect(parsed.peers.map((p: any) => p.hostname).sort()).toEqual(['laptop', 'relay', 'tower']);
    const tower = parsed.peers.find((p: any) => p.hostname === 'tower');
    expect(tower).toMatchObject({
      dnsName: 'tower.example-tailnet.ts.net',
      ips: ['100.64.0.20', 'fd7a:115c:a1e0::20'],
      online: true,
      os: 'linux',
      tags: ['tag:serial'],
    });
    expect(tower.hosts).toContain('tower.example-tailnet.ts.net');
    expect(tower.hosts).toContain('100.64.0.20');
    // Online peers sort first.
    const onlineFlags = parsed.peers.map((p: any) => p.online);
    expect(onlineFlags.indexOf(false)).toBeGreaterThan(onlineFlags.lastIndexOf(true));
  });

  it('drops non-tailnet peers and reports stopped / needs-login states honestly', () => {
    const status = FIXTURES.runningStatus();
    status.Peer['nodekey:bad'] = {
      HostName: 'evil',
      DNSName: 'evil.example.com.',
      TailscaleIPs: ['8.8.8.8', '127.0.0.1'],
      Online: true,
      OS: 'linux',
    };
    const parsed = parseTailscaleStatus(status);
    expect(parsed.ok).toBe(true);
    expect(parsed.peers.some((p: any) => p.hostname === 'evil')).toBe(false);

    const stopped = parseTailscaleStatus(FIXTURES.stoppedStatus());
    expect(stopped.ok).toBe(true);
    expect(stopped.running).toBe(false);
    expect(stopped.peers).toEqual([]);

    const needsLogin = parseTailscaleStatus(FIXTURES.needsLoginStatus());
    expect(needsLogin.ok).toBe(true);
    expect(needsLogin.running).toBe(false);
    expect(needsLogin.peers).toEqual([]);

    const malformed = parseTailscaleStatus(FIXTURES.malformedStatusJson());
    expect(malformed.ok).toBe(false);
    expect(malformed.reason).toBe('invalid-json');
    expect(malformed.peers).toEqual([]);
  });

  it('runs the fixture fake execFile and maps CLI failures to manual fallback reasons', async () => {
    const okExec = createFakeTailscaleExec({ stdout: FIXTURES.runningStatusJson() });
    const ok = await discoverTailnetPeers({ execFile: okExec });
    expect(ok.ok).toBe(true);
    expect(ok.running).toBe(true);
    expect(ok.peers.length).toBe(3);
    expect(okExec.calls[0].file).toBe('tailscale');
    expect(okExec.calls[0].args).toEqual(['status', '--json']);

    const missingExec = createFakeTailscaleExec({
      error: Object.assign(new Error('spawn tailscale ENOENT'), { code: 'ENOENT' }),
    });
    const missing = await discoverTailnetPeers({ execFile: missingExec });
    expect(missing).toMatchObject({ ok: false, reason: 'tailscale-unavailable', peers: [] });

    const timeoutExec = createFakeTailscaleExec({
      error: Object.assign(new Error('timeout'), { killed: true }),
    });
    const timedOut = await discoverTailnetPeers({ execFile: timeoutExec });
    expect(timedOut).toMatchObject({ ok: false, reason: 'tailscale-timeout', peers: [] });

    const failingExec = createFakeTailscaleExec({ code: 1, stderr: 'not logged in' });
    const failing = await discoverTailnetPeers({ execFile: failingExec });
    expect(failing.ok).toBe(false);
    expect(failing.reason).toBe('tailscale-error');
    expect(failing.peers).toEqual([]);

    const badJsonExec = createFakeTailscaleExec({ stdout: FIXTURES.malformedStatusJson() });
    const badJson = await discoverTailnetPeers({ execFile: badJsonExec });
    expect(badJson.ok).toBe(false);
    expect(badJson.reason).toBe('invalid-json');
    expect(badJson.peers).toEqual([]);
  });

  it('pairs discovered fixture peers (MagicDNS pinned via mock lookup)', async () => {
    const discovered = parseTailscaleStatus(FIXTURES.runningStatus());
    const lookup = createMockLookup({
      'tower.example-tailnet.ts.net': { addresses: ['100.64.0.20', 'fd7a:115c:a1e0::20'] },
    });
    const paired = await pairNetSerialTarget({
      host: 'tower.example-tailnet.ts.net',
      port: 9400,
      name: 'Tower Serial',
      lookup,
    });
    expect(paired.ok).toBe(true);
    expect(paired.peer).toMatchObject({
      dnsName: 'tower.example-tailnet.ts.net',
      ip: '100.64.0.20',
      addresses: ['100.64.0.20', 'fd7a:115c:a1e0::20'],
      name: 'Tower Serial',
    });
    // The paired record satisfies requirePaired for both IP and MagicDNS spellings.
    const peers = paired.peers;
    expect(validateTailnetTarget('100.64.0.20', 9400, { requirePaired: true, peers }).allowed).toBe(true);
    expect(validateTailnetTarget('tower.example-tailnet.ts.net', 9400, { requirePaired: true, peers }).allowed).toBe(true);
    expect(discovered.peers.some((p: any) => p.hosts.includes('100.64.0.20'))).toBe(true);
    expect(lookup.calls.length).toBe(1);
  });
});

describe('tailnet policy integration with fixtures', () => {
  it('pairs fixture peers by IP and MagicDNS, pinning the validated DNS answer', async () => {
    const status = FIXTURES.runningStatus();
    const peers = tailscalePeers(status);

    const byIp = validateTailnetTarget('100.64.0.20', 4001, { requirePaired: true, peers });
    expect(byIp.allowed).toBe(true);
    expect(byIp.kind).toBe('tailnet-ipv4');
    expect(byIp.peer.hostname).toBe('tower');

    const lookup = createMockLookup({
      'tower.example-tailnet.ts.net': { addresses: ['100.64.0.20', 'fd7a:115c:a1e0::20'] },
    });
    const resolved = await resolveTailnetTarget('tower.example-tailnet.ts.net', 4001, {
      requirePaired: true,
      peers,
      lookup,
    });
    expect(resolved.allowed).toBe(true);
    expect(resolved.kind).toBe('magicdns');
    expect(resolved.connectHost).toBe('100.64.0.20');
    expect(resolved.resolvedAddresses).toEqual(['100.64.0.20', 'fd7a:115c:a1e0::20']);
    expect(lookup.calls.length).toBe(1);
  });

  it('rejects offline/unpaired peers, DNS rebinding, loopback answers and DNS errors', async () => {
    const status = FIXTURES.runningStatus();
    const online = onlinePeers(status);

    const offline = validateTailnetTarget('100.64.0.30', 4001, { requirePaired: true, peers: online });
    expect(offline.allowed).toBe(false);
    expect(offline.reason).toBe('unpaired-peer');

    const unknown = validateTailnetTarget('100.64.9.9', 4001, { requirePaired: true, peers: online });
    expect(unknown.allowed).toBe(false);
    expect(unknown.reason).toBe('unpaired-peer');

    const mismatchLookup = createMockLookup({
      'tower.example-tailnet.ts.net': { addresses: ['100.64.0.99'] },
    });
    const mismatch = await resolveTailnetTarget('tower.example-tailnet.ts.net', 4001, {
      requirePaired: true,
      peers: online,
      lookup: mismatchLookup,
    });
    expect(mismatch.allowed).toBe(false);
    expect(mismatch.reason).toBe('peer-ip-mismatch');

    for (const badAddress of ['127.0.0.1', '169.254.169.254', '8.8.8.8']) {
      const badLookup = createMockLookup({
        'tower.example-tailnet.ts.net': { addresses: [badAddress] },
      });
      const bad = await resolveTailnetTarget('tower.example-tailnet.ts.net', 4001, {
        requirePaired: true,
        peers: online,
        lookup: badLookup,
      });
      expect(bad.allowed, badAddress).toBe(false);
      expect(bad.reason, badAddress).toBe('resolved-address-rejected');
    }

    const mixedLookup = createMockLookup({
      'tower.example-tailnet.ts.net': { addresses: ['100.64.0.20', '127.0.0.1'] },
    });
    const mixed = await resolveTailnetTarget('tower.example-tailnet.ts.net', 4001, {
      requirePaired: true,
      peers: online,
      lookup: mixedLookup,
    });
    expect(mixed.allowed).toBe(false);
    expect(mixed.reason).toBe('resolved-address-rejected');

    const nxdomain = await resolveTailnetTarget('tower.example-tailnet.ts.net', 4001, {
      requirePaired: true,
      peers: online,
      lookup: createMockLookup({}),
    });
    expect(nxdomain.allowed).toBe(false);
    expect(nxdomain.reason).toBe('dns-error');
    expect(nxdomain.error).toMatch(/ENOTFOUND/);

    const timeout = await resolveTailnetTarget('tower.example-tailnet.ts.net', 4001, {
      requirePaired: true,
      peers: online,
      lookup: createMockLookup({
        'tower.example-tailnet.ts.net': { timeout: true },
      }),
    });
    expect(timeout.allowed).toBe(false);
    expect(timeout.reason).toBe('dns-error');
    expect(timeout.error).toMatch(/timed out/i);
  });

  it('resolves each connection once and rejects a later rebound answer', async () => {
    const peers = onlinePeers(FIXTURES.runningStatus());
    const lookup = createMockLookup({
      'tower.example-tailnet.ts.net': {
        sequence: [
          { addresses: ['100.64.0.20'] },
          { addresses: ['100.64.0.99'] },
        ],
      },
    });
    const first = await resolveTailnetTarget('tower.example-tailnet.ts.net', 4001, {
      requirePaired: true,
      peers,
      lookup,
    });
    expect(first.allowed).toBe(true);
    expect(first.connectHost).toBe('100.64.0.20');
    const second = await resolveTailnetTarget('tower.example-tailnet.ts.net', 4001, {
      requirePaired: true,
      peers,
      lookup,
    });
    expect(second.allowed).toBe(false);
    expect(second.reason).toBe('peer-ip-mismatch');
    expect(lookup.calls.length).toBe(2);
  });

  it('handles IPv6-only tailnet peers and stopped/needs-login fallbacks', async () => {
    const status = buildTailscaleStatus({
      peers: [
        { hostname: 'v6host', dnsName: 'v6host.example-tailnet.ts.net.', ips: ['fd7a:115c:a1e0::25'], online: true },
      ],
    });
    const peers = onlinePeers(status);
    expect(peers.length).toBe(1);
    const target = validateTailnetTarget('fd7a:115c:a1e0::25', 4001, { requirePaired: true, peers });
    expect(target.allowed).toBe(true);
    expect(target.kind).toBe('tailnet-ipv6');
    const resolved = await resolveTailnetTarget('fd7a:115c:a1e0::25', 4001, { requirePaired: true, peers });
    expect(resolved.allowed).toBe(true);
    expect(resolved.connectHost).toBe('fd7a:115c:a1e0::25');

    for (const fixture of [FIXTURES.stoppedStatus(), FIXTURES.needsLoginStatus()]) {
      const peersWhenDown = onlinePeers(fixture);
      expect(peersWhenDown).toEqual([]);
      const rejected = validateTailnetTarget('tower.example-tailnet.ts.net', 4001, {
        requirePaired: true,
        peers: peersWhenDown,
      });
      expect(rejected.allowed).toBe(false);
      expect(rejected.reason).toBe('unpaired-peer');
    }

    // Non-tailnet hostnames are rejected before any DNS resolution is attempted.
    let lookupCalls = 0;
    const nonTailnet = await resolveTailnetTarget('example.com', 4001, {
      lookup: async () => { lookupCalls += 1; return [{ address: '100.64.0.20', family: 4 }]; },
    });
    expect(nonTailnet.allowed).toBe(false);
    expect(nonTailnet.reason).toBe('non-tailnet-hostname');
    expect(lookupCalls).toBe(0);
  });
});
