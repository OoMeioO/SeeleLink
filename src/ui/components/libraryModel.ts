/**
 * libraryModel.ts — pure data model for the unified LibrarySidebar (N1)
 */
import type { SavedConn, LibraryFilter } from '../types';
import {
  normalizeConnectionMeta,
  recentIdsFromMeta,
  type ConnectionGroup,
  type ConnectionMeta,
} from '../store/connectionMeta';
import {
  connectionBadgeKey,
  connectionEndpoint,
  connectionIconKey,
  connectionKindLabel,
} from '../connectionFormat';

/** The 5 discovery sources each keep their own explicit refresh/action. */
export const LIBRARY_DISCOVERY_SOURCES = [
  { id: 'serial', label: '串口', actionLabel: '刷新串口' },
  { id: 'tailnet', label: 'Tailnet', actionLabel: '发现节点' },
  { id: 'android', label: 'Android', actionLabel: '刷新设备' },
  { id: 'ir', label: 'IR', actionLabel: '刷新 IR' },
  { id: 'device', label: '设备', actionLabel: '刷新发现' },
] as const;

export type LibraryDiscoverySourceId = typeof LIBRARY_DISCOVERY_SOURCES[number]['id'];

export interface LibraryConnectionRow {
  conn: SavedConn;
  meta: ConnectionMeta;
  endpoint: string;
  badge: string;
  icon: string;
  kindLabel: string;
}

export interface LibraryGroupSection {
  /** null = 未分组 */
  id: string | null;
  name: string;
  rows: LibraryConnectionRow[];
}

export interface BuildLibraryInput {
  connections: SavedConn[];
  meta?: Record<string, ConnectionMeta> | null;
  groups?: ConnectionGroup[];
  query?: string;
  filter?: LibraryFilter;
  recentConnectionIds?: string[];
  maxRecent?: number;
}

export interface LibraryModel {
  favorites: LibraryConnectionRow[];
  recent: LibraryConnectionRow[];
  groups: LibraryGroupSection[];
  /** Total connections before search/filter. */
  allCount: number;
  /** Matching connections after search/filter. */
  visibleCount: number;
  /** True when a non-empty query yields no matches. */
  noMatches: boolean;
  /** True when a filter other than 'all' is active. */
  filterActive: boolean;
  recentIds: string[];
}

const KIND_SEARCH_ALIASES: Record<string, string[]> = {
  ssh: ['ssh', '远程'],
  serial: ['serial', '串口', 'com'],
  netserial: ['netserial', 'tailnet', '网络串口'],
  powershell: ['powershell', 'shell', '终端'],
  cmd: ['cmd', 'shell', 'bash', 'zsh', '终端'],
  websocket: ['websocket', 'ws'],
  ftp: ['ftp', '文件'],
};

export function matchesConnection(conn: SavedConn, query: string): boolean {
  const q = (query || '').trim().toLowerCase();
  if (!q) return true;
  const haystack = [
    conn.name, conn.id, conn.type, connectionKindLabel(conn.type), connectionEndpoint(conn),
    conn.host, conn.username, conn.serialPort, conn.url,
    ...(KIND_SEARCH_ALIASES[conn.type] || []),
  ].filter(Boolean).join(' ').toLowerCase();
  return q.split(/\s+/).every((token) => haystack.includes(token));
}

export function matchesLibraryFilter(
  conn: SavedConn,
  filter: LibraryFilter,
  meta: ConnectionMeta,
  recentOrder: string[],
): boolean {
  if (!filter || filter === 'all') return true;
  if (filter === 'favorite') return meta.favorite;
  if (filter === 'recent') return recentOrder.includes(conn.id);
  if (filter === 'terminal') return conn.type === 'powershell' || conn.type === 'cmd';
  if (filter === 'websocket') return conn.type === 'websocket';
  return conn.type === filter;
}

export function buildLibraryModel(input: BuildLibraryInput): LibraryModel {
  const connections = Array.isArray(input.connections) ? input.connections : [];
  const metaMap = normalizeConnectionMeta(connections, input.meta);
  const groups = Array.isArray(input.groups) ? input.groups : [];
  const query = (input.query || '').trim();
  const filter: LibraryFilter = input.filter || 'all';
  const maxRecent = Math.max(1, input.maxRecent ?? 8);

  // Recent ordering: explicit uiStore order first, then lastUsedAt desc.
  const metaRecent = recentIdsFromMeta(metaMap, Math.max(maxRecent, 12));
  const explicitRecent = (input.recentConnectionIds || []).filter((id) => metaMap[id]);
  const recentIds: string[] = [];
  for (const id of [...explicitRecent, ...metaRecent]) {
    if (!recentIds.includes(id)) recentIds.push(id);
  }

  const rows: LibraryConnectionRow[] = connections.map((conn) => {
    const meta = metaMap[conn.id] || normalizeConnectionMeta([conn], input.meta)[conn.id];
    return {
      conn,
      meta,
      endpoint: connectionEndpoint(conn),
      badge: connectionBadgeKey(conn.type),
      icon: connectionIconKey(conn.type),
      kindLabel: connectionKindLabel(conn.type),
    };
  });

  const matched = rows.filter((row) => (
    matchesConnection(row.conn, query) &&
    matchesLibraryFilter(row.conn, filter, row.meta, recentIds)
  ));

  const favorites = matched.filter((row) => row.meta.favorite);
  const rowById = new Map(matched.map((row) => [row.conn.id, row]));
  const recent = recentIds
    .map((id) => rowById.get(id))
    .filter((row): row is LibraryConnectionRow => !!row)
    .slice(0, maxRecent);

  // Group sections: defined groups first (in order), then 未分组 last.
  const knownGroupIds = new Set(groups.map((g) => g.id));
  const groupSections: LibraryGroupSection[] = [];
  for (const group of groups) {
    const groupRows = matched.filter((row) => row.meta.groupId === group.id);
    if (groupRows.length > 0) {
      groupSections.push({ id: group.id, name: group.name, rows: groupRows });
    }
  }
  const ungrouped = matched.filter((row) => !row.meta.groupId || !knownGroupIds.has(row.meta.groupId));
  if (ungrouped.length > 0) {
    groupSections.push({ id: null, name: '未分组', rows: ungrouped });
  }

  return {
    favorites,
    recent,
    groups: groupSections,
    allCount: connections.length,
    visibleCount: matched.length,
    noMatches: query.length > 0 && matched.length === 0,
    filterActive: filter !== 'all',
    recentIds,
  };
}

export function libraryFilterLabel(filter: LibraryFilter): string {
  switch (filter) {
    case 'all': return '全部';
    case 'favorite': return '收藏';
    case 'recent': return '最近';
    case 'ssh': return 'SSH';
    case 'terminal': return '终端';
    case 'serial': return 'Serial';
    case 'netserial': return 'Tailnet 串口';
    case 'powershell': return 'PowerShell';
    case 'cmd': return '本地 Shell';
    case 'websocket': return 'WebSocket';
    case 'android': return 'Android';
    case 'ftp': return 'FTP';
    case 'device': return '设备';
    case 'ir': return 'IR 红外';
    default: return String(filter);
  }
}
