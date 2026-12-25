import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';
import type { SavedConn, LibraryFilter } from '../../src/ui/types';
import type { WorkSession } from '../../src/ui/store/workspaceStore';
import {
  CONNECTION_META_STORAGE_KEY,
  CONNECTION_GROUPS_STORAGE_KEY,
  DEFAULT_CONNECTION_META,
  normalizeConnectionMeta,
  favoriteIdsFromMeta,
  recentIdsFromMeta,
  loadConnectionMeta,
  saveConnectionMeta,
  loadConnectionGroups,
  saveConnectionGroups,
  createConnectionGroup,
  type ConnectionMeta,
  type ConnectionGroup,
} from '../../src/ui/store/connectionMeta';
import {
  useWorkspaceStore,
  resetWorkspaceStoreForTests,
} from '../../src/ui/store/workspaceStore';
import {
  useUiStore,
  resetUiStoreForTests,
  SPLIT_LAYOUT_STORAGE_KEY,
} from '../../src/ui/store/uiStore';
import {
  ALL_TAB_TYPES,
  TAB_ROUTES,
  resolveTabRoute,
  planSwitchTab,
  toolViewLabel,
} from '../../src/ui/layoutRouting';
import type { TabType } from '../../src/ui/App';
import {
  LIBRARY_DISCOVERY_SOURCES,
  buildLibraryModel,
  libraryFilterLabel,
  matchesConnection,
} from '../../src/ui/components/libraryModel';
import { buildHomeRecentItems } from '../../src/ui/components/homeModel';
import {
  DOMAINS,
  DOMAIN_IDS,
  domainForSessionKind,
  domainForConnType,
  domainForToolId,
  buildDomainSavedRows,
  localShellOptions,
} from '../../src/ui/components/domainModel';
import {
  buildSessionTabs,
  sessionTabStatus,
  sessionStatusLabel,
} from '../../src/ui/components/sessionTabsModel';
import {
  PROTOCOL_OPTIONS,
  protocolIdForConnType,
  recentProtocolsFromConnections,
  sortProtocolOptions,
} from '../../src/ui/components/protocolPickerModel';
import {
  formatAdbCapsule,
  formatServiceCapsule,
  visibleServiceCapsules,
  omnibarShortcutLabel,
  globalBarHeightFor,
} from '../../src/ui/components/globalBarModel';
import {
  connectionEndpoint,
  connectionKindLabel,
  connectionBadgeKey,
  formatRelativeTime,
} from '../../src/ui/connectionFormat';

class MemoryStorage {
  private map = new Map<string, string>();
  getItem(key: string): string | null {
    return this.map.has(key) ? this.map.get(key)! : null;
  }
  setItem(key: string, value: string): void {
    this.map.set(key, value);
  }
  removeItem(key: string): void {
    this.map.delete(key);
  }
  raw(key: string): string | null {
    return this.getItem(key);
  }
}

const CONNS: SavedConn[] = [
  { id: 'c-ssh', name: 'prod-web', type: 'ssh', host: '10.0.1.12', port: '22', username: 'deploy' },
  { id: 'c-serial', name: 'ESP32 板', type: 'serial', serialPort: '/dev/cu.usbserial-1410', baudRate: '115200' },
  { id: 'c-ftp', name: '文件服务器', type: 'ftp', host: 'ftp.example.com', port: '21', username: 'ops' },
  { id: 'c-shell', name: '本地终端', type: 'cmd' },
];

// ── Connection metadata / workspaceStore persistence ─────────────────────────

describe('connection library metadata (N1)', () => {
  it('loads old SavedConn records without new fields with defaults', () => {
    const meta = normalizeConnectionMeta(CONNS, null);
    for (const c of CONNS) {
      expect(meta[c.id]).toEqual({ favorite: false, groupId: null, lastUsedAt: 0 });
    }
  });

  it('preserves legacy favorite / groupId / lastUsedAt fields from old config', () => {
    const legacy: SavedConn[] = [
      { ...CONNS[0], favorite: true, groupId: 'prod', lastUsedAt: 1700000000000 },
      { ...CONNS[1], groupId: 'lab' },
    ];
    const meta = normalizeConnectionMeta(legacy, null);
    expect(meta['c-ssh']).toEqual({ favorite: true, groupId: 'prod', lastUsedAt: 1700000000000 });
    expect(meta['c-serial']).toEqual({ favorite: false, groupId: 'lab', lastUsedAt: 0 });
  });

  it('merges stored metadata with legacy fields (stored preference wins)', () => {
    const stored: Record<string, ConnectionMeta> = {
      'c-ssh': { favorite: false, groupId: null, lastUsedAt: 50 },
      'stale-id': { favorite: true, groupId: 'lab', lastUsedAt: 10 },
    };
    const meta = normalizeConnectionMeta(
      [{ ...CONNS[0], favorite: true, groupId: 'prod', lastUsedAt: 20 }],
      stored,
    );
    expect(meta['c-ssh']).toEqual({ favorite: false, groupId: null, lastUsedAt: 50 });
    expect(meta['stale-id']).toEqual({ favorite: true, groupId: 'lab', lastUsedAt: 10 });
  });

  it('derives favorite and recent id lists', () => {
    const meta: Record<string, ConnectionMeta> = {
      a: { favorite: true, groupId: null, lastUsedAt: 100 },
      b: { favorite: false, groupId: null, lastUsedAt: 300 },
      c: { favorite: true, groupId: null, lastUsedAt: 200 },
    };
    expect(favoriteIdsFromMeta(meta)).toEqual(['a', 'c']);
    expect(recentIdsFromMeta(meta, 2)).toEqual(['b', 'c']);
    expect(recentIdsFromMeta({}, 8)).toEqual([]);
  });

  it('persists and reloads metadata / groups via storage', () => {
    const storage = new MemoryStorage();
    const meta: Record<string, ConnectionMeta> = {
      a: { favorite: true, groupId: 'g1', lastUsedAt: 123 },
    };
    saveConnectionMeta(meta, storage);
    expect(JSON.parse(storage.raw(CONNECTION_META_STORAGE_KEY)!)).toEqual(meta);
    expect(loadConnectionMeta(storage)).toEqual(meta);

    const groups: ConnectionGroup[] = [{ id: 'g1', name: '生产环境' }];
    saveConnectionGroups(groups, storage);
    expect(JSON.parse(storage.raw(CONNECTION_GROUPS_STORAGE_KEY)!)).toEqual(groups);
    expect(loadConnectionGroups(storage)).toEqual(groups);

    storage.setItem(CONNECTION_META_STORAGE_KEY, '{bad json');
    expect(loadConnectionMeta(storage)).toEqual({});
    storage.setItem(CONNECTION_GROUPS_STORAGE_KEY, '{"not":"array"}');
    expect(loadConnectionGroups(storage)).toEqual([]);
  });

  it('creates unique group ids', () => {
    const g1 = createConnectionGroup('生产环境', []);
    expect(g1.name).toBe('生产环境');
    expect(g1.id.startsWith('group-')).toBe(true);
    const g2 = createConnectionGroup('生产环境', [g1]);
    expect(g2.id).not.toBe(g1.id);
    expect(createConnectionGroup('   ', [])).toEqual({ id: '', name: '' });
  });

  it('workspaceStore persists favorite / group / lastUsedAt / groups', () => {
    const storage = new MemoryStorage();
    vi.stubGlobal('localStorage', storage);
    vi.stubGlobal('window', { electronAPI: undefined });
    resetWorkspaceStoreForTests();

    useWorkspaceStore.getState().hydrateConnectionMeta(CONNS);
    expect(useWorkspaceStore.getState().connectionMeta['c-ssh']).toEqual(DEFAULT_CONNECTION_META);

    useWorkspaceStore.getState().setFavorite('c-ssh', true);
    expect(useWorkspaceStore.getState().connectionMeta['c-ssh'].favorite).toBe(true);
    expect(JSON.parse(storage.getItem(CONNECTION_META_STORAGE_KEY)!)).toMatchObject({
      'c-ssh': { favorite: true },
    });

    const group = useWorkspaceStore.getState().addGroup('生产环境');
    expect(group.id).toBeTruthy();
    expect(useWorkspaceStore.getState().groups).toHaveLength(1);
    expect(JSON.parse(storage.getItem(CONNECTION_GROUPS_STORAGE_KEY)!)).toHaveLength(1);

    useWorkspaceStore.getState().setConnectionGroup('c-ssh', group.id);
    expect(useWorkspaceStore.getState().connectionMeta['c-ssh'].groupId).toBe(group.id);

    useWorkspaceStore.getState().touchConnection('c-ssh', 123456);
    expect(useWorkspaceStore.getState().connectionMeta['c-ssh'].lastUsedAt).toBe(123456);

    useWorkspaceStore.getState().removeGroup(group.id);
    expect(useWorkspaceStore.getState().groups).toHaveLength(0);
    expect(useWorkspaceStore.getState().connectionMeta['c-ssh'].groupId).toBeNull();

    vi.unstubAllGlobals();
  });

  it('workspaceStore open() returns the new session key', () => {
    vi.stubGlobal('window', { electronAPI: undefined });
    resetWorkspaceStoreForTests();
    const key = useWorkspaceStore.getState().open({
      kind: 'ssh', connId: 'tab-1', title: 'prod-web', conn: CONNS[0],
    });
    expect(key).toMatch(/^ssh-/);
    expect(useWorkspaceStore.getState().activeKey).toBe(key);
    expect(useWorkspaceStore.getState().sessions[0].key).toBe(key);
    vi.unstubAllGlobals();
  });
});

// ── Routing (window:switchTab) ───────────────────────────────────────────────

describe('TabType routing (Omni + Classic)', () => {
  const expectedTabs: TabType[] = [
    'ssh', 'serial', 'netserial', 'powershell', 'cmd', 'websocket',
    'android', 'ftp', 'device', 'adb-bridge', 'ir', 'presets', 'logs', 'settings',
  ];

  it('defines a route for every TabType', () => {
    expect(ALL_TAB_TYPES).toEqual(expectedTabs);
    for (const tab of expectedTabs) {
      expect(TAB_ROUTES[tab], tab).toBeTruthy();
      expect(resolveTabRoute(tab).tab).toBe(tab);
    }
  });

  it('routes session tabs with library filter + tool id', () => {
    for (const tab of ['ssh', 'serial', 'netserial', 'powershell', 'cmd', 'websocket', 'android', 'ftp', 'device', 'ir'] as TabType[]) {
      const route = resolveTabRoute(tab);
      expect(route.kind).toBe('session');
      expect(route.libraryFilter).toBe(tab);
      expect(route.toolId).toBe(tab);
      expect(route.omniTab).toBe(tab);
      expect(route.classicTab).toBe(tab);
    }
  });

  it('routes tools, settings and adb-bridge per §5.10', () => {
    expect(resolveTabRoute('presets')).toMatchObject({ kind: 'tool', toolId: 'presets', omniTab: 'presets', classicTab: 'presets' });
    expect(resolveTabRoute('logs')).toMatchObject({ kind: 'tool', toolId: 'logs', omniTab: 'logs', classicTab: 'logs' });
    expect(resolveTabRoute('settings')).toMatchObject({ kind: 'settings', toolId: 'settings', omniTab: 'settings', classicTab: 'settings' });
    // ADB Bridge: tool view in Omni, Settings in Classic.
    expect(resolveTabRoute('adb-bridge')).toMatchObject({
      kind: 'tool', toolId: 'adb-bridge', omniTab: 'adb-bridge', classicTab: 'settings',
    });
  });

  it('planSwitchTab reaches every TabType in Classic', () => {
    for (const tab of expectedTabs) {
      const plan = planSwitchTab(tab, { layoutPreset: 'classic' });
      expect(plan.activeTab).toBe(resolveTabRoute(tab).classicTab);
      expect(plan.activeView).toBeNull();
      expect(plan.libraryFilter).toBe('all');
    }
    expect(planSwitchTab('adb-bridge', { layoutPreset: 'classic' }).activeTab).toBe('settings');
  });

  it('planSwitchTab reaches every TabType in Omni', () => {
    for (const tab of expectedTabs) {
      const route = resolveTabRoute(tab);
      const plan = planSwitchTab(tab, { layoutPreset: 'omni', hasSessionOfKind: false });
      expect(plan.activeTab).toBe(route.omniTab);
      expect(plan.activeView).toEqual({ kind: 'tool', id: route.toolId });
      expect(plan.libraryFilter).toBe(route.libraryFilter);
    }
  });

  it('planSwitchTab focuses an existing session of the requested kind', () => {
    const plan = planSwitchTab('ssh', {
      layoutPreset: 'omni',
      hasSessionOfKind: true,
      sessionKey: 'ssh-abc',
    });
    expect(plan).toEqual({
      activeTab: 'ssh',
      activeView: { kind: 'session', key: 'ssh-abc' },
      libraryFilter: 'ssh',
      sessionKey: 'ssh-abc',
    });
    // Non-session tabs never focus a session even if a key is supplied.
    const logs = planSwitchTab('logs', { layoutPreset: 'omni', hasSessionOfKind: true, sessionKey: 'x' });
    expect(logs.activeView).toEqual({ kind: 'tool', id: 'logs' });
  });

  it('provides labels for tool views', () => {
    expect(toolViewLabel('adb-bridge')).toBe('ADB Bridge');
    expect(toolViewLabel('ir-library')).toBe('IR 指令库');
    expect(toolViewLabel('settings')).toBe('设置');
  });
});

// ── Library model ────────────────────────────────────────────────────────────

describe('LibrarySidebar model', () => {
  const meta: Record<string, ConnectionMeta> = {
    'c-ssh': { favorite: true, groupId: 'prod', lastUsedAt: 300 },
    'c-serial': { favorite: false, groupId: 'lab', lastUsedAt: 100 },
    'c-ftp': { favorite: true, groupId: null, lastUsedAt: 200 },
    'c-shell': { favorite: false, groupId: null, lastUsedAt: 0 },
  };
  const groups: ConnectionGroup[] = [
    { id: 'prod', name: '生产环境' },
    { id: 'lab', name: '实验室' },
  ];

  it('lists favorites, recent (ordered) and groups (including 未分组)', () => {
    const model = buildLibraryModel({
      connections: CONNS,
      meta,
      groups,
      recentConnectionIds: ['c-serial', 'c-ssh'],
    });
    expect(model.favorites.map(r => r.conn.id)).toEqual(['c-ssh', 'c-ftp']);
    expect(model.recent.map(r => r.conn.id)).toEqual(['c-serial', 'c-ssh', 'c-ftp']);
    expect(model.groups.map(g => g.name)).toEqual(['生产环境', '实验室', '未分组']);
    expect(model.groups.find(g => g.name === '未分组')?.rows.map(r => r.conn.id)).toEqual(['c-ftp', 'c-shell']);
    expect(model.groups.find(g => g.name === '生产环境')?.rows.map(r => r.conn.id)).toEqual(['c-ssh']);
    expect(model.allCount).toBe(4);
    expect(model.visibleCount).toBe(4);
    expect(model.noMatches).toBe(false);
    expect(model.filterActive).toBe(false);
  });

  it('filters by favorite / recent / protocol type', () => {
    const fav = buildLibraryModel({ connections: CONNS, meta, groups, filter: 'favorite' });
    expect(fav.groups.flatMap(g => g.rows).map(r => r.conn.id).sort()).toEqual(['c-ftp', 'c-ssh']);
    expect(fav.filterActive).toBe(true);

    const recent = buildLibraryModel({ connections: CONNS, meta, groups, filter: 'recent', recentConnectionIds: ['c-shell'] });
    expect(recent.visibleCount).toBe(4); // explicit c-shell + meta lastUsedAt>0
    expect(recent.recent[0].conn.id).toBe('c-shell');
    const ssh = buildLibraryModel({ connections: CONNS, meta, groups, filter: 'ssh' });
    expect(ssh.groups.flatMap(g => g.rows).map(r => r.conn.id)).toEqual(['c-ssh']);
    const terminal = buildLibraryModel({ connections: CONNS, meta, groups, filter: 'terminal' });
    expect(terminal.groups.flatMap(g => g.rows).map(r => r.conn.id)).toEqual(['c-shell']);
  });

  it('searches by name / host / type / endpoint and reports no matches', () => {
    expect(matchesConnection(CONNS[0], 'prod')).toBe(true);
    expect(matchesConnection(CONNS[0], 'deploy@10.0.1.12')).toBe(true);
    expect(matchesConnection(CONNS[0], 'serial')).toBe(false);
    const byHost = buildLibraryModel({ connections: CONNS, meta, groups, query: '10.0.1.12' });
    expect(byHost.groups.flatMap(g => g.rows).map(r => r.conn.id)).toEqual(['c-ssh']);
    const byKind = buildLibraryModel({ connections: CONNS, meta, groups, query: '串口' });
    expect(byKind.groups.flatMap(g => g.rows).map(r => r.conn.id)).toEqual(['c-serial']);
    const none = buildLibraryModel({ connections: CONNS, meta, groups, query: 'zzz-none' });
    expect(none.noMatches).toBe(true);
    expect(none.groups).toEqual([]);
    expect(none.favorites).toEqual([]);
    expect(none.recent).toEqual([]);
  });

  it('works with empty metadata (old connections get defaults)', () => {
    const model = buildLibraryModel({ connections: CONNS, meta: null, groups: [] });
    expect(model.favorites).toEqual([]);
    expect(model.recent).toEqual([]);
    expect(model.groups).toHaveLength(1);
    expect(model.groups[0].name).toBe('未分组');
    expect(model.groups[0].rows).toHaveLength(4);
  });

  it('keeps all 5 discovery sources distinct', () => {
    expect(LIBRARY_DISCOVERY_SOURCES.map(s => s.id)).toEqual(['serial', 'tailnet', 'android', 'ir', 'device']);
    expect(LIBRARY_DISCOVERY_SOURCES).toHaveLength(5);
    expect(libraryFilterLabel('favorite')).toBe('收藏');
    expect(libraryFilterLabel('recent')).toBe('最近');
    expect(libraryFilterLabel('terminal')).toBe('终端');
    expect(libraryFilterLabel('netserial')).toBe('Tailnet 串口');
  });
});

// ── Home model ───────────────────────────────────────────────────────────────

describe('HomePage model', () => {
  it('builds recent cards from open sessions first, then recently used connections', () => {
    const sessions: WorkSession[] = [
      { key: 's-ssh', kind: 'ssh', connId: 'tab-1', title: 'prod-web', conn: CONNS[0] },
      { key: 's-android', kind: 'android', connId: 'd1', title: 'Pixel', conn: null },
    ];
    const meta: Record<string, ConnectionMeta> = {
      'c-ssh': { favorite: false, groupId: null, lastUsedAt: 1_000_000 },
      'c-serial': { favorite: false, groupId: null, lastUsedAt: 500_000 },
      'c-ftp': { favorite: false, groupId: null, lastUsedAt: 100_000 },
    };
    const now = 1_000_000 + 5 * 60 * 1000;
    const items = buildHomeRecentItems({
      connections: CONNS,
      sessions,
      meta,
      recentConnectionIds: ['c-ftp', 'c-serial'],
      now,
    });
    expect(items).toHaveLength(3);
    expect(items[0]).toMatchObject({ kind: 'session', sessionKey: 's-ssh', title: 'prod-web', timeLabel: '已打开' });
    expect(items[0].endpoint).toBe('deploy@10.0.1.12:22');
    // c-ssh skipped (already open as session), then explicit recent order.
    expect(items[1]).toMatchObject({ kind: 'connection', connId: 'c-ftp', timeLabel: '20 分钟前' });
    expect(items[2]).toMatchObject({ kind: 'connection', connId: 'c-serial' });
    expect(items.some(i => i.connId === 'c-ssh')).toBe(false);
  });

  it('dedupes connections already represented by open sessions and respects limit', () => {
    const sessions: WorkSession[] = [
      { key: 's-ssh', kind: 'ssh', connId: 'tab-1', title: 'prod-web', conn: CONNS[0] },
    ];
    const meta: Record<string, ConnectionMeta> = {
      'c-ssh': { favorite: false, groupId: null, lastUsedAt: 1_000_000 },
      'c-serial': { favorite: false, groupId: null, lastUsedAt: 500_000 },
      'c-ftp': { favorite: false, groupId: null, lastUsedAt: 100_000 },
      'c-shell': { favorite: false, groupId: null, lastUsedAt: 50_000 },
    };
    const items = buildHomeRecentItems({ connections: CONNS, sessions, meta, now: 1_000_000, limit: 3 });
    expect(items.map(i => i.connId || i.sessionKey)).toEqual(['s-ssh', 'c-serial', 'c-ftp']);
    expect(items.some(i => i.connId === 'c-ssh')).toBe(false);
  });

  it('returns an empty list when there are no sessions or recent connections', () => {
    expect(buildHomeRecentItems({ connections: CONNS, sessions: [], meta: null })).toEqual([]);
  });
});

// ── SessionTabs model ────────────────────────────────────────────────────────

describe('SessionTabs model', () => {
  const sessions: WorkSession[] = [
    { key: 's-ssh', kind: 'ssh', connId: 'tab-1', title: 'prod-web', conn: CONNS[0] },
    { key: 's-net', kind: 'netserial', connId: 'net-1', title: '100.64.0.12:9400', conn: null },
    { key: 's-ftp', kind: 'ftp', connId: 'ftp-1', title: '文件服务器', conn: CONNS[2] },
  ];

  it('maps net serial state machine to tab status', () => {
    const net = sessions[1];
    expect(sessionTabStatus(net, { 'net-1': { state: 'ready' } })).toBe('connected');
    expect(sessionTabStatus(net, { 'net-1': { state: 'connecting' } })).toBe('reconnecting');
    expect(sessionTabStatus(net, { 'net-1': { state: 'reconnecting' } })).toBe('reconnecting');
    expect(sessionTabStatus(net, { 'net-1': { state: 'error' } })).toBe('error');
    expect(sessionTabStatus(net, { 'net-1': { state: 'closed' } })).toBe('closed');
    expect(sessionTabStatus(net, {})).toBe('idle');
    expect(sessionStatusLabel('reconnecting')).toBe('重连中');
  });

  it('builds tabs with active/unread markers and endpoints', () => {
    const tabs = buildSessionTabs({
      sessions,
      activeKey: 's-ssh',
      netSerialStatuses: { 'net-1': { state: 'ready' } },
      sessionStatuses: { 'tab-1': { state: 'connected' } },
      unread: { 's-ssh': true, 's-net': true },
    });
    expect(tabs.map(t => t.key)).toEqual(['s-ssh', 's-net', 's-ftp']);
    expect(tabs[0]).toMatchObject({ active: true, unread: false, status: 'connected', badge: 'ssh', icon: 'terminal' });
    expect(tabs[0].endpoint).toBe('deploy@10.0.1.12:22');
    expect(tabs[1]).toMatchObject({ active: false, unread: true, status: 'connected', badge: 'netserial', icon: 'network' });
    expect(tabs[2]).toMatchObject({ active: false, unread: false, badge: 'ftp', icon: 'folder', status: 'idle' });
  });
});

// ── ProtocolPicker model ─────────────────────────────────────────────────────

describe('ProtocolPicker model', () => {
  it('lists the 9 protocol options', () => {
    expect(PROTOCOL_OPTIONS.map(o => o.id)).toEqual([
      'ssh', 'shell', 'websocket', 'serial', 'netserial', 'android', 'device', 'ir', 'ftp',
    ]);
    expect(protocolIdForConnType('powershell')).toBe('shell');
    expect(protocolIdForConnType('cmd')).toBe('shell');
    expect(protocolIdForConnType('netserial')).toBe('netserial');
  });

  it('sorts recently used protocols first without dropping options', () => {
    const sorted = sortProtocolOptions(['ftp', 'ssh', 'bogus']);
    expect(sorted.map(o => o.id)).toEqual([
      'ftp', 'ssh', 'shell', 'websocket', 'serial', 'netserial', 'android', 'device', 'ir',
    ]);
    expect(sorted).toHaveLength(PROTOCOL_OPTIONS.length);
    expect(sortProtocolOptions([]).map(o => o.id)).toEqual(PROTOCOL_OPTIONS.map(o => o.id));
  });

  it('derives recent protocols from recent connections', () => {
    expect(recentProtocolsFromConnections(CONNS, ['c-shell', 'c-ssh', 'c-serial']))
      .toEqual(['shell', 'ssh', 'serial']);
    expect(recentProtocolsFromConnections(CONNS, [])).toEqual(['ssh', 'serial', 'ftp', 'shell']);
  });
});

// ── GlobalBar helpers ────────────────────────────────────────────────────────

describe('GlobalBar model', () => {
  it('formats the ADB capsule states', () => {
    expect(formatAdbCapsule([])).toMatchObject({ total: 0, label: 'ADB 未连接', tone: 'idle' });
    expect(formatAdbCapsule([{ id: 'a', state: 'device' }])).toMatchObject({ label: 'ADB 1', tone: 'ok', connected: 1 });
    expect(formatAdbCapsule([{ id: 'a', state: 'device' }, { id: 'b', state: 'offline' }]))
      .toMatchObject({ label: 'ADB 1/2', tone: 'ok', offline: 1 });
    expect(formatAdbCapsule([{ id: 'a', state: 'unauthorized' }]))
      .toMatchObject({ label: 'ADB 1（未授权/离线）', tone: 'warn', unauthorized: 1 });
  });

  it('shows the D14 service capsule only when a service is enabled', () => {
    expect(visibleServiceCapsules([])).toEqual([]);
    expect(formatServiceCapsule([{ id: 'mcp', name: 'MCP', enabled: false }])).toBe('');
    expect(formatServiceCapsule([
      { id: 'control', name: 'Control API', enabled: true },
      { id: 'mcp', name: 'MCP', enabled: true, running: false },
    ])).toBe('服务 1/2');
    expect(formatServiceCapsule([{ id: 'control', name: 'Control API', enabled: true }])).toBe('服务 1');
  });

  it('uses platform-aware shortcut labels and heights', () => {
    expect(omnibarShortcutLabel('darwin')).toBe('⌘K');
    expect(omnibarShortcutLabel('win32')).toBe('Ctrl+K');
    expect(globalBarHeightFor('darwin')).toBe(48);
    expect(globalBarHeightFor('win32')).toBe(44);
  });
});

// ── Connection format helpers ────────────────────────────────────────────────

describe('connection formatting', () => {
  it('formats endpoints, labels, badges and relative time', () => {
    expect(connectionEndpoint(CONNS[0])).toBe('deploy@10.0.1.12:22');
    expect(connectionEndpoint(CONNS[1])).toBe('/dev/cu.usbserial-1410 · 115200');
    expect(connectionEndpoint(CONNS[2])).toBe('ftp.example.com:21');
    expect(connectionKindLabel('netserial')).toBe('Tailnet 串口');
    expect(connectionBadgeKey('ssh')).toBe('ssh');
    expect(connectionBadgeKey('powershell')).toBe('device');
    expect(formatRelativeTime(Date.now() - 30_000)).toBe('刚刚');
    expect(formatRelativeTime(Date.now() - 5 * 60_000)).toBe('5 分钟前');
    expect(formatRelativeTime(null)).toBe('—');
  });
});

// ── uiStore N1 fields ────────────────────────────────────────────────────────

describe('uiStore N1 fields', () => {
  beforeEach(() => {
    resetUiStoreForTests();
    vi.unstubAllGlobals();
  });

  it('tracks activeView, unread and splitLayout', () => {
    expect(useUiStore.getState().activeView).toBe('home');
    useUiStore.getState().setActiveView({ kind: 'session', key: 's-1' });
    expect(useUiStore.getState().activeView).toEqual({ kind: 'session', key: 's-1' });
    useUiStore.getState().setActiveView({ kind: 'tool', id: 'adb-bridge' });
    expect(useUiStore.getState().activeView).toEqual({ kind: 'tool', id: 'adb-bridge' });

    useUiStore.getState().setUnread('s-1', true);
    expect(useUiStore.getState().unread).toEqual({ 's-1': true });
    useUiStore.getState().clearUnread('s-1');
    expect(useUiStore.getState().unread).toEqual({});
    useUiStore.getState().setUnread('s-2', false);
    expect(useUiStore.getState().unread).toEqual({});

    const storage = new MemoryStorage();
    vi.stubGlobal('localStorage', storage);
    useUiStore.getState().setSplitLayout(['s-1', 's-2']);
    expect(useUiStore.getState().splitLayout).toEqual(['s-1', 's-2']);
    expect(storage.getItem(SPLIT_LAYOUT_STORAGE_KEY)).toBe('["s-1","s-2"]');
    useUiStore.getState().setSplitLayout(null);
    expect(useUiStore.getState().splitLayout).toBeNull();
    expect(storage.getItem(SPLIT_LAYOUT_STORAGE_KEY)).toBeNull();
  });
});

// ── Component / App surface checks (static) ──────────────────────────────────

describe('v4.3 domain model', () => {
  it('lists the 9 functional domains in order (SSH, 终端 and WebSocket separated)', () => {
    expect(DOMAIN_IDS).toEqual(['ssh', 'terminal', 'websocket', 'serial', 'tailnet', 'android', 'ir', 'device', 'ftp']);
    expect(DOMAINS.map(d => d.label)).toEqual(['SSH', '终端', 'WebSocket', '串口', 'Tailnet', 'Android', 'IR', '设备', 'FTP']);
    expect(DOMAINS.filter(d => d.hasDiscovery).map(d => d.id)).toEqual(['serial', 'tailnet', 'android', 'ir', 'device']);
  });

  it('maps session kinds / connection types / tool ids to domains', () => {
    expect(domainForSessionKind('ssh')).toBe('ssh');
    expect(domainForSessionKind('cmd')).toBe('terminal');
    expect(domainForSessionKind('websocket')).toBe('websocket');
    expect(domainForSessionKind('serial')).toBe('serial');
    expect(domainForSessionKind('netserial')).toBe('tailnet');
    expect(domainForSessionKind('android')).toBe('android');
    expect(domainForSessionKind('ir')).toBe('ir');
    expect(domainForSessionKind('device')).toBe('device');
    expect(domainForSessionKind('ftp')).toBe('ftp');
    expect(domainForConnType('ssh')).toBe('ssh');
    expect(domainForConnType('powershell')).toBe('terminal');
    expect(domainForConnType('cmd')).toBe('terminal');
    expect(domainForConnType('websocket')).toBe('websocket');
    expect(domainForConnType('netserial')).toBe('tailnet');
    expect(domainForToolId('ssh')).toBe('ssh');
    expect(domainForToolId('cmd')).toBe('terminal');
    expect(domainForToolId('powershell')).toBe('terminal');
    expect(domainForToolId('websocket')).toBe('websocket');
    expect(domainForToolId('serial')).toBe('serial');
    expect(domainForToolId('presets')).toBeNull();
    expect(domainForToolId('settings')).toBeNull();
  });

  it('builds saved rows per domain with favorites and recent first', () => {
    const meta: Record<string, ConnectionMeta> = {
      'c-ssh': { favorite: false, groupId: null, lastUsedAt: 10 },
      'c-serial': { favorite: true, groupId: null, lastUsedAt: 5 },
      'c-ftp': { favorite: false, groupId: null, lastUsedAt: 20 },
    };
    const serial = buildDomainSavedRows({ connections: CONNS, meta, recentConnectionIds: [], domain: 'serial' });
    expect(serial.map(r => r.conn.id)).toEqual(['c-serial']);
    const ftp = buildDomainSavedRows({ connections: CONNS, meta, recentConnectionIds: [], domain: 'ftp' });
    expect(ftp.map(r => r.conn.id)).toEqual(['c-ftp']);
    const ssh = buildDomainSavedRows({ connections: CONNS, meta, recentConnectionIds: ['c-shell'], domain: 'ssh' });
    expect(ssh.map(r => r.conn.id)).toEqual(['c-ssh']);
    const terminal = buildDomainSavedRows({ connections: CONNS, meta, recentConnectionIds: ['c-shell'], domain: 'terminal' });
    expect(terminal.map(r => r.conn.id)).toEqual(['c-shell']);
  });

  it('derives platform-aware local shell options', () => {
    expect(localShellOptions({ os: 'darwin', shells: [{ id: 'cmd', label: 'Zsh' }] } as any, true))
      .toEqual([{ id: 'cmd', label: 'Zsh' }]);
    expect(localShellOptions({ os: 'win32', shells: [{ id: 'powershell', label: 'PowerShell' }, { id: 'cmd', label: 'Bash' }] } as any, false))
      .toEqual([{ id: 'powershell', label: 'PowerShell' }, { id: 'cmd', label: 'Bash' }]);
    expect(localShellOptions(null, true)).toEqual([{ id: 'cmd', label: 'Zsh' }]);
  });
});

// ── Component / App surface checks (static) ──────────────────────────────────

describe('v4.3 component surfaces (static)', () => {
  const read = (rel: string) => readFileSync(resolve(__dirname, '../..', rel), 'utf-8');

  it('GlobalBar has exactly the 5 v4.3 controls and test hooks', () => {
    const src = read('src/ui/components/GlobalBar.tsx');
    for (const token of [
      'data-testid="global-bar"', 'global-sidebar-toggle', 'global-view-name',
      'omnibar', '搜索连接、主机、串口，或输入命令…', 'global-new-connection',
      'showNewConnection', 'global-settings-button', 'ui.globalBarHeight',
      'omnibarShortcutLabel',
    ]) {
      expect(src, token).toContain(token);
    }
    for (const removed of ['layout-switch-', 'service-capsule', 'adb-capsule', 'global-theme-button']) {
      expect(src, removed).not.toContain(removed);
    }
  });

  it('LibrarySidebar is the 9-domain rail + detail panel (no bottom tools, no long discovery titles)', () => {
    const src = read('src/ui/components/LibrarySidebar.tsx');
    for (const token of [
      'data-testid="library-sidebar"', 'data-testid="domain-rail"', 'data-testid="domain-panel"',
      'data-testid="domain-panel-header"', 'data-testid={`domain-rail-${d.id}`}',
      'DOMAINS', 'data-domain-section={id}', 'title="自动发现"', 'title="已保存 / 最近"',
      '自动发现', '已保存 / 最近', '本地 Shell', 'domain-rail-tip',
      'discovery-refresh-${selectedDomain}', 'data-lib-item', 'data-lib-menu',
      'aria-label="设备 Token"', 'device-trust-button', 'data-testid="tailnet-manual-add"',
      'data-testid="android-lan-scan"', 'SerialPresetBar', 'QuickKeys', 'netPairTarget',
      'deviceCtx.pairDevice', 'domain-fold-', 'overlay?: boolean;', '...(overlay ? {',
      'onNewWebsocket?: () => void;', '新建 WebSocket 连接',
    ]) {
      expect(src, token).toContain(token);
    }
    for (const removed of [
      'library-tool-', 'library-new-connection', 'library-search',
      '发现 · 本机串口', '发现 · Tailnet 节点', '发现 · Android 设备',
      '发现 · IR 设备', '发现 · 局域网设备（Device Agent）',
    ]) {
      expect(src, removed).not.toContain(removed);
    }
  });

  it('SessionTabs hides when empty and keeps data-session-key + close aria-label (no right tools)', () => {
    const src = read('src/ui/components/SessionTabs.tsx');
    for (const token of [
      'data-testid="session-tabs"', 'data-session-key', 'data-session-tab',
      'aria-label={`关闭 ${tab.title}`', 'ui.sessionTabBarHeight', 'data-unread',
      'if (tabs.length === 0) return null;',
    ]) {
      expect(src, token).toContain(token);
    }
    for (const removed of ['session-tabs-split', 'session-tabs-inspector', 'session-tabs-new', '暂无打开的会话']) {
      expect(src, removed).not.toContain(removed);
    }
  });

  it('HomePage implements the simplified 开始连接 / 最近会话 home', () => {
    const src = read('src/ui/components/HomePage.tsx');
    for (const token of [
      'data-testid="home-page"', '开始连接', '从左侧选择功能，或新建连接。', '最近会话',
      'home-recent-', 'home-recent-empty', 'home-new-connection',
    ]) {
      expect(src, token).toContain(token);
    }
    for (const removed of ['home-quick-', 'omni-first-run-hint', '快速开始', '协议只是连接的属性']) {
      expect(src, removed).not.toContain(removed);
    }
  });

  it('ProtocolPicker renders protocol cards with recent sorting', () => {
    const src = read('src/ui/components/ProtocolPicker.tsx');
    for (const token of ['data-testid="protocol-picker"', 'data-protocol-option', '新建连接', 'sortProtocolOptions']) {
      expect(src, token).toContain(token);
    }
  });

  it('App switches shells by layoutPreset and preserves classic data-nav-tab', () => {
    const src = read('src/ui/App.tsx');
    expect(src).toContain('const isOmni = layoutPreset === \'omni\'');
    expect(src).toContain('data-nav-tab={tab.id}');
    // Classic tab bar is gated behind !isOmni; Omni components are mounted.
    expect(src).toMatch(/!isOmni && \([\s\S]*data-nav-tab/);
    for (const token of [
      '<GlobalBar', '<LibrarySidebar', '<SessionTabs', '<HomePage',
      '<ProtocolPicker', '<AdbBridgeSettings', 'planSwitchTab',
      'applySwitchTabRef', 'hydrateConnectionMeta', 'setActiveView',
      'data-testid="settings-tool-panel-presets"', 'data-testid="settings-tool-panel-logs"',
      'data-testid="settings-tool-panel-ir-library"', 'data-testid="omni-status-bar"',
    ]) {
      expect(src, token).toContain(token);
    }
    expect(src).not.toContain('<AdbBridgeToolView');
  });
});
