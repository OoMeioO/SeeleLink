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
