/**
 * connectionFormat.ts — shared display helpers for connections & sessions
 * (unified library, session tabs, home page, global bar).
 */
import type { SavedConn } from './types';
import type { WorkSession } from './store/workspaceStore';

export const KIND_LABELS: Record<string, string> = {
  ssh: 'SSH',
  serial: 'Serial',
  netserial: 'Tailnet 串口',
  powershell: 'PowerShell',
  cmd: '本地 Shell',
  websocket: 'WebSocket',
  ftp: 'FTP',
  android: 'Android',
  ir: 'IR 红外',
  device: '设备',
};

export function connectionKindLabel(kind: string): string {
  return KIND_LABELS[kind] || kind;
}

/** Technical endpoint shown in mono under the connection/session name. */
export function connectionEndpoint(conn: Partial<SavedConn> | null | undefined): string {
  if (!conn) return '';
  switch (conn.type) {
    case 'ssh': {
      const user = conn.username ? `${conn.username}@` : '';
      const host = conn.host || '';
      const port = conn.port ? `:${conn.port}` : '';
      return `${user}${host}${port}`;
    }
    case 'serial': {
      const port = conn.serialPort || '串口';
      return conn.baudRate ? `${port} · ${conn.baudRate}` : port;
    }
    case 'netserial': {
      const host = conn.serialHost || conn.host || '';
      const port = conn.serialTcpPort ?? conn.port;
      return port ? `${host}:${port}` : host;
    }
    case 'ftp': {
      const host = conn.host || '';
      const port = conn.port ? `:${conn.port}` : '';
      return `${host}${port}`;
    }
    case 'websocket':
      return conn.url || '';
    case 'powershell':
    case 'cmd':
      return '本地 Shell';
    default:
      return conn.host || conn.url || conn.serialPort || '';
  }
}

/** Protocol badge key (maps to `.pbadge--<key>` in index.css). */
export function connectionBadgeKey(kind: string): string {
  switch (kind) {
    case 'ssh': return 'ssh';
    case 'serial': return 'serial';
    case 'netserial': return 'netserial';
    case 'ftp': return 'ftp';
    case 'android': return 'android';
    case 'ir': return 'ir';
    case 'websocket': return 'websocket';
    default: return 'device';
  }
}

/** Semantic icon key (mapped to lucide icons by components). */
export function connectionIconKey(kind: string): string {
  switch (kind) {
    case 'ssh':
    case 'powershell':
    case 'cmd':
      return 'terminal';
    case 'serial': return 'cable';
    case 'netserial': return 'network';
    case 'ftp': return 'folder';
    case 'websocket': return 'globe';
    case 'android': return 'smartphone';
    case 'ir': return 'tv';
    default: return 'monitor';
  }
}

export function sessionEndpoint(sess: WorkSession | null | undefined): string {
  if (!sess) return '';
  if (sess.conn) return connectionEndpoint(sess.conn);
  return sess.title || '';
}

export function formatRelativeTime(ts: number | null | undefined, now: number = Date.now()): string {
  if (!ts || !Number.isFinite(ts)) return '—';
  const diff = Math.max(0, now - ts);
  const sec = Math.floor(diff / 1000);
  if (sec < 60) return '刚刚';
  const min = Math.floor(sec / 60);
  if (min < 60) return `${min} 分钟前`;
  const hr = Math.floor(min / 60);
  if (hr < 24) return `${hr} 小时前`;
  const day = Math.floor(hr / 24);
  if (day < 30) return `${day} 天前`;
  try {
    return new Date(ts).toLocaleDateString('zh-CN');
  } catch {
    return '—';
  }
}

/**
 * M-4: serial session display-name priority —
 * saved connection name > device description > port path.
 */
export function resolveSerialSessionTitle(input: {
  savedConn?: Partial<SavedConn> | null;
  portInfo?: { path?: string; manufacturer?: string } | null;
  portPath?: string | null;
}): string {
  const savedName = (input.savedConn?.name || '').trim();
  if (savedName) return savedName;
  const description = (input.portInfo?.manufacturer || '').trim();
  if (description) return description;
  const path = (input.portPath || input.portInfo?.path || input.savedConn?.serialPort || '').trim();
  return path || '串口';
}
