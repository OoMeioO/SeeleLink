/**
 * domainModel.ts — pure data model for the v4.3 left sidebar (domain icons
 * + domain detail panel).
 *
 * The rail only lists real functional domains (ssh / terminal / websocket /
 * serial / tailnet / android / ir / device / ftp). Owner 12-25: SSH,
 * terminal (local shell) and WebSocket are separate domains.
 * Tools (presets / log sessions / IR library / ADB Bridge) live in Settings
 * and are intentionally absent here.
 */
import type { AppCapabilities, LibraryFilter, OmniActiveView, OmniToolId, SavedConn } from '../types';
import type { SessionKind, WorkSession } from '../store/workspaceStore';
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
} from '../connectionFormat';
import type { LibraryConnectionRow } from './libraryModel';

export type DomainId = 'ssh' | 'terminal' | 'websocket' | 'serial' | 'tailnet' | 'android' | 'ir' | 'device' | 'ftp';

export type DomainIconKey =
  | 'ssh' | 'terminal' | 'websocket' | 'cable' | 'network' | 'smartphone' | 'ir' | 'device' | 'folder';

export interface DomainDef {
  id: DomainId;
  /** Short Chinese name shown in the rail / panel header. */
  label: string;
  icon: DomainIconKey;
  badge: string;
  /** ActiveView tool id used when navigating to the domain overview. */
  toolId: OmniToolId;
  /** TabType / library filter used when the domain page opens. */
  tab: 'ssh' | 'cmd' | 'websocket' | 'serial' | 'netserial' | 'android' | 'ir' | 'device' | 'ftp';
  libraryFilter: LibraryFilter;
  /** Saved connection types that belong to this domain. */
  connTypes: Array<SavedConn['type']>;
  sessionKinds: SessionKind[];
  /** Whether the panel renders an "自动发现" section. */
  hasDiscovery: boolean;
  /** One-line empty state for the discovery section. */
  discoveryEmpty: string;
  /** Accessible label for the header refresh/scan action. */
  refreshLabel: string;
}

export const DOMAINS: DomainDef[] = [
  {
    id: 'ssh',
    label: 'SSH',
    icon: 'ssh',
    badge: 'ssh',
    toolId: 'ssh',
    tab: 'ssh',
    libraryFilter: 'ssh',
    connTypes: ['ssh'],
    sessionKinds: ['ssh'],
    hasDiscovery: false,
    discoveryEmpty: '',
    refreshLabel: '新建 SSH 连接',
  },
  {
    id: 'terminal',
    label: '终端',
    icon: 'terminal',
    badge: 'terminal',
    // Cross-platform local-shell tab anchors the Omni terminal domain view.
    toolId: 'cmd',
    tab: 'cmd',
    libraryFilter: 'terminal',
    connTypes: ['powershell', 'cmd'],
    sessionKinds: ['powershell', 'cmd'],
    hasDiscovery: false,
    discoveryEmpty: '',
    refreshLabel: '新建终端连接',
  },
  {
    id: 'websocket',
    label: 'WebSocket',
    icon: 'websocket',
    badge: 'websocket',
    toolId: 'websocket',
    tab: 'websocket',
    libraryFilter: 'websocket',
    connTypes: ['websocket'],
    sessionKinds: ['websocket'],
    hasDiscovery: false,
    discoveryEmpty: '',
    refreshLabel: '新建 WebSocket 连接',
  },
  {
    id: 'serial',
    label: '串口',
    icon: 'cable',
    badge: 'serial',
    toolId: 'serial',
    tab: 'serial',
    libraryFilter: 'serial',
    connTypes: ['serial'],
    sessionKinds: ['serial'],
    hasDiscovery: true,
    discoveryEmpty: '未发现串口',
    refreshLabel: '刷新串口',
  },
  {
    id: 'tailnet',
    label: 'Tailnet',
    icon: 'network',
    badge: 'netserial',
    toolId: 'netserial',
    tab: 'netserial',
    libraryFilter: 'netserial',
    connTypes: ['netserial'],
    sessionKinds: ['netserial'],
    hasDiscovery: true,
    discoveryEmpty: '未发现节点',
    refreshLabel: '发现 Tailscale 节点',
  },
  {
    id: 'android',
    label: 'Android',
    icon: 'smartphone',
    badge: 'android',
    toolId: 'android',
    tab: 'android',
    libraryFilter: 'android',
    connTypes: [],
    sessionKinds: ['android'],
    hasDiscovery: true,
    discoveryEmpty: '未发现设备',
    refreshLabel: '刷新 Android 设备',
  },
  {
    id: 'ir',
    label: 'IR',
    icon: 'ir',
    badge: 'ir',
    toolId: 'ir',
    tab: 'ir',
    libraryFilter: 'ir',
    connTypes: [],
    sessionKinds: ['ir'],
    hasDiscovery: true,
    discoveryEmpty: '未发现 IR 设备',
    refreshLabel: '刷新 IR 设备',
  },
  {
    id: 'device',
    label: '设备',
    icon: 'device',
    badge: 'device',
    toolId: 'device',
    tab: 'device',
    libraryFilter: 'device',
    connTypes: [],
    sessionKinds: ['device'],
    hasDiscovery: true,
    discoveryEmpty: '未发现设备',
    refreshLabel: '刷新局域网发现',
  },
  {
    id: 'ftp',
    label: 'FTP',
    icon: 'folder',
    badge: 'ftp',
    toolId: 'ftp',
    tab: 'ftp',
    libraryFilter: 'ftp',
    connTypes: ['ftp'],
    sessionKinds: ['ftp'],
    hasDiscovery: false,
    discoveryEmpty: '',
    refreshLabel: '新建 FTP 连接',
  },
];

export const DOMAIN_IDS: DomainId[] = DOMAINS.map((d) => d.id);

export function getDomain(id: DomainId): DomainDef {
  return DOMAINS.find((d) => d.id === id) || DOMAINS[0];
}

/** Map a session kind to its domain. */
export function domainForSessionKind(kind: SessionKind | string | null | undefined): DomainId {
  switch (kind) {
    case 'ssh': return 'ssh';
    case 'websocket': return 'websocket';
    case 'serial': return 'serial';
    case 'netserial': return 'tailnet';
    case 'android': return 'android';
    case 'ir': return 'ir';
    case 'device': return 'device';
    case 'ftp': return 'ftp';
    case 'powershell':
    case 'cmd':
    default:
      return 'terminal';
  }
}

/** Map a saved connection type to its domain. */
export function domainForConnType(type: string | null | undefined): DomainId {
  switch (type) {
    case 'ssh': return 'ssh';
    case 'websocket': return 'websocket';
    case 'serial': return 'serial';
    case 'netserial': return 'tailnet';
    case 'ftp': return 'ftp';
    case 'powershell':
    case 'cmd':
    default:
      return 'terminal';
  }
}

/** Map an Omni tool/view id to a domain (domain overview views only). */
export function domainForToolId(id: string | null | undefined): DomainId | null {
  switch (id) {
    case 'ssh': return 'ssh';
    case 'websocket': return 'websocket';
    case 'powershell':
    case 'cmd':
      return 'terminal';
    case 'serial': return 'serial';
    case 'netserial': return 'tailnet';
    case 'android': return 'android';
    case 'ir': return 'ir';
    case 'device': return 'device';
    case 'ftp': return 'ftp';
    default: return null;
  }
}

/**
 * Resolve which domain the main area is currently showing. Returns null for
 * Home or for a session/tool view that no longer exists / is not domain-scoped.
 */
export function domainOfActiveView(
  activeView: OmniActiveView,
  sessions: WorkSession[],
): DomainId | null {
  if (activeView === 'home') return null;
  if (activeView.kind === 'session') {
    const sess = (sessions || []).find((s) => s.key === activeView.key);
    return sess ? domainForSessionKind(sess.kind) : null;
  }
  return domainForToolId(activeView.id);
}

/**
 * Whether clicking a domain in the left rail should navigate the main area to
 * that domain. Selecting the domain that is already displayed keeps the
 * current session (split/inspector stay intact); selecting any other domain
 * must switch the main area too — otherwise clicking SSH while an Android
 * session/view is restored leaves the Android page on screen.
 */
export function shouldNavigateOnDomainSelect(
  activeView: OmniActiveView,
  sessions: WorkSession[],
  domain: DomainId,
): boolean {
  return domainOfActiveView(activeView, sessions) !== domain;
}

export function connectionsForDomain(connections: SavedConn[], domain: DomainId): SavedConn[] {
  const def = getDomain(domain);
  const types = new Set(def.connTypes);
  return (connections || []).filter((c) => c && types.has(c.type));
}

export function sessionsForDomain(sessions: WorkSession[], domain: DomainId): WorkSession[] {
  return (sessions || []).filter((s) => s && domainForSessionKind(s.kind) === domain);
}

export interface BuildDomainSavedRowsInput {
  connections: SavedConn[];
  meta?: Record<string, ConnectionMeta> | null;
  recentConnectionIds?: string[];
  domain: DomainId;
}

/**
 * Saved connections for a domain: favorites first, then recent order, then
 * the remaining connections by name.
 */
export function buildDomainSavedRows(input: BuildDomainSavedRowsInput): LibraryConnectionRow[] {
  const connections = connectionsForDomain(input.connections || [], input.domain);
  const meta = normalizeConnectionMeta(input.connections || [], input.meta);
  const explicit = (input.recentConnectionIds || []).filter((id) => !!meta[id]);
  const metaRecent = recentIdsFromMeta(meta, 24);
  const recentOrder: string[] = [];
  for (const id of [...explicit, ...metaRecent]) {
    if (!recentOrder.includes(id)) recentOrder.push(id);
  }
  const rows: LibraryConnectionRow[] = connections.map((conn) => ({
    conn,
    meta: meta[conn.id] || { favorite: false, groupId: null, lastUsedAt: 0 },
    endpoint: connectionEndpoint(conn),
    badge: connectionBadgeKey(conn.type),
    icon: connectionIconKey(conn.type),
    kindLabel: connectionKindLabel(conn.type),
  }));
  const rank = (row: LibraryConnectionRow): number => {
    if (row.meta.favorite) return 0;
    if (row.meta.lastUsedAt > 0 || recentOrder.includes(row.conn.id)) return 1;
    return 2;
  };
  return rows.sort((a, b) => {
    const ra = rank(a);
    const rb = rank(b);
    if (ra !== rb) return ra - rb;
    if (ra === 1) {
      const ia = recentOrder.indexOf(a.conn.id);
      const ib = recentOrder.indexOf(b.conn.id);
      if (ia !== ib) return (ia < 0 ? 999 : ia) - (ib < 0 ? 999 : ib);
      if (a.meta.lastUsedAt !== b.meta.lastUsedAt) return b.meta.lastUsedAt - a.meta.lastUsedAt;
    }
    return String(a.conn.name || a.conn.id).localeCompare(String(b.conn.name || b.conn.id));
  });
}

export interface LocalShellOption {
  id: 'cmd' | 'powershell';
  label: string;
}

/** One-click local shell options for the terminal panel (platform-aware). */
export function localShellOptions(
  caps?: AppCapabilities | null,
  isMac?: boolean,
): LocalShellOption[] {
  const shells = (caps?.shells || []).filter(
    (s): s is { id: 'cmd' | 'powershell'; label: string } => s.id === 'cmd' || s.id === 'powershell',
  );
  if (shells.length > 0) return shells;
  if (caps?.features?.powershell) {
    return [
      { id: 'powershell', label: 'PowerShell' },
      { id: 'cmd', label: 'CMD' },
    ];
  }
  return [{ id: 'cmd', label: isMac ? 'Zsh' : 'Bash' }];
}

/**
 * M-4: open sessions in a domain that are not represented by a saved row.
 * Temporary serial sessions pointing at the same device as a saved connection
 * are folded into that saved row instead of duplicating it in 「已保存 / 最近」.
 */
export function buildExtraDomainSessions(input: {
  sessions: WorkSession[];
  savedRows: Array<{ conn: SavedConn }>;
  domain: DomainId;
}): WorkSession[] {
  const savedRows = Array.isArray(input.savedRows) ? input.savedRows : [];
  const savedIds = new Set(savedRows.map((r) => r.conn.id));
  const savedSerialPorts = new Set(
    savedRows
      .filter((r) => r.conn.type === 'serial' && !!r.conn.serialPort)
      .map((r) => String(r.conn.serialPort)),
  );
  return sessionsForDomain(input.sessions, input.domain).filter((s) => {
    if (s.conn?.id && savedIds.has(s.conn.id)) return false;
    if (s.kind === 'serial' && s.conn?.serialPort && savedSerialPorts.has(s.conn.serialPort)) return false;
    return true;
  });
}
