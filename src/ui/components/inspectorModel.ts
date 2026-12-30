/**
 * inspectorModel.ts — capability-driven Inspector tabs & detail rows (N2)
 */
import type {
  SavedConn,
  NetSerialConfig,
  SerialConnectionStatus,
} from '../types';
import type { WorkSession } from '../store/workspaceStore';
import type { ConnectionMeta, ConnectionGroup } from '../store/connectionMeta';
import {
  connectionEndpoint,
  connectionKindLabel,
  formatRelativeTime,
} from '../connectionFormat';
import { NET_SERIAL_TRANSPORT_LABELS } from '../netSerialLogic';

export type InspectorTabId = 'details' | 'files' | 'logs' | 'transfer' | 'control' | 'ir-log';

export interface InspectorTab {
  id: InspectorTabId;
  label: string;
}

export const INSPECTOR_TAB_LABELS: Record<InspectorTabId, string> = {
  details: '详情',
  files: '文件',
  logs: '会话日志',
  transfer: '传输',
  control: '控制',
  'ir-log': '发送记录',
};

const TAB = (id: InspectorTabId): InspectorTab => ({ id, label: INSPECTOR_TAB_LABELS[id] });

/**
 * Capability-driven tabs per session kind:
 *  - SSH: 详情 / 文件（路径跟随）/ 会话日志
 *  - FTP: 详情 / 文件 / 传输 / 会话日志
 *  - Android / Device: 详情 / 控制 / 会话日志
 *  - IR: 详情 / 发送记录 / 会话日志
 *  - Serial / Tailnet / Shell / WebSocket: 详情 / 会话日志
 */
export function getInspectorTabs(kind: string | null | undefined): InspectorTab[] {
  switch (kind) {
    case 'ssh':
      return [TAB('details'), TAB('files'), TAB('logs')];
    case 'ftp':
      return [TAB('details'), TAB('files'), TAB('transfer'), TAB('logs')];
    case 'android':
    case 'device':
      return [TAB('details'), TAB('control'), TAB('logs')];
    case 'ir':
      return [TAB('details'), TAB('ir-log'), TAB('logs')];
    case 'serial':
    case 'netserial':
    case 'powershell':
    case 'cmd':
    case 'websocket':
    default:
      return [TAB('details'), TAB('logs')];
  }
}

export interface InspectorDetailRow {
  label: string;
  value: string;
  mono?: boolean;
}

export interface BuildInspectorDetailInput {
  session: WorkSession;
  meta?: Record<string, ConnectionMeta> | null;
  groups?: ConnectionGroup[] | null;
  netSerialConfig?: NetSerialConfig | null;
  netSerialStatus?: SerialConnectionStatus | null;
}

function groupNameFor(session: WorkSession, input: BuildInspectorDetailInput): string {
  const conn = session.conn;
  const meta = conn?.id ? input.meta?.[conn.id] : undefined;
  const groupId = meta?.groupId ?? conn?.groupId ?? null;
  if (!groupId) return '未分组';
  const group = (input.groups || []).find((g) => g.id === groupId);
  return group?.name || '未分组';
}

/** Build key/value rows for the 详情 tab (trimmed per session kind). */
export function buildInspectorDetailRows(input: BuildInspectorDetailInput): InspectorDetailRow[] {
  const { session } = input;
  const conn: Partial<SavedConn> = session.conn || {};
  const authValue = conn.passwordUnavailable
    ? '密码已失效，请重新输入'
    : (conn.hasPassword || conn.password ? '密码（系统密钥库）' : '未保存密码');
  const rows: InspectorDetailRow[] = [
    { label: '协议', value: connectionKindLabel(session.kind) },
  ];
  const endpoint = session.conn ? connectionEndpoint(session.conn) : session.title;
  // M-4: serial already has a dedicated 「串口」 row; don't repeat the same
  // device path under 「端点」. Keep parameters on their own row.
  if (endpoint && session.kind !== 'serial') rows.push({ label: '端点', value: endpoint, mono: true });

  switch (session.kind) {
    case 'ssh':
      if (conn.username) rows.push({ label: '用户', value: conn.username, mono: true });
      rows.push({ label: '认证', value: authValue });
      if (conn.host) rows.push({ label: '主机', value: conn.host, mono: true });
      if (conn.port) rows.push({ label: '端口', value: String(conn.port), mono: true });
      break;
    case 'serial':
      if (conn.serialPort) rows.push({ label: '串口', value: conn.serialPort, mono: true });
      if (conn.serialLocationId) {
        rows.push({
          label: 'USB 物理口',
          value: `${conn.serialLocationId}${conn.serialAdapterLabel ? ' · ' + conn.serialAdapterLabel : ''}`,
          mono: true,
        });
      }
      rows.push({ label: '串口参数', value: `${conn.baudRate || '—'} · 8N1`, mono: true });
      break;
    case 'netserial': {
      const transport = conn.serialTransport === 'tcp' ? 'tcp' : 'agent';
      rows.push({ label: '传输方式', value: NET_SERIAL_TRANSPORT_LABELS[transport] });
      const host = conn.serialHost || conn.host || '';
      if (host) rows.push({ label: '主机', value: host, mono: true });
      const port = conn.serialTcpPort ?? conn.port;
      if (port) rows.push({ label: '端口', value: String(port), mono: true });
      if (transport === 'agent' && conn.serialDevice) {
        rows.push({ label: '远端串口', value: conn.serialDevice, mono: true });
      }
      rows.push({ label: '串口参数', value: `${input.netSerialStatus?.baudRate ?? conn.baudRate ?? '—'} · 8N1`, mono: true });
      rows.push({ label: 'TLS', value: conn.serialTls ? '开启' : '关闭（tailnet WireGuard 已加密）' });
      rows.push({ label: '自动重连', value: conn.serialReconnect !== false ? '开启' : '关闭' });
      if (input.netSerialConfig) {
        rows.push({
          label: '配对策略',
          value: input.netSerialConfig.requirePaired === false ? 'requirePaired=false（界面仍仅连接已配对节点）' : 'requirePaired=true（仅已配对节点）',
        });
      }
      break;
    }
    case 'ftp':
      if (conn.host) rows.push({ label: '主机', value: conn.host, mono: true });
      if (conn.port) rows.push({ label: '端口', value: String(conn.port), mono: true });
      if (conn.username) rows.push({ label: '用户', value: conn.username, mono: true });
      rows.push({ label: '认证', value: authValue });
      break;
    case 'websocket':
      if (conn.url) rows.push({ label: 'URL', value: conn.url, mono: true });
      break;
    case 'powershell':
    case 'cmd':
      rows.push({ label: '类型', value: '本地 Shell' });
      break;
    case 'android':
    case 'device':
    case 'ir':
      rows.push({ label: '会话', value: session.title });
      break;
  }

  rows.push({ label: '分组', value: groupNameFor(session, input) });
  const lastUsed = session.conn?.id ? input.meta?.[session.conn.id]?.lastUsedAt : undefined;
  if (lastUsed) rows.push({ label: '最近使用', value: formatRelativeTime(lastUsed) });
  return rows;
}

export interface InspectorStatusSummary {
  label: string;
  tone: 'ok' | 'warn' | 'err' | 'idle';
}

/** Status line for the Inspector header/details tab. */
export function inspectorStatusSummary(
  session: WorkSession | null | undefined,
  netSerialStatuses?: Record<string, { state?: string } | undefined> | null,
  sessionStatuses?: Record<string, { state?: string } | undefined> | null,
): InspectorStatusSummary {
  if (!session) return { label: '无会话', tone: 'idle' };
  if (session.kind === 'netserial') {
    const state = netSerialStatuses?.[session.connId]?.state || 'idle';
    if (state === 'ready') return { label: '已连接', tone: 'ok' };
    if (state === 'connecting') return { label: '正在连接…', tone: 'warn' };
    if (state === 'reconnecting') return { label: '重连中', tone: 'warn' };
    if (state === 'error') return { label: '连接失败', tone: 'err' };
    if (state === 'closed') return { label: '已断开', tone: 'idle' };
    return { label: '未连接', tone: 'idle' };
  }
  if (session.kind === 'device' || session.kind === 'android' || session.kind === 'ir') {
    return { label: '已连接', tone: 'ok' };
  }
  const state = sessionStatuses?.[session.connId]?.state;
  if (state === 'connected') return { label: '已连接', tone: 'ok' };
  if (state === 'connecting') return { label: '正在连接…', tone: 'warn' };
  if (state === 'reconnecting') return { label: '重连中', tone: 'warn' };
  if (state === 'error') return { label: '连接失败', tone: 'err' };
  if (state === 'closed') return { label: '已断开', tone: 'idle' };
  if (session.kind === 'powershell' || session.kind === 'cmd') {
    return { label: '已连接', tone: 'ok' };
  }
  return { label: '未连接', tone: 'idle' };
}
