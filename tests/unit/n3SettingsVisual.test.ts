import { describe, it, expect } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';
import {
  SETTINGS_SECTIONS,
  ZOOM_PRESETS,
  LANGUAGE_OPTIONS,
  getSettingsSection,
  isLightDesignTheme,
  isAtelierTheme,
  sortThemesForSettings,
  buildThemeCards,
  motionPreferenceFromStorage,
  languageFromStorage,
} from '../../src/ui/components/settingsModel';
import {
  buildServiceCards,
  buildServiceCapsules,
  serviceHealthLabel,
  snapshotFromAppConfigs,
} from '../../src/ui/components/servicesModel';
import { formatServiceCapsule } from '../../src/ui/components/globalBarModel';
import { builtinDesignThemes } from '../../src/ui/themes/design-themes';

class MemStorage {
  private map = new Map<string, string>();
  getItem(k: string) { return this.map.has(k) ? this.map.get(k)! : null; }
  setItem(k: string, v: string) { this.map.set(k, v); }
}

describe('Settings model (N3 §6.1)', () => {
  it('defines the 6 left-nav sections in order (v4.3 adds 工具)', () => {
    expect(SETTINGS_SECTIONS.map(s => s.id)).toEqual(['general', 'appearance', 'integrations', 'tools', 'workspace', 'about']);
    expect(SETTINGS_SECTIONS.map(s => s.label)).toEqual(['通用', '外观', '集成', '工具', '工作区与路径', '关于与更新']);
    expect(getSettingsSection('appearance').title).toBe('外观');
    expect(getSettingsSection('bogus' as any).id).toBe('general');
  });

  it('exposes zoom presets and Chinese-first language options', () => {
    expect([...ZOOM_PRESETS]).toEqual([90, 100, 125, 150]);
    expect(LANGUAGE_OPTIONS[0]).toMatchObject({ value: 'zh-CN', label: '简体中文' });
    expect(LANGUAGE_OPTIONS.some(o => o.value === 'en-US')).toBe(true);
  });

  it('orders Atelier 曜石 / 月白 first and keeps all 18 themes', () => {
    const sorted = sortThemesForSettings(builtinDesignThemes);
    expect(sorted).toHaveLength(18);
    expect(sorted[0].id).toBe('atelier');
    expect(sorted[1].id).toBe('atelier-light');
    expect(sorted.slice(2).some(t => t.id === 'airbnb')).toBe(true);
    expect(sorted.slice(2).some(t => t.id === 'macey-aurora')).toBe(true);
    expect(isAtelierTheme('atelier')).toBe(true);
    expect(isAtelierTheme('atelier-light')).toBe(true);
    expect(isAtelierTheme('linear')).toBe(false);
    expect(isLightDesignTheme({ id: 'atelier-light', mode: 'light' })).toBe(true);
    expect(isLightDesignTheme({ id: 'linear-light' })).toBe(true);
    expect(isLightDesignTheme({ id: 'atelier', mode: 'dark' })).toBe(false);
  });

  it('builds theme cards with active/Atelier flags', () => {
    const cards = buildThemeCards(builtinDesignThemes, 'atelier-light');
    expect(cards[0]).toMatchObject({ id: 'atelier', atelier: true, active: false, mode: 'dark' });
    expect(cards[1]).toMatchObject({ id: 'atelier-light', atelier: true, active: true, mode: 'light' });
    expect(cards.filter(c => c.active)).toHaveLength(1);
  });

  it('reads reduced-motion and language preferences safely', () => {
    const storage = new MemStorage();
    expect(motionPreferenceFromStorage(storage)).toEqual({ reducedMotion: false });
    storage.setItem('seelelink-reduced-motion', '1');
    expect(motionPreferenceFromStorage(storage)).toEqual({ reducedMotion: true });
    expect(languageFromStorage(storage)).toBe('zh-CN');
    storage.setItem('seelelink-ui-language', 'en-US');
    expect(languageFromStorage(storage)).toBe('en-US');
    storage.setItem('seelelink-ui-language', 'bogus');
    expect(languageFromStorage(storage)).toBe('zh-CN');
    expect(motionPreferenceFromStorage(null)).toEqual({ reducedMotion: false });
  });
});

describe('Integration services model (N3 / D14)', () => {
  it('builds service cards with addresses, health and token mask state', () => {
    const cards = buildServiceCards({
      control: { enabled: false, host: '127.0.0.1', port: 9380 },
      mcp: { enabled: true, host: '127.0.0.1', port: 9381, listening: false, tokenSet: true },
      webBridge: { enabled: true, host: '0.0.0.0', port: 9383, listening: true, remote: true, lanIp: '192.168.1.5', hasToken: true },
    });
    expect(cards.map(c => c.id)).toEqual(['control-api', 'mcp-server', 'web-bridge']);
    expect(cards[0]).toMatchObject({ enabled: false, running: false, health: 'disabled', address: '127.0.0.1:9380' });
    expect(cards[1]).toMatchObject({ enabled: true, running: false, health: 'error', address: '127.0.0.1:9381', tokenConfigured: true });
    expect(cards[2]).toMatchObject({ enabled: true, running: true, health: 'running', address: 'http://192.168.1.5:9383/', tokenConfigured: true });
    expect(serviceHealthLabel('running')).toBe('运行中');
    expect(serviceHealthLabel('error')).toBe('异常');
  });

  it('defaults disabled cards to loopback addresses', () => {
    const cards = buildServiceCards({});
    expect(cards[0].address).toBe('127.0.0.1:9380');
    expect(cards[1].address).toBe('127.0.0.1:9381');
    expect(cards[2].address).toBe('http://127.0.0.1:9383/');
    expect(cards.every(c => c.health === 'disabled')).toBe(true);
  });

  it('shows the D14 capsule only for enabled services and reports running counts', () => {
    expect(buildServiceCapsules({})).toEqual([]);
    expect(formatServiceCapsule(buildServiceCapsules({}))).toBe('');
    const capsules = buildServiceCapsules({
      control: { enabled: true },
      mcp: { enabled: true, listening: false },
      webBridge: { enabled: false },
    });
    expect(capsules.map(c => c.id)).toEqual(['control-api', 'mcp-server']);
    expect(formatServiceCapsule(capsules)).toBe('服务 1/2');
    const allRunning = buildServiceCapsules({ control: { enabled: true }, mcp: { enabled: true, listening: true } });
    expect(formatServiceCapsule(allRunning)).toBe('服务 2');
  });

  it('maps App config shapes into the services snapshot', () => {
    const snap = snapshotFromAppConfigs({
      control: { enabled: true, host: '127.0.0.1', port: 9380 },
      mcp: { enabled: true, host: '127.0.0.1', port: 9381, listening: true, tokenSet: true },
      webBridge: { enabled: true, host: '127.0.0.1', port: 9383, listening: true, hasToken: true },
    });
    expect(snap.control?.enabled).toBe(true);
    expect(snap.mcp?.listening).toBe(true);
    expect(snap.webBridge?.hasToken).toBe(true);
    expect(buildServiceCards(snap).every(c => c.enabled)).toBe(true);
  });
});

describe('N3 settings / visual surfaces (static)', () => {
  const read = (rel: string) => readFileSync(resolve(__dirname, '../..', rel), 'utf-8');
  const app = read('src/ui/App.tsx');
  const css = read('src/ui/index.css');

  it('renders the two-column settings page with all 6 sections and preserved ids', () => {
    for (const token of [
      'className="settings-page"', 'data-testid="settings-page"', 'className="settings-nav"',
      'settings-nav-${section.id}', 'data-settings-section={section.id}',
      'data-settings-panel="general"', 'data-settings-panel="appearance"',
      'data-settings-panel="integrations"', 'data-settings-panel="tools"',
      'data-settings-panel="workspace"', 'data-settings-panel="about"',
      'settings-tool-tabs', 'settings-tool-tab-${t.id}',
      'settings-tool-panel-presets', 'settings-tool-panel-logs', 'settings-tool-panel-ir-library',
      'settings-ir-tab-${v.id}',
      '<PresetPage', '<LogSessionsPage', '<IRPage',
      'settings-theme-grid', 'settings-theme-${card.id}', 'theme-reset-default',
      'layout-preset-select', 'zoom-preset-${v}', 'ui-language-select', 'reduced-motion-toggle',
      'service-card-control-api', 'service-card-mcp-server', 'service-card-web-bridge',
      'service-card-adb-bridge',
      'data-testid="mcp-browser-readonly-note"', 'data-testid="mcp-enabled"',
      'data-testid="mcp-host"', 'data-testid="mcp-port"', 'data-testid="mcp-save"',
      'data-testid="mcp-restart"', 'data-testid="mcp-token"', 'data-testid="mcp-copy-config"',
      'id="mcp-copy-config-reason"',
      '安全默认', '远程访问需显式配置 allowRemote 与强 token', '浏览器模式下 MCP 与部分设置只读',
      '界面语言', '减少动效', '工作区与路径', '关于与更新', '打开主题画廊',
    ]) {
      expect(app, token).toContain(token);
    }
    // Old English labels replaced in key settings areas.
    expect(app).not.toContain('>Design Theme<');
    expect(app).not.toContain('>Choose a design theme for the interface<');
  });

  it('persists language / reduced-motion preferences and applies data-reduced-motion', () => {
    for (const token of [
      "localStorage.setItem('seelelink-ui-language', uiLanguage)",
      "localStorage.setItem('seelelink-reduced-motion', reducedMotion ? '1' : '0')",
      'document.documentElement.dataset.reducedMotion',
      'motionPreferenceFromStorage()',
      'languageFromStorage()',
    ]) {
      expect(app, token).toContain(token);
    }
    expect(css).toContain('html[data-reduced-motion="1"]');
  });

  it('moves D14 service status into Settings → 集成 (no top-bar capsules in v4.3)', () => {
    expect(app).toContain('buildServiceCards');
    expect(app).toContain('snapshotFromAppConfigs');
    expect(app).toContain("setSettingsSection('integrations')");
    expect(app).toContain('webBridgeGetConfig');
    expect(app).toContain('data-testid="service-card-control-api"');
    expect(app).toContain('data-testid="service-card-mcp-server"');
    expect(app).toContain('data-testid="service-card-web-bridge"');
    expect(app).toContain('data-testid="service-card-adb-bridge"');
    expect(app).not.toContain('services={serviceCapsules}');
    const bar = read('src/ui/components/GlobalBar.tsx');
    expect(bar).toContain('global-view-name');
    expect(bar).not.toContain('service-capsule');
    expect(bar).not.toContain('adb-capsule');
    expect(bar).not.toContain('layout-switch-');
    expect(bar).not.toContain('global-theme-button');
  });

  it('DesignThemeGallery is Chinese-first and token-driven', () => {
    const src = read('src/ui/themes/DesignThemeGallery.tsx');
    for (const token of [
      '主题画廊', '内置主题', '上传 DESIGN.md', '导入 URL', '恢复默认主题',
      'data-theme-gallery-tab', 'data-theme-card', 'var(--primary', 'var(--border',
      'var(--radius-lg', 'var(--text-secondary', '深色主题', '浅色主题',
    ]) {
      expect(src, token).toContain(token);
    }
    expect(src).not.toContain('Theme Gallery</span>');
    expect(src).not.toContain('Built-in');
  });

  it('index.css provides the N3 layout / token utilities and focus/reduced-motion base', () => {
    for (const token of [
      '.settings-page', '.settings-nav', '.settings-nav-item', '.settings-content',
      '.settings-group', '.settings-row', '.settings-theme-grid', '.settings-theme-card',
      '.settings-segmented', '.service-card', '.page-shell', '.panel-card',
      ':focus-visible', 'outline: 2px solid var(--focus-ring', 'prefers-reduced-motion: reduce',
      'html[data-reduced-motion="1"]', '--font-sans', '--font-mono', '--radius-lg',
    ]) {
      expect(css, token).toContain(token);
    }
  });

  it('page components consume Atelier tokens / shared shells (internal layout unchanged)', () => {
    const pages: Array<[string, string]> = [
      ['src/ui/components/AndroidPage.tsx', 'data-testid="android-page"'],
      ['src/ui/components/DevicePage.tsx', 'data-testid="device-page"'],
      ['src/ui/components/IRPage.tsx', 'data-testid="ir-page"'],
      ['src/ui/components/FtpPage.tsx', 'data-testid="ftp-page"'],
      ['src/ui/components/PresetPage.tsx', 'data-testid="preset-page"'],
      ['src/ui/components/LogSessionsPage.tsx', 'data-testid="logs-page"'],
      ['src/ui/components/AdbBridgePage.tsx', 'data-testid="adb-bridge-page"'],
      ['src/ui/components/AdbBridgeSidebar.tsx', 'data-testid="adb-bridge-sidebar"'],
      ['src/ui/components/AdbBridgeSettings.tsx', 'data-testid="adb-bridge-settings"'],
    ];
    for (const [rel, testid] of pages) {
      const src = read(rel);
      expect(src, rel).toContain(testid);
      expect(src, rel).toContain('var(--');
    }
  });

  it('NetSerialPage keeps policy/error callout/segmented baud chips (§6.2)', () => {
    const src = read('src/ui/components/NetSerialPage.tsx');
    for (const token of [
      'data-testid="netserial-page"', 'NetSerialErrorCallout', 'callout callout--error',
      '查看详情', 'requirePaired', '不扫描网络 / 不自动连接', '8N1 固定',
      'data-active={String(b) === String(baudRes.ok', '手动添加并配对', '连接参数（8N1 固定）',
      'pairTarget', 'validateNetSerialTarget',
    ]) {
      expect(src, token).toContain(token);
    }
  });

  it('theme defaults / ANSI / tokens remain wired (N0 guarantees reused by N3)', () => {
    const tokens = read('src/ui/themes/tokens.ts');
    expect(tokens).toContain("DEFAULT_DESIGN_THEME_ID = ATELIER_THEME_ID");
    expect(tokens).toContain('TERMINAL_ANSI_PALETTE');
    const terminalTheme = read('src/ui/terminal/core/useTerminalTheme.ts');
    expect(terminalTheme).toContain('TERMINAL_ANSI_PALETTE');
    expect(terminalTheme).not.toContain('colors.primary');
    const atelier = read('src/ui/themes/design-themes/atelier.ts');
    expect(atelier).toContain("name: 'Atelier 曜石'");
    expect(atelier).toContain("name: 'Atelier 月白'");
  });
});
