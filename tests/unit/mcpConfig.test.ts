import { describe, it, expect } from 'vitest';
import {
  buildMcpConfigSnippet,
  buildMcpServerUrl,
  getCopyConfigAvailability,
  isLoopbackMcpHost,
  isValidMcpHost,
  isValidMcpPort,
} from '../../src/ui/mcpConfig';

describe('MCP Copy Config snippet (D-5)', () => {
  it('builds a valid mcpServers JSON snippet for the default endpoint', () => {
    const snippet = buildMcpConfigSnippet({ enabled: true, host: '127.0.0.1', port: 9381, token: null });
    const parsed = JSON.parse(snippet.json);

    expect(parsed.mcpServers.SeeleLink.url).toBe('http://127.0.0.1:9381/mcp');
    expect(parsed.mcpServers.SeeleLink.headers).toBeUndefined();
    expect(snippet.url).toBe('http://127.0.0.1:9381/mcp');
  });

  it('includes the token as a Bearer Authorization header', () => {
    const snippet = buildMcpConfigSnippet({
      enabled: true,
      host: '192.0.2.10',
      port: 9481,
      token: 'secret-token',
    });
    const parsed = JSON.parse(snippet.json);

    expect(parsed.mcpServers.SeeleLink.url).toBe('http://192.0.2.10:9481/mcp');
    expect(parsed.mcpServers.SeeleLink.headers).toEqual({
      Authorization: 'Bearer secret-token',
    });
  });

  it('omits empty / whitespace tokens', () => {
    const parsed = JSON.parse(buildMcpConfigSnippet({ host: '127.0.0.1', port: 9381, token: '   ' }).json);
    expect(parsed.mcpServers.SeeleLink.headers).toBeUndefined();
  });

  it('brackets IPv6 hosts so the URL stays valid', () => {
    expect(buildMcpServerUrl({ host: '::1', port: 9381 })).toBe('http://[::1]:9381/mcp');
  });

  it('falls back to the default host/port when values are missing', () => {
    expect(buildMcpServerUrl({ host: '', port: 0 })).toBe('http://127.0.0.1:9381/mcp');
  });

  describe('host / port validation mirrors startMcpServer', () => {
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
  });

  describe('availability', () => {
    const base = { enabled: true, host: '127.0.0.1', port: 9381, tokenSet: false, listening: true, dirty: false };

    it('is enabled when the persisted server is valid and listening', () => {
      expect(getCopyConfigAvailability(base).enabled).toBe(true);
      expect(getCopyConfigAvailability({ ...base, tokenSet: true }).enabled).toBe(true);
    });

    it('disables when MCP is off', () => {
      expect(getCopyConfigAvailability({ ...base, enabled: false }))
        .toEqual({ enabled: false, reason: 'MCP Server 未启用' });
    });

    it('disables while the form is dirty', () => {
      expect(getCopyConfigAvailability({ ...base, dirty: true }))
        .toEqual({ enabled: false, reason: '有未保存修改，请先保存' });
    });

    it('disables for an invalid host', () => {
      expect(getCopyConfigAvailability({ ...base, host: 'http://127.0.0.1' }))
        .toEqual({ enabled: false, reason: 'Host 无效' });
    });

    it('disables for an invalid port', () => {
      for (const port of [0, -1, 65536, 1.5]) {
        expect(getCopyConfigAvailability({ ...base, port }))
          .toEqual({ enabled: false, reason: 'Port 必须是 1-65535 的整数' });
      }
    });

    it('requires a token for a non-loopback host', () => {
      expect(getCopyConfigAvailability({ ...base, host: '192.0.2.10', tokenSet: false }))
        .toEqual({ enabled: false, reason: '非回环 Host 必须配置 token' });
      expect(getCopyConfigAvailability({ ...base, host: '192.0.2.10', tokenSet: true }).enabled).toBe(true);
    });

    it('disables when the server is not listening', () => {
      expect(getCopyConfigAvailability({ ...base, listening: false }))
        .toEqual({ enabled: false, reason: 'MCP Server 未运行' });
    });
  });
});