import { describe, it, expect } from 'vitest';
import type { AppCapabilities } from '../../src/ui/types';
import {
  isShellTabSupported,
  shellTabLabel,
  windowChromeMode,
  showInWindowMenu,
  showWindowControls,
  supportsGdiCapture,
  shouldShowTitleBar,
  getUiMetrics,
} from '../../src/ui/platform';

const mac: AppCapabilities = {
  os: 'darwin',
  window: { chrome: 'native-traffic-lights', menu: 'native', modifiers: 'cmd' },
  shells: [{ id: 'cmd', label: 'Zsh' }],
  features: { powershell: false, cmd: false, gdiCapture: false, adb: true, serial: true, autoLaunch: true, adbBridge: true, automation: false },
  serial: { pattern: '/dev/cu.' },
  update: { install: 'installer' },
};

const win: AppCapabilities = {
  os: 'win32',
  window: { chrome: 'custom', menu: 'in-window', modifiers: 'ctrl' },
  shells: [{ id: 'powershell', label: 'PowerShell' }, { id: 'cmd', label: 'Bash' }],
  features: { powershell: true, cmd: true, gdiCapture: true, adb: true, serial: true, autoLaunch: true, adbBridge: true, automation: true },
  serial: { pattern: 'COM' },
  update: { install: 'nsis-silent' },
};

const web: AppCapabilities = {
  ...mac,
  window: { chrome: 'web', menu: 'none', modifiers: 'cmd' },
};

describe('renderer platform helpers', () => {
  it('hides PowerShell tab on macOS only', () => {
    expect(isShellTabSupported('powershell', mac)).toBe(false);
    expect(isShellTabSupported('powershell', win)).toBe(true);
    expect(isShellTabSupported('cmd', mac)).toBe(true);
    expect(isShellTabSupported('ssh', mac)).toBe(true);
  });

  it('keeps all tabs while capabilities are loading', () => {
    expect(isShellTabSupported('powershell', null)).toBe(true);
  });

  it('uses capability shell labels', () => {
    expect(shellTabLabel('cmd', mac, 'Bash')).toBe('Zsh');
    expect(shellTabLabel('cmd', win, 'Bash')).toBe('Bash');
    expect(shellTabLabel('ssh', mac, 'SSH')).toBe('SSH');
    expect(shellTabLabel('cmd', null, 'Bash')).toBe('Bash');
  });

  it('derives window chrome from capabilities', () => {
    expect(windowChromeMode(mac, false)).toBe('native-traffic-lights');
    expect(windowChromeMode(win, true)).toBe('custom');
    expect(windowChromeMode(web, true)).toBe('web');
    expect(showInWindowMenu(mac, false)).toBe(false);
    expect(showInWindowMenu(win, false)).toBe(true);
    expect(showInWindowMenu(web, false)).toBe(false);
    expect(showWindowControls(mac, false)).toBe(false);
    expect(showWindowControls(win, false)).toBe(true);
    expect(showWindowControls(web, false)).toBe(false);
  });

  it('falls back to platform when capabilities are absent', () => {
    expect(windowChromeMode(null, true)).toBe('native-traffic-lights');
    expect(windowChromeMode(null, false)).toBe('custom');
    expect(showInWindowMenu(null, true)).toBe(false);
    expect(showInWindowMenu(null, false)).toBe(true);
    expect(supportsGdiCapture(null, true)).toBe(false);
    expect(supportsGdiCapture(null, false)).toBe(true);
  });

  it('gates GDI by capability', () => {
    expect(supportsGdiCapture(mac, true)).toBe(false);
    expect(supportsGdiCapture(win, false)).toBe(true);
    expect(supportsGdiCapture(web, false)).toBe(false);
  });
});

describe('fullscreen title bar', () => {
  it('hides the custom title bar on macOS fullscreen only', () => {
    expect(shouldShowTitleBar(mac, true, true)).toBe(false);
    expect(shouldShowTitleBar(mac, false, true)).toBe(true);
    expect(shouldShowTitleBar(win, true, false)).toBe(true);
    expect(shouldShowTitleBar(web, true, false)).toBe(true);
  });

  it('falls back to platform when capabilities are absent', () => {
    expect(shouldShowTitleBar(null, true, true)).toBe(false);
    expect(shouldShowTitleBar(null, true, false)).toBe(true);
  });
});

describe('UI metrics (Atelier spec §3.6)', () => {
  it('macOS uses comfortable density: 13pt body, 6/8/12 radii, 264 sidebar', () => {
    const m = getUiMetrics('darwin');
    expect(m.baseFontSize).toBe(13);
    expect(m.titleBarHeight).toBe(28);
    expect(m.titleBarPaddingLeft).toBe(84);
    expect(m.globalBarHeight).toBe(48);
    expect(m.sessionTabBarHeight).toBe(40);
    expect(m.radiusSm).toBe(6);
    expect(m.radiusMd).toBe(8);
    expect(m.radiusLg).toBe(12);
    expect(m.statusBarHeight).toBe(24);
    expect(m.statusBarFontSize).toBe(11);
    expect(m.sidebarWidth).toBe(264);
    expect(m.sidebarItemInset).toBe(6);
    expect(m.controlHeight).toBe(32);
    expect(m.controlHeightSm).toBe(26);
    expect(m.inspectorWidth).toBe(304);
    expect(m.settingsMaxWidth).toBe(760);
    expect(m.tabPillHeight).toBe(28);
  });

  it('Windows uses compact density: 12pt body, 4/6/8 radii, 248 sidebar', () => {
    const m = getUiMetrics('win32');
    expect(m.baseFontSize).toBe(12);
    expect(m.titleBarHeight).toBe(34);
    expect(m.titleBarPaddingLeft).toBe(16);
    expect(m.globalBarHeight).toBe(44);
    expect(m.sessionTabBarHeight).toBe(36);
    expect(m.radiusSm).toBe(4);
    expect(m.radiusMd).toBe(6);
    expect(m.radiusLg).toBe(8);
    expect(m.statusBarHeight).toBe(22);
    expect(m.statusBarFontSize).toBe(11);
    expect(m.sidebarWidth).toBe(248);
    expect(m.sidebarItemInset).toBe(0);
    expect(m.controlHeight).toBe(28);
    expect(m.controlHeightSm).toBe(24);
    expect(m.inspectorWidth).toBe(288);
    expect(m.settingsMaxWidth).toBe(760);
    expect(m.tabPillHeight).toBe(32);
  });

  it('unknown platforms use Windows metrics', () => {
    expect(getUiMetrics(undefined)).toEqual(getUiMetrics('win32'));
    expect(getUiMetrics('linux')).toEqual(getUiMetrics('win32'));
  });
});
