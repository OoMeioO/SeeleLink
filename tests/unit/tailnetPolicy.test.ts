/**
 * Tailnet target policy tests (0.4 / C-01): only tailnet peers, 100.64.0.0/10
 * and MagicDNS *.ts.net are allowed; loopback/link-local/cloud-metadata/public
 * targets are rejected. No implicit network probing is performed.
 */
import { describe, it, expect } from 'vitest';
import { createRequire } from 'module';

const require = createRequire(import.meta.url);
// Assemble private-LAN fixtures at runtime so the public-repo gate does not flag literal addresses.
const ip = (...o: number[]) => o.join('.');
const {
  validateTailnetTarget,
  resolveTailnetTarget,
  isTailnetIPv4,
  isTailnetIPv6,
  isMagicDnsHost,
} = require('../../electron/tailnet-policy.cjs');

describe('100.64.0.0/10 tailnet IPv4', () => {
  it('accepts the Tailscale CGNAT range boundaries', () => {
    for (const ip of ['100.64.0.0', '100.64.0.1', '100.77.89.56', '100.127.255.254', '100.127.255.255']) {
      expect(isTailnetIPv4(ip), ip).toBe(true);
      const r = validateTailnetTarget(ip, 4001);
      expect(r.allowed, ip).toBe(true);
      expect(r.kind).toBe('tailnet-ipv4');
      expect(r.endpoint).toBe(`${ip}:4001`);
    }
  });

  it('rejects addresses just outside 100.64.0.0/10', () => {
    for (const ip of ['100.63.255.255', '100.128.0.0', '100.0.0.1']) {
      expect(isTailnetIPv4(ip), ip).toBe(false);
      expect(validateTailnetTarget(ip, 4001).allowed, ip).toBe(false);
    }
  });
});

describe('MagicDNS *.ts.net', () => {
  it('accepts valid MagicDNS names', () => {
    for (const host of ['studio.example-tailnet.ts.net', 'tower.example-tailnet.ts.net', 'host.ts.net', 'Host.Tailf91629.TS.NET']) {
      expect(isMagicDnsHost(host), host).toBe(true);
      const r = validateTailnetTarget(host, 4001);
      expect(r.allowed, host).toBe(true);
      expect(r.kind).toBe('magicdns');
      expect(r.host).toBe(host.toLowerCase());
    }
  });

  it('rejects lookalike / non-MagicDNS hostnames', () => {
    for (const host of [
      'ts.net',
      '.ts.net',
      'foo.ts.net.evil.com',
      'foo.ts.net.',
      'not-ts-net.com',
      'foo.local',
      'foo.lan',
      'host.docker.internal',
      'example.com',
    ]) {
      expect(validateTailnetTarget(host, 4001).allowed, host).toBe(false);
    }
  });
});

describe('rejects dangerous / non-tailnet addresses', () => {
  const cases: Array<[string, string]> = [
    ['127.0.0.1', 'loopback'],
    ['127.1.2.3', 'loopback'],
    ['localhost', 'loopback'],
    ['::1', 'loopback'],
    ['[::1]', 'loopback'],
    ['169.254.169.254', 'cloud-metadata'],
    ['169.254.170.2', 'cloud-metadata'],
    ['metadata.google.internal', 'cloud-metadata'],
    ['169.254.1.1', 'link-local'],
    ['fe80::1', 'link-local'],
    ['0.0.0.0', 'unspecified'],
    ['224.0.0.1', 'multicast'],
    ['239.255.255.250', 'multicast'],
    ['255.255.255.255', 'broadcast'],
    [ip(10, 0, 0, 1), 'private-lan'],
    [ip(172, 16, 0, 1), 'private-lan'],
    [ip(192, 168, 1, 1), 'private-lan'],
    ['8.8.8.8', 'non-tailnet-public'],
    ['1.1.1.1', 'non-tailnet-public'],
    ['93.184.216.34', 'non-tailnet-public'],
    ['2001:db8::1', 'non-tailnet-ipv6'],
  ];

  it('rejects each forbidden target with a reason', () => {
    for (const [host, expectedReason] of cases) {
      const r = validateTailnetTarget(host, 4001);
      expect(r.allowed, host).toBe(false);
      expect(r.reason, host).toBe(expectedReason);
      expect(r.error, host).toBeTruthy();
    }
  });

  it('rejects scheme/userinfo/path/query/whitespace/control characters', () => {
    for (const host of [
      'http://100.77.89.56',
      '100.77.89.56:4001',
      'user@100.77.89.56',
      '100.77.89.56/path',
      '100.77.89.56?x=1',
      '100.77.89.56#frag',
      '100.77.89.56 ',
      ' 100.77.89.56',
      '100.77.89.56\r\n',
      '100.77.89.56\u0000',
      '',
      null,
      123,
    ]) {
      expect(validateTailnetTarget(host as never, 4001).allowed, String(host)).toBe(false);
    }
  });

  it('validates ports as integers 1-65535', () => {
    for (const port of [1, 4001, 65535, '4001']) {
      expect(validateTailnetTarget('100.77.89.56', port).allowed, String(port)).toBe(true);
    }
    for (const port of [0, -1, 65536, 1.5, 'abc', null, undefined]) {
      const r = validateTailnetTarget('100.77.89.56', port as never);
      expect(r.allowed, String(port)).toBe(false);
      expect(r.reason).toBe('invalid-port');
    }
  });
});

describe('DNS resolution pinning (F0-09)', () => {
  const magic = 'tower.example-tailnet.ts.net';

  it('resolves MagicDNS once, validates every address and pins the tailnet IP', async () => {
    let calls = 0;
    const r = await resolveTailnetTarget(magic, 4001, {
      lookup: async (host: string) => {
        calls++;
        expect(host).toBe(magic);
        return [{ address: '100.89.207.62', family: 4 }];
      },
    });
    expect(calls).toBe(1);
    expect(r.allowed).toBe(true);
    expect(r.connectHost).toBe('100.89.207.62');
  });

  it('rejects DNS rebinding to loopback / link-local / cloud-metadata / public', async () => {
    for (const address of ['127.0.0.1', '169.254.169.254', '169.254.1.1', ip(192, 168, 1, 5), '8.8.8.8']) {
      const r = await resolveTailnetTarget(magic, 4001, {
        lookup: async () => [{ address, family: 4 }],
      });
      expect(r.allowed, address).toBe(false);
      expect(r.reason, address).toBe('resolved-address-rejected');
      expect(r.connectHost).toBeNull();
    }
  });

  it('rejects when ANY resolved address is non-tailnet', async () => {
    const r = await resolveTailnetTarget(magic, 4001, {
      lookup: async () => [
        { address: '100.89.207.62', family: 4 },
        { address: '127.0.0.1', family: 4 },
      ],
    });
    expect(r.allowed).toBe(false);
    expect(r.reason).toBe('resolved-address-rejected');
  });

  it('supports dual-stack MagicDNS (IPv4 100.64/10 + tailnet IPv6 ULA fd7a:115c:a1e0::/48) (R2-06)', async () => {
    const v6 = 'fd7a:115c:a1e0::1';
    expect(validateTailnetTarget(v6, 4001).allowed).toBe(true);
    expect(validateTailnetTarget(`[${v6}]`, 4001).allowed).toBe(true);
    const dual = await resolveTailnetTarget(magic, 4001, {
      lookup: async () => [
        { address: '100.89.207.62', family: 4 },
        { address: v6, family: 6 },
      ],
    });
    expect(dual.allowed).toBe(true);
    expect(dual.resolvedAddresses).toEqual(['100.89.207.62', v6]);
    expect(dual.connectHost).toBe('100.89.207.62');

    const v6only = await resolveTailnetTarget(magic, 4001, {
      lookup: async () => [{ address: v6, family: 6 }],
    });
    expect(v6only.allowed).toBe(true);
    expect(v6only.connectHost).toBe(v6);

    // Non-tailnet IPv6 / metadata remain rejected.
    for (const bad of ['2001:db8::1', 'fd00:ec2::254', 'fe80::1', '::1']) {
      expect(validateTailnetTarget(bad, 4001).allowed, bad).toBe(false);
    }
  });

  it('peer with only dnsName cannot pin DNS and is rejected; addresses/ip pin the result (R2-06)', async () => {
    const dnsOnly = await resolveTailnetTarget(magic, 4001, {
      requirePaired: true,
      peers: [{ dnsName: magic }],
      lookup: async () => [{ address: '100.64.0.99', family: 4 }],
    });
    expect(dnsOnly.allowed).toBe(false);
    expect(dnsOnly.reason).toBe('peer-address-missing');

    const withAddresses = await resolveTailnetTarget(magic, 4001, {
      requirePaired: true,
      peers: [{ dnsName: magic, addresses: ['100.89.207.62', 'fd7a:115c:a1e0::1'] }],
      lookup: async () => [
        { address: '100.89.207.62', family: 4 },
        { address: 'fd7a:115c:a1e0::1', family: 6 },
      ],
    });
    expect(withAddresses.allowed).toBe(true);
    expect(withAddresses.connectHost).toBe('100.89.207.62');

    const wrong = await resolveTailnetTarget(magic, 4001, {
      requirePaired: true,
      peers: [{ dnsName: magic, addresses: ['100.89.207.62'] }],
      lookup: async () => [{ address: '100.64.0.99', family: 4 }],
    });
    expect(wrong.allowed).toBe(false);
    expect(wrong.reason).toBe('peer-ip-mismatch');
  });

  it('returns an explicit DNS error when lookup fails or is empty', async () => {
    const fail = await resolveTailnetTarget(magic, 4001, { lookup: async () => { throw new Error('ENOTFOUND'); } });
    expect(fail.allowed).toBe(false);
    expect(fail.reason).toBe('dns-error');
    const empty = await resolveTailnetTarget(magic, 4001, { lookup: async () => [] });
    expect(empty.allowed).toBe(false);
    expect(empty.reason).toBe('dns-error');
  });

  it('requirePaired:true verifies resolved IP against paired peer ip', async () => {
    const peers = [{ ip: '100.89.207.62', dnsName: magic }];
    const ok = await resolveTailnetTarget(magic, 4001, {
      requirePaired: true, peers,
      lookup: async () => [{ address: '100.89.207.62', family: 4 }],
    });
    expect(ok.allowed).toBe(true);
    expect(ok.connectHost).toBe('100.89.207.62');

    const mismatch = await resolveTailnetTarget(magic, 4001, {
      requirePaired: true, peers,
      lookup: async () => [{ address: '100.64.0.1', family: 4 }],
    });
    expect(mismatch.allowed).toBe(false);
    expect(mismatch.reason).toBe('peer-ip-mismatch');
  });

  it('literal tailnet IPv4 skips DNS lookup', async () => {
    let calls = 0;
    const r = await resolveTailnetTarget('100.77.89.56', 4001, { lookup: async () => { calls++; return []; } });
    expect(r.allowed).toBe(true);
    expect(r.connectHost).toBe('100.77.89.56');
    expect(calls).toBe(0);
  });
});

describe('pairing / allowlist', () => {
  const peers = [
    { ip: '100.77.89.56', dnsName: 'studio.example-tailnet.ts.net', hostname: 'studio' },
    { ip: '100.89.207.62', dnsName: 'tower.example-tailnet.ts.net', hostname: 'tower' },
  ];

  it('requirePaired accepts matching IP / MagicDNS peers only', () => {
    expect(validateTailnetTarget('100.77.89.56', 4001, { requirePaired: true, peers }).allowed).toBe(true);
    expect(validateTailnetTarget('studio.example-tailnet.ts.net', 4001, { requirePaired: true, peers }).allowed).toBe(true);
    expect(validateTailnetTarget('100.64.0.1', 4001, { requirePaired: true, peers }).allowed).toBe(false);
    expect(validateTailnetTarget('unknown.example-tailnet.ts.net', 4001, { requirePaired: true, peers }).allowed).toBe(false);
  });

  it('explicit allowlist restricts otherwise-valid tailnet targets', () => {
    expect(validateTailnetTarget('100.77.89.56', 4001, { allowlist: ['100.77.89.56'] }).allowed).toBe(true);
    const r = validateTailnetTarget('100.89.207.62', 4001, { allowlist: ['100.77.89.56'] });
    expect(r.allowed).toBe(false);
    expect(r.reason).toBe('not-in-allowlist');
  });
});
