import { describe, it, expect } from 'vitest';
import { createRequire } from 'module';

const require = createRequire(import.meta.url);
const {
  formatMcpToolCall,
  logMcpToolCall,
  redactMcpArgs,
} = require('../../electron/log-redact.cjs');

describe('MCP tool-call log redaction (condition 1)', () => {
  it('never logs the token value for mcp_api_set_config', () => {
    const captured: string[] = [];
    logMcpToolCall(
      (...args: unknown[]) => captured.push(args.map(String).join(' ')),
      'mcp_api_set_config',
      { enabled: true, host: '127.0.0.1', port: 9381, token: 'super-secret-token' },
    );
    const text = captured.join('\n');
    expect(text).toContain('mcp_api_set_config');
    expect(text).not.toContain('super-secret-token');
    expect(text).toContain('***');
  });

  it('redacts nested token/password fields at any depth', () => {
    const text = formatMcpToolCall('device_command', {
      config: { token: 'nested-secret', password: 'pw', host: '127.0.0.1' },
      name: 'ok',
    });
    expect(text).not.toContain('nested-secret');
    expect(text).not.toContain('"pw"');
    expect(text).toContain('"name":"ok"');
    expect(text).toContain('"host":"127.0.0.1"');
  });

  it('redacts tokens inside arrays', () => {
    const text = formatMcpToolCall('x', [{ token: 'arr-secret' }, { name: 'keep' }]);
    expect(text).not.toContain('arr-secret');
    expect(text).toContain('"name":"keep"');
  });

  it('keeps non-sensitive fields and handles circular args', () => {
    const circular: Record<string, unknown> = { enabled: true };
    circular.self = circular;
    const text = formatMcpToolCall('x', circular);
    expect(text).toContain('"enabled":true');
    expect(text).toContain('[Circular]');
  });

  it('redactMcpArgs does not mutate the original args', () => {
    const args = { token: 'secret', nested: { token: 'nested' } };
    const redacted = redactMcpArgs(args);
    expect(args.token).toBe('secret');
    expect(redacted.token).toBe('***');
    expect(redacted.nested.token).toBe('***');
  });
});