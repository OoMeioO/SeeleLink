/**
 * Regression checks for the v4.3 interaction-test defect fixes (D-01..D-12).
 * Pure/static assertions that complement the hidden Electron interaction suites.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';
import { shortcutReference } from '../../src/ui/shortcuts';
import { ZOOM_PRESETS } from '../../src/ui/components/settingsModel';
import {
  ACTIVE_VIEW_STORAGE_KEY,
  persistRestorableActiveView,
  resetUiStoreForTests,
} from '../../src/ui/store/uiStore';

const ROOT = resolve(__dirname, '../..');
const read = (rel: string) => readFileSync(resolve(ROOT, rel), 'utf8');

describe('interaction fixes (D-01..D-12)', () => {
  beforeEach(() => resetUiStoreForTests());

  it('D-10: shortcut cheat sheet matches 3-state sidebar + Omni ⌘F behaviour', () => {
    const ref = shortcutReference('darwin');
    expect(ref).toHaveLength(11);
    const text = ref.map(r => `${r.label} ${r.note || ''}`).join('\n');
    expect(text).not.toContain('折叠 / 展开连接库侧栏');
    expect(text).not.toContain('聚焦当前视图搜索');
    expect(ref.find(r => r.action === 'toggle-sidebar')?.label).toContain('侧栏');
    expect(ref.find(r => r.action === 'focus-search')?.label).toContain('命令面板');
  });

  it('D-12: zoom presets include 150%', () => {
    expect([...ZOOM_PRESETS]).toEqual([90, 100, 125, 150]);
  });

  it('D-07: persists only restorable Omni domain views (skips settings/home)', () => {
    const mem = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => (mem.has(k) ? mem.get(k)! : null),
      setItem: (k: string, v: string) => { mem.set(k, v); },
      removeItem: (k: string) => { mem.delete(k); },
    });
    persistRestorableActiveView({ kind: 'tool', id: 'serial' });
    expect(JSON.parse(mem.get(ACTIVE_VIEW_STORAGE_KEY)!)).toEqual({ kind: 'tool', id: 'serial' });
    persistRestorableActiveView({ kind: 'tool', id: 'websocket' });
    expect(JSON.parse(mem.get(ACTIVE_VIEW_STORAGE_KEY)!)).toEqual({ kind: 'tool', id: 'websocket' });
    persistRestorableActiveView({ kind: 'tool', id: 'settings' });
    persistRestorableActiveView('home');
    expect(JSON.parse(mem.get(ACTIVE_VIEW_STORAGE_KEY)!)).toEqual({ kind: 'tool', id: 'websocket' });
    vi.unstubAllGlobals();
  });

  it('D-01..D-11: App wires home overview, ⌘F search, session-guarded inspector, FTP link, unread and aria labels', () => {
    const app = read('src/ui/App.tsx');
    expect(app).toContain('omni-domain-search');
    expect(app).toContain('需先打开会话才能使用检查器');
    expect(app).toContain("setActiveView({ kind: 'tool', id: 'ftp' })");
    expect(app).toContain("homeOverview={isOmni && activeView === 'home'}");
    expect(app).toContain('onTerminalOutput={markTerminalOutput}');
    expect(app).toContain('data-testid="ftp-page"');
    expect(app).toContain('persistRestorableActiveView');
    for (const label of ['Control API 主机', 'Control API 端口', 'MCP Server 主机', 'MCP Server 端口']) {
      expect(app).toContain(`aria-label="${label}"`);
    }
  });

  it('D-01/D-04: LibrarySidebar has neutral Home overview + search, and unified Android alert', () => {
    const sb = read('src/ui/components/LibrarySidebar.tsx');
    expect(sb).toContain('homeOverview');
    expect(sb).toContain('data-testid="omni-domain-search"');
    expect(sb).toContain('data-home-overview');
    expect(sb).toContain('data-testid="domain-error-android"');
    expect(sb).toContain('data-testid="domain-empty-android"');
    expect(sb).toContain('role="alert"');
  });

  it('D-04/D-09: Android error prefix deduped; PresetPage exposes search input', () => {
    const store = read('src/ui/store/androidStore.ts');
    expect(store).not.toContain("'连接失败: ' + e.message");
    expect(store).toContain("const friendly = /failed to connect|连接失败/i.test(raw) ? '请确认设备已开启无线ADB' : raw;");
    const preset = read('src/ui/components/PresetPage.tsx');
    expect(preset).toContain('data-testid="preset-search"');
    expect(preset).toContain('type="search"');
  });
});
