import { describe, it, expect } from 'vitest';
import { createRequire } from 'module';

const require = createRequire(import.meta.url);
const {
  automationGate,
  isAutomationSupported,
  AUTOMATION_UNSUPPORTED_ERROR,
} = require('../../electron/platform/index.cjs');

describe('shared automation capability gate (D-4)', () => {
  it('denies automation on macOS by design', () => {
    expect(isAutomationSupported('darwin')).toBe(false);
    expect(automationGate('darwin')).toEqual({
      allowed: false,
      error: AUTOMATION_UNSUPPORTED_ERROR,
    });
    expect(AUTOMATION_UNSUPPORTED_ERROR).toContain('桌面自动化');
  });

  it('allows automation on platforms that declare the capability', () => {
    // win32 is the only adapter that currently declares features.automation.
    expect(isAutomationSupported('win32')).toBe(true);
    expect(automationGate('win32')).toEqual({ allowed: true, error: null });
  });

  it('denies platforms that do not declare the capability (darwin / linux today)', () => {
    for (const platform of ['darwin', 'linux']) {
      expect(isAutomationSupported(platform)).toBe(false);
      expect(automationGate(platform)).toEqual({
        allowed: false,
        error: AUTOMATION_UNSUPPORTED_ERROR,
      });
    }
  });

  it('uses process.platform when no platform is passed', () => {
    const original = process.platform;
    try {
      Object.defineProperty(process, 'platform', { value: 'darwin', configurable: true });
      expect(automationGate()).toEqual({ allowed: false, error: AUTOMATION_UNSUPPORTED_ERROR });

      Object.defineProperty(process, 'platform', { value: 'win32', configurable: true });
      expect(automationGate()).toEqual({ allowed: true, error: null });
    } finally {
      Object.defineProperty(process, 'platform', { value: original, configurable: true });
    }
  });

  it('fails closed for unknown platforms', () => {
    expect(isAutomationSupported('aix')).toBe(false);
    expect(automationGate('aix').allowed).toBe(false);
  });
});