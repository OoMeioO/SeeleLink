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
