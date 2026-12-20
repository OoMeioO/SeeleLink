import { describe, it, expect } from 'vitest';
import { createRequire } from 'module';

const require = createRequire(import.meta.url);
const {
  isLoopbackMcpHost,
  isValidMcpHost,
  isValidMcpPort,
  validateMcpServerConfig,
  buildMcpCopyConfig,
} = require('../../electron/mcp-config.cjs');

describe('main-process MCP config validation (condition 3)', () => {
  it('accepts loopback, hostnames, IPv4 and IPv6', () => {
    for (const host of ['127.0.0.1', 'localhost', 'example.test', '192.0.2.10', '::1', '[::1]']) {
      expect(isValidMcpHost(host)).toBe(true);
    }
    expect(isLoopbackMcpHost('127.0.0.1')).toBe(true);
    expect(isLoopbackMcpHost('localhost')).toBe(true);
    expect(isLoopbackMcpHost('::1')).toBe(true);
    expect(isLoopbackMcpHost('[::1]')).toBe(true);
    expect(isLoopbackMcpHost('192.0.2.10')).toBe(false);
  });

  it('rejects scheme/path/whitespace hosts', () => {
    for (const host of ['', '   ', 'http://127.0.0.1', '127.0.0.1/path', 'host name', 'user@host']) {
      expect(isValidMcpHost(host)).toBe(false);
    }
  });

  it('accepts only integer ports 1-65535', () => {
    for (const port of [1, 9381, 65535, '9381']) expect(isValidMcpPort(port)).toBe(true);
    for (const port of [0, -1, 65536, 1.5, 'abc', null, undefined]) expect(isValidMcpPort(port)).toBe(false);
  });

  it('rejects disabled MCP', () => {
    expect(validateMcpServerConfig({ enabled: false, host: '127.0.0.1', port: 9381 }))
      .toEqual({ ok: false, error: 'MCP Server 未启用' });
  });

  it('rejects invalid host/port', () => {
    expect(validateMcpServerConfig({ enabled: true, host: 'http://bad', port: 9381 }))
      .toEqual({ ok: false, error: 'Host 无效' });
    for (const port of [0, -1, 65536, 1.5]) {
      expect(validateMcpServerConfig({ enabled: true, host: '127.0.0.1', port }))
        .toEqual({ ok: false, error: 'Port 必须是 1-65535 的整数' });
    }
  });

  it('requires a token for a non-loopback host', () => {
    expect(validateMcpServerConfig({ enabled: true, host: '192.0.2.10', port: 9381, token: null }))
      .toEqual({ ok: false, error: '非回环 Host 必须配置 token' });
    expect(validateMcpServerConfig({ enabled: true, host: '192.0.2.10', port: 9381, token: 'secret-token' }))
      .toEqual({ ok: true, error: null });
  });

  it('allows a loopback host without a token', () => {
    expect(validateMcpServerConfig({ enabled: true, host: '127.0.0.1', port: 9381, token: null }))
      .toEqual({ ok: true, error: null });
  });

  it('builds the snippet from the persisted token (restart path)', () => {
    const snippet = buildMcpCopyConfig({ enabled: true, host: '127.0.0.1', port: 9381, token: 'stored-token' });
    const parsed = JSON.parse(snippet.json);
    expect(parsed.mcpServers.SeeleLink.url).toBe('http://127.0.0.1:9381/mcp');
    expect(parsed.mcpServers.SeeleLink.headers).toEqual({ Authorization: 'Bearer stored-token' });
  });

  it('omits headers when no token is persisted', () => {
    const parsed = JSON.parse(buildMcpCopyConfig({ enabled: true, host: '127.0.0.1', port: 9381, token: null }).json);
    expect(parsed.mcpServers.SeeleLink.headers).toBeUndefined();
  });
});