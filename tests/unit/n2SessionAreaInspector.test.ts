import { describe, it, expect, beforeEach, vi } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';
import type { SavedConn, SerialConnectionStatus, NetSerialConfig } from '../../src/ui/types';
import type { WorkSession } from '../../src/ui/store/workspaceStore';
import {
  getInspectorTabs,
  buildInspectorDetailRows,
  inspectorStatusSummary,
  INSPECTOR_TAB_LABELS,
} from '../../src/ui/components/inspectorModel';
import {
  buildNetSerialPaneSummary,
} from '../../src/ui/components/netSerialSessionModel';
import {
  TERMINAL_SESSION_KINDS,
  isTerminalSessionKind,
  buildSessionPane,
  resolveSplitPaneKeys,
  toggleSplitPaneKeys,
} from '../../src/ui/components/sessionAreaModel';
import {
  resolveShortcut,
  getShortcutLabel,
  shortcutReference,
  type ShortcutInput,
} from '../../src/ui/shortcuts';
import {
  useUiStore,
  resetUiStoreForTests,
  SPLIT_LAYOUT_STORAGE_KEY,
  INSPECTOR_OPEN_STORAGE_KEY,
} from '../../src/ui/store/uiStore';

const SSH_CONN: SavedConn = {
  id: 'c-ssh', name: 'prod-web', type: 'ssh', host: '10.0.1.12', port: '22',
  username: 'deploy', hasPassword: true,
};
const SERIAL_CONN: SavedConn = {
  id: 'c-serial', name: 'ESP32', type: 'serial', serialPort: '/dev/cu.usbserial-1410', baudRate: '115200',
};
const NET_CONN: SavedConn = {
  id: 'c-net', name: '实验室串口', type: 'netserial', serialHost: '100.64.0.12',
  serialTcpPort: 9400, serialTransport: 'agent', serialDevice: '/dev/ttyUSB0',
  baudRate: '115200', serialReconnect: true, serialTls: false,
};
const FTP_CONN: SavedConn = {
  id: 'c-ftp', name: '文件服务器', type: 'ftp', host: 'ftp.example.com', port: '21', username: 'ops', hasPassword: true,
};

const SSH_SESSION: WorkSession = { key: 's-ssh', kind: 'ssh', connId: 'tab-1', title: 'prod-web', conn: SSH_CONN };
const SERIAL_SESSION: WorkSession = { key: 's-serial', kind: 'serial', connId: 'tab-2', title: 'ESP32', conn: SERIAL_CONN };
const NET_SESSION: WorkSession = { key: 's-net', kind: 'netserial', connId: 'net-1', title: '实验室串口', conn: NET_CONN };
const FTP_SESSION: WorkSession = { key: 's-ftp', kind: 'ftp', connId: 'ftp-1', title: '文件服务器', conn: FTP_CONN };
const ANDROID_SESSION: WorkSession = { key: 'android-d1', kind: 'android', connId: 'd1', title: 'Pixel 8', conn: null };
const DEVICE_SESSION: WorkSession = { key: 'device-d2', kind: 'device', connId: 'd2', title: 'Lab Agent', conn: null };
const IR_SESSION: WorkSession = { key: 'ir-d3', kind: 'ir', connId: 'd3', title: '电视遥控', conn: null };
const SHELL_SESSION: WorkSession = { key: 's-cmd', kind: 'cmd', connId: 'tab-3', title: '本地 Shell', conn: null };

// ── Inspector model ──────────────────────────────────────────────────────────

describe('Inspector capability tabs (§5.6)', () => {
  it('shows 详情/文件/会话日志 for SSH', () => {
    expect(getInspectorTabs('ssh').map(t => t.id)).toEqual(['details', 'files', 'logs']);
    expect(getInspectorTabs('ssh').map(t => t.label)).toEqual(['详情', '文件', '会话日志']);
  });

  it('adds 传输 for FTP and 文件', () => {
    expect(getInspectorTabs('ftp').map(t => t.id)).toEqual(['details', 'files', 'transfer', 'logs']);
  });

  it('adds 控制 for Android/Device', () => {
    expect(getInspectorTabs('android').map(t => t.id)).toEqual(['details', 'control', 'logs']);
    expect(getInspectorTabs('device').map(t => t.id)).toEqual(['details', 'control', 'logs']);
  });

  it('adds 发送记录 for IR', () => {
    expect(getInspectorTabs('ir').map(t => t.id)).toEqual(['details', 'ir-log', 'logs']);
  });

  it('uses 详情/会话日志 for serial / netserial / shell / websocket', () => {
    for (const kind of ['serial', 'netserial', 'powershell', 'cmd', 'websocket']) {
      expect(getInspectorTabs(kind).map(t => t.id)).toEqual(['details', 'logs']);
    }
    expect(INSPECTOR_TAB_LABELS.files).toBe('文件');
    expect(INSPECTOR_TAB_LABELS['ir-log']).toBe('发送记录');
  });

  it('builds SSH detail rows (protocol/user/auth/endpoint/group)', () => {
    const rows = buildInspectorDetailRows({
      session: SSH_SESSION,
      meta: { 'c-ssh': { favorite: true, groupId: 'prod', lastUsedAt: Date.now() } },
      groups: [{ id: 'prod', name: '生产环境' }],
    });
    const map = Object.fromEntries(rows.map(r => [r.label, r.value]));
    expect(map['协议']).toBe('SSH');
    expect(map['端点']).toBe('deploy@10.0.1.12:22');
    expect(map['用户']).toBe('deploy');
    expect(map['认证']).toBe('密码（系统密钥库）');
    expect(map['分组']).toBe('生产环境');
    expect(map['最近使用']).toBeTruthy();
  });

  it('builds serial / Tailnet detail rows with 8N1 and policy', () => {
    const serialRows = Object.fromEntries(buildInspectorDetailRows({ session: SERIAL_SESSION }).map(r => [r.label, r.value]));
    expect(serialRows['串口']).toBe('/dev/cu.usbserial-1410');
    expect(serialRows['串口参数']).toBe('115200 · 8N1');
    expect(serialRows['分组']).toBe('未分组');

    const cfg: NetSerialConfig = { requirePaired: true, allowlist: [], peers: [] };
    const netRows = Object.fromEntries(buildInspectorDetailRows({
      session: NET_SESSION,
      netSerialConfig: cfg,
      netSerialStatus: { connId: 'net-1', transport: 'agent', state: 'ready', isOpen: true, shared: false, baudRate: 115200 },
    }).map(r => [r.label, r.value]));
    expect(netRows['传输方式']).toContain('Device Agent');
    expect(netRows['主机']).toBe('100.64.0.12');
    expect(netRows['端口']).toBe('9400');
    expect(netRows['远端串口']).toBe('/dev/ttyUSB0');
    expect(netRows['串口参数']).toBe('115200 · 8N1');
    expect(netRows['自动重连']).toBe('开启');
    expect(netRows['配对策略']).toContain('requirePaired=true');
  });

  it('builds FTP / websocket / local shell detail rows', () => {
    const ftp = Object.fromEntries(buildInspectorDetailRows({ session: FTP_SESSION }).map(r => [r.label, r.value]));
    expect(ftp['主机']).toBe('ftp.example.com');
    expect(ftp['端口']).toBe('21');
    expect(ftp['用户']).toBe('ops');
    const ws = Object.fromEntries(buildInspectorDetailRows({
      session: { key: 's-ws', kind: 'websocket', connId: 'tab-ws', title: 'WS', conn: { id: 'w', name: 'WS', type: 'websocket', url: 'ws://localhost:8080' } },
    }).map(r => [r.label, r.value]));
    expect(ws['URL']).toBe('ws://localhost:8080');
    const shell = Object.fromEntries(buildInspectorDetailRows({ session: SHELL_SESSION }).map(r => [r.label, r.value]));
    expect(shell['类型']).toBe('本地 Shell');
  });

  it('summarizes Tailnet session status from the state machine', () => {
    expect(inspectorStatusSummary(NET_SESSION, { 'net-1': { state: 'ready' } })).toEqual({ label: '已连接', tone: 'ok' });
    expect(inspectorStatusSummary(NET_SESSION, { 'net-1': { state: 'reconnecting' } })).toEqual({ label: '重连中', tone: 'warn' });
    expect(inspectorStatusSummary(NET_SESSION, { 'net-1': { state: 'error' } })).toEqual({ label: '连接失败', tone: 'err' });
    // M-1: unconfirmed SSH must not default to green; only live state is connected.
    expect(inspectorStatusSummary(SSH_SESSION, {})).toEqual({ label: '未连接', tone: 'idle' });
    expect(inspectorStatusSummary(SSH_SESSION, {}, { 'tab-1': { state: 'connecting' } })).toEqual({ label: '正在连接…', tone: 'warn' });
    expect(inspectorStatusSummary(SSH_SESSION, {}, { 'tab-1': { state: 'connected' } })).toEqual({ label: '已连接', tone: 'ok' });
    expect(inspectorStatusSummary(SSH_SESSION, {}, { 'tab-1': { state: 'error' } })).toEqual({ label: '连接失败', tone: 'err' });
    expect(inspectorStatusSummary(null)).toEqual({ label: '无会话', tone: 'idle' });
  });
});

// ── Tailnet pane summary ─────────────────────────────────────────────────────

describe('Tailnet pane summary (moved from NetSerialStatusBar)', () => {
  const baseStatus = (over: Partial<SerialConnectionStatus> = {}): SerialConnectionStatus => ({
    connId: 'net-1', transport: 'agent', state: 'ready', isOpen: true, shared: false,
    host: '100.64.0.12', tcpPort: 9400, baudRate: 115200, endpoint: '100.64.0.12:9400',
    ...over,
  });

  it('maps state machine to label/tone and endpoint', () => {
    const ready = buildNetSerialPaneSummary({ conn: NET_CONN, status: baseStatus() });
    expect(ready.state).toBe('ready');
    expect(ready.stateLabel).toBe('已连接');
    expect(ready.tone).toBe('success');
    expect(ready.endpoint).toBe('100.64.0.12:9400');
    expect(ready.transportLabel).toContain('Device Agent');
    expect(ready.device).toBe('/dev/ttyUSB0');
    expect(ready.baud).toBe(115200);
    expect(ready.active).toBe(true);
    expect(ready.canConnect).toBe(false);

    const connecting = buildNetSerialPaneSummary({ conn: NET_CONN, status: baseStatus({ state: 'connecting' }) });
    expect(connecting.active).toBe(true);
    expect(connecting.tone).toBe('info');

    const closed = buildNetSerialPaneSummary({ conn: NET_CONN, status: baseStatus({ state: 'closed' }) });
    expect(closed.canConnect).toBe(true);
    expect(closed.active).toBe(false);
  });

  it('formats reconnect countdown and redacts token from structured errors', () => {
    const sentinel = 'super-secret-token-value';
    const summary = buildNetSerialPaneSummary({
      conn: NET_CONN,
      status: baseStatus({
        state: 'reconnecting',
        reconnectAttempt: 3,
        nextRetryMs: 5000,
        lastError: { code: 'NETWORK_ERROR', message: `bad ${sentinel}`, retryable: true },
      }),
      statusAt: 1000,
      now: 3000,
      token: sentinel,
    });
    expect(summary.waitingRetry).toBe(true);
    expect(summary.retryAttempt).toBe(3);
    expect(summary.retryText).toContain('第 3 次重试');
    expect(summary.retryText).toContain('下次重试');
    expect(summary.errorHint).toBeTruthy();
    expect(summary.errorHint).not.toContain(sentinel);
    expect(summary.errorCode).toBe('NETWORK_ERROR');
    expect(summary.errorRetryable).toBe(true);
    expect(summary.reconnectNote).toBeTruthy();
  });

  it('maps error state and TLS/reconnect settings', () => {
    const summary = buildNetSerialPaneSummary({
      conn: { ...NET_CONN, serialTransport: 'tcp', serialReconnect: false, serialTls: true },
      status: baseStatus({ transport: 'tcp', state: 'error', lastError: { code: 'TARGET_REJECTED', message: 'unpaired', retryable: false } }),
    });
    expect(summary.transport).toBe('tcp');
    expect(summary.tone).toBe('error');
    expect(summary.reconnectEnabled).toBe(false);
    expect(summary.errorHint).toContain('配对');
    expect(summary.device).toBe('');
  });
});

// ── SessionArea / split model ────────────────────────────────────────────────

describe('SessionArea split model', () => {
  const sessions = [SSH_SESSION, SERIAL_SESSION, NET_SESSION, FTP_SESSION, ANDROID_SESSION];

  it('identifies terminal session kinds for split panes', () => {
    expect(TERMINAL_SESSION_KINDS).toEqual(['ssh', 'serial', 'netserial', 'powershell', 'cmd', 'websocket']);
    expect(isTerminalSessionKind('ssh')).toBe(true);
    expect(isTerminalSessionKind('netserial')).toBe(true);
    expect(isTerminalSessionKind('ftp')).toBe(false);
    expect(isTerminalSessionKind('android')).toBe(false);
    expect(isTerminalSessionKind(null)).toBe(false);
  });

  it('builds pane models with endpoint/badge/status', () => {
    const pane = buildSessionPane(SSH_SESSION, 's-ssh', {}, { 'tab-1': { state: 'connected' } });
    expect(pane).toMatchObject({
      key: 's-ssh', kind: 'ssh', title: 'prod-web', endpoint: 'deploy@10.0.1.12:22',
      badge: 'ssh', icon: 'terminal', terminal: true, status: 'connected', active: true,
    });
    const netPane = buildSessionPane(NET_SESSION, null, { 'net-1': { state: 'reconnecting' } });
    expect(netPane.status).toBe('reconnecting');
    expect(netPane.statusLabel).toBe('重连中');
    expect(netPane.active).toBe(false);
  });

  it('resolves a valid split in session order', () => {
    const keys = resolveSplitPaneKeys({
      sessions,
      splitLayout: ['s-net', 's-ssh'],
      activeKey: 's-ssh',
    });
    // Session order (ssh before netserial) keeps headers aligned with TerminalPanel columns.
    expect(keys).toEqual(['s-ssh', 's-net']);
  });

  it('ignores non-terminal or missing persisted keys', () => {
    expect(resolveSplitPaneKeys({ sessions, splitLayout: ['s-ftp', 's-ssh'] })).toEqual([]);
    expect(resolveSplitPaneKeys({ sessions, splitLayout: ['s-ssh'] })).toEqual([]);
    expect(resolveSplitPaneKeys({ sessions, splitLayout: null })).toEqual([]);
  });

  it('restores a stale persisted split preference once two terminal sessions exist', () => {
    expect(resolveSplitPaneKeys({ sessions, splitLayout: ['old-1', 'old-2'] })).toEqual(['s-serial', 's-net']);
    expect(resolveSplitPaneKeys({ sessions: [SSH_SESSION], splitLayout: ['old-1', 'old-2'] })).toEqual([]);
  });

  it('toggles split on with active terminal + another terminal', () => {
    const res = toggleSplitPaneKeys({ sessions, splitLayout: null, activeKey: 's-ssh' });
    // Picks the latest other terminal session, ordered by session order.
    expect(res.next).toEqual(['s-ssh', 's-net']);
    expect(res.reason).toBeUndefined();
  });

  it('toggles split off when already split', () => {
    const res = toggleSplitPaneKeys({ sessions, splitLayout: ['s-ssh', 's-net'], activeKey: 's-ssh' });
    expect(res.next).toBeNull();
    expect(res.reason).toBeUndefined();
  });

  it('explains why split cannot be enabled with fewer than two terminal sessions', () => {
    const res = toggleSplitPaneKeys({ sessions: [SSH_SESSION, FTP_SESSION], splitLayout: null, activeKey: 's-ssh' });
    expect(res.next).toBeNull();
    expect(res.reason).toContain('至少两个终端会话');
  });
});

// ── Shortcuts: ⌘\ and ⌘I persistence ─────────────────────────────────────────

function scInput(overrides: Partial<ShortcutInput>): ShortcutInput {
  return {
    platform: 'darwin', key: '', ctrlKey: false, metaKey: false, shiftKey: false, altKey: false,
    inTerminal: false, hasActiveTab: true, hasModal: false, ...overrides,
  };
}

describe('N2 shortcuts', () => {
  it('routes Cmd/Ctrl+\\ to toggle-split (also from the terminal)', () => {
    expect(resolveShortcut(scInput({ key: '\\', metaKey: true }))).toBe('toggle-split');
    expect(resolveShortcut(scInput({ key: '\\', metaKey: true, inTerminal: true }))).toBe('toggle-split');
    expect(resolveShortcut(scInput({ platform: 'win32', key: '\\', ctrlKey: true }))).toBe('toggle-split');
    expect(resolveShortcut(scInput({ key: '\\', metaKey: true, hasModal: true }))).toBeNull();
    expect(resolveShortcut(scInput({ key: '\\', metaKey: true, isComposing: true }))).toBeNull();
    expect(resolveShortcut(scInput({ key: '\\', metaKey: true, shiftKey: true }))).toBeNull();
  });

  it('formats shortcut labels and includes split/inspector in the reference', () => {
    expect(getShortcutLabel('toggle-split', 'darwin')).toBe('⌘\\');
    expect(getShortcutLabel('toggle-split', 'win32')).toBe('Ctrl+\\');
    expect(getShortcutLabel('toggle-inspector', 'darwin')).toBe('⌘I');
    const ref = shortcutReference('darwin');
    expect(ref.find(r => r.action === 'toggle-split')?.label).toContain('分屏');
    expect(ref.find(r => r.action === 'toggle-inspector')?.label).toContain('检查器');
  });
});

describe('N2 uiStore persistence (splitLayout / inspectorOpen)', () => {
  beforeEach(() => {
    resetUiStoreForTests();
    vi.unstubAllGlobals();
  });

  it('persists splitLayout and inspectorOpen to localStorage', () => {
    const mem = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => (mem.has(k) ? mem.get(k)! : null),
      setItem: (k: string, v: string) => { mem.set(k, v); },
      removeItem: (k: string) => { mem.delete(k); },
    });
    useUiStore.getState().setSplitLayout(['s-ssh', 's-serial']);
    expect(JSON.parse(mem.get(SPLIT_LAYOUT_STORAGE_KEY)!)).toEqual(['s-ssh', 's-serial']);
    expect(useUiStore.getState().splitLayout).toEqual(['s-ssh', 's-serial']);

    expect(useUiStore.getState().toggleInspector()).toBe(false);
    expect(mem.get(INSPECTOR_OPEN_STORAGE_KEY)).toBe('0');
    expect(useUiStore.getState().toggleInspector()).toBe(true);
    expect(mem.get(INSPECTOR_OPEN_STORAGE_KEY)).toBe('1');

    useUiStore.getState().setSplitLayout(null);
    expect(mem.has(SPLIT_LAYOUT_STORAGE_KEY)).toBe(false);
    expect(useUiStore.getState().splitLayout).toBeNull();
  });
});

// ── Component surfaces (static) ──────────────────────────────────────────────

describe('N2 component surfaces (static)', () => {
  const read = (rel: string) => readFileSync(resolve(__dirname, '../..', rel), 'utf-8');

  it('Inspector has capability tabs, details/files/logs panels and embedded Tailnet status', () => {
    const src = read('src/ui/components/Inspector.tsx');
    for (const token of [
      'data-testid="inspector"', 'data-inspector-tab', 'data-inspector-panel="details"',
      'data-inspector-panel="files"', 'data-inspector-panel="logs"',
      'data-inspector-panel="transfer"', 'data-inspector-panel="control"',
      'data-inspector-panel="ir-log"', 'ui.inspectorWidth', 'inspector-close',
      'inspector-follow-toggle', 'inspector-follow-refresh', 'inspector-follow-up',
      'inspector-session-log-toggle', 'inspector-open-log-folder',
      '<NetSerialStatusBar', 'embedded', 'inspector-copy-endpoint',
      'inspector-disconnect', 'inspector-reconnect',
    ]) {
      expect(src, token).toContain(token);
    }
  });

  it('SessionArea renders pane headers inside an always-mounted wrapper (MED-R1)', () => {
    const src = read('src/ui/components/SessionArea.tsx');
    for (const token of [
      'data-testid="session-area"', 'data-pane-count', 'data-split',
      'data-testid="session-area-headers"', 'data-testid="session-area-content"',
      'const hasPanes = panes.length > 0;', "display: hasPanes ? 'flex' : 'none'",
      '<PaneHeader', 'data-pane-cell',
    ]) {
      expect(src, token).toContain(token);
    }
    // Must not switch root element type (fragment vs div) across view switches.
    expect(src).not.toContain('return <>{children}</>');
    expect(src).not.toContain('passthrough');
  });

  it('PaneHeader has Tailnet state/error/reconnect controls and pane tools', () => {
    const src = read('src/ui/components/PaneHeader.tsx');
    for (const token of [
      'data-testid="pane-header"', 'data-pane-key', 'data-pane-status',
      'data-testid="pane-error"', 'data-testid="pane-connect"',
      'data-testid="pane-disconnect"', 'data-testid="pane-reconnect"',
      'data-testid="pane-split"', 'data-testid="pane-inspector"',
      'data-testid="pane-follow"', 'data-testid="pane-close"',
      'buildNetSerialPaneSummary', 'connectNetSerialSession',
      'reconnectNetSerialSession', 'disconnectNetSerialSession',
    ]) {
      expect(src, token).toContain(token);
    }
  });

  it('TerminalPanel supports multi-visible split panes in the single instance', () => {
    const src = read('src/ui/terminal/panel/TerminalPanel.tsx');
    for (const token of [
      'visibleTabIds', 'multiPane', 'display: visible ? \'flex\' : \'none\'',
      'flex: visible ? (multiPane ? \'1 1 0\' : \'1 1 auto\') : undefined',
      'TerminalCore', 'SerialPresetBar',
    ]) {
      expect(src, token).toContain(token);
    }
    // Must not instantiate a second TerminalPanel/TerminalCore tree for split.
    expect(src.match(/<TerminalCore/g)?.length).toBe(1);
    expect(src).not.toContain('splitLayout');
  });

  it('NetSerialStatusBar keeps state/error/reconnect logic and supports embedded mode', () => {
    const src = read('src/ui/components/NetSerialStatusBar.tsx');
    for (const token of [
      'embedded', 'net-serial-status-embedded', 'describeNetSerialError',
      'computeRetryRemainingMs', 'reconnectNetSerialSession',
      'disconnectNetSerialSession', 'connectNetSerialSession',
      '自动重连', '状态日志',
    ]) {
      expect(src, token).toContain(token);
    }
  });

  it('NetSerialPage uses structured error callout and keeps Tailnet policy chips', () => {
    const src = read('src/ui/components/NetSerialPage.tsx');
    for (const token of [
      'NetSerialErrorCallout', 'callout callout--error', '查看详情',
      'requirePaired', '8N1 固定', '不扫描网络 / 不自动连接', 'pairTarget',
    ]) {
      expect(src, token).toContain(token);
    }
  });

  it('App mounts SessionArea + Inspector and keeps NetSerialStatusBar classic-only', () => {
    const src = read('src/ui/App.tsx');
    for (const token of [
      '<SessionArea', '<Inspector',
      'visibleTabIds={splitActive ? splitPaneKeys : undefined}',
      'toggleSplit', 'openPaletteRowInSplit', 'resolveSplitPaneKeys',
      'toggleSplitPaneKeys', 'data-omni-inspector-host',
      '{!isOmni && activeTab === \'netserial\' && activeNetSerialSession && (',
      '{!isOmni && followEnabled && activeSshTab && (',
      'marginRight: ui.inspectorWidth',
    ]) {
      expect(src, token).toContain(token);
    }
    // MED-R1: SessionArea must not be toggled into a passthrough/fragment mode
    // when activeView moves between session/tool/home.
    expect(src).not.toContain('passthrough={');
  });
});
