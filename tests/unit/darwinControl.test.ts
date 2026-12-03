import { describe, it, expect } from 'vitest';
import { createRequire } from 'module';

const require = createRequire(import.meta.url);
const { _test } = require('../../electron/platform/DarwinControl.cjs');

describe('darwin control helpers', () => {
  it('maps named keys to macOS key codes', () => {
    expect(_test.buildKeyScript(['Enter'])).toContain('key code 36');
    expect(_test.buildKeyScript(['Escape'])).toContain('key code 53');
    expect(_test.buildKeyScript(['ArrowUp'])).toContain('key code 126');
    expect(_test.buildKeyScript(['Backspace'])).toContain('key code 51');
  });

  it('builds modifier combinations', () => {
    expect(_test.buildKeyScript(['Cmd', 'c'])).toContain('keystroke "c" using {command down}');
    expect(_test.buildKeyScript(['Ctrl', 'Shift', 'ArrowUp'])).toContain('key code 126 using {control down, shift down}');
  });

  it('rejects unknown keys', () => {
    expect(() => _test.buildKeyScript(['NotAKey'])).toThrow(/Unknown key/);
    expect(() => _test.buildKeyScript([])).toThrow();
  });

  it('accepts signed coordinates (multi-display) and positive sizes', () => {
    expect(_test.asCoord(-120, 'x')).toBe(-120);
    expect(_test.asCoord(0, 'y')).toBe(0);
    expect(() => _test.asCoord(1.5, 'x')).toThrow();
    expect(_test.asSize(100, 'width')).toBe(100);
    expect(() => _test.asSize(0, 'width')).toThrow();
  });

  it('escapes AppleScript string literals', () => {
    expect(_test.escapeAppleScriptString('a"b\\c')).toBe('a\\"b\\\\c');
  });
});