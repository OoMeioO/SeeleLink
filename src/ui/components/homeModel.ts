/**
 * homeModel.ts — pure data model for HomePage (N1)
 */
import type { SavedConn } from '../types';
import type { WorkSession } from '../store/workspaceStore';
import {
  normalizeConnectionMeta,
  recentIdsFromMeta,
  type ConnectionMeta,
} from '../store/connectionMeta';
import {
  connectionBadgeKey,
  connectionEndpoint,
  connectionIconKey,
  connectionKindLabel,
  formatRelativeTime,
  sessionEndpoint,
} from '../connectionFormat';

export type HomeQuickActionId = 'ssh' | 'serial' | 'netserial' | 'android' | 'ftp' | 'ir';

export interface HomeQuickAction {
  id: HomeQuickActionId;
  title: string;
  description: string;
  icon: string;
  badge: string;
}

export const HOME_QUICK_ACTIONS: HomeQuickAction[] = [
  { id: 'ssh', title: '新建 SSH 连接', description: '主机、端口、用户名与认证', icon: 'terminal', badge: 'ssh' },
  { id: 'serial', title: '扫描串口', description: '枚举本机串口并新建串口连接', icon: 'cable', badge: 'serial' },
  { id: 'netserial', title: '配对 Tailnet 节点', description: '显式发现/配对，不自动连接', icon: 'network', badge: 'netserial' },
  { id: 'android', title: '连接 Android 设备', description: 'USB / WiFi / 局域网发现', icon: 'smartphone', badge: 'android' },
  { id: 'ftp', title: '新建 FTP 连接', description: '主机、端口、用户名与密码', icon: 'folder', badge: 'ftp' },
  { id: 'ir', title: '打开 IR 设备', description: '遥控器、指令库与序列', icon: 'tv', badge: 'ir' },
];

export interface HomeRecentItem {
  id: string;
  kind: 'session' | 'connection';
  title: string;
  endpoint: string;
  kindLabel: string;
  badge: string;
  icon: string;
  timeLabel: string;
  sessionKey?: string;
  connId?: string;
}

export interface BuildHomeRecentInput {
  connections: SavedConn[];
  sessions: WorkSession[];
  recentConnectionIds?: string[];
  meta?: Record<string, ConnectionMeta> | null;
  now?: number;
  limit?: number;
}

/** Up to 4 recent cards: open sessions first, then recently used connections. */
export function buildHomeRecentItems(input: BuildHomeRecentInput): HomeRecentItem[] {
  const limit = Math.max(1, input.limit ?? 4);
  const now = input.now ?? Date.now();
  const connections = Array.isArray(input.connections) ? input.connections : [];
  const sessions = Array.isArray(input.sessions) ? input.sessions : [];
  const meta = normalizeConnectionMeta(connections, input.meta);
  const items: HomeRecentItem[] = [];
  const seenConnIds = new Set<string>();

  for (const sess of sessions) {
    if (sess.kind === 'android' || sess.kind === 'device') continue; // mirrored sessions without conn metadata
    const conn = sess.conn;
    if (conn?.id) seenConnIds.add(conn.id);
    items.push({
      id: `session:${sess.key}`,
      kind: 'session',
      title: sess.title || conn?.name || sess.key,
      endpoint: sessionEndpoint(sess),
      kindLabel: connectionKindLabel(sess.kind),
      badge: connectionBadgeKey(sess.kind),
      icon: connectionIconKey(sess.kind),
      timeLabel: '已打开',
      sessionKey: sess.key,
    });
    if (items.length >= limit) return items;
  }

  const connById = new Map(connections.map((c) => [c.id, c]));
  const recentIds: string[] = [];
  for (const id of [...(input.recentConnectionIds || []), ...recentIdsFromMeta(meta, 12)]) {
    if (connById.has(id) && !recentIds.includes(id)) recentIds.push(id);
  }

  for (const id of recentIds) {
    if (seenConnIds.has(id)) continue;
    const conn = connById.get(id)!;
    const entry = meta[conn.id];
    items.push({
      id: `connection:${conn.id}`,
      kind: 'connection',
      title: conn.name || connectionEndpoint(conn) || conn.id,
      endpoint: connectionEndpoint(conn),
      kindLabel: connectionKindLabel(conn.type),
      badge: connectionBadgeKey(conn.type),
      icon: connectionIconKey(conn.type),
      timeLabel: formatRelativeTime(entry?.lastUsedAt, now),
      connId: conn.id,
    });
    if (items.length >= limit) break;
  }

  return items.slice(0, limit);
}
