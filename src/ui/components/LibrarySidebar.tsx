/**
 * LibrarySidebar — Omni unified connection library (N1)
 *
 * Sections: 收藏 / 最近 / 分组（未分组）/ 5 个发现源（各自显式刷新/配对/信任）/
 * 底部工具（预设、日志会话、ADB Bridge、IR 指令库、设置）。
 * 连接行 40px：协议徽标 24px + 名称 + 端点 mono + 状态点 + 收藏/更多菜单。
 */
import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Search, Plus, Star, MoreHorizontal, ChevronDown, ChevronRight, Home,
  RefreshCw, Cable, Smartphone, Tv, HardDrive, Monitor, X, Wrench,
  FileText, Settings, Play, Server, Network, Loader, ShieldCheck, Folder,
  Power, RotateCcw, Copy, Pencil, CopyPlus, Columns, Download,
  type LucideIcon,
} from 'lucide-react';
import { useTheme } from '../themes';
import { getUiMetrics } from '../platform';
import type {
  SavedConn, ComPortInfo, IRDevice, LibraryFilter, AndroidDevice,
} from '../types';
import type { WorkSession } from '../store/workspaceStore';
import { useWorkspaceStore } from '../store/workspaceStore';
import { useUiStore } from '../store/uiStore';
import { useNetSerialStore } from '../store/netSerialStore';
import { useAndroidStore } from '../store/androidStore';
import { useDevice } from './DeviceContext';
import {
  buildLibraryModel,
  libraryFilterLabel,
  type LibraryConnectionRow,
} from './libraryModel';

const ICONS: Record<string, LucideIcon> = {
  terminal: Monitor,
  cable: Cable,
  network: Network,
  folder: Folder,
  globe: Monitor,
  smartphone: Smartphone,
  tv: Tv,
  monitor: Monitor,
};

function RowIcon({ icon, badge }: { icon: string; badge?: string }) {
  const Icon = ICONS[icon] || Monitor;
  return (
    <span
      className={badge ? `pbadge pbadge--${badge}` : 'pbadge'}
      style={{
        width: 24,
        height: 24,
        borderRadius: 'var(--radius-sm, 6px)',
        display: 'inline-flex',
        alignItems: 'center',
        justifyContent: 'center',
        flexShrink: 0,
      }}
    >
      <Icon size={13} />
    </span>
  );
}

export interface LibrarySidebarProps {
  connections: SavedConn[];
  sessions: WorkSession[];
  activeKey: string | null;
  filter: LibraryFilter;
  onFilterChange: (filter: LibraryFilter) => void;
  onOpenConnection: (conn: SavedConn) => void;
  onDeleteConnection: (id: string) => void;
  onOpenHome: () => void;
  onOpenTool: (tool: 'presets' | 'logs' | 'adb-bridge' | 'ir-library' | 'settings') => void;
  onNewConnection: () => void;
  serialPorts: ComPortInfo[];
  onRefreshSerial: () => void;
  onConnectSerial: (path: string) => void;
  irDevices: IRDevice[];
  onRefreshIr: () => void;
  onOpenIrDevice: (device: IRDevice) => void;
  onOpenIrLibrary: () => void;
  onOpenIrPage: () => void;
  onOpenNetSerialPage: () => void;
  onConnectNetSerial: (target: { host: string; name?: string; port?: number }) => void;
  onOpenAndroidPage: () => void;
  onConnectAndroid: (device: AndroidDevice) => void;
  onOpenDevicePage?: () => void;
  onEditConnection?: (conn: SavedConn) => void;
  onCloneConnection?: (conn: SavedConn) => void;
  onCopyEndpoint?: (conn: SavedConn) => void;
  onDisconnectConnection?: (conn: SavedConn) => void;
  onReconnectConnection?: (conn: SavedConn) => void;
  onRunPresetWithConnection?: (conn: SavedConn) => void;
  onOpenInSplit?: (conn: SavedConn) => void;
  onExportLog?: (conn: SavedConn) => void;
  overlay?: boolean;
  activeTool?: string | null;
  collapsed?: boolean;
  onExpand?: () => void;
  platform?: string;
}

function SectionHeader({
  id,
  title,
  count,
  collapsed,
  onToggle,
  action,
}: {
  id: string;
  title: string;
  count?: number;
  collapsed?: boolean;
  onToggle?: () => void;
  action?: React.ReactNode;
}) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 4, padding: '6px 8px 4px' }}>
      <button
        type="button"
        onClick={onToggle}
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          gap: 4,
          flex: 1,
          minWidth: 0,
          minHeight: 24,
          padding: '2px 0',
          border: 'none',
          background: 'transparent',
          color: 'var(--text-tertiary, #7C818C)',
          fontSize: 10.5,
          fontWeight: 600,
          letterSpacing: '0.06em',
          textTransform: 'uppercase',
          cursor: onToggle ? 'pointer' : 'default',
          textAlign: 'left',
        }}
        data-section={id}
      >
        {onToggle && (collapsed ? <ChevronRight size={11} /> : <ChevronDown size={11} />)}
        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{title}</span>
        {typeof count === 'number' && (
          <span style={{ fontWeight: 500, opacity: 0.75 }}>({count})</span>
        )}
      </button>
      {action}
    </div>
  );
}

export function LibrarySidebar({
  connections,
  sessions,
  activeKey,
  filter,
  onFilterChange,
  onOpenConnection,
  onDeleteConnection,
  onOpenHome,
  onOpenTool,
  onNewConnection,
  serialPorts,
  onRefreshSerial,
  onConnectSerial,
  irDevices,
  onRefreshIr,
  onOpenIrDevice,
  onOpenIrLibrary,
  onOpenIrPage,
  onOpenNetSerialPage,
  onConnectNetSerial,
  onOpenAndroidPage,
  onConnectAndroid,
  onOpenDevicePage,
  onEditConnection,
  onCloneConnection,
  onCopyEndpoint,
  onDisconnectConnection,
  onReconnectConnection,
  onRunPresetWithConnection,
  onOpenInSplit,
  onExportLog,
  overlay,
  activeTool,
  collapsed,
  onExpand,
  platform,
}: LibrarySidebarProps) {
  const { theme } = useTheme();
  const ui = getUiMetrics(platform);
  const colors = theme.colors;

  // Workspace metadata (favorite / group / lastUsedAt)
  const connectionMeta = useWorkspaceStore(s => s.connectionMeta);
  const groups = useWorkspaceStore(s => s.groups);
  const setFavorite = useWorkspaceStore(s => s.setFavorite);
  const setConnectionGroup = useWorkspaceStore(s => s.setConnectionGroup);
  const addGroup = useWorkspaceStore(s => s.addGroup);

  // NetSerial discovery store (explicit only; never auto-connect)
  const netConfig = useNetSerialStore(s => s.config);
  const netConfigLoaded = useNetSerialStore(s => s.configLoaded);
  const netDiscover = useNetSerialStore(s => s.discover);
  const netDiscovering = useNetSerialStore(s => s.discovering);
  const netDiscoverError = useNetSerialStore(s => s.discoverError);
  const netRunDiscover = useNetSerialStore(s => s.runDiscover);
  const netPairTarget = useNetSerialStore(s => s.pairTarget);
  const netLoadConfig = useNetSerialStore(s => s.loadConfig);

  // Android discovery store
  const androidUsb = useAndroidStore(s => s.usbDevices);
  const androidNetwork = useAndroidStore(s => s.networkDevices);
  const androidLan = useAndroidStore(s => s.lanDiscoveredDevices);
  const androidScanning = useAndroidStore(s => s.scanning || s.refreshingDevices || s.lanScanning);
  const androidError = useAndroidStore(s => s.error);
  const androidScan = useAndroidStore(s => s.scanDevices);

  // LAN Device Agent discovery context
  const deviceCtx = useDevice();

  const [query, setQuery] = useState('');
  const [collapsedSections, setCollapsedSections] = useState<Record<string, boolean>>({});
  const [menuConnId, setMenuConnId] = useState<string | null>(null);
  const [addingGroup, setAddingGroup] = useState(false);
  const [newGroupName, setNewGroupName] = useState('');
  const [trustHost, setTrustHost] = useState('');
  const [trustPort, setTrustPort] = useState('9400');
  const [trustBusy, setTrustBusy] = useState(false);
  const menuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!netConfigLoaded) void netLoadConfig();
  }, [netConfigLoaded, netLoadConfig]);

  useEffect(() => {
    if (!menuConnId) return;
    const onDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) setMenuConnId(null);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMenuConnId(null);
    };
    document.addEventListener('mousedown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [menuConnId]);

  const recentIds = useUiStore(s => s.recentConnectionIds);

  const library = useMemo(() => buildLibraryModel({
    connections,
    meta: connectionMeta,
    groups,
    query,
    filter,
    recentConnectionIds: recentIds,
  }), [connections, connectionMeta, groups, query, filter, recentIds]);

  const toggleSection = (id: string) => setCollapsedSections(prev => ({ ...prev, [id]: !prev[id] }));
  const isCollapsed = (id: string) => !!collapsedSections[id];

  const isConnActive = (connId: string) => sessions.some(s => s.key === activeKey && s.conn?.id === connId);
  const isConnOpen = (connId: string) => sessions.some(s => s.conn?.id === connId);

  const submitGroup = () => {
    const name = newGroupName.trim();
    if (name) addGroup(name);
    setNewGroupName('');
    setAddingGroup(false);
  };

  const submitTrust = async () => {
    const host = trustHost.trim();
    if (!host) return;
    setTrustBusy(true);
    try {
      const r = await deviceCtx.pairDevice(host, Number(trustPort) || 9400);
      if (r?.ok) {
        setTrustHost('');
        setTrustPort('9400');
      }
    } finally {
      setTrustBusy(false);
    }
  };

  if (collapsed) {
    return (
      <aside
        data-testid="library-sidebar-rail"
        style={{
          width: 56,
          flexShrink: 0,
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          gap: 6,
          padding: '8px 0',
          backgroundColor: 'var(--bg-secondary, #131418)',
          borderRight: '1px solid var(--border, #262A33)',
          boxSizing: 'border-box',
        }}
      >
        <button type="button" title="展开连接库" onClick={onExpand} style={railBtnStyle}>
          <ChevronRight size={16} />
        </button>
        <button type="button" title="首页" onClick={onOpenHome} style={railBtnStyle}>
          <Home size={16} />
        </button>
        <button type="button" title="新建连接" onClick={onNewConnection} style={railBtnStyle}>
          <Plus size={16} />
        </button>
        <button type="button" title="预设" onClick={() => onOpenTool('presets')} style={railBtnStyle}>
          <Play size={16} />
        </button>
        <button type="button" title="日志会话" onClick={() => onOpenTool('logs')} style={railBtnStyle}>
          <FileText size={16} />
        </button>
        <button type="button" title="ADB Bridge" onClick={() => onOpenTool('adb-bridge')} style={railBtnStyle}>
          <Server size={16} />
        </button>
        <div style={{ flex: 1 }} />
        <button type="button" title="设置" onClick={() => onOpenTool('settings')} style={railBtnStyle}>
          <Settings size={16} />
        </button>
      </aside>
    );
  }

  const renderConnectionRow = (row: LibraryConnectionRow, scope = 'row') => {
    const { conn, meta } = row;
    const active = isConnActive(conn.id);
    const open = isConnOpen(conn.id);
    // A connection can appear in favorites / recent / groups at the same time;
    // key the open menu by row scope so only the clicked row shows its menu.
    const menuKey = `${scope}:${conn.id}`;
    const menuOpen = menuConnId === menuKey;
    const connSession = sessions.find(s => s.conn?.id === conn.id) || null;
    return (
      <div
        key={conn.id}
        role="listitem"
        data-lib-item={conn.id}
        data-lib-kind={conn.type}
        onClick={() => onOpenConnection(conn)}
        onContextMenu={(e) => { e.preventDefault(); setMenuConnId(menuKey); }}
        style={{
          position: 'relative',
          minHeight: 40,
          display: 'flex',
          alignItems: 'center',
          gap: 8,
          margin: '1px 6px',
          padding: '4px 6px',
          borderRadius: 'var(--radius-md, 8px)',
          backgroundColor: active ? 'var(--bg-selected, #7FA8FF1F)' : 'transparent',
          boxShadow: active ? 'inset 2px 0 0 var(--primary, #7FA8FF)' : 'none',
          cursor: 'pointer',
          boxSizing: 'border-box',
        }}
      >
        <RowIcon icon={row.icon} badge={row.badge} />
        <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 1 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
            <span style={{
              fontSize: 12.5,
              fontWeight: 500,
              color: 'var(--text, #ECEDEF)',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
              flex: 1,
              minWidth: 0,
            }}>{conn.name || row.endpoint || conn.id}</span>
            <span
              className={open ? 'status-dot status-dot--ok' : 'status-dot status-dot--idle'}
              title={open ? '已打开会话' : '未打开'}
              style={{ boxShadow: open ? '0 0 0 3px color-mix(in srgb, var(--success, #5BC98B) 25%, transparent)' : 'none' }}
            />
          </div>
          <span className="mono" style={{
            fontSize: 10.5,
            color: 'var(--text-tertiary, #7C818C)',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
          }}>{row.endpoint || row.kindLabel}</span>
        </div>
        <button
          type="button"
          aria-label={meta.favorite ? `取消收藏 ${conn.name}` : `收藏 ${conn.name}`}
          title={meta.favorite ? '取消收藏' : '收藏'}
          onClick={(e) => { e.stopPropagation(); setFavorite(conn.id, !meta.favorite); }}
          style={{
            width: 28, height: 28, padding: 0, border: 'none', borderRadius: 6,
            display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
            background: 'transparent', cursor: 'pointer', flexShrink: 0,
            color: meta.favorite ? 'var(--warning, #E0A458)' : 'var(--text-tertiary, #7C818C)',
            opacity: meta.favorite ? 1 : 0.55,
          }}
        >
          <Star size={13} fill={meta.favorite ? 'currentColor' : 'none'} />
        </button>
        <button
          type="button"
          aria-label={`更多操作 ${conn.name}`}
          title="更多操作"
          onClick={(e) => { e.stopPropagation(); setMenuConnId(menuOpen ? null : menuKey); }}
          style={{
            width: 28, height: 28, padding: 0, border: 'none', borderRadius: 6,
            display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
            background: 'transparent', color: 'var(--text-tertiary, #7C818C)', cursor: 'pointer', flexShrink: 0,
          }}
        >
          <MoreHorizontal size={14} />
        </button>
        {menuOpen && (
          <div
            ref={menuRef}
            role="menu"
            data-lib-menu={conn.id}
            onClick={(e) => e.stopPropagation()}
            style={{
              position: 'absolute',
              top: 'calc(100% - 2px)',
              right: 6,
              zIndex: 40,
              minWidth: 200,
              maxHeight: '70vh',
              overflowY: 'auto',
              padding: 6,
              borderRadius: 'var(--radius-md, 8px)',
              border: '1px solid var(--border-strong, #333843)',
              backgroundColor: 'var(--bg-elevated, #1D2026)',
              boxShadow: 'var(--shadow-md)',
            }}
          >
            <button type="button" style={menuItemStyle} onClick={() => { onOpenConnection(conn); setMenuConnId(null); }}>
              <Power size={13} /> 连接
            </button>
            <button
              type="button"
              style={{ ...menuItemStyle, opacity: connSession ? 1 : 0.45 }}
              disabled={!connSession}
              onClick={() => { onDisconnectConnection?.(conn); setMenuConnId(null); }}
            >
              <Power size={13} /> 断开
            </button>
            <button
              type="button"
              style={{ ...menuItemStyle, opacity: connSession ? 1 : 0.45 }}
              disabled={!connSession}
              onClick={() => { onReconnectConnection?.(conn); setMenuConnId(null); }}
            >
              <RotateCcw size={13} /> 重连
            </button>
            <button type="button" style={menuItemStyle} onClick={() => { onCopyEndpoint?.(conn); setMenuConnId(null); }}>
              <Copy size={13} /> 复制地址
            </button>
            <button type="button" style={menuItemStyle} onClick={() => { onEditConnection?.(conn); setMenuConnId(null); }}>
              <Pencil size={13} /> 编辑
            </button>
            <button type="button" style={menuItemStyle} onClick={() => { onCloneConnection?.(conn); setMenuConnId(null); }}>
              <CopyPlus size={13} /> 克隆
            </button>
            <button type="button" style={menuItemStyle} onClick={() => { onRunPresetWithConnection?.(conn); setMenuConnId(null); }}>
              <Play size={13} /> 用预设运行
            </button>
            <button type="button" style={menuItemStyle} onClick={() => { onOpenInSplit?.(conn); setMenuConnId(null); }}>
              <Columns size={13} /> 在新分屏打开
            </button>
            <button type="button" style={menuItemStyle} onClick={() => { onExportLog?.(conn); setMenuConnId(null); }}>
              <Download size={13} /> 导出日志
            </button>
            <div style={{ height: 1, backgroundColor: 'var(--border-hairline, #1C1F26)', margin: '4px 0' }} />
            <button type="button" style={menuItemStyle} onClick={() => { setFavorite(conn.id, !meta.favorite); setMenuConnId(null); }}>
              <Star size={13} /> {meta.favorite ? '取消收藏' : '收藏'}
            </button>
            <div style={{ fontSize: 10, color: 'var(--text-tertiary, #7C818C)', padding: '4px 8px 2px' }}>移动到分组</div>
            <button type="button" style={menuItemStyle} onClick={() => { setConnectionGroup(conn.id, null); setMenuConnId(null); }}>
              <Folder size={13} /> 未分组
            </button>
            {groups.map(g => (
              <button key={g.id} type="button" style={menuItemStyle} onClick={() => { setConnectionGroup(conn.id, g.id); setMenuConnId(null); }}>
                <Folder size={13} /> {g.name}
              </button>
            ))}
            <div style={{ height: 1, backgroundColor: 'var(--border-hairline, #1C1F26)', margin: '4px 0' }} />
            <button type="button" style={{ ...menuItemStyle, color: 'var(--error, #E5646A)' }} onClick={() => { onDeleteConnection(conn.id); setMenuConnId(null); }}>
              <X size={13} /> 删除连接
            </button>
          </div>
        )}
      </div>
    );
  };

  const q = query.trim().toLowerCase();
  const matchesText = (...fields: Array<string | undefined | null>) => {
    if (!q) return true;
    return q.split(/\s+/).every(t => fields.filter(Boolean).join(' ').toLowerCase().includes(t));
  };

  // Discovery data
  const serialItems = serialPorts.filter(p => matchesText(p.path, p.manufacturer));
  const pairedPeers = (netConfig?.peers || []).filter(p => matchesText(p.name, p.dnsName, p.hostname, p.ip));
  const discoveredPeers = (netDiscover?.peers || []).filter(p => matchesText(p.hostname, p.dnsName, p.ips?.join(' '), p.hosts?.join(' ')));
  const androidDevices: AndroidDevice[] = [];
  const seenAndroid = new Set<string>();
  for (const d of [...androidUsb, ...androidNetwork, ...androidLan]) {
    const id = d.deviceId || d.id;
    if (!id || seenAndroid.has(id)) continue;
    if (!matchesText(d.id, d.model, d.manufacturer, d.ip, id)) continue;
    seenAndroid.add(id);
    androidDevices.push(d);
  }
  const irItems = irDevices.filter(d => matchesText(d.name, d.connectionType, d.port, d.adbDeviceId));
  const lanDevices = deviceCtx.devices.filter(d => matchesText(d.name, d.host, d.key, d.caps?.join(' ')));

  return (
    <aside
      data-testid="library-sidebar"
      style={{
        width: ui.sidebarWidth,
        minWidth: ui.sidebarWidth,
        maxWidth: ui.sidebarWidth,
        flexShrink: 0,
        display: 'flex',
        flexDirection: 'column',
        backgroundColor: 'var(--bg-secondary, #131418)',
        borderRight: '1px solid var(--border, #262A33)',
        boxSizing: 'border-box',
        minHeight: 0,
        ...(overlay ? {
          position: 'absolute' as const,
          top: 0,
          bottom: 0,
          left: 0,
          zIndex: 30,
          boxShadow: 'var(--shadow-md)',
        } : null),
      }}
    >
      {/* Header */}
      <div style={{
        height: 40,
        display: 'flex',
        alignItems: 'center',
        gap: 6,
        padding: '0 10px',
        borderBottom: '1px solid var(--border, #262A33)',
        flexShrink: 0,
      }}>
        <button
          type="button"
          onClick={onOpenHome}
          title="首页"
          style={{
            display: 'inline-flex', alignItems: 'center', gap: 6, padding: '4px 6px', minHeight: 24,
            borderRadius: 6, border: 'none', background: 'transparent',
            color: 'var(--text, #ECEDEF)', fontSize: 12.5, fontWeight: 600, cursor: 'pointer',
          }}
        >
          <Home size={14} /> 连接库
        </button>
        <div style={{ flex: 1 }} />
        <button
          type="button"
          data-testid="library-new-connection"
          title="新建连接（⌘N）"
          onClick={onNewConnection}
          style={{
            width: 28, height: 28, padding: 0, borderRadius: 6, border: '1px solid var(--border, #262A33)',
            background: 'var(--surface, #17191E)', color: 'var(--text-secondary, #A6AAB3)',
            display: 'inline-flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer',
          }}
        >
          <Plus size={14} />
        </button>
      </div>

      {/* Search + filter */}
      <div style={{ padding: '8px 10px 6px', flexShrink: 0 }}>
        <div style={{
          height: 32,
          display: 'flex',
          alignItems: 'center',
          gap: 8,
          padding: '0 8px',
          borderRadius: 'var(--radius-sm, 6px)',
          border: '1px solid var(--input-border, #2A2F39)',
          backgroundColor: 'var(--input, #121418)',
        }}>
          <Search size={13} style={{ color: 'var(--text-tertiary, #7C818C)', flexShrink: 0 }} />
          <input
            data-testid="library-search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索连接、主机、串口…"
            aria-label="搜索连接库"
            style={{
              flex: 1, minWidth: 0, height: '100%', border: 'none',
              background: 'transparent', color: 'var(--text, #ECEDEF)', fontSize: 12,
            }}
          />
          {query && (
            <button type="button" aria-label="清除搜索" onClick={() => setQuery('')} style={{ width: 28, height: 28, border: 'none', background: 'transparent', color: 'var(--text-tertiary, #7C818C)', cursor: 'pointer', padding: 0, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}>
              <X size={12} />
            </button>
          )}
        </div>
        {filter !== 'all' && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 6 }}>
            <span
              data-testid="library-filter-chip"
              style={{
                display: 'inline-flex', alignItems: 'center', gap: 4, height: 28, padding: '0 4px 0 8px',
                borderRadius: 999, fontSize: 11,
                backgroundColor: 'var(--primary-subtle, #7FA8FF1F)',
                border: '1px solid var(--primary-border, #7FA8FF55)',
                color: 'var(--primary, #7FA8FF)',
              }}
            >
              筛选：{libraryFilterLabel(filter)}
              <button
                type="button"
                aria-label="清除筛选"
                onClick={() => onFilterChange('all')}
                style={{ width: 28, height: 28, border: 'none', background: 'transparent', color: 'inherit', cursor: 'pointer', padding: 0, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}
              >
                <X size={11} />
              </button>
            </span>
          </div>
        )}
      </div>

      {/* Scrollable sections */}
      <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', paddingBottom: 8 }}>
        {library.noMatches && (
          <div data-testid="library-no-matches" style={{ padding: '14px 12px', fontSize: 12, color: 'var(--text-tertiary, #7C818C)' }}>
            没有匹配项
          </div>
        )}

        {/* 收藏 */}
        {!isCollapsed('favorites') && (
          <section data-lib-section="favorites">
            <SectionHeader id="favorites" title="收藏" count={library.favorites.length} collapsed={false} onToggle={() => toggleSection('favorites')} />
            {library.favorites.length === 0 ? (
              <div style={{ padding: '2px 14px 6px', fontSize: 11, color: 'var(--text-tertiary, #7C818C)' }}>暂无收藏连接</div>
            ) : library.favorites.map(row => renderConnectionRow(row, 'favorites'))}
          </section>
        )}

        {/* 最近 */}
        {!isCollapsed('recent') && (
          <section data-lib-section="recent">
            <SectionHeader id="recent" title="最近" count={library.recent.length} collapsed={false} onToggle={() => toggleSection('recent')} />
            {library.recent.length === 0 ? (
              <div style={{ padding: '2px 14px 6px', fontSize: 11, color: 'var(--text-tertiary, #7C818C)' }}>暂无最近连接</div>
            ) : library.recent.map(row => renderConnectionRow(row, 'recent'))}
          </section>
        )}

        {/* 分组 */}
        <section data-lib-section="groups">
          <SectionHeader
            id="groups"
            title="分组"
            count={library.visibleCount}
            collapsed={isCollapsed('groups')}
            onToggle={() => toggleSection('groups')}
            action={
              <button
                type="button"
                data-testid="library-add-group"
                title="新建分组"
                onClick={() => setAddingGroup(v => !v)}
                style={{ width: 28, height: 28, padding: 0, border: 'none', background: 'transparent', color: 'var(--text-tertiary, #7C818C)', cursor: 'pointer', display: 'inline-flex', alignItems: 'center', justifyContent: 'center' }}
              >
                <Plus size={12} />
              </button>
            }
          />
          {addingGroup && (
            <div style={{ display: 'flex', gap: 4, padding: '2px 10px 6px' }}>
              <input
                autoFocus
                value={newGroupName}
                onChange={(e) => setNewGroupName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') submitGroup();
                  if (e.key === 'Escape') { setAddingGroup(false); setNewGroupName(''); }
                }}
                placeholder="分组名称（如 生产环境）"
                aria-label="新分组名称"
                style={{
                  flex: 1, minWidth: 0, height: 28, padding: '0 6px', fontSize: 11,
                  borderRadius: 6, border: '1px solid var(--input-border, #2A2F39)',
                  backgroundColor: 'var(--input, #121418)', color: 'var(--text, #ECEDEF)',
                }}
              />
              <button type="button" onClick={submitGroup} style={{ height: 28, padding: '0 8px', fontSize: 11, borderRadius: 6, border: '1px solid var(--border, #262A33)', backgroundColor: 'var(--surface, #17191E)', color: 'var(--text, #ECEDEF)', cursor: 'pointer' }}>
                添加
              </button>
            </div>
          )}
          {!isCollapsed('groups') && (
            <>
              {library.groups.length === 0 && !library.noMatches && (
                <div style={{ padding: '2px 14px 6px', fontSize: 11, color: 'var(--text-tertiary, #7C818C)' }}>
                  {library.allCount === 0 ? '暂无已保存连接' : '没有匹配的连接'}
                </div>
              )}
              {library.groups.map(group => (
                <div key={group.id || 'ungrouped'} data-lib-group={group.id || 'ungrouped'} style={{ marginBottom: 2 }}>
                  <div style={{
                    display: 'flex', alignItems: 'center', gap: 4, padding: '4px 12px 2px',
                    fontSize: 11, fontWeight: 600, color: 'var(--text-secondary, #A6AAB3)',
                  }}>
                    <Folder size={11} /> {group.name}
                    <span style={{ fontWeight: 400, color: 'var(--text-tertiary, #7C818C)' }}>({group.rows.length})</span>
                  </div>
                  {group.rows.map(row => renderConnectionRow(row, `group-${group.id || 'ungrouped'}`))}
                </div>
              ))}
            </>
          )}
        </section>

        {/* ── 发现：5 个来源各自保留显式刷新/配对/信任 ──────────────── */}
        <section data-lib-section="discovery" style={{ marginTop: 6, borderTop: '1px solid var(--border-hairline, #1C1F26)', paddingTop: 4 }}>
          {/* 1. 本机串口 */}
          <SectionHeader
            id="discovery-serial"
            title="发现 · 本机串口"
            count={serialItems.length}
            collapsed={isCollapsed('discovery-serial')}
            onToggle={() => toggleSection('discovery-serial')}
            action={
              <button type="button" data-testid="discovery-refresh-serial" title="刷新串口" onClick={onRefreshSerial} style={refreshBtnStyle}>
                <RefreshCw size={11} />
              </button>
            }
          />
          {!isCollapsed('discovery-serial') && (
            serialItems.length === 0 ? (
              <div style={{ padding: '2px 14px 6px', fontSize: 11, color: 'var(--text-tertiary, #7C818C)' }}>未检测到串口设备</div>
            ) : serialItems.map(p => (
              <button
                key={p.path}
                type="button"
                data-discovery-item={`serial:${p.path}`}
                onClick={() => onConnectSerial(p.path)}
                style={discoveryRowStyle}
                title={`${p.path} · 自动波特率`}
              >
                <Cable size={12} />
                <span className="mono" style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{p.path}</span>
                <span style={{ fontSize: 10, color: 'var(--text-tertiary, #7C818C)' }}>{p.manufacturer || '自动'}</span>
              </button>
            ))
          )}

          {/* 2. Tailnet 节点（已配对 + 已发现；配对为显式动作） */}
          <SectionHeader
            id="discovery-tailnet"
            title="发现 · Tailnet 节点"
            count={pairedPeers.length + discoveredPeers.length}
            collapsed={isCollapsed('discovery-tailnet')}
            onToggle={() => toggleSection('discovery-tailnet')}
            action={
              <button type="button" data-testid="discovery-refresh-tailnet" title="发现 Tailscale 节点" onClick={() => void netRunDiscover()} disabled={netDiscovering} style={refreshBtnStyle}>
                {netDiscovering ? <Loader size={11} /> : <RefreshCw size={11} />}
              </button>
            }
          />
          {!isCollapsed('discovery-tailnet') && (
            <>
              {pairedPeers.map((peer, idx) => {
                const host = peer.ip || peer.dnsName || peer.hostname || '';
                const label = peer.name || peer.dnsName || host;
                return (
                  <button
                    key={`paired-${host || idx}`}
                    type="button"
                    data-discovery-item={`tailnet-paired:${host}`}
                    onClick={() => onConnectNetSerial({ host, name: label, port: peer.port })}
                    style={discoveryRowStyle}
                    title={`已配对 · ${host}（点击连接）`}
                  >
                    <ShieldCheck size={12} style={{ color: 'var(--success, #5BC98B)' }} />
                    <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{label}</span>
                    <span className="mono" style={{ fontSize: 10, color: 'var(--text-tertiary, #7C818C)' }}>{host}</span>
                  </button>
                );
              })}
              {discoveredPeers.map((peer) => {
                const host = peer.ips?.[0] || peer.hosts?.[0] || peer.dnsName || peer.hostname || '';
                const label = peer.hostname || peer.dnsName || host;
                const alreadyPaired = pairedPeers.some(p => (p.ip || p.dnsName || p.hostname) === host);
                if (alreadyPaired) return null;
                return (
                  <div key={`cand-${peer.id || host}`} data-discovery-item={`tailnet-candidate:${host}`} style={{ ...discoveryRowStyle, cursor: 'default' }}>
                    <Network size={12} />
                    <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{label}</span>
                    <button
                      type="button"
                      onClick={() => void netPairTarget({ host, name: label })}
                      style={miniBtnStyle}
                      title={`显式配对 ${host}`}
                    >
                      配对
                    </button>
                  </div>
                );
              })}
              {pairedPeers.length === 0 && discoveredPeers.length === 0 && (
                <div style={{ padding: '2px 14px 6px', fontSize: 11, color: 'var(--text-tertiary, #7C818C)' }}>
                  {netDiscoverError || '尚未发现节点；可手动添加或刷新'}
                </div>
              )}
              <button type="button" onClick={onOpenNetSerialPage} style={linkRowStyle}>
                管理 / 手动添加 Tailnet 串口…
              </button>
            </>
          )}

          {/* 3. Android 设备 */}
          <SectionHeader
            id="discovery-android"
            title="发现 · Android 设备"
            count={androidDevices.length}
            collapsed={isCollapsed('discovery-android')}
            onToggle={() => toggleSection('discovery-android')}
            action={
              <button type="button" data-testid="discovery-refresh-android" title="刷新 Android 设备" onClick={() => void androidScan()} disabled={androidScanning} style={refreshBtnStyle}>
                {androidScanning ? <Loader size={11} /> : <RefreshCw size={11} />}
              </button>
            }
          />
          {!isCollapsed('discovery-android') && (
            <>
              {androidDevices.length === 0 ? (
                <div style={{ padding: '2px 14px 6px', fontSize: 11, color: 'var(--text-tertiary, #7C818C)' }}>
                  {androidError || '未发现 Android 设备'}
                </div>
              ) : androidDevices.map(d => (
                <button
                  key={d.id}
                  type="button"
                  data-discovery-item={`android:${d.id}`}
                  onClick={() => onConnectAndroid(d)}
                  style={discoveryRowStyle}
                  title={`${d.id}${d.model ? ' · ' + d.model : ''}（点击连接）`}
                >
                  <Smartphone size={12} />
                  <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{d.model || d.id}</span>
                  <span className="mono" style={{ fontSize: 10, color: 'var(--text-tertiary, #7C818C)' }}>{d.type === 'usb' ? 'USB' : (d.ip || 'WiFi')}</span>
                </button>
              ))}
              <button type="button" onClick={onOpenAndroidPage} style={linkRowStyle}>打开 Android 设备页…</button>
            </>
          )}

          {/* 4. IR 设备 */}
          <SectionHeader
            id="discovery-ir"
            title="发现 · IR 设备"
            count={irItems.length}
            collapsed={isCollapsed('discovery-ir')}
            onToggle={() => toggleSection('discovery-ir')}
            action={
              <button type="button" data-testid="discovery-refresh-ir" title="刷新 IR 设备" onClick={onRefreshIr} style={refreshBtnStyle}>
                <RefreshCw size={11} />
              </button>
            }
          />
          {!isCollapsed('discovery-ir') && (
            <>
              {irItems.length === 0 ? (
                <div style={{ padding: '2px 14px 6px', fontSize: 11, color: 'var(--text-tertiary, #7C818C)' }}>暂无已配置 IR 设备</div>
              ) : irItems.map(dev => (
                <button
                  key={dev.id}
                  type="button"
                  data-discovery-item={`ir:${dev.id}`}
                  onClick={() => onOpenIrDevice(dev)}
                  style={discoveryRowStyle}
                  title={`${dev.name} · ${dev.connectionType}`}
                >
                  <Tv size={12} />
                  <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{dev.name}</span>
                  <span style={{ fontSize: 10, color: 'var(--text-tertiary, #7C818C)' }}>{dev.connectionType}</span>
                </button>
              ))}
              <div style={{ display: 'flex', gap: 6, padding: '2px 12px 4px' }}>
                <button type="button" onClick={onOpenIrLibrary} style={{ ...miniBtnStyle, flex: 1 }}>IR 指令库</button>
                <button type="button" onClick={onOpenIrPage} style={{ ...miniBtnStyle, flex: 1 }}>IR 页面（扫描）</button>
              </div>
            </>
          )}

          {/* 5. 局域网设备（Device Agent；信任为显式动作） */}
          <SectionHeader
            id="discovery-device"
            title="发现 · 局域网设备（Device Agent）"
            count={lanDevices.length}
            collapsed={isCollapsed('discovery-device')}
            onToggle={() => toggleSection('discovery-device')}
            action={
              <button type="button" data-testid="discovery-refresh-device" title="刷新局域网发现" onClick={() => void deviceCtx.refreshDiscovery()} style={refreshBtnStyle}>
                <RefreshCw size={11} />
              </button>
            }
          />
          {!isCollapsed('discovery-device') && (
            <>
              {lanDevices.length === 0 ? (
                <div style={{ padding: '2px 14px 6px', fontSize: 11, color: 'var(--text-tertiary, #7C818C)' }}>未发现局域网设备</div>
              ) : lanDevices.map(dev => {
                const trusted = deviceCtx.trustedHosts.some(h => String(h).toLowerCase() === String(dev.host || '').toLowerCase());
                return (
                  <div key={dev.key} data-discovery-item={`device:${dev.key}`} style={{ ...discoveryRowStyle, cursor: 'default' }}>
                    <HardDrive size={12} />
                    <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={`${dev.host}:${dev.port}`}>{dev.name || dev.host}</span>
                    {trusted && <ShieldCheck size={11} style={{ color: 'var(--success, #5BC98B)' }} />}
                    <button type="button" onClick={() => { onOpenDevicePage?.(); void deviceCtx.connect(dev); }} style={miniBtnStyle} title="打开设备会话">打开</button>
                  </div>
                );
              })}
              <div style={{ display: 'flex', gap: 4, padding: '4px 12px 4px', alignItems: 'center' }}>
                <input
                  value={trustHost}
                  onChange={(e) => setTrustHost(e.target.value)}
                  placeholder="主机 IP"
                  aria-label="信任设备主机"
                  style={{
                    flex: 1, minWidth: 0, height: 28, padding: '0 6px', fontSize: 11,
                    borderRadius: 6, border: '1px solid var(--input-border, #2A2F39)',
                    backgroundColor: 'var(--input, #121418)', color: 'var(--text, #ECEDEF)',
                  }}
                />
                <input
                  value={trustPort}
                  onChange={(e) => setTrustPort(e.target.value)}
                  placeholder="9400"
                  aria-label="设备端口"
                  style={{
                    width: 46, height: 28, padding: '0 4px', fontSize: 11,
                    borderRadius: 6, border: '1px solid var(--input-border, #2A2F39)',
                    backgroundColor: 'var(--input, #121418)', color: 'var(--text, #ECEDEF)',
                  }}
                />
                <button
                  type="button"
                  data-testid="device-trust-button"
                  onClick={() => void submitTrust()}
                  disabled={trustBusy || !trustHost.trim()}
                  style={{ ...miniBtnStyle, opacity: trustBusy || !trustHost.trim() ? 0.5 : 1 }}
                  title="显式信任此局域网设备"
                >
                  信任
                </button>
              </div>
              <div style={{ display: 'flex', gap: 4, padding: '0 12px 4px', alignItems: 'center' }}>
                <input
                  type="password"
                  value={deviceCtx.token}
                  onChange={(e) => deviceCtx.setToken(e.target.value)}
                  placeholder="agent token（留空使用已保存）"
                  aria-label="设备 Token"
                  style={{
                    flex: 1, minWidth: 0, height: 28, padding: '0 6px', fontSize: 11,
                    borderRadius: 6, border: '1px solid var(--input-border, #2A2F39)',
                    backgroundColor: 'var(--input, #121418)', color: 'var(--text, #ECEDEF)',
                  }}
                />
              </div>
              <div style={{ padding: '0 12px 6px', fontSize: 10, color: 'var(--text-tertiary, #7C818C)', lineHeight: 1.5 }}>
                Token 仅本次会话内存 / 系统密钥库保存；连接时通过 Authorization 头发送，不写入配置与日志。
              </div>
            </>
          )}
        </section>
      </div>

      {/* Bottom tools */}
      <div style={{
        flexShrink: 0,
        borderTop: '1px solid var(--border, #262A33)',
        padding: '6px 8px',
        display: 'grid',
        gridTemplateColumns: '1fr 1fr',
        gap: 4,
      }}>
        {([
          { id: 'presets', label: '预设', icon: <Play size={12} /> },
          { id: 'logs', label: '日志会话', icon: <FileText size={12} /> },
          { id: 'adb-bridge', label: 'ADB Bridge', icon: <Server size={12} /> },
          { id: 'ir-library', label: 'IR 指令库', icon: <Tv size={12} /> },
        ] as const).map(tool => (
          <button
            key={tool.id}
            type="button"
            data-testid={`library-tool-${tool.id}`}
            aria-pressed={activeTool === tool.id ? 'true' : 'false'}
            onClick={() => onOpenTool(tool.id)}
            style={{
              height: 28,
              display: 'inline-flex',
              alignItems: 'center',
              gap: 6,
              padding: '0 8px',
              borderRadius: 6,
              border: '1px solid ' + (activeTool === tool.id ? 'var(--primary-border, #7FA8FF55)' : 'transparent'),
              backgroundColor: activeTool === tool.id ? 'var(--primary-subtle, #7FA8FF1F)' : 'transparent',
              color: activeTool === tool.id ? 'var(--primary, #7FA8FF)' : 'var(--text-secondary, #A6AAB3)',
              fontSize: 11,
              cursor: 'pointer',
            }}
          >
            {tool.icon} {tool.label}
          </button>
        ))}
        <button
          type="button"
          data-testid="library-tool-settings"
          onClick={() => onOpenTool('settings')}
          style={{
            gridColumn: '1 / -1',
            height: 28,
            display: 'inline-flex',
            alignItems: 'center',
            gap: 6,
            padding: '0 8px',
            borderRadius: 6,
            border: 'none',
            background: 'transparent',
            color: 'var(--text-secondary, #A6AAB3)',
            fontSize: 11,
            cursor: 'pointer',
          }}
        >
          <Settings size={12} /> 设置
        </button>
      </div>
    </aside>
  );
}

// Small helpers to keep styles consistent across rows/buttons.
const railBtnStyle: React.CSSProperties = {
  width: 36, height: 36, padding: 0, borderRadius: 8, border: 'none', background: 'transparent',
  color: 'var(--text-secondary, #A6AAB3)', display: 'inline-flex', alignItems: 'center',
  justifyContent: 'center', cursor: 'pointer',
};

const refreshBtnStyle: React.CSSProperties = {
  width: 28, height: 28, padding: 0, border: 'none', borderRadius: 6, background: 'transparent',
  color: 'var(--text-tertiary, #7C818C)', display: 'inline-flex', alignItems: 'center',
  justifyContent: 'center', cursor: 'pointer', flexShrink: 0,
};

const discoveryRowStyle: React.CSSProperties = {
  width: 'calc(100% - 12px)',
  minHeight: 30,
  margin: '1px 6px',
  padding: '4px 8px',
  display: 'flex',
  alignItems: 'center',
  gap: 8,
  borderRadius: 6,
  border: 'none',
  background: 'transparent',
  color: 'var(--text, #ECEDEF)',
  fontSize: 11.5,
  textAlign: 'left',
  cursor: 'pointer',
  boxSizing: 'border-box',
};

const linkRowStyle: React.CSSProperties = {
  width: 'calc(100% - 16px)',
  minHeight: 28,
  margin: '2px 8px 4px',
  padding: '4px 6px',
  display: 'flex',
  alignItems: 'center',
  border: 'none',
  background: 'transparent',
  color: 'var(--primary, #7FA8FF)',
  fontSize: 11,
  textAlign: 'left',
  cursor: 'pointer',
};

const miniBtnStyle: React.CSSProperties = {
  height: 28,
  padding: '0 8px',
  borderRadius: 5,
  border: '1px solid var(--border, #262A33)',
  backgroundColor: 'var(--surface, #17191E)',
  color: 'var(--text-secondary, #A6AAB3)',
  fontSize: 10.5,
  cursor: 'pointer',
  flexShrink: 0,
};

const menuItemStyle: React.CSSProperties = {
  width: '100%',
  height: 30,
  padding: '0 8px',
  display: 'flex',
  alignItems: 'center',
  gap: 8,
  borderRadius: 6,
  border: 'none',
  background: 'transparent',
  color: 'var(--text, #ECEDEF)',
  fontSize: 12,
  textAlign: 'left',
  cursor: 'pointer',
};

export default LibrarySidebar;
