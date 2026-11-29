import { describe, it, expect } from 'vitest';
import { createRequire } from 'module';

const require = createRequire(import.meta.url);
const { getAdapter, getCapabilities } = require('../../electron/platform/index.cjs');
const { buildDarwinMenuTemplate } = require('../../electron/platform/menu-template.cjs');

describe('platform adapters', () => {
  it('darwin: native traffic lights + zsh shell + /dev/cu serial', () => {
    const caps = getCapabilities('darwin');
    expect(caps.os).toBe('darwin');
    expect(caps.window.chrome).toBe('native-traffic-lights');
    expect(caps.window.menu).toBe('native');
    expect(caps.window.modifiers).toBe('cmd');
    expect(caps.features.powershell).toBe(false);
    expect(caps.features.automation).toBe(false);
    expect(caps.features.gdiCapture).toBe(false);
    expect(caps.shells.map((s: any) => s.id)).toEqual(['cmd']);
    expect(['Zsh', 'Bash']).toContain(caps.shells[0].label);
    expect(caps.serial.pattern).toBe('/dev/cu.');
    expect(caps.update.install).toBe('installer');

    const adapter = getAdapter('darwin');
    expect(adapter.windowOptions().titleBarStyle).toBe('hiddenInset');
    expect(adapter.windowOptions().trafficLightPosition).toEqual({ x: 16, y: 7 });
    expect(adapter.serialAccept('/dev/cu.usbserial-110')).toBe(true);
    expect(adapter.serialAccept('/dev/tty.usbmodem12')).toBe(true);
    expect(adapter.serialAccept('COM3')).toBe(false);
    const shell = adapter.resolveShell('bash');
    expect(shell.file.startsWith('/bin/')).toBe(true);
    expect(shell.args).toEqual(['-l']);
  });

  it('win32: custom chrome + powershell & bash + COM serial', () => {
    const caps = getCapabilities('win32');
    expect(caps.os).toBe('win32');
    expect(caps.window.chrome).toBe('custom');
    expect(caps.window.menu).toBe('in-window');
    expect(caps.window.modifiers).toBe('ctrl');
    expect(caps.features.powershell).toBe(true);
    expect(caps.features.automation).toBe(true);
    expect(caps.features.gdiCapture).toBe(true);
    expect(caps.shells.map((s: any) => s.id)).toEqual(['powershell', 'cmd']);
    expect(caps.serial.pattern).toBe('COM');
    expect(caps.update.install).toBe('nsis-silent');

    const adapter = getAdapter('win32');
    expect(adapter.windowOptions()).toEqual({ frame: false });
    expect(adapter.adb.name).toBe('adb.exe');
    expect(adapter.adb.finder).toContain('where');
    expect(adapter.serialAccept('COM12')).toBe(true);
    expect(adapter.serialAccept('/dev/cu.usb')).toBe(false);
    const ps = adapter.resolveShell('powershell');
    expect(ps.file).toBe('powershell.exe');
    expect(ps.conpty).toBe(true);
    const bash = adapter.resolveShell('bash');
    expect(bash.args).toEqual(['--login', '-i']);
    expect(bash.conpty).toBe(false);
  });

  it('linux: custom chrome + bash + /dev/tty serial', () => {
    const caps = getCapabilities('linux');
    expect(caps.window.chrome).toBe('custom');
    expect(caps.window.menu).toBe('in-window');
    expect(caps.features.powershell).toBe(false);
    expect(caps.features.gdiCapture).toBe(false);
    expect(caps.shells.map((s: any) => s.id)).toEqual(['cmd']);
    expect(caps.update.install).toBe('external');

    const adapter = getAdapter('linux');
    expect(adapter.serialAccept('/dev/ttyUSB0')).toBe(true);
    expect(adapter.serialAccept('COM3')).toBe(false);
    expect(adapter.resolveShell().file).toMatch(/bash|^sh$/);
  });

  it('rejects unknown platform', () => {
    expect(() => getAdapter('aix')).toThrow(/Unsupported platform/);
  });
});

describe('darwin menu template', () => {
  const template = buildDarwinMenuTemplate({ appName: 'SeeleLink' });
  const labels = template.map((m: any) => m.label);
  const appMenu = template[0];
  const fileMenu = template[1];

  it('has the expected top-level menus', () => {
    expect(labels).toEqual(['SeeleLink', '文件', '编辑', '显示', '窗口', '帮助']);
  });

  it('exposes settings and quit with standard shortcuts', () => {
    const settings = appMenu.submenu.find((i: any) => i.label === '设置…');
    expect(settings.accelerator).toBe('Command+,');
    const quit = appMenu.submenu.find((i: any) => i.role === 'quit');
    expect(quit.label).toBe('退出 SeeleLink');
    expect(appMenu.submenu.some((i: any) => i.role === 'about')).toBe(true);
  });

  it('close window uses Cmd+Shift+W to avoid the tab shortcut', () => {
    const close = fileMenu.submenu.find((i: any) => i.role === 'close');
    expect(close.accelerator).toBe('Command+Shift+W');
  });

  it('edit menu uses standard roles', () => {
    expect(template[2].role).toBe('editMenu');
    expect(template[4].role).toBe('windowMenu');
  });
});
