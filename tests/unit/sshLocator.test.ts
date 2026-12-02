import { describe, it, expect } from 'vitest';
import { createRequire } from 'module';

const require = createRequire(import.meta.url);
const { findSsh } = require('../../electron/adb-bridge.cjs');

describe('adb-bridge findSsh', () => {
  it('prefers the Windows system OpenSSH client', () => {
    const system = 'C:\\Windows\\System32\\OpenSSH\\ssh.exe';
    expect(findSsh('win32', (p: string) => p === system)).toBe(system);
  });

  it('uses /usr/bin/ssh on macOS when present', () => {
    expect(findSsh('darwin', (p: string) => p === '/usr/bin/ssh')).toBe('/usr/bin/ssh');
  });

  it('falls back to /usr/local/bin or Homebrew ssh', () => {
    expect(findSsh('darwin', (p: string) => p === '/opt/homebrew/bin/ssh')).toBe('/opt/homebrew/bin/ssh');
    expect(findSsh('linux', (p: string) => p === '/usr/local/bin/ssh')).toBe('/usr/local/bin/ssh');
  });
});