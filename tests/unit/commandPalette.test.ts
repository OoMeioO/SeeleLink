import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';
import type { SavedConn, LayoutPreset } from '../../src/ui/types';
import type { WorkSession } from '../../src/ui/store/workspaceStore';
import {
  COMMAND_ACTIONS,
  getActionById,
  getCommonActions,
  getActionUnavailableHint,
  isActionAvailable,
  type CommandActionContext,
  type CommandActionId,
} from '../../src/ui/commandActions';
import {
  NO_MATCH_MESSAGE,
  PALETTE_PAGES,
  buildPageRows,
  buildPaletteModel,
  flattenSelectableRows,
  matchesQuery,
  moveActiveIndex,
  type BuildPaletteInput,
} from '../../src/ui/components/commandPaletteModel';
import {
  resolveShortcut,
  getShortcutLabel,
  shortcutReference,
  type ShortcutInput,
} from '../../src/ui/shortcuts';
import {
  useUiStore,
  resetUiStoreForTests,
  MAX_RECENT_CONNECTIONS,
} from '../../src/ui/store/uiStore';

function makeContext(overrides: Partial<CommandActionContext> = {}): CommandActionContext {
  return {
    platform: 'darwin',
    hasActiveSession: true,
    activeSessionKind: 'ssh',
    currentThemeId: 'atelier',
    currentThemeName: 'Atelier 曜石',
    nextThemeName: 'Atelier 月白',
    currentLayout: 'omni',
    goHome: vi.fn(),
    openSettings: vi.fn(),
    openIrLibrary: vi.fn(),
    openAdbBridge: vi.fn(),
    openShortcuts: vi.fn(),
    switchTheme: vi.fn(),
    switchLayout: vi.fn(),
    newConnection: vi.fn(),
    disconnectActive: vi.fn(),
    reconnectActive: vi.fn(),
    copySshCommand: vi.fn(),
    openInSplit: vi.fn(),
    switchTab: vi.fn(),
    openPresets: vi.fn(),
    openLogs: vi.fn(),
    pairNetSerial: vi.fn(),
    scanAndroid: vi.fn(),
    getAdbStatus: vi.fn(),
    toggleInspector: vi.fn(),
    ...overrides,
  };
}

const CONNS: SavedConn[] = [
  { id: 'c-ssh', name: 'prod-web', type: 'ssh', host: '10.0.1.12', port: '22', username: 'deploy' },
  { id: 'c-serial', name: 'ESP32 板', type: 'serial', serialPort: '/dev/cu.usbserial-1410', baudRate: '115200' },
  { id: 'c-ftp', name: '文件服务器', type: 'ftp', host: 'ftp.example.com', port: '21', username: 'ops' },
];

const SESSIONS: WorkSession[] = [
  { key: 's-ssh', kind: 'ssh', connId: 'tab-1', title: 'prod-web', conn: CONNS[0] },
  { key: 's-net', kind: 'netserial', connId: 'net-1', title: '100.64.0.12:9400', conn: null },
];

function makeInput(overrides: Partial<BuildPaletteInput> = {}): BuildPaletteInput {
  const actionContext = overrides.actionContext || makeContext();
  return {
    query: '',
    connections: CONNS,
    sessions: SESSIONS,
    activeKey: 's-ssh',
    recentConnectionIds: [],
    favoriteConnectionIds: [],
    presets: [{ id: 'deploy-apk', name: '部署 APK', description: '安装并启动 APK', category: 'android' }],
    actions: COMMAND_ACTIONS,
    actionContext,
    platform: 'darwin',
    themeName: 'Atelier 曜石',
    nextThemeName: 'Atelier 月白',
    layoutPreset: 'omni',
    ...overrides,
  };
}

// ── Action registry ──────────────────────────────────────────────────────────

describe('command action registry', () => {
  const requiredIds: CommandActionId[] = [
    'ui:openSettings', 'ui:openIrLibrary', 'ui:openAdbBridge',
    'ui:switchTheme', 'ui:switchLayout', 'ui:newConnection',
    'ssh:connect', 'serial:connect', 'netSerial:pair', 'android:scanNetwork',
    'log-session:list', 'presets:list', 'presets:get', 'adb:getStatus',
    'window:switchTab', 'ui:newFtp', 'ui:newIr', 'ui:newWebsocket', 'ui:newShell',
    'ui:disconnect', 'ui:reconnect', 'ui:copySshCommand', 'ui:openInSplit',
    'ui:openShortcuts', 'ui:toggleInspector',
  ];

  it('registers every required action id with unique colon-form ids', () => {
    const ids = COMMAND_ACTIONS.map((a) => a.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of requiredIds) expect(ids).toContain(id);
    for (const id of ids) expect(id).toMatch(/^[a-zA-Z][a-zA-Z0-9-]*:[a-zA-Z][a-zA-Z0-9]*$/);
    expect(getActionById('ui:openSettings')?.label).toBe('打开设置');
    expect(getActionById('nope:missing' as CommandActionId)).toBeUndefined();
  });

  it('marks UI-only actions and maps external contracts to the generated inventory', () => {
    const inventory = readFileSync(resolve(__dirname, '../../docs/generated-api-inventory.md'), 'utf-8');
    for (const action of COMMAND_ACTIONS) {
      const c = action.contracts;
      if (action.id.startsWith('ui:')) {
        expect(c.uiOnly, `${action.id} should be uiOnly`).toBe(true);
      }
      if (c.controlApi) {
        expect(inventory, `Control API ${c.controlApi}`).toContain(c.controlApi);
      }
      if (c.mcp) {
        expect(inventory, `MCP ${c.mcp}`).toContain(c.mcp);
      }
    }
    // Spot-check the tricky names from the spec table.
    expect(getActionById('netSerial:pair')?.contracts.controlApi).toBe('netSerial:pair');
    expect(getActionById('netSerial:pair')?.contracts.mcp).toBeUndefined();
    expect(getActionById('log-session:list')?.contracts.webBridge).toBe('log-session:list');
    expect(getActionById('log-session:list')?.contracts.mcp).toBe('log_session_list');
    expect(getActionById('log-session:list')?.contracts.controlApi).toBeUndefined();
    expect(getActionById('presets:list')?.contracts.controlApi).toBeUndefined();
    expect(getActionById('presets:list')?.contracts.mcp).toBe('presets_list');
    expect(getActionById('presets:get')?.contracts.mcp).toBe('presets_get');
    expect(getActionById('window:switchTab')?.contracts.mcp).toBe('window_switch_tab');
    expect(getActionById('adb:getStatus')?.contracts.mcp).toBe('adb_get_status');
  });

  it('exposes common actions for the empty state', () => {
    const common = getCommonActions().map((a) => a.id);
    expect(common).toEqual(expect.arrayContaining([
      'ui:newConnection', 'ui:openSettings', 'ui:switchTheme', 'ui:switchLayout', 'ui:openShortcuts',
    ]));
  });

  it('gates session-dependent actions via `when`', () => {
    const idle = makeContext({ hasActiveSession: false, activeSessionKind: null });
    const active = makeContext();
    const disconnect = getActionById('ui:disconnect')!;
    expect(isActionAvailable(disconnect, idle)).toBe(false);
    expect(getActionUnavailableHint(disconnect, idle)).toBe('没有活动的会话');
    expect(isActionAvailable(disconnect, active)).toBe(true);
    expect(getActionUnavailableHint(disconnect, active)).toBeUndefined();

    const copySsh = getActionById('ui:copySshCommand')!;
    expect(isActionAvailable(copySsh, active)).toBe(true);
    expect(isActionAvailable(copySsh, makeContext({ activeSessionKind: 'serial' }))).toBe(false);
    expect(getActionUnavailableHint(copySsh, makeContext({ activeSessionKind: 'serial' })))
      .toBe('当前没有活动的 SSH 会话');
  });

  it('executes each action against the supplied context', async () => {
    const cases: Array<[CommandActionId, keyof CommandActionContext, unknown[]?]> = [
      ['ui:openSettings', 'openSettings'],
      ['ui:openIrLibrary', 'openIrLibrary'],
      ['ui:openAdbBridge', 'openAdbBridge'],
      ['ui:goHome', 'goHome'],
      ['ui:switchTheme', 'switchTheme'],
      ['ui:openShortcuts', 'openShortcuts'],
      ['ui:toggleInspector', 'toggleInspector'],
      ['ui:newConnection', 'newConnection'],
      ['ssh:connect', 'newConnection', ['ssh']],
      ['serial:connect', 'newConnection', ['serial']],
      ['netSerial:pair', 'pairNetSerial'],
      ['android:scanNetwork', 'scanAndroid'],
      ['log-session:list', 'openLogs'],
      ['presets:list', 'openPresets'],
      ['presets:get', 'openPresets'],
      ['adb:getStatus', 'getAdbStatus'],
      ['window:switchTab', 'switchTab', ['settings']],
      ['ui:newFtp', 'newConnection', ['ftp']],
      ['ui:newIr', 'newConnection', ['ir']],
      ['ui:newWebsocket', 'newConnection', ['websocket']],
      ['ui:newShell', 'newConnection', ['shell']],
      ['ui:disconnect', 'disconnectActive'],
      ['ui:reconnect', 'reconnectActive'],
      ['ui:copySshCommand', 'copySshCommand'],
      ['ui:openInSplit', 'openInSplit'],
    ];
    for (const [id, method, args = []] of cases) {
      const ctx = makeContext();
      const def = getActionById(id)!;
      expect(isActionAvailable(def, ctx)).toBe(true);
      await def.run(ctx);
      const spy = ctx[method] as unknown as ReturnType<typeof vi.fn>;
      expect(spy, `${id} → ${String(method)}`).toHaveBeenCalledWith(...args);
    }
  });

  it('ui:switchLayout toggles between omni and classic', async () => {
    const fromOmni = makeContext({ currentLayout: 'omni' });
    await getActionById('ui:switchLayout')!.run(fromOmni);
    expect(fromOmni.switchLayout).toHaveBeenCalledWith('classic');

    const fromClassic = makeContext({ currentLayout: 'classic' });
    await getActionById('ui:switchLayout')!.run(fromClassic);
    expect(fromClassic.switchLayout).toHaveBeenCalledWith('omni');
  });
});

// ── Palette model ────────────────────────────────────────────────────────────

describe('command palette model', () => {
  it('shows 最近连接 / 收藏 / 常用动作 on an empty query', () => {
    const model = buildPaletteModel(makeInput());
    expect(model.sections.map((s) => s.id)).toEqual(['recent', 'favorites', 'actions']);
    expect(model.sections.map((s) => s.title)).toEqual(['最近连接', '收藏', '常用动作']);
    // Placeholder hint rows when there are no recent/favorite connections.
    expect(model.sections[0].rows[0].kind).toBe('hint');
    expect(model.sections[1].rows[0].kind).toBe('hint');
    expect(model.sections[2].rows.some((r) => r.actionId === 'ui:newConnection')).toBe(true);
    // Hints are not selectable.
    expect(model.selectable.every((r) => r.kind !== 'hint' && !r.disabled)).toBe(true);
  });

  it('orders recent and favorite connections and de-dupes nothing', () => {
    const model = buildPaletteModel(makeInput({
      recentConnectionIds: ['c-serial', 'c-ssh'],
      favoriteConnectionIds: ['c-ftp'],
    }));
    const recent = model.sections.find((s) => s.id === 'recent')!;
    const favorites = model.sections.find((s) => s.id === 'favorites')!;
    expect(recent.rows.map((r) => r.data?.connectionId)).toEqual(['c-serial', 'c-ssh']);
    expect(favorites.rows.map((r) => r.data?.connectionId)).toEqual(['c-ftp']);
    expect(recent.rows[0].hint).toBe('/dev/cu.usbserial-1410 · 115200');
    expect(recent.rows[1].hint).toBe('deploy@10.0.1.12:22');
  });

  it('searches connections, sessions, presets, actions and settings', () => {
    const byConn = buildPaletteModel(makeInput({ query: 'prod-web' }));
    expect(byConn.sections.find((s) => s.id === 'connections')?.rows[0].data?.connectionId).toBe('c-ssh');
    expect(byConn.sections.find((s) => s.id === 'sessions')?.rows[0].data?.sessionKey).toBe('s-ssh');

    const byHost = buildPaletteModel(makeInput({ query: '10.0.1.12' }));
    expect(byHost.sections.some((s) => s.id === 'connections')).toBe(true);

    const byPreset = buildPaletteModel(makeInput({ query: '部署' }));
    expect(byPreset.sections.find((s) => s.id === 'presets')?.rows[0].data?.presetId).toBe('deploy-apk');

    const byAction = buildPaletteModel(makeInput({ query: 'logcat' }));
    expect(byAction.sections.find((s) => s.id === 'actions')?.rows.some((r) => r.actionId === 'log-session:list')).toBe(true);

    const bySetting = buildPaletteModel(makeInput({ query: '设置' }));
    const settings = bySetting.sections.find((s) => s.id === 'settings');
    expect(settings?.rows.some((r) => r.actionId === 'ui:openSettings')).toBe(true);

    const byTheme = buildPaletteModel(makeInput({ query: '月白' }));
    expect(byTheme.sections.find((s) => s.id === 'settings')?.rows.some((r) => r.actionId === 'ui:switchTheme')).toBe(true);
  });

  it('is case-insensitive and requires all whitespace-separated tokens', () => {
    expect(matchesQuery('SSH 10.0', ['prod-web', 'ssh', 'deploy@10.0.1.12'])).toBe(true);
    expect(matchesQuery('ssh 999', ['prod-web', 'ssh', 'deploy@10.0.1.12'])).toBe(false);
    expect(matchesQuery('  ', ['anything'])).toBe(true);
    const model = buildPaletteModel(makeInput({ query: 'SSH' }));
    expect(model.selectable.length).toBeGreaterThan(0);
  });

  it('main search reaches IR 指令库 and ADB Bridge in one step (HIGH-01 / MED-01)', () => {
    const irLibrary = buildPaletteModel(makeInput({ query: 'IR 指令库' }));
    const irRows = irLibrary.sections.flatMap((s) => s.rows);
    expect(irRows.some((r) => r.id === 'action:ui:openIrLibrary' && r.actionId === 'ui:openIrLibrary')).toBe(true);
    expect(irRows.some((r) => r.id === 'page:ir-library' && r.tab === 'ir-library')).toBe(true);
    // The old "新建 IR 设备" action must no longer claim to be the command library.
    expect(irRows.some((r) => r.actionId === 'ui:newIr')).toBe(false);

    const adb = buildPaletteModel(makeInput({ query: 'ADB Bridge' }));
    const adbRows = adb.sections.flatMap((s) => s.rows);
    expect(adbRows.some((r) => r.id === 'action:ui:openAdbBridge' && r.actionId === 'ui:openAdbBridge')).toBe(true);
    expect(adbRows.some((r) => r.id === 'page:adb-bridge' && r.tab === 'adb-bridge')).toBe(true);
  });

  it('shows 没有匹配项 + common action suggestions when nothing matches', () => {
    const model = buildPaletteModel(makeInput({ query: 'zzz-no-such-thing' }));
    expect(model.sections).toEqual([]);
    expect(model.selectable).toEqual([]);
    expect(model.emptyMessage).toBe(NO_MATCH_MESSAGE);
    expect(model.suggestions.length).toBeGreaterThan(0);
    expect(model.suggestions.every((r) => r.kind === 'action' && !r.disabled)).toBe(true);
    expect(model.suggestions.some((r) => r.actionId === 'ui:newConnection')).toBe(true);
  });

  it('renders disabled session actions with an unavailable hint', () => {
    const model = buildPaletteModel(makeInput({
      query: '断开',
      actionContext: makeContext({ hasActiveSession: false, activeSessionKind: null }),
    }));
    const row = model.sections.find((s) => s.id === 'actions')?.rows.find((r) => r.actionId === 'ui:disconnect');
    expect(row).toBeTruthy();
    expect(row?.disabled).toBe(true);
    expect(row?.hint).toBe('没有活动的会话');
    expect(model.selectable.some((r) => r.actionId === 'ui:disconnect')).toBe(false);
  });

  it('shows dynamic theme/layout hints and platform-aware shortcut labels', () => {
    const mac = buildPaletteModel(makeInput({ query: '主题', platform: 'darwin' }));
    const themeRow = mac.sections.flatMap((s) => s.rows).find((r) => r.actionId === 'ui:switchTheme')!;
    expect(themeRow.hint).toBe('当前：Atelier 曜石 → Atelier 月白');

    const layoutModel = buildPaletteModel(makeInput({ query: '布局', platform: 'win32', layoutPreset: 'omni' }));
    const layoutRow = layoutModel.sections.flatMap((s) => s.rows).find((r) => r.actionId === 'ui:switchLayout')!;
    expect(layoutRow.hint).toBe('当前：Omni → 经典（N1 接入后生效）');

    const settingsWin = buildPaletteModel(makeInput({ query: '设置', platform: 'win32' }));
    const settingsRow = settingsWin.sections.flatMap((s) => s.rows).find((r) => r.actionId === 'ui:openSettings')!;
    expect(settingsRow.shortcut).toBe('Ctrl+,');
    const settingsMac = buildPaletteModel(makeInput({ query: '设置', platform: 'darwin' }));
    expect(settingsMac.sections.flatMap((s) => s.rows).find((r) => r.actionId === 'ui:openSettings')?.shortcut).toBe('⌘,');
  });

  it('pages mode lists every TabType for window:switchTab', () => {
    const model = buildPaletteModel(makeInput({ pagesMode: true, query: '' }));
    expect(model.isPagesMode).toBe(true);
    expect(model.sections).toHaveLength(1);
    expect(model.sections[0].title).toBe('切换页面');
    const tabs = model.selectable.map((r) => r.tab);
    expect(tabs).toEqual(PALETTE_PAGES.map((p) => p.tab));
    expect(tabs).toContain('adb-bridge');
    expect(tabs).toContain('ir-library');
    expect(tabs).toContain('settings');
    expect(model.selectable.every((r) => r.actionId === 'window:switchTab' && r.kind === 'page')).toBe(true);
  });

  it('pages mode filters by tab/label/hint', () => {
    const adb = buildPageRows('adb');
    expect(adb.map((r) => r.tab)).toEqual(['adb-bridge']);
    const irLibrary = buildPageRows('IR 指令库');
    expect(irLibrary.map((r) => r.tab)).toEqual(['ir-library']);
    const noMatch = buildPaletteModel(makeInput({ pagesMode: true, query: 'zzz' }));
    expect(noMatch.emptyMessage).toBe(NO_MATCH_MESSAGE);
    expect(noMatch.suggestions.length).toBeGreaterThan(0);
  });

  it('flattenSelectableRows and moveActiveIndex wrap around', () => {
    const rows = [{ id: 'a' }, { id: 'b' }, { id: 'c' }] as any;
    expect(moveActiveIndex(rows, 0, 1)).toBe(1);
    expect(moveActiveIndex(rows, 2, 1)).toBe(0);
    expect(moveActiveIndex(rows, 0, -1)).toBe(2);
    expect(moveActiveIndex(rows, -1, 1)).toBe(0);
    expect(moveActiveIndex(rows, -1, -1)).toBe(2);
    expect(moveActiveIndex([], 0, 1)).toBe(-1);

    const model = buildPaletteModel(makeInput());
    expect(flattenSelectableRows(model.sections).map((r) => r.id)).toEqual(model.selectable.map((r) => r.id));
  });
});

// ── Shortcut routing extensions ──────────────────────────────────────────────

function shortcutInput(overrides: Partial<ShortcutInput>): ShortcutInput {
  return {
    platform: 'win32',
    key: '',
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    altKey: false,
    inTerminal: false,
    hasActiveTab: true,
    hasModal: false,
    ...overrides,
  };
}

describe('N0 global shortcuts', () => {
  it('routes ⌘K / Ctrl+K to the command palette (also from the terminal)', () => {
    expect(resolveShortcut(shortcutInput({ platform: 'darwin', key: 'k', metaKey: true }))).toBe('command-palette');
    expect(resolveShortcut(shortcutInput({ platform: 'darwin', key: 'k', metaKey: true, inTerminal: true }))).toBe('command-palette');
    expect(resolveShortcut(shortcutInput({ platform: 'win32', key: 'k', ctrlKey: true }))).toBe('command-palette');
    expect(resolveShortcut(shortcutInput({ platform: 'linux', key: 'K', ctrlKey: true, inTerminal: true }))).toBe('command-palette');
    expect(resolveShortcut(shortcutInput({ platform: 'win32', key: 'k', metaKey: true }))).toBeNull();
  });

  it('routes ⌘N, ⌘,, ⌘/, ⌘I on macOS and Ctrl equivalents on Windows/Linux', () => {
    expect(resolveShortcut(shortcutInput({ platform: 'darwin', key: 'n', metaKey: true }))).toBe('new-connection');
    expect(resolveShortcut(shortcutInput({ platform: 'darwin', key: ',', metaKey: true }))).toBe('open-settings');
    expect(resolveShortcut(shortcutInput({ platform: 'darwin', key: '/', metaKey: true }))).toBe('shortcut-sheet');
    expect(resolveShortcut(shortcutInput({ platform: 'darwin', key: 'i', metaKey: true }))).toBe('toggle-inspector');

    expect(resolveShortcut(shortcutInput({ platform: 'win32', key: 'n', ctrlKey: true }))).toBe('new-connection');
    expect(resolveShortcut(shortcutInput({ platform: 'win32', key: ',', ctrlKey: true }))).toBe('open-settings');
    expect(resolveShortcut(shortcutInput({ platform: 'win32', key: '/', ctrlKey: true }))).toBe('shortcut-sheet');
    expect(resolveShortcut(shortcutInput({ platform: 'win32', key: 'i', ctrlKey: true }))).toBe('toggle-inspector');
  });

  it('respects modal, composition, Alt and Shift guards', () => {
    for (const key of ['k', 'n', ',', '/', 'i']) {
      expect(resolveShortcut(shortcutInput({ platform: 'darwin', key, metaKey: true, hasModal: true }))).toBeNull();
      expect(resolveShortcut(shortcutInput({ platform: 'win32', key, ctrlKey: true, isComposing: true }))).toBeNull();
      expect(resolveShortcut(shortcutInput({ platform: 'win32', key, ctrlKey: true, altKey: true }))).toBeNull();
      expect(resolveShortcut(shortcutInput({ platform: 'win32', key, ctrlKey: true, shiftKey: true }))).toBeNull();
    }
  });

  it('formats platform-specific shortcut labels and reference rows', () => {
    expect(getShortcutLabel('command-palette', 'darwin')).toBe('⌘K');
    expect(getShortcutLabel('command-palette', 'win32')).toBe('Ctrl+K');
    expect(getShortcutLabel('new-connection', 'darwin')).toBe('⌘N');
    expect(getShortcutLabel('open-settings', 'win32')).toBe('Ctrl+,');
    expect(getShortcutLabel('shortcut-sheet', 'darwin')).toBe('⌘/');
    expect(getShortcutLabel('toggle-inspector', 'win32')).toBe('Ctrl+I');

    const macRef = shortcutReference('darwin');
    const winRef = shortcutReference('win32');
    expect(macRef.map((r) => r.action)).toEqual(expect.arrayContaining([
      'command-palette', 'new-connection', 'open-settings', 'shortcut-sheet', 'toggle-inspector', 'close-tab',
    ]));
    expect(macRef.find((r) => r.action === 'command-palette')?.keys).toBe('⌘K');
    expect(winRef.find((r) => r.action === 'command-palette')?.keys).toBe('Ctrl+K');
    expect(macRef.find((r) => r.action === 'toggle-inspector')?.note).toContain('Omni');
  });
});

// ── uiStore ──────────────────────────────────────────────────────────────────

describe('uiStore (N0)', () => {
  beforeEach(() => resetUiStoreForTests());

  it('defaults to closed overlays, omni layout and inspector open', () => {
    const s = useUiStore.getState();
    expect(s.paletteOpen).toBe(false);
    expect(s.shortcutsOpen).toBe(false);
    expect(s.inspectorOpen).toBe(true);
    expect(s.sidebarCollapsed).toBe(false);
    expect(s.layoutPreset).toBe('omni');
    expect(s.recentConnectionIds).toEqual([]);
  });

  it('toggles palette / shortcuts / inspector / sidebar and closes overlays', () => {
    const s = useUiStore.getState();
    s.togglePalette();
    expect(useUiStore.getState().paletteOpen).toBe(true);
    s.setPaletteOpen(false);
    expect(useUiStore.getState().paletteOpen).toBe(false);

    s.setShortcutsOpen(true);
    expect(useUiStore.getState().shortcutsOpen).toBe(true);
    s.closeOverlays();
    expect(useUiStore.getState().shortcutsOpen).toBe(false);

    expect(useUiStore.getState().toggleInspector()).toBe(false);
    expect(useUiStore.getState().inspectorOpen).toBe(false);
    expect(useUiStore.getState().toggleInspector()).toBe(true);

    s.toggleSidebar();
    expect(useUiStore.getState().sidebarCollapsed).toBe(true);
  });

  it('updates layout preset and normalizes invalid values', () => {
    const s = useUiStore.getState();
    expect(s.setLayoutPreset('classic')).toBe('classic');
    expect(useUiStore.getState().layoutPreset).toBe('classic');
    expect(s.setLayoutPreset('bogus' as LayoutPreset)).toBe('omni');
    expect(s.hydrateLayoutPreset('classic')).toBe('classic');
    expect(useUiStore.getState().layoutPreset).toBe('classic');
  });

  it('tracks recent connections (dedupe, most-recent-first, capped)', () => {
    const s = useUiStore.getState();
    s.markConnectionUsed('a');
    s.markConnectionUsed('b');
    s.markConnectionUsed('a');
    expect(useUiStore.getState().recentConnectionIds).toEqual(['a', 'b']);
    for (let i = 0; i < MAX_RECENT_CONNECTIONS + 4; i++) s.markConnectionUsed(`c${i}`);
    const recent = useUiStore.getState().recentConnectionIds;
    expect(recent).toHaveLength(MAX_RECENT_CONNECTIONS);
    expect(recent[0]).toBe(`c${MAX_RECENT_CONNECTIONS + 3}`);
  });
});

// ── Component surface hooks (static checks) ──────────────────────────────────

describe('CommandPalette component surface', () => {
  const src = readFileSync(resolve(__dirname, '../../src/ui/components/CommandPalette.tsx'), 'utf-8');

  it('uses the §5.8 dimensions, tokens and test hooks', () => {
    expect(src).toContain('640px');
    expect(src).toContain('52');
    expect(src).toContain('38');
    expect(src).toContain('data-palette-row');
    expect(src).toContain('data-palette-input');
    expect(src).toContain('data-palette-empty');
    expect(src).toContain('var(--bg-elevated');
    expect(src).toContain('var(--border-strong');
    expect(src).toContain('var(--primary-subtle');
    expect(src).toContain('var(--shadow-lg)');
    expect(src).toContain('backdropFilter');
  });

  it('ShortcutsSheet renders reference rows from shortcuts.ts', () => {
    const sheet = readFileSync(resolve(__dirname, '../../src/ui/components/ShortcutsSheet.tsx'), 'utf-8');
    expect(sheet).toContain('shortcutReference');
    expect(sheet).toContain('data-testid="shortcuts-sheet"');
    expect(sheet).toContain('data-shortcut-row');
  });
});
