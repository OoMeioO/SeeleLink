import { describe, it, expect } from 'vitest';
import { createRequire } from 'module';
import {
  isLoopbackMcpHost as rendererIsLoopback,
  isValidMcpHost as rendererIsValidHost,
} from '../../src/ui/mcpConfig';

const require = createRequire(import.meta.url);
const main = require('../../electron/mcp-config.cjs');

const HOSTS = [
  // valid loopback / LAN / IPv6
  '127.0.0.1',
  'localhost',
  '192.0.2.10',
  'example.test',
  '::1',
  '[::1]',
  '2001:db8::1',
  '::ffff:192.0.2.1',
  '1:2:3:4:5:6:192.0.2.1',
  'fe80::1%eth0',
  'fe80::1%eth0-1',
  'fe80::1%a.b',
  'fe80::1%eth0:1',
  '::1%eth0',
  // invalid zone IDs
  'fe80::1%eth0!',
  'fe80::1%eth0%foo',
  'fe80::1%',
  'fe80::1%a_b',
  'fe80::1%a b',
  'fe80::1%eth0/24',
  // invalid IPv4
  '01.2.3.4',
  '00.0.0.0',
  '1.2.3.04',
  '256.1.1.1',
  '1.2.3',
  '1.2.3.4.',
  '1.2.3.4.5',
  '1.2.3.4 ',
  ' 1.2.3.4',
  // invalid IPv6
  '1:2:3:4:5:6:7:8:9',
  ':::',
  '1::2::3',
  '1:2:3:4:5:6:7',
  '1:2:3:4:5:6:7:8::',
  '1:2:3:4:5:6:7:8:',
  '1:2:3:4:5:6::192.0.2.1',
  '1:2:3:4:5:6:7::192.0.2.1',
  '1:2:3:4:5:6:7:192.0.2.1',
  'fe80::1%',
  '::1%',
  '::ffff:999.1.1.1',
  '::ffff:01.2.3.4',
  // scheme / path / whitespace / userinfo
  '',
  '   ',
  'http://127.0.0.1',
  '127.0.0.1/path',
  '127.0.0.1\\path',
  'host name',
  'user@host',
  '-bad.com',
  'bad-.com',
  'a..b',
  '[::1',
  '::1]',
];

describe('renderer/main MCP host validation parity (condition 2)', () => {
  it('isValidMcpHost matches the main-process net.isIP-based validator', () => {
    const mismatches = HOSTS.filter((host) => rendererIsValidHost(host) !== main.isValidMcpHost(host));
    expect(mismatches, `mismatched hosts: ${JSON.stringify(mismatches)}`).toEqual([]);
  });

  it('isLoopbackMcpHost matches the main-process validator', () => {
    for (const host of HOSTS) {
      expect(rendererIsLoopback(host), host).toBe(main.isLoopbackMcpHost(host));
    }
  });

  it('explicitly rejects the invalid values called out by the Auditor', () => {
    for (const host of [
      '01.2.3.4',
      '1:2:3:4:5:6:7:8:9',
      ':::',
      '1::2::3',
      '1:2:3:4:5:6:7:8::',
      'fe80::1%eth0!',
      'fe80::1%eth0%foo',
      'fe80::1%',
      'http://127.0.0.1',
      '127.0.0.1/path',
    ]) {
      expect(rendererIsValidHost(host), host).toBe(false);
      expect(main.isValidMcpHost(host), host).toBe(false);
    }
  });

  it('explicitly accepts valid loopback/LAN/IPv6 values', () => {
    for (const host of ['127.0.0.1', '192.0.2.10', '::1', '[::1]', '2001:db8::1', '::ffff:192.0.2.1', 'fe80::1%eth0', 'example.test']) {
      expect(rendererIsValidHost(host), host).toBe(true);
      expect(main.isValidMcpHost(host), host).toBe(true);
    }
  });
});