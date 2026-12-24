import { describe, it, expect, beforeEach } from 'vitest';
import { readFileSync } from 'fs';
import { resolve } from 'path';
import type { SavedConn } from '../../src/ui/types';
import type { WorkSession } from '../../src/ui/store/workspaceStore';
import {
  sessionTabStatus,
  sessionStatusLabel,
  buildSessionTabs,
} from '../../src/ui/components/sessionTabsModel';
import {
  buildSessionPane,
} from '../../src/ui/components/sessionAreaModel';
import {
  inspectorStatusSummary,
  buildInspectorDetailRows,
} from '../../src/ui/components/inspectorModel';
import { isTerminalTabConnected } from '../../src/ui/netSerialLogic';
import {
  useSessionStatusStore,
  mapSessionStateToTabStatus,
} from '../../src/ui/store/sessionStatusStore';
import {
  describeConnectionError,
  describeFtpError,
} from '../../src/ui/components/connectionErrorModel';
import {
  describeIntegrationError,
} from '../../src/ui/components/servicesModel';
import {
  LANGUAGE_OPTIONS,
} from '../../src/ui/components/settingsModel';
import { resolveSerialSessionTitle } from '../../src/ui/connectionFormat';
import {
  buildExtraDomainSessions,
  buildDomainSavedRows,
} from '../../src/ui/components/domainModel';

const SSH_CONN: SavedConn = { id: 'c-ssh', name: 'prod', type: 'ssh', host: '127.0.0.1', port: '1', username: 'tester' };
const WS_CONN: SavedConn = { id: 'c-ws', name: 'WS', type: 'websocket', url: 'ws://127.0.0.1:9' };
const FTP_CONN: SavedConn = { id: 'c-ftp', name: 'FTP', type: 'ftp', host: '127.0.0.1', port: '2121' };
const SERIAL_CONN: SavedConn = { id: 'c-serial', name: '调试串口', type: 'serial', serialPort: '/dev/cu.seelelink-fake0', baudRate: '115200' };

const SSH_SESSION: WorkSession = { key: 's-ssh', kind: 'ssh', connId: 'ssh-1', title: 'prod', conn: SSH_CONN };
const WS_SESSION: WorkSession = { key: 's-ws', kind: 'websocket', connId: 'ws-1', title: 'WS', conn: WS_CONN };
const FTP_SESSION: WorkSession = { key: 's-ftp', kind: 'ftp', connId: 'ftp-1', title: 'FTP', conn: FTP_CONN };
const SERIAL_SESSION: WorkSession = { key: 's-serial', kind: 'serial', connId: 'ser-1', title: 'SeeleLink Fake Serial', conn: SERIAL_CONN };

const read = (rel: string) => readFileSync(resolve(__dirname, '../..', rel), 'utf-8');

describe('M-1 session connection status truthfulness', () => {
  beforeEach(() => useSessionStatusStore.getState().resetForTests());

  it('never reports connected for unconfirmed SSH / WS / FTP / serial sessions', () => {
    for (const sess of [SSH_SESSION, WS_SESSION, FTP_SESSION, SERIAL_SESSION]) {
      expect(sessionTabStatus(sess, {}, {})).toBe('idle');
      expect(inspectorStatusSummary(sess, {}, {})).toEqual({ label: '未连接', tone: 'idle' });
      expect(buildSessionPane(sess, sess.key, {}, {}).status).toBe('idle');
    }
  });

  it('maps connecting / connected / error / closed lifecycle states', () => {
    expect(sessionTabStatus(SSH_SESSION, {}, { 'ssh-1': { state: 'connecting' } })).toBe('connecting');
    expect(sessionTabStatus(SSH_SESSION, {}, { 'ssh-1': { state: 'connected' } })).toBe('connected');
    expect(sessionTabStatus(SSH_SESSION, {}, { 'ssh-1': { state: 'error' } })).toBe('error');
    expect(sessionTabStatus(SSH_SESSION, {}, { 'ssh-1': { state: 'closed' } })).toBe('closed');
    expect(sessionStatusLabel('connecting')).toBe('正在连接…');
    expect(sessionStatusLabel('error')).toBe('连接失败');
    expect(inspectorStatusSummary(SSH_SESSION, {}, { 'ssh-1': { state: 'connecting' } })).toEqual({ label: '正在连接…', tone: 'warn' });
    expect(inspectorStatusSummary(SSH_SESSION, {}, { 'ssh-1': { state: 'error' } })).toEqual({ label: '连接失败', tone: 'err' });
    expect(inspectorStatusSummary(SSH_SESSION, {}, { 'ssh-1': { state: 'closed' } })).toEqual({ label: '已断开', tone: 'idle' });
  });

  it('session status store updates and maps states', () => {
    const store = useSessionStatusStore.getState();
    store.setStatus('ssh-1', { state: 'connecting' });
    expect(useSessionStatusStore.getState().statuses['ssh-1'].state).toBe('connecting');
    store.setStatus('ssh-1', { state: 'error', error: '无法连接', detail: 'connect ECONNREFUSED' });
    expect(useSessionStatusStore.getState().statuses['ssh-1'].detail).toBe('connect ECONNREFUSED');
    expect(mapSessionStateToTabStatus('connected')).toBe('connected');
    expect(mapSessionStateToTabStatus('bogus')).toBe('idle');
    store.clearStatus('ssh-1');
    expect(useSessionStatusStore.getState().statuses['ssh-1']).toBeUndefined();
  });

  it('global status bar only counts live connected sessions', () => {
    const tab = { connId: 'ssh-1', conn: { type: 'ssh' } };
    expect(isTerminalTabConnected(tab, null, { 'ssh-1': { state: 'connecting' } })).toBe(false);
    expect(isTerminalTabConnected(tab, null, { 'ssh-1': { state: 'error' } })).toBe(false);
    expect(isTerminalTabConnected(tab, null, { 'ssh-1': { state: 'connected' } })).toBe(true);
  });

  it('tabs model consumes sessionStatuses', () => {
    const tabs = buildSessionTabs({
      sessions: [SSH_SESSION, WS_SESSION, FTP_SESSION, SERIAL_SESSION],
      activeKey: 's-ssh',
      netSerialStatuses: {},
      sessionStatuses: {
        'ssh-1': { state: 'error' },
        'ws-1': { state: 'connected' },
        'ftp-1': { state: 'error' },
        'ser-1': { state: 'connecting' },
      },
    });
    expect(tabs.map(t => t.status)).toEqual(['error', 'connected', 'error', 'connecting']);
  });

  it('TerminalPanel renders error block with retry/edit and tracks lifecycle', () => {
    const src = read('src/ui/terminal/panel/TerminalPanel.tsx');
    for (const token of [
      'useSessionStatusStore', 'setStatus(connId, { state: \'connecting\' })',
      'setStatus(connId, { state: \'connected\' })',
      'data-testid="terminal-error-block"', 'terminal-error-retry', 'terminal-error-edit',
      'onSerialState', 'describeConnectionError', 'onRetrySession', 'onEditSession',
    ]) {
      expect(src, token).toContain(token);
    }
  });

  it('App wires retry/edit and sessionStatuses into panes/tabs/status bar', () => {
    const src = read('src/ui/App.tsx');
    for (const token of [
      'useSessionStatusStore', 'sessionStatuses={sessionStatuses}',
      'buildSessionPane(s, activeKey, netSerialStatuses, sessionStatuses)',
      'isTerminalTabConnected(tab, netSerialStatuses, sessionStatuses)',
      'onRetrySession=', 'onEditSession=', 'reconnectSession(sess)',
      'openEditConnection(sess.conn)',
    ]) {
      expect(src, token).toContain(token);
    }
  });
});

describe('M-2 interface language control has honest feedback', () => {
  it('marks English as in-development with a visible note', () => {
    const en = LANGUAGE_OPTIONS.find(o => o.value === 'en-US');
    expect(en?.label).toContain('开发中');
    expect(en?.note).toMatch(/开发中|仍为简体中文/);
    const zh = LANGUAGE_OPTIONS.find(o => o.value === 'zh-CN');
    expect(zh?.note).toBeTruthy();
    const src = read('src/ui/App.tsx');
    expect(src).toContain('data-testid="ui-language-note"');
    expect(src).toContain('LANGUAGE_OPTIONS.find(o => o.value === uiLanguage)');
    expect(src).toContain('aria-describedby="ui-language-note"');
  });
});

describe('M-3 integrations WebBridge error copy + card consistency', () => {
  it('localizes keychain migration error and points to reset', () => {
    const d = describeIntegrationError('WebBridge token unavailable: OS keychain migration failed; set a new token', 'webBridge');
    expect(d?.message).toContain('密钥库迁移失败');
    expect(d?.message).toContain('重置');
    expect(d?.action).toBe('regenerate-token');
    expect(d?.detail).toContain('OS keychain migration failed');
  });

  it('localizes remote bind / weak token / port errors', () => {
    expect(describeIntegrationError('WebBridge refuses non-loopback bind without explicit opt-in (set webBridge.allowRemote=true or SEELELINK_ALLOW_REMOTE_WEBBRIDGE=1)')?.message).toContain('allowRemote=true');
    expect(describeIntegrationError('WebBridge non-loopback bind requires a strong token (>= 24 chars)')?.message).toContain('24 位');
    expect(describeIntegrationError('WebBridge port must be an integer 1-65535')?.message).toContain('1–65535');
    expect(describeIntegrationError(null)).toBeNull();
  });

  it('WebBridge card uses unified header/enable control, localized error, highlighted reset, collapsible security note', () => {
    const src = read('src/ui/App.tsx');
    for (const token of [
      'className="service-card"', 'className="service-card-head"',
      'data-testid="webbridge-health"', 'data-testid="webbridge-enabled"',
      'data-testid="webbridge-toggle">启用',
      'data-testid="webbridge-error"', 'describeIntegrationError(wbBindError',
      'highlightReset', 'data-testid="integrations-security-note"',
      '<summary style={{ cursor: \'pointer\', fontSize: 11',
    ]) {
      expect(src, token).toContain(token);
    }
    // Raw English keychain error must not be rendered directly anymore.
    expect(src).not.toContain('{wbBindError}');
  });
});

describe('M-4 serial temporary session naming + library dedupe', () => {
  it('resolves serial title priority: saved name > device description > port path', () => {
    expect(resolveSerialSessionTitle({
      savedConn: { name: '调试串口' },
      portInfo: { manufacturer: 'SeeleLink Fake Serial', path: '/dev/cu.seelelink-fake0' },
      portPath: '/dev/cu.seelelink-fake0',
    })).toBe('调试串口');
    expect(resolveSerialSessionTitle({
      portInfo: { manufacturer: 'SeeleLink Fake Serial', path: '/dev/cu.seelelink-fake0' },
      portPath: '/dev/cu.seelelink-fake0',
    })).toBe('SeeleLink Fake Serial');
    expect(resolveSerialSessionTitle({ portPath: '/dev/cu.seelelink-fake0' })).toBe('/dev/cu.seelelink-fake0');
  });

  it('App reuses saved serial connection by port and names temp sessions by description', () => {
    const src = read('src/ui/App.tsx');
    expect(src).toContain("const saved = savedConns.find(c => c.type === 'serial' && c.serialPort === portPath)");
    expect(src).toContain('resolveSerialSessionTitle({ portInfo, portPath })');
  });

  it('folds temporary serial sessions pointing at a saved port out of extra sessions', () => {
    const temp: WorkSession = {
      key: 's-temp', kind: 'serial', connId: 'ser-temp',
      title: '/dev/cu.seelelink-fake0',
      conn: { id: 'serial-/dev/cu.seelelink-fake0', name: '/dev/cu.seelelink-fake0', type: 'serial', serialPort: '/dev/cu.seelelink-fake0' },
    };
    const rows = buildDomainSavedRows({
      connections: [SERIAL_CONN],
      domain: 'serial',
      recentConnectionIds: [],
    });
    expect(buildExtraDomainSessions({ sessions: [temp], savedRows: rows, domain: 'serial' })).toEqual([]);
    const otherTemp: WorkSession = { ...temp, key: 's-other', conn: { ...temp.conn!, serialPort: '/dev/cu.other' } };
    expect(buildExtraDomainSessions({ sessions: [otherTemp], savedRows: rows, domain: 'serial' })).toHaveLength(1);
  });

  it('sidebar lists extra sessions in a separate 本次会话 section', () => {
    const src = read('src/ui/components/LibrarySidebar.tsx');
    expect(src).toContain('buildExtraDomainSessions');
    expect(src).toContain('title="本次会话"');
    expect(src).toContain('id="active-sessions"');
  });

  it('inspector merges serial endpoint/port rows into one 串口 row + separate 串口参数', () => {
    const rows = buildInspectorDetailRows({ session: SERIAL_SESSION });
    const labels = rows.map(r => r.label);
    expect(labels).not.toContain('端点');
    expect(labels.filter(l => l === '串口')).toHaveLength(1);
    const map = Object.fromEntries(rows.map(r => [r.label, r.value]));
    expect(map['串口']).toBe('/dev/cu.seelelink-fake0');
    expect(map['串口参数']).toBe('115200 · 8N1');
  });
});

describe('M-5 FTP error localization + 跳转 button layout', () => {
  it('maps ECONNREFUSED control socket error to actionable Chinese with raw detail', () => {
    const d = describeFtpError('connect ECONNREFUSED 127.0.0.1:2121 (control socket)', '127.0.0.1', '2121');
    expect(d.message).toContain('无法连接 127.0.0.1:2121');
    expect(d.message).toContain('连接被拒绝');
    expect(d.message).toContain('FTP 服务');
    expect(d.message).not.toContain('control socket');
    expect(d.detail).toBe('connect ECONNREFUSED 127.0.0.1:2121 (control socket)');
  });

  it('maps auth / timeout / DNS / 530 errors', () => {
    expect(describeConnectionError('ftp', 'connect ETIMEDOUT 10.0.0.2:21', '10.0.0.2:21').message).toContain('超时');
    expect(describeConnectionError('ftp', 'getaddrinfo ENOTFOUND nas.local', 'nas.local:21').message).toContain('无法解析');
    expect(describeConnectionError('ftp', '530 Login incorrect', 'nas.local:21').message).toContain('用户名或密码');
    expect(describeConnectionError('ssh', 'All configured authentication methods failed', 'tester@host:22').message).toContain('认证');
    expect(describeConnectionError('ssh', 'All configured authentication methods failed', 'tester@host:22').message).toContain('SSH 登录失败');
    expect(describeConnectionError('websocket', 'invalid WebSocket URL').message).toContain('ws://');
    expect(describeConnectionError('serial', 'Error: No such file or directory', '/dev/cu.x').message).toContain('设备不存在');
  });

  it('FtpPage shows localized error + details disclosure and keeps 跳转 on one line', () => {
    const src = read('src/ui/components/FtpPage.tsx');
    for (const token of [
      'describeFtpError', 'data-testid="ftp-error-message"',
      'data-testid="ftp-error-detail"', '>详情</summary>',
      "whiteSpace: 'nowrap', flexShrink: 0, minWidth: 44",
      'useSessionStatusStore.getState().setStatus(connId, {',
    ]) {
      expect(src, token).toContain(token);
    }
  });
});
