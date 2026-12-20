import { describe, it, expect } from 'vitest';
import {
  buildMcpConfigSnippet,
  buildMcpServerUrl,
  getCopyConfigAvailability,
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

  describe('availability', () => {
    it('is enabled only when MCP is enabled with a host and port', () => {
      expect(getCopyConfigAvailability({ enabled: true, host: '127.0.0.1', port: 9381 }).enabled).toBe(true);
    });

    it('explains why it is disabled', () => {
      expect(getCopyConfigAvailability({ enabled: false, host: '127.0.0.1', port: 9381 }))
        .toEqual({ enabled: false, reason: 'MCP Server 未启用' });
      expect(getCopyConfigAvailability({ enabled: true, host: '', port: 9381 }))
        .toEqual({ enabled: false, reason: '未配置 Host' });
      expect(getCopyConfigAvailability({ enabled: true, host: '127.0.0.1', port: 0 }))
        .toEqual({ enabled: false, reason: '未配置 Port' });
    });
  });
});