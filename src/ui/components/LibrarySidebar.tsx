/**
 * LibrarySidebar — Omni v4.3 left sidebar: 9 functional domain icons +
 * second-level domain detail panel.
 *
 * 第 1 级：功能域图标轨（48px 仅图标，悬停出全名称；176px 图标 + 全名称）
 *   SSH · 终端 · WebSocket · 串口 · Tailnet · Android · IR · 设备 · FTP
 * 第 2 级：选中域详情面板（240px，最多 3 节）
 *   自动发现 / 已保存·最近 / 私有工具折叠区（默认折叠）
 *
 * 工具（预设 / 日志会话 / IR 指令库 / ADB Bridge）不占左栏，收进设置。
 * 不自动连接、不隐式扫描：只调用现有只读/显式动作，点击条目才连接。
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Terminal, Cable, Waypoints, Smartphone, RadioTower, HardDrive, FolderOpen,
  RefreshCw, Loader, Star, MoreHorizontal, X, Power, RotateCcw, Copy,
  Pencil, CopyPlus, Columns, Download, Play, Folder, ChevronDown, ChevronRight,
  ShieldCheck, Network, Plus, Wifi, Server, Globe,
  type LucideIcon,
} from 'lucide-react';
import type {
  SavedConn, ComPortInfo, IRDevice, IRData, IRCommandDef, IRSequence,
  AndroidDevice, AppCapabilities,
} from '../types';
import type { WorkSession } from '../store/workspaceStore';
import { useWorkspaceStore } from '../store/workspaceStore';
import { useUiStore } from '../store/uiStore';
import { useNetSerialStore } from '../store/netSerialStore';
import { useAndroidStore } from '../store/androidStore';
import { useTransferStore } from '../store/transferStore';
import { useIrLogStore } from '../store/irLogStore';
import { useDevice } from './DeviceContext';
import {
  DOMAINS,
  getDomain,
  buildDomainSavedRows,
  buildExtraDomainSessions,
  localShellOptions,
  type DomainId,
  type DomainDef,
  type LocalShellOption,
} from './domainModel';
import {
  connectionBadgeKey,
  connectionIconKey,
  connectionEndpoint,
  sessionEndpoint,
} from '../connectionFormat';
import { SerialPresetBar } from './SerialPresetBar';
import { QuickKeys } from './QuickKeys';
import { useAndroidAutoScan } from './useAndroidAutoScan';
import { useIrAutoRefresh } from './irAutoRefresh';
import {
  DEFAULT_SERIAL_BAUD,
  evaluateSerialPortBinding,
  serialPortOptionLabel,
  serialPortSubtitle,
  serialBaudOptions,
  explicitSerialBaud,
} from '../serialIdentity';

const RAIL_ICONS: Record<string, LucideIcon> = {
  ssh: Server,
  terminal: Terminal,
  websocket: Globe,
  cable: Cable,
  network: Waypoints,
  smartphone: Smartphone,
  ir: RadioTower,
  device: HardDrive,
  folder: FolderOpen,
};

const ROW_ICONS: Record<string, LucideIcon> = {
  terminal: Terminal,
  cable: Cable,
  network: Network,
  folder: Folder,
  globe: Globe,
  smartphone: Smartphone,
  tv: RadioTower,
  monitor: HardDrive,
};

function RowIcon({ icon, badge }: { icon: string; badge?: string }) {
  const Icon = ROW_ICONS[icon] || Terminal;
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
  /** 'expanded' = names rail + detail panel; 'icons' = 48px icon rail only. */
  mode: 'expanded' | 'icons';
  /** Omni Home overview: no domain active/highlighted, panel shows a neutral library summary. */
  homeOverview?: boolean;
  selectedDomain: DomainId;
  onSelectDomain: (id: DomainId) => void;
  overlay?: boolean;
  platform?: string;
  caps?: AppCapabilities | null;
  isMac?: boolean;
  connections: SavedConn[];
  sessions: WorkSession[];
  activeKey: string | null;
  onOpenConnection: (conn: SavedConn) => void;
  onActivateSession: (sess: WorkSession) => void;
  onDeleteConnection: (id: string) => void;
  onEditConnection?: (conn: SavedConn) => void;
  onCloneConnection?: (conn: SavedConn) => void;
  onCopyEndpoint?: (conn: SavedConn) => void;
  onDisconnectConnection?: (conn: SavedConn) => void;
  onReconnectConnection?: (conn: SavedConn) => void;
  onRunPresetWithConnection?: (conn: SavedConn) => void;
  onOpenInSplit?: (conn: SavedConn) => void;
  onExportLog?: (conn: SavedConn) => void;
  onNewConnection: () => void;
  onNewSsh?: () => void;
  onNewWebsocket?: () => void;
  onNewFtp?: () => void;
  onOpenLocalShell?: (opt: LocalShellOption) => void;
  serialPorts: ComPortInfo[];
  serialBaud?: string;
  onSerialBaudChange?: (baud: string) => void;
  onRefreshSerial: () => void;
  onConnectSerial: (path: string) => void;
  onConnectNetSerial: (target: { host: string; name?: string; port?: number }) => void;
  onOpenNetSerialPage: () => void;
  onConnectAndroid: (device: AndroidDevice) => void;
  onOpenAndroidPage: () => void;
  irData: IRData;
  onRefreshIr: () => void;
  onOpenIrDevice: (device: IRDevice) => void;
  onOpenIrBoard?: (port: string) => void;
  onOpenIrPage?: () => void;
  onOpenIrLibrary?: () => void;
  onOpenDevicePage?: () => void;
  onOpenFtpPage?: () => void;
}

function PanelSection({
  id,
  title,
  count,
  action,
  children,
}: {
  id: string;
  title: string;
  count?: number;
  action?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <section data-domain-section={id} style={{ paddingTop: 4 }}>
      <div style={{
        padding: '10px 12px 4px',
        display: 'flex',
        alignItems: 'center',
        gap: 6,
        fontSize: 10.5,
        fontWeight: 600,
        letterSpacing: '0.06em',
        textTransform: 'uppercase',
        color: 'var(--text-tertiary, #7C818C)',
      }}>
        <span>{title}</span>
        {typeof count === 'number' && <span style={{ fontWeight: 500, opacity: 0.75 }}>{count}</span>}
        {action && <span style={{ marginLeft: 'auto', display: 'inline-flex', alignItems: 'center' }}>{action}</span>}
      </div>
      {children}
    </section>
  );
}

const panelRowStyle: React.CSSProperties = {
  width: 'calc(100% - 12px)',
  minHeight: 34,
  margin: '1px 6px',
  padding: '4px 8px',
  display: 'flex',
  alignItems: 'center',
  gap: 8,
  borderRadius: 7,
  border: 'none',
  background: 'transparent',
  color: 'var(--text, #ECEDEF)',
  fontSize: 12,
  textAlign: 'left',
  cursor: 'pointer',
  boxSizing: 'border-box',
};

export function LibrarySidebar({
  mode,
  homeOverview = false,
  selectedDomain,
  onSelectDomain,
  overlay,
  caps,
  isMac,
  connections,
  sessions,
  activeKey,
  onOpenConnection,
  onActivateSession,
  onDeleteConnection,
  onEditConnection,
  onCloneConnection,
  onCopyEndpoint,
  onDisconnectConnection,
  onReconnectConnection,
  onRunPresetWithConnection,
  onOpenInSplit,
  onExportLog,
  onNewConnection,
  onNewSsh,
  onNewWebsocket,
  onNewFtp,
  onOpenLocalShell,
  serialPorts,
  serialBaud = DEFAULT_SERIAL_BAUD,
  onSerialBaudChange,
  onRefreshSerial,
  onConnectSerial,
  onConnectNetSerial,
  onOpenNetSerialPage,
  onConnectAndroid,
  onOpenAndroidPage,
  irData,
  onRefreshIr,
  onOpenIrDevice,
  onOpenIrBoard,
  onOpenIrPage,
  onOpenIrLibrary,
  onOpenDevicePage,
  onOpenFtpPage,
}: LibrarySidebarProps) {
  // Workspace metadata (favorite / group) for the connection row menu.
  const connectionMeta = useWorkspaceStore(s => s.connectionMeta);
  const groups = useWorkspaceStore(s => s.groups);
  const setFavorite = useWorkspaceStore(s => s.setFavorite);
  const setConnectionGroup = useWorkspaceStore(s => s.setConnectionGroup);
  const recentIds = useUiStore(s => s.recentConnectionIds);

  // Tailnet discovery store (read-only tailscale status; explicit pair/unpair).
  const netConfig = useNetSerialStore(s => s.config);
  const netConfigLoaded = useNetSerialStore(s => s.configLoaded);
  const netDiscover = useNetSerialStore(s => s.discover);
  const netDiscoverLoaded = useNetSerialStore(s => s.discoverLoaded);
  const netDiscovering = useNetSerialStore(s => s.discovering);
  const netDiscoverError = useNetSerialStore(s => s.discoverError);
  const netRunDiscover = useNetSerialStore(s => s.runDiscover);
  const netPairTarget = useNetSerialStore(s => s.pairTarget);
  const netUnpairTarget = useNetSerialStore(s => s.unpairTarget);
  const netLoadConfig = useNetSerialStore(s => s.loadConfig);

  // Android discovery store.
  const androidUsb = useAndroidStore(s => s.usbDevices);
  const androidNetwork = useAndroidStore(s => s.networkDevices);
  const androidLan = useAndroidStore(s => s.lanDiscoveredDevices);
  const androidScanning = useAndroidStore(s => s.scanning || s.refreshingDevices || s.lanScanning);
  const androidLanScanning = useAndroidStore(s => s.lanScanning);
  const androidError = useAndroidStore(s => s.error);
  const androidDiscoveryNote = useAndroidStore(s => s.discoveryNote);
  const androidAutoScan = useAndroidStore(s => s.autoScan);
  const toggleAndroidAutoScan = useAndroidStore(s => s.toggleAutoScan);
  const androidRefreshDevices = useAndroidStore(s => s.refreshDevices);
  const androidLanDiscovery = useAndroidStore(s => s.handleLanDiscovery);
  const androidManualIp = useAndroidStore(s => s.manualIp);
  const setAndroidManualIp = useAndroidStore(s => s.setManualIp);
  const androidManualConnect = useAndroidStore(s => s.manualConnect);
  const androidConnecting = useAndroidStore(s => s.connecting);
  const androidTabs = useAndroidStore(s => s.tabs);
  const androidActiveTabId = useAndroidStore(s => s.activeTabId);
  const androidExecAdb = useAndroidStore(s => s.execAdb);

  // LAN Device Agent discovery context.
  const deviceCtx = useDevice();

  // FTP transfers.
  const activeTransfers = useTransferStore(s => s.active);

  const [menuConnId, setMenuConnId] = useState<string | null>(null);
  const [foldOpen, setFoldOpen] = useState<Record<string, boolean>>({});
  const [hoveredDomain, setHoveredDomain] = useState<DomainId | null>(null);
  const [trustHost, setTrustHost] = useState('');
  const [trustPort, setTrustPort] = useState('9400');
  const [trustBusy, setTrustBusy] = useState(false);
  const [irBoards, setIrBoards] = useState<Array<{ path: string; manufacturer?: string; isBoard: boolean; reason?: string }>>([]);
  const [irBoardProbing, setIrBoardProbing] = useState(false);
  const [irStatus, setIrStatus] = useState('');
  const [irSending, setIrSending] = useState(false);
  const [panelQuery, setPanelQuery] = useState('');
  const [animate, setAnimate] = useState(false);
  const [panelMounted, setPanelMounted] = useState(mode === 'expanded');
  const [panelShown, setPanelShown] = useState(mode === 'expanded');
  const [focusedDomain, setFocusedDomain] = useState<DomainId | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);

  const domain = getDomain(selectedDomain);
  const domainDef: DomainDef = domain;
  const expanded = mode === 'expanded';
  useAndroidAutoScan(expanded && !homeOverview && selectedDomain === 'android');

  // Enable transitions only after the first paint so initial render never animates in.
  useEffect(() => {
    const id = requestAnimationFrame(() => setAnimate(true));
    return () => cancelAnimationFrame(id);
  }, []);

  // Keep the detail panel mounted for the 180ms collapse animation, then unmount.
  useEffect(() => {
    if (expanded) {
      setPanelMounted(true);
      const id = requestAnimationFrame(() => setPanelShown(true));
      return () => cancelAnimationFrame(id);
    }
    setPanelShown(false);
    const t = window.setTimeout(() => setPanelMounted(false), 180);
    return () => window.clearTimeout(t);
  }, [expanded]);

  const loadIrBoards = useCallback(async (opts?: { force?: boolean; probe?: boolean; silent?: boolean }) => {
    const probe = opts?.probe === true;
    const silent = opts?.silent === true;
    if (probe && !silent) setIrBoardProbing(true);
    try {
      const r = await window.electronAPI?.irBoardList?.({ force: opts?.force === true, probe });
      setIrBoards(Array.isArray(r) ? r : []);
    } catch { /* ignore */ } finally {
      if (probe && !silent) setIrBoardProbing(false);
    }
  }, []);

  // IR 域自动刷新：进入 IR 域即探测一次，之后定时兜底探测 + 串口热插拔刷新，
  // 不再依赖手动点「检测红外小板」。主进程侧会跳过已连接/占用中的串口。
  const probeIrBoardsSilently = useCallback(async () => {
    await loadIrBoards({ probe: true, silent: true });
  }, [loadIrBoards]);
  useIrAutoRefresh(expanded && !homeOverview && selectedDomain === 'ir', {
    probeBoards: probeIrBoardsSilently,
    refreshDevices: onRefreshIr,
  });

  // Load net config once; explicit panel-open read-only refreshes.
  useEffect(() => {
    if (!netConfigLoaded) void netLoadConfig();
  }, [netConfigLoaded, netLoadConfig]);

  useEffect(() => {
    if (!expanded || homeOverview) return;
    if (selectedDomain === 'serial') {
      onRefreshSerial();
    } else if (selectedDomain === 'tailnet') {
      if (!netConfigLoaded) void netLoadConfig();
      if (!netDiscoverLoaded && !netDiscovering) void netRunDiscover();
    } else if (selectedDomain === 'android') {
      // 进入 Android 域先刷新 adb 列表 + 局域网/mDNS 发现;自动扫描继续在面板打开时轮询。
      void androidRefreshDevices(true);
    } else if (selectedDomain === 'ir') {
      onRefreshIr();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [expanded, homeOverview, selectedDomain]);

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

  const savedRows = useMemo(() => buildDomainSavedRows({
    connections,
    meta: connectionMeta,
    recentConnectionIds: recentIds,
    domain: selectedDomain,
  }), [connections, connectionMeta, recentIds, selectedDomain]);

  // Open sessions in this domain not represented by a saved row; temporary
  // serial sessions pointing at a saved port are folded into that saved row.
  const extraSessions = useMemo(() => buildExtraDomainSessions({
    sessions,
    savedRows,
    domain: selectedDomain,
  }), [sessions, savedRows, selectedDomain]);

  const panelQ = panelQuery.trim().toLowerCase();
  const visibleSavedRows = useMemo(() => {
    if (!panelQ) return savedRows;
    return savedRows.filter(row => (
      `${row.conn.name || ''} ${row.conn.id || ''} ${row.endpoint || ''} ${row.kindLabel || ''}`.toLowerCase().includes(panelQ)
    ));
  }, [savedRows, panelQ]);
  const visibleExtraSessions = useMemo(() => {
    if (!panelQ) return extraSessions;
    return extraSessions.filter(s => `${s.title || ''} ${s.connId || ''}`.toLowerCase().includes(panelQ));
  }, [extraSessions, panelQ]);
  const homeMatches = useMemo(() => {
    if (!panelQ) return [];
    return connections.filter(c => (
      `${c.name || ''} ${c.id || ''} ${c.host || ''} ${c.serialPort || ''} ${c.url || ''} ${c.type || ''}`.toLowerCase().includes(panelQ)
    )).slice(0, 12);
  }, [connections, panelQ]);

  const isConnActive = (connId: string) => sessions.some(s => s.key === activeKey && s.conn?.id === connId);
  const isConnOpen = (connId: string) => sessions.some(s => s.conn?.id === connId);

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

  const toggleFold = (key: string) => setFoldOpen(prev => ({ ...prev, [key]: !prev[key] }));

  // ── Connection row (favorite + action menu; shared with saved rows) ──────
  const renderConnectionRow = (row: { conn: SavedConn; meta: { favorite: boolean }; endpoint: string; badge: string; icon: string; kindLabel: string }, scope = 'row') => {
    const { conn, meta } = row;
    const serialBinding = conn.type === 'serial' ? evaluateSerialPortBinding(conn, serialPorts) : null;
    const active = isConnActive(conn.id);
    const open = isConnOpen(conn.id);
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
            {serialBinding && serialBinding.status === 'drift' && (
              <span
                data-testid={`serial-drift-${conn.id}`}
                title={serialBinding.message}
                style={{ fontSize: 10, color: 'var(--warning, #E0A458)', flexShrink: 0 }}
              >USB口漂移</span>
            )}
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
          data-testid={`lib-fav-${conn.id}`}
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
          data-testid={`lib-more-${conn.id}`}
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
            <button type="button" data-testid="lib-menu-connect" style={menuItemStyle} onClick={() => { onOpenConnection(conn); setMenuConnId(null); }}>
              <Power size={13} /> 连接
            </button>
            <button
              type="button"
              data-testid="lib-menu-disconnect"
              style={{ ...menuItemStyle, opacity: connSession ? 1 : 0.45 }}
              disabled={!connSession}
              onClick={() => { onDisconnectConnection?.(conn); setMenuConnId(null); }}
            >
              <Power size={13} /> 断开
            </button>
            <button
              type="button"
              data-testid="lib-menu-reconnect"
              style={{ ...menuItemStyle, opacity: connSession ? 1 : 0.45 }}
              disabled={!connSession}
              onClick={() => { onReconnectConnection?.(conn); setMenuConnId(null); }}
            >
              <RotateCcw size={13} /> 重连
            </button>
            <button type="button" data-testid="lib-menu-copy-endpoint" style={menuItemStyle} onClick={() => { onCopyEndpoint?.(conn); setMenuConnId(null); }}>
              <Copy size={13} /> 复制地址
            </button>
            <button type="button" data-testid="lib-menu-edit" style={menuItemStyle} onClick={() => { onEditConnection?.(conn); setMenuConnId(null); }}>
              <Pencil size={13} /> 编辑
            </button>
            <button type="button" data-testid="lib-menu-clone" style={menuItemStyle} onClick={() => { onCloneConnection?.(conn); setMenuConnId(null); }}>
              <CopyPlus size={13} /> 克隆
            </button>
            <button type="button" data-testid="lib-menu-run-preset" style={menuItemStyle} onClick={() => { onRunPresetWithConnection?.(conn); setMenuConnId(null); }}>
              <Play size={13} /> 用预设运行
            </button>
            <button type="button" data-testid="lib-menu-split" style={menuItemStyle} onClick={() => { onOpenInSplit?.(conn); setMenuConnId(null); }}>
              <Columns size={13} /> 在新分屏打开
            </button>
            <button type="button" data-testid="lib-menu-export-log" style={menuItemStyle} onClick={() => { onExportLog?.(conn); setMenuConnId(null); }}>
              <Download size={13} /> 导出日志
            </button>
            <div style={{ height: 1, backgroundColor: 'var(--border-hairline, #1C1F26)', margin: '4px 0' }} />
            <button type="button" data-testid="lib-menu-favorite" style={menuItemStyle} onClick={() => { setFavorite(conn.id, !meta.favorite); setMenuConnId(null); }}>
              <Star size={13} /> {meta.favorite ? '取消收藏' : '收藏'}
            </button>
            <div style={{ fontSize: 10, color: 'var(--text-tertiary, #7C818C)', padding: '4px 8px 2px' }}>移动到分组</div>
            <button type="button" data-testid="lib-menu-group-none" style={menuItemStyle} onClick={() => { setConnectionGroup(conn.id, null); setMenuConnId(null); }}>
              <Folder size={13} /> 未分组
            </button>
            {groups.map(g => (
              <button key={g.id} type="button" data-testid={`lib-menu-group-${g.id}`} style={menuItemStyle} onClick={() => { setConnectionGroup(conn.id, g.id); setMenuConnId(null); }}>
                <Folder size={13} /> {g.name}
              </button>
            ))}
            <div style={{ height: 1, backgroundColor: 'var(--border-hairline, #1C1F26)', margin: '4px 0' }} />
            <button type="button" data-testid="lib-menu-delete" style={{ ...menuItemStyle, color: 'var(--error, #E5646A)' }} onClick={() => { onDeleteConnection(conn.id); setMenuConnId(null); }}>
              <X size={13} /> 删除连接
            </button>
          </div>
        )}
      </div>
    );
  };

  const renderSessionRow = (sess: WorkSession) => {
    const active = sess.key === activeKey;
    const badge = connectionBadgeKey(sess.kind);
    const icon = connectionIconKey(sess.kind);
    return (
      <div
        key={`sess:${sess.key}`}
        role="listitem"
        data-session-item={sess.key}
        data-session-key={sess.key}
        onClick={() => onActivateSession(sess)}
        style={{
          minHeight: 38,
          display: 'flex',
          alignItems: 'center',
          gap: 8,
          margin: '1px 6px',
          padding: '4px 6px',
          borderRadius: 7,
          backgroundColor: active ? 'var(--bg-selected, #7FA8FF1F)' : 'transparent',
          boxShadow: active ? 'inset 2px 0 0 var(--primary, #7FA8FF)' : 'none',
          cursor: 'pointer',
          boxSizing: 'border-box',
        }}
      >
        <RowIcon icon={icon} badge={badge} />
        <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 1 }}>
          <span style={{ fontSize: 12.5, fontWeight: 500, color: 'var(--text, #ECEDEF)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {sess.title || sess.key}
          </span>
          <span className="mono" style={{ fontSize: 10.5, color: 'var(--text-tertiary, #7C818C)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {sessionEndpoint(sess) || '已打开'}
          </span>
        </div>
        <span className="status-dot status-dot--ok" />
      </div>
    );
  };

  // ── Discovery rows per domain ─────────────────────────────────────────────
  const serialItems = serialPorts;
  const pairedPeers = netConfig?.peers || [];
  const discoveredPeers = (netDiscover?.peers || []).filter((peer) => {
    const host = peer.ips?.[0] || peer.hosts?.[0] || peer.dnsName || peer.hostname || '';
    return !pairedPeers.some(p => (p.ip || p.dnsName || p.hostname) === host);
  });

  const androidDevices: AndroidDevice[] = [];
  const seenAndroid = new Set<string>();
  for (const d of [...androidUsb, ...androidNetwork, ...androidLan]) {
    const id = d.deviceId || d.id;
    if (!id || seenAndroid.has(id)) continue;
    seenAndroid.add(id);
    androidDevices.push(d);
  }
  const irItems = irData.devices || [];
  const irBoardItems = irBoards.filter(b => b.isBoard);
  const lanDevices = deviceCtx.devices || [];
  const shellOptions = localShellOptions(caps, isMac);
  const activeSerialConnId = sessions.find(s => s.kind === 'serial' && s.key === activeKey)?.connId
    || sessions.find(s => s.kind === 'serial')?.connId
    || '';
  const activeAndroidTab = androidTabs.find(t => t.id === androidActiveTabId) || androidTabs[0] || null;
  const activeIrSession = sessions.find(s => s.kind === 'ir' && s.key === activeKey) || null;
  const irDevice = irItems.find(d => d.id === activeIrSession?.connId) || irItems[0] || null;
  const irCommands = irDevice
    ? [
        ...irData.commands.filter(c => !c.deviceTypeId || c.deviceTypeId === irDevice.deviceTypeId),
        ...(irDevice.customCommands || []),
      ]
    : [];
  const irSequences = irDevice ? irData.sequences.filter(seq => seq.deviceId === irDevice.id) : [];

  const sendIrCommand = useCallback(async (cmd: IRCommandDef, device: IRDevice) => {
    if (irSending) return;
    setIrSending(true);
    setIrStatus(`发送：${cmd.name}…`);
    try {
      if (device.connectionType === 'usb-serial') {
        const payload = cmd.pattern || 'AA BB CC DD';
        const result = await window.electronAPI?.serialExecute?.(device.port || device.id, payload);
        if (result === 'not connected' || (typeof result === 'string' && result.startsWith('error:'))) {
          const msg = result === 'not connected' ? '串口未连接' : result.slice('error:'.length).trim();
          setIrStatus(`发送失败：${cmd.name}（${msg}）`);
          useIrLogStore.getState().add(device.id, `发送失败 ${cmd.name}: ${msg}`);
          return;
        }
        useIrLogStore.getState().add(device.id, `已发送 ${cmd.name} · ${payload}`);
      } else if (cmd.adbArgs && cmd.adbArgs.length > 0) {
        await window.electronAPI?.execAdb(['-s', device.adbDeviceId || device.id, ...cmd.adbArgs]);
        useIrLogStore.getState().add(device.id, `已发送 ${cmd.name} · ADB`);
      } else {
        await window.electronAPI?.execAdb([
          '-s', device.adbDeviceId || device.id,
          'shell', 'am', 'broadcast', '-a', 'com.irremote.transmit',
          '--es', 'hex_string', cmd.pattern || '0000',
        ]);
        useIrLogStore.getState().add(device.id, `已发送 ${cmd.name} · ADB broadcast`);
      }
      setIrStatus(`已发送：${cmd.name}`);
    } catch (e) {
      setIrStatus('发送失败');
      useIrLogStore.getState().add(device.id, `发送失败 ${cmd.name}: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setIrSending(false);
    }
  }, [irSending]);

  const sendIrSequence = useCallback(async (seq: IRSequence, device: IRDevice) => {
    if (irSending) return;
    setIrSending(true);
    setIrStatus(`执行序列：${seq.name}…`);
    try {
      for (const step of seq.steps) {
        const cmd = irData.commands.find(c => c.id === step.commandId);
        if (!cmd) continue;
        if (device.connectionType === 'usb-serial') {
          await window.electronAPI?.serialExecute?.(device.port || device.id, cmd.pattern || '');
        } else if (cmd.adbArgs && cmd.adbArgs.length > 0) {
          await window.electronAPI?.execAdb(['-s', device.adbDeviceId || device.id, ...cmd.adbArgs]);
        } else {
          await window.electronAPI?.execAdb([
            '-s', device.adbDeviceId || device.id,
            'shell', 'am', 'broadcast', '-a', 'com.irremote.transmit',
            '--es', 'hex_string', cmd.pattern || '0000',
          ]);
        }
        if (step.delayMs > 0) await new Promise(r => setTimeout(r, step.delayMs));
      }
      setIrStatus(`已执行：${seq.name}`);
    } catch {
      setIrStatus('执行失败');
    } finally {
      setIrSending(false);
    }
  }, [irSending, irData.commands]);

  const renderDiscovery = () => {
    if (selectedDomain === 'serial') {
      const baudValue = explicitSerialBaud(serialBaud, DEFAULT_SERIAL_BAUD);
      return (
        <>
          <div style={{ padding: '0 12px 6px', display: 'flex', alignItems: 'center', gap: 6 }}>
            <span style={{ fontSize: 10.5, color: 'var(--text-tertiary, #7C818C)' }}>连接波特率</span>
            <select
              data-testid="domain-serial-baud"
              aria-label="串口波特率"
              title="显式选择连接波特率（实际生效值显示在连接与日志中）"
              value={baudValue}
              onChange={e => onSerialBaudChange?.(e.target.value)}
              style={{
                marginLeft: 'auto',
                fontSize: 10.5,
                color: 'var(--text-secondary, #A6AAB3)',
                backgroundColor: 'var(--surface, #17191E)',
                border: '1px solid var(--border, #262A33)',
                borderRadius: 5,
                padding: '1px 4px',
              }}
            >
              {serialBaudOptions(baudValue).map(b => <option key={b} value={b}>{b}</option>)}
            </select>
          </div>
          {serialItems.length === 0 ? (
            <div data-testid="domain-empty-serial" style={emptyLineStyle}>
              <span>未发现串口</span>
            </div>
          ) : serialItems.map(p => (
            <button
              key={p.path}
              type="button"
              data-discovery-item={`serial:${p.path}`}
              data-serial-location-id={p.locationId || ''}
              onClick={() => onConnectSerial(p.path)}
              style={panelRowStyle}
              title={`${serialPortOptionLabel(p)} · ${baudValue} 8N1`}
            >
              <RowIcon icon="cable" badge="serial" />
              <span style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 1 }}>
                <span className="mono" style={{ fontSize: 12, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{p.path}</span>
                <span style={{ fontSize: 10.5, color: 'var(--text-tertiary, #7C818C)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{serialPortSubtitle(p)}</span>
              </span>
            </button>
          ))}
        </>
      );
    }
    if (selectedDomain === 'tailnet') {
      const hasAny = pairedPeers.length > 0 || discoveredPeers.length > 0;
      return (
        <>
          {pairedPeers.map((peer, idx) => {
            const host = peer.ip || peer.dnsName || peer.hostname || '';
            const label = peer.name || peer.dnsName || host;
            return (
              <div
                key={`paired-${host || idx}`}
                data-discovery-item={`tailnet-paired:${host}`}
                role="listitem"
                style={{ ...panelRowStyle, cursor: 'pointer' }}
                onClick={() => onConnectNetSerial({ host, name: label, port: peer.port })}
                title={`已配对 · ${host}（点击连接）`}
              >
                <RowIcon icon="network" badge="netserial" />
                <span style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 1 }}>
                  <span style={{ fontSize: 12, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{label}</span>
                  <span className="mono" style={{ fontSize: 10.5, color: 'var(--text-tertiary, #7C818C)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{host}</span>
                </span>
                <ShieldCheck size={11} style={{ color: 'var(--success, #5BC98B)', flexShrink: 0 }} />
                <button
                  type="button"
                  data-testid={`tailnet-unpair-${host}`}
                  onClick={(e) => { e.stopPropagation(); void netUnpairTarget(host); }}
                  title={`取消配对 ${host}`}
                  aria-label={`取消配对 ${host}`}
                  style={inlineRefreshStyle}
                >
                  <X size={11} />
                </button>
              </div>
            );
          })}
          {discoveredPeers.map((peer) => {
            const host = peer.ips?.[0] || peer.hosts?.[0] || peer.dnsName || peer.hostname || '';
            const label = peer.hostname || peer.dnsName || host;
            return (
              <div key={`cand-${peer.id || host}`} data-discovery-item={`tailnet-candidate:${host}`} style={{ ...panelRowStyle, cursor: 'default' }}>
                <RowIcon icon="network" badge="netserial" />
                <span style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 1 }}>
                  <span style={{ fontSize: 12, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{label}</span>
                  <span className="mono" style={{ fontSize: 10.5, color: 'var(--text-tertiary, #7C818C)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{host}</span>
                </span>
                <button
                  type="button"
                  data-testid={`tailnet-pair-${host}`}
                  aria-label={`配对 ${host}`}
                  onClick={() => void netPairTarget({ host, name: label })}
                  style={miniBtnStyle}
                  title={`显式配对 ${host}`}
                >
                  配对
                </button>
              </div>
            );
          })}
          {!hasAny && (
            <div data-testid="domain-empty-tailnet" style={emptyLineStyle}>
              <span>{netDiscoverError || '未发现节点'}</span>
            </div>
          )}
          <button type="button" data-testid="tailnet-manual-add" onClick={onOpenNetSerialPage} style={linkRowStyle}>
            手动添加…
          </button>
        </>
      );
    }
    if (selectedDomain === 'android') {
      return (
        <>
          {androidDevices.length === 0 ? (
            <div data-testid="domain-empty-android" style={emptyLineStyle}>
              <span>未发现设备</span>
            </div>
          ) : (
            androidDevices.map(d => (
              <button
                key={d.id}
                type="button"
                data-discovery-item={`android:${d.id}`}
                onClick={() => onConnectAndroid(d)}
                style={panelRowStyle}
                title={`${d.id}${d.model ? ' · ' + d.model : ''}（点击连接）`}
              >
                <RowIcon icon="smartphone" badge="android" />
                <span style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 1 }}>
                  <span style={{ fontSize: 12, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{d.model || d.id}</span>
                  <span className="mono" style={{ fontSize: 10.5, color: 'var(--text-tertiary, #7C818C)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {d.type === 'usb' ? 'USB' : (d.ip || 'WiFi')}
                  </span>
                </span>
              </button>
            ))
          )}
          <div style={{ display: 'flex', gap: 4, padding: '6px 12px 2px', alignItems: 'center', flexWrap: 'wrap' }}>
            <button
              type="button"
              data-testid="android-lan-scan"
              onClick={() => void androidLanDiscovery()}
              disabled={androidLanScanning}
              style={{ ...miniBtnStyle, opacity: androidLanScanning ? 0.6 : 1 }}
              title="显式扫描局域网 Android 设备"
            >
              {androidLanScanning ? <Loader size={11} /> : <Wifi size={11} />} 局域网扫描
            </button>
            <button type="button" data-testid="android-open-page" onClick={onOpenAndroidPage} style={{ ...miniBtnStyle, border: 'none', background: 'transparent', color: 'var(--primary, #7FA8FF)' }}>
              全部设备…
            </button>
            <label title="自动扫描：无设备 5 秒 / 有设备 30 秒" style={{ display: 'inline-flex', alignItems: 'center', gap: 3, fontSize: 10.5, color: 'var(--text-tertiary, #7C818C)', cursor: 'pointer', whiteSpace: 'nowrap' }}>
              <input data-testid="android-domain-autoscan" type="checkbox" checked={androidAutoScan} onChange={e => toggleAndroidAutoScan(e.target.checked)} style={{ margin: 0 }} />
              自动扫描
            </label>
          </div>
          {androidDiscoveryNote && !androidError && (
            <div data-testid="android-discovery-note" style={{ padding: '2px 12px 4px', fontSize: 10.5, color: 'var(--text-tertiary, #7C818C)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={androidDiscoveryNote}>
              {androidDiscoveryNote}
            </div>
          )}
          {androidError && (
            <div data-testid="domain-error-android" role="alert" style={{ ...panelErrorStyle, margin: '4px 12px 4px' }}>
              <span>{androidError}</span>
            </div>
          )}
          <div style={{ display: 'flex', gap: 4, padding: '4px 12px 2px', alignItems: 'center' }}>
            <input
              type="text"
              value={androidManualIp}
              onChange={e => setAndroidManualIp(e.target.value)}
              onKeyDown={e => { if (e.key === 'Enter' && androidManualIp.trim()) void androidManualConnect(); }}
              placeholder="手动 IP:5555"
              aria-label="手动 IP"
              style={panelInputStyle}
            />
            <button
              type="button"
              data-testid="android-manual-connect"
              onClick={() => void androidManualConnect()}
              disabled={androidConnecting || !androidManualIp.trim()}
              style={{ ...miniBtnStyle, opacity: androidConnecting || !androidManualIp.trim() ? 0.5 : 1 }}
            >
              {androidConnecting ? '...' : '连接'}
            </button>
          </div>
        </>
      );
    }
    if (selectedDomain === 'ir') {
      const hasAny = irItems.length > 0 || irBoardItems.length > 0;
      return (
        <>
          <div style={{ display: 'flex', gap: 4, padding: '2px 0 6px', alignItems: 'center' }}>
            <button
              type="button"
              data-testid="ir-sidebar-detect-board"
              onClick={() => void loadIrBoards({ force: true, probe: true })}
              disabled={irBoardProbing}
              title="向 USB 串口写入探测帧，识别能回 0xF1 的红外小板（显式操作才会探测）"
              style={{ ...miniBtnStyle, opacity: irBoardProbing ? 0.6 : 1 }}
            >
              {irBoardProbing ? '检测中…' : '检测红外小板'}
            </button>
          </div>
          {!hasAny && (
            <div data-testid="domain-empty-ir" style={emptyLineStyle}>
              <span>{irBoardProbing ? '正在检测红外小板…' : '未发现 IR 设备（自动检测中，插入小板后会自动识别）'}</span>
            </div>
          )}
          {irItems.map(dev => (
            <button
              key={dev.id}
              type="button"
              data-discovery-item={`ir:${dev.id}`}
              onClick={() => onOpenIrDevice(dev)}
              style={panelRowStyle}
              title={`${dev.name} · ${dev.connectionType}`}
            >
              <RowIcon icon="tv" badge="ir" />
              <span style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 1 }}>
                <span style={{ fontSize: 12, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{dev.name}</span>
                <span style={{ fontSize: 10.5, color: 'var(--text-tertiary, #7C818C)' }}>{dev.connectionType}</span>
              </span>
            </button>
          ))}
          {irBoardItems.map(b => (
            <button
              key={`board-${b.path}`}
              type="button"
              data-discovery-item={`ir-board:${b.path}`}
              onClick={() => onOpenIrBoard?.(b.path)}
              style={panelRowStyle}
              title={`红外小板 · ${b.path}`}
            >
              <RowIcon icon="tv" badge="ir" />
              <span style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 1 }}>
                <span style={{ fontSize: 12, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>红外小板</span>
                <span className="mono" style={{ fontSize: 10.5, color: 'var(--text-tertiary, #7C818C)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{b.path}</span>
              </span>
            </button>
          ))}
        </>
      );
    }
    if (selectedDomain === 'device') {
      return (
        <>
          {lanDevices.length === 0 ? (
            <div data-testid="domain-empty-device" style={emptyLineStyle}>
              <span>未发现设备</span>
            </div>
          ) : lanDevices.map(dev => {
            const trusted = deviceCtx.trustedHosts.some(h => String(h).toLowerCase() === String(dev.host || '').toLowerCase());
            return (
              <div key={dev.key} data-discovery-item={`device:${dev.key}`} style={{ ...panelRowStyle, cursor: 'default' }}>
                <RowIcon icon="monitor" badge="device" />
                <span style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 1 }}>
                  <span style={{ fontSize: 12, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{dev.name || dev.host}</span>
                  <span className="mono" style={{ fontSize: 10.5, color: 'var(--text-tertiary, #7C818C)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{dev.host}:{dev.port}</span>
                </span>
                {trusted && <ShieldCheck size={11} style={{ color: 'var(--success, #5BC98B)', flexShrink: 0 }} />}
                <button type="button" data-testid={`device-open-${dev.key}`} onClick={() => { onOpenDevicePage?.(); void deviceCtx.connect(dev); }} style={miniBtnStyle} title="打开设备会话">打开</button>
              </div>
            );
          })}
        </>
      );
    }
    return null;
  };

  // ── Private tools fold (collapsed by default) ─────────────────────────────
  const renderPrivateTools = () => {
    if (selectedDomain === 'serial') {
      const open = !!foldOpen['serial-presets'];
      return (
        <>
          <FoldHeader id="serial-presets" label="预设指令" open={open} onToggle={() => toggleFold('serial-presets')} />
          {open && (
            <div style={{ padding: '4px 12px 8px' }} data-testid="serial-presets-panel">
              <SerialPresetBar connId={activeSerialConnId} active={!!activeSerialConnId} layout="panel" />
              {!activeSerialConnId && (
                <div style={{ fontSize: 10.5, color: 'var(--text-tertiary, #7C818C)', marginTop: 4 }}>打开串口会话后可发送</div>
              )}
            </div>
          )}
        </>
      );
    }
    if (selectedDomain === 'android') {
      const open = !!foldOpen['android-quickkeys'];
      return (
        <>
          <FoldHeader id="android-quickkeys" label="端口转发 / 遥控键" open={open} onToggle={() => toggleFold('android-quickkeys')} />
          {open && (
            <div style={{ padding: '4px 12px 8px' }} data-testid="android-quickkeys-panel">
              {activeAndroidTab?.deviceId ? (
                <QuickKeys deviceId={activeAndroidTab.deviceId} execAdb={androidExecAdb} compact />
              ) : (
                <div style={{ fontSize: 10.5, color: 'var(--text-tertiary, #7C818C)' }}>连接设备后可用</div>
              )}
            </div>
          )}
        </>
      );
    }
    if (selectedDomain === 'tailnet') {
      const open = !!foldOpen['tailnet-manual'];
      return (
        <>
          <FoldHeader id="tailnet-manual" label="配对与手动添加" open={open} onToggle={() => toggleFold('tailnet-manual')} />
          {open && (
            <div style={{ padding: '4px 12px 8px', display: 'flex', flexDirection: 'column', gap: 6 }} data-testid="tailnet-tools-panel">
              <div style={{ fontSize: 10.5, color: 'var(--text-tertiary, #7C818C)', lineHeight: 1.5 }}>
                配对策略：{netConfig?.requirePaired === false ? '允许未配对' : '需显式配对'}；仅读取本机 tailscale status。
              </div>
              <button type="button" data-testid="tailnet-tools-manage" onClick={onOpenNetSerialPage} style={miniBtnStyle}>管理 / 手动添加…</button>
            </div>
          )}
        </>
      );
    }
    if (selectedDomain === 'device') {
      const open = !!foldOpen['device-trust'];
      return (
        <>
          <FoldHeader id="device-trust" label="信任与 Token" open={open} onToggle={() => toggleFold('device-trust')} />
          {open && (
            <div style={{ padding: '4px 12px 8px', display: 'flex', flexDirection: 'column', gap: 6 }} data-testid="device-tools-panel">
              <div style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
                <input
                  value={trustHost}
                  onChange={(e) => setTrustHost(e.target.value)}
                  placeholder="主机 IP"
                  aria-label="信任设备主机"
                  style={panelInputStyle}
                />
                <input
                  value={trustPort}
                  onChange={(e) => setTrustPort(e.target.value)}
                  placeholder="9400"
                  aria-label="设备端口"
                  style={{ ...panelInputStyle, width: 52, flex: '0 0 52px' }}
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
              <input
                type="password"
                value={deviceCtx.token}
                onChange={(e) => deviceCtx.setToken(e.target.value)}
                placeholder="agent token（留空使用已保存）"
                aria-label="设备 Token"
                style={panelInputStyle}
              />
              <div style={{ fontSize: 10, color: 'var(--text-tertiary, #7C818C)', lineHeight: 1.5 }}>
                Token 仅本次会话内存 / 系统密钥库保存；不写入配置与日志。
              </div>
            </div>
          )}
        </>
      );
    }
    if (selectedDomain === 'ir') {
      const open = !!foldOpen['ir-quick'];
      return (
        <>
          <FoldHeader id="ir-quick" label="当前设备命令 / 序列" open={open} onToggle={() => toggleFold('ir-quick')} />
          {open && (
            <div style={{ padding: '4px 12px 8px', display: 'flex', flexDirection: 'column', gap: 6 }} data-testid="ir-tools-panel">
              {!irDevice ? (
                <div style={{ fontSize: 10.5, color: 'var(--text-tertiary, #7C818C)' }}>打开 IR 设备后可用</div>
              ) : (
                <>
                  <div style={{ fontSize: 10.5, color: 'var(--text-secondary, #A6AAB3)' }}>当前设备：{irDevice.name}</div>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 4 }}>
                    {irCommands.slice(0, 8).map(cmd => (
                      <button
                        key={cmd.id}
                        type="button"
                        data-ir-quick={cmd.id}
                        disabled={irSending}
                        onClick={() => void sendIrCommand(cmd, irDevice)}
                        title={cmd.description || cmd.pattern || ''}
                        style={chipStyle}
                      >
                        {cmd.name}
                      </button>
                    ))}
                    {irSequences.slice(0, 4).map(seq => (
                      <button
                        key={seq.id}
                        type="button"
                        data-ir-seq={seq.id}
                        disabled={irSending}
                        onClick={() => void sendIrSequence(seq, irDevice)}
                        title={`序列 · ${seq.steps.length} 步`}
                        style={{ ...chipStyle, borderStyle: 'dashed' }}
                      >
                        ▶ {seq.name}
                      </button>
                    ))}
                    {irCommands.length === 0 && irSequences.length === 0 && (
                      <span style={{ fontSize: 10.5, color: 'var(--text-tertiary, #7C818C)' }}>该设备暂无命令</span>
                    )}
                  </div>
                  {irStatus && <div style={{ fontSize: 10, color: 'var(--text-tertiary, #7C818C)' }}>{irStatus}</div>}
                  <div style={{ display: 'flex', gap: 4 }}>
                    <button type="button" data-testid="ir-tools-open-remote" onClick={onOpenIrPage} style={miniBtnStyle}>遥控器…</button>
                    <button type="button" data-testid="ir-tools-open-library" onClick={onOpenIrLibrary} style={miniBtnStyle}>指令库…</button>
                  </div>
                </>
              )}
            </div>
          )}
        </>
      );
    }
    if (selectedDomain === 'ftp') {
      const open = !!foldOpen['ftp-transfer'];
      return (
        <>
          <FoldHeader id="ftp-transfer" label="传输队列" open={open} onToggle={() => toggleFold('ftp-transfer')} />
          {open && (
            <div style={{ padding: '4px 12px 8px', display: 'flex', flexDirection: 'column', gap: 6 }} data-testid="ftp-tools-panel">
              <div style={{ fontSize: 10.5, color: 'var(--text-tertiary, #7C818C)' }}>
                {activeTransfers.length > 0 ? `进行中 ${activeTransfers.length} 个传输` : '暂无进行中的传输'}
              </div>
              <button type="button" data-testid="ftp-tools-open-queue" onClick={onOpenFtpPage} style={miniBtnStyle}>打开传输队列…</button>
            </div>
          )}
        </>
      );
    }
    return null;
  };

  const fold = renderPrivateTools();
  const hasFold = fold !== null && fold !== undefined && selectedDomain !== 'terminal';

  // ── Rail (level 1): fixed 48px icon rail + collapsible 128px label column ─
  // The icon rail is a fixed anchor (identical geometry in expanded/icons);
  // only the label column (128px) and the detail panel (240px) reveal/hide.
  const rail = (
    <div
      data-testid="domain-rail"
      role="navigation"
      aria-label="功能域"
      style={{
        width: expanded ? 176 : 48,
        minWidth: 0,
        flexShrink: 0,
        display: 'flex',
        flexDirection: 'row',
        alignItems: 'stretch',
        backgroundColor: 'var(--bg-secondary, #131418)',
        overflow: 'hidden',
        boxSizing: 'border-box',
        minHeight: 0,
        transition: animate ? 'width 180ms cubic-bezier(0.2, 0, 0, 1)' : 'none',
      }}
    >
      <div
        data-testid="domain-icon-rail"
        style={{
          width: 48,
          minWidth: 48,
          maxWidth: 48,
          flexShrink: 0,
          display: 'flex',
          flexDirection: 'column',
          alignItems: 'center',
          padding: '8px 6px',
          gap: 4,
          boxSizing: 'border-box',
          minHeight: 0,
          overflowY: 'auto',
        }}
      >
        {DOMAINS.map((d) => {
          const Icon = RAIL_ICONS[d.icon] || Terminal;
          const active = !homeOverview && d.id === selectedDomain;
          const showTip = !expanded && (hoveredDomain ? hoveredDomain === d.id : focusedDomain === d.id);
          return (
            <button
              key={d.id}
              type="button"
              data-testid={`domain-rail-${d.id}`}
              data-domain-id={d.id}
              data-active={active ? 'true' : 'false'}
              aria-label={d.label}
              aria-current={active ? 'page' : undefined}
              onClick={() => onSelectDomain(d.id)}
              onMouseEnter={() => setHoveredDomain(d.id)}
              onMouseLeave={() => setHoveredDomain(cur => (cur === d.id ? null : cur))}
              onFocus={() => setFocusedDomain(d.id)}
              onBlur={() => setFocusedDomain(cur => (cur === d.id ? null : cur))}
              style={{
                position: 'relative',
                width: 36,
                height: 36,
                padding: 0,
                borderRadius: 8,
                border: 'none',
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                cursor: 'pointer',
                flexShrink: 0,
                backgroundColor: active ? 'var(--primary-subtle, #7FA8FF1F)' : 'transparent',
                color: active ? 'var(--primary, #7FA8FF)' : 'var(--text-secondary, #A6AAB3)',
                boxShadow: active ? 'inset 2px 0 0 var(--primary, #7FA8FF)' : 'none',
              }}
            >
              <Icon size={18} />
              {showTip && (
                <span
                  role="tooltip"
                  data-testid="domain-rail-tip"
                  style={{
                    position: 'absolute',
                    left: 44,
                    top: '50%',
                    transform: 'translateY(-50%)',
                    padding: '4px 8px',
                    borderRadius: 6,
                    border: '1px solid var(--border-strong, #333843)',
                    backgroundColor: 'var(--bg-elevated, #1D2026)',
                    color: 'var(--text, #ECEDEF)',
                    fontSize: 11.5,
                    whiteSpace: 'nowrap',
                    boxShadow: 'var(--shadow-md)',
                    zIndex: 20,
                    pointerEvents: 'none',
                  }}
                >
                  {d.label}
                </span>
              )}
            </button>
          );
        })}
      </div>
      <div
        data-testid="domain-labels"
        aria-hidden={expanded ? undefined : 'true'}
        style={{
          width: 128,
          minWidth: 128,
          maxWidth: 128,
          flexShrink: 0,
          padding: '8px 8px 8px 4px',
          display: 'flex',
          flexDirection: 'column',
          gap: 4,
          boxSizing: 'border-box',
          minHeight: 0,
          overflow: 'hidden',
          opacity: expanded ? 1 : 0,
          transition: animate ? `opacity 120ms ease ${expanded ? '40ms' : '0ms'}` : 'none',
        }}
      >
        {DOMAINS.map((d) => {
          const active = !homeOverview && d.id === selectedDomain;
          return (
            <div
              key={d.id}
              data-domain-label={d.id}
              style={{
                height: 36,
                flexShrink: 0,
                display: 'flex',
                alignItems: 'center',
                padding: '0 8px',
                boxSizing: 'border-box',
                borderRadius: 8,
                fontSize: 12.5,
                fontWeight: active ? 500 : 400,
                color: active ? 'var(--primary, #7FA8FF)' : 'var(--text-secondary, #A6AAB3)',
              }}
            >
              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{d.label}</span>
            </div>
          );
        })}
      </div>
    </div>
  );

  // ── Detail panel (level 2) ────────────────────────────────────────────────
  const DomainIcon = RAIL_ICONS[domainDef.icon] || Terminal;
  const showRefresh = domainDef.hasDiscovery;
  const headerAction = showRefresh ? (
    <button
      type="button"
      data-testid={`discovery-refresh-${selectedDomain}`}
      aria-label={domainDef.refreshLabel}
      title={domainDef.refreshLabel}
      onClick={() => {
        if (selectedDomain === 'serial') onRefreshSerial();
        else if (selectedDomain === 'tailnet') void netRunDiscover();
        else if (selectedDomain === 'android') void androidRefreshDevices();
        // 显式点刷新等同于「检测红外小板」：强制重新枚举并探测（主进程会避开占用中的串口）。
        else if (selectedDomain === 'ir') { onRefreshIr(); void loadIrBoards({ force: true, probe: true }); }
        else if (selectedDomain === 'device') void deviceCtx.refreshDiscovery();
      }}
      disabled={(selectedDomain === 'tailnet' && netDiscovering) || (selectedDomain === 'android' && androidScanning)}
      style={refreshBtnStyle}
    >
      {(selectedDomain === 'tailnet' && netDiscovering) || (selectedDomain === 'android' && androidScanning)
        ? <Loader size={12} />
        : <RefreshCw size={12} />}
    </button>
  ) : (
    <button
      type="button"
      data-testid={selectedDomain === 'ftp' ? 'domain-new-ftp' : 'domain-new-connection'}
      aria-label={selectedDomain === 'ftp' ? '新建 FTP 连接' : selectedDomain === 'ssh' ? '新建 SSH 连接' : selectedDomain === 'terminal' ? '新建终端连接' : selectedDomain === 'websocket' ? '新建 WebSocket 连接' : '新建连接'}
      title={selectedDomain === 'ftp' ? '新建 FTP 连接' : selectedDomain === 'ssh' ? '新建 SSH 连接' : selectedDomain === 'terminal' ? '新建终端连接' : selectedDomain === 'websocket' ? '新建 WebSocket 连接' : '新建连接'}
      onClick={() => {
        if (selectedDomain === 'ftp') onNewFtp?.();
        else if (selectedDomain === 'ssh' && onNewSsh) onNewSsh();
        else if (selectedDomain === 'websocket' && onNewWebsocket) onNewWebsocket();
        else onNewConnection();
      }}
      style={headerAddBtnStyle}
    >
      <Plus size={14} />
    </button>
  );

  const panel = panelMounted ? (
    <div
      data-testid="domain-panel"
      data-domain-panel={homeOverview ? undefined : selectedDomain}
      data-home-overview={homeOverview ? '1' : undefined}
      aria-hidden={panelShown ? undefined : 'true'}
      style={{
        width: panelShown ? 240 : 0,
        minWidth: 0,
        maxWidth: 240,
        flexShrink: 0,
        display: 'flex',
        flexDirection: 'column',
        backgroundColor: 'var(--bg-secondary, #131418)',
        boxSizing: 'border-box',
        minHeight: 0,
        overflow: 'hidden',
        opacity: panelShown ? 1 : 0,
        transition: animate ? 'width 180ms cubic-bezier(0.2, 0, 0, 1), opacity 120ms ease' : 'none',
      }}
    >
      <div
        data-testid="domain-panel-inner"
        style={{
          width: 240,
          minWidth: 240,
          maxWidth: 240,
          flexShrink: 0,
          display: 'flex',
          flexDirection: 'column',
          height: '100%',
          minHeight: 0,
          overflow: 'hidden',
        }}
      >
      {homeOverview ? (
        <>
          <div
            data-testid="domain-panel-header"
            style={{
              height: 44, minHeight: 44, padding: '0 12px', display: 'flex', alignItems: 'center', gap: 8,
              borderBottom: '1px solid var(--border, #262A33)', flexShrink: 0, fontSize: 13, fontWeight: 600,
              color: 'var(--text, #ECEDEF)',
            }}
          >
            <FolderOpen size={16} style={{ flexShrink: 0 }} />
            <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>连接库</span>
          </div>
          <div style={{ padding: '8px 12px 4px' }}>
            <input
              type="search"
              data-testid="omni-domain-search"
              aria-label="搜索连接"
              placeholder="搜索连接 / 主机 / 端口…"
              value={panelQuery}
              onChange={e => setPanelQuery(e.target.value)}
              style={{ ...panelInputStyle, width: '100%', boxSizing: 'border-box' }}
            />
          </div>
          {panelQ ? (
            <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', paddingBottom: 8 }}>
              <PanelSection id="home-search" title="匹配连接" count={homeMatches.length}>
                {homeMatches.length === 0 ? (
                  <div style={emptyLineStyle}>无匹配连接</div>
                ) : homeMatches.map(conn => (
                  <button
                    key={conn.id}
                    type="button"
                    data-testid={`home-search-item-${conn.id}`}
                    onClick={() => onOpenConnection(conn)}
                    style={panelRowStyle}
                  >
                    <RowIcon icon={connectionIconKey(conn.type)} badge={connectionBadgeKey(conn.type)} />
                    <span style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 1 }}>
                      <span style={{ fontSize: 12, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{conn.name || conn.id}</span>
                      <span className="mono" style={{ fontSize: 10.5, color: 'var(--text-tertiary, #7C818C)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{connectionEndpoint(conn)}</span>
                    </span>
                  </button>
                ))}
              </PanelSection>
            </div>
          ) : (
            <div style={{ padding: '10px 12px', display: 'flex', flexDirection: 'column', gap: 8, fontSize: 11.5, color: 'var(--text-tertiary, #7C818C)', lineHeight: 1.55 }}>
              <div>从左侧选择功能域，或新建连接。</div>
              <div>{connections.length} 个已保存连接 · {sessions.length} 个会话</div>
            </div>
          )}
        </>
      ) : (
      <>
      {/* Domain header */}
      <div
        data-testid="domain-panel-header"
        style={{
          height: 44,
          minHeight: 44,
          padding: '0 12px',
          display: 'flex',
          alignItems: 'center',
          gap: 8,
          borderBottom: '1px solid var(--border, #262A33)',
          flexShrink: 0,
          fontSize: 13,
          fontWeight: 600,
          color: 'var(--text, #ECEDEF)',
        }}
      >
        <DomainIcon size={16} style={{ flexShrink: 0 }} />
        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{domainDef.label}</span>
        <span style={{ marginLeft: 'auto', display: 'inline-flex', alignItems: 'center', gap: 2 }}>{headerAction}</span>
      </div>
      <div style={{ padding: '8px 12px 4px', flexShrink: 0 }}>
        <input
          type="search"
          data-testid="omni-domain-search"
          aria-label="搜索当前域"
          placeholder="搜索当前域连接…"
          value={panelQuery}
          onChange={e => setPanelQuery(e.target.value)}
          style={{ ...panelInputStyle, width: '100%', boxSizing: 'border-box' }}
        />
      </div>

      {/* Sections (max 3) */}
      <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', paddingBottom: 8 }}>
        {domainDef.hasDiscovery && (
          <PanelSection
            id="discovery"
            title="自动发现"
            count={
              selectedDomain === 'serial' ? serialItems.length
                : selectedDomain === 'tailnet' ? pairedPeers.length + discoveredPeers.length
                  : selectedDomain === 'android' ? androidDevices.length
                    : selectedDomain === 'ir' ? irItems.length + irBoardItems.length
                      : lanDevices.length
            }
          >
            {renderDiscovery()}
          </PanelSection>
        )}

        <PanelSection id="saved" title="已保存 / 最近" count={visibleSavedRows.length}>
          {visibleSavedRows.length === 0 ? (
            <div style={emptyLineStyle}>{panelQ ? '无匹配连接' : '暂无已保存'}</div>
          ) : (
            visibleSavedRows.map(row => renderConnectionRow(row, 'saved'))
          )}
        </PanelSection>

        {visibleExtraSessions.length > 0 && (
          <PanelSection id="active-sessions" title="本次会话" count={visibleExtraSessions.length}>
            {visibleExtraSessions.map(renderSessionRow)}
          </PanelSection>
        )}

        {selectedDomain === 'terminal' && (
          <PanelSection id="local-shell" title="本地 Shell">
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, padding: '4px 12px 8px' }}>
              {shellOptions.map(opt => (
                <button
                  key={opt.id}
                  type="button"
                  data-testid={`local-shell-${opt.id}`}
                  onClick={() => onOpenLocalShell?.(opt)}
                  style={miniBtnStyle}
                  title={`一键打开 ${opt.label}`}
                >
                  <Terminal size={11} style={{ verticalAlign: 'middle', marginRight: 4 }} />
                  {opt.label}
                </button>
              ))}
            </div>
          </PanelSection>
        )}

        {hasFold && (
          <div data-domain-section="tools" style={{ borderTop: '1px solid var(--border-light, #1C1F26)', marginTop: 6, paddingTop: 2 }}>
            {fold}
          </div>
        )}
      </div>
      </>
      )}
      </div>
    </div>
  ) : null;

  return (
    <aside
      id="library-sidebar"
      data-testid="library-sidebar"
      data-sidebar-mode={mode}
      data-domain={selectedDomain}
      style={{
        display: 'flex',
        flexDirection: 'row',
        flexShrink: 0,
        minHeight: 0,
        height: '100%',
        width: expanded ? 416 : 48,
        boxSizing: 'border-box',
        borderRight: '1px solid var(--border, #262A33)',
        overflow: 'hidden',
        transition: animate ? 'width 180ms cubic-bezier(0.2, 0, 0, 1)' : 'none',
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
      {rail}
      {panel}
    </aside>
  );
}

function FoldHeader({ id, label, open, onToggle }: { id: string; label: string; open: boolean; onToggle: () => void }) {
  return (
    <button
      type="button"
      data-testid={`domain-fold-${id}`}
      aria-expanded={open ? 'true' : 'false'}
      onClick={onToggle}
      style={{
        width: '100%',
        minHeight: 28,
        padding: '4px 12px',
        boxSizing: 'border-box',
        border: 'none',
        background: 'transparent',
        display: 'flex',
        alignItems: 'center',
        gap: 5,
        fontSize: 11,
        color: 'var(--text-tertiary, #7C818C)',
        cursor: 'pointer',
        textAlign: 'left',
      }}
    >
      <span style={{ display: 'inline-flex', alignItems: 'center', flexShrink: 0 }}>
        {open ? <ChevronDown size={12} /> : <ChevronRight size={12} />}
      </span>
      <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{label}</span>
    </button>
  );
}

const headerAddBtnStyle: React.CSSProperties = { width: 28, height: 28, padding: 0, borderRadius: 6, border: '1px solid var(--border, #262A33)', background: 'var(--surface, #17191E)', color: 'var(--text-secondary, #A6AAB3)', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', cursor: 'pointer' };

const refreshBtnStyle: React.CSSProperties = {
  width: 28, height: 28, padding: 0, border: 'none', borderRadius: 6, background: 'transparent',
  color: 'var(--text-tertiary, #7C818C)', display: 'inline-flex', alignItems: 'center',
  justifyContent: 'center', cursor: 'pointer', flexShrink: 0,
};

const inlineRefreshStyle: React.CSSProperties = {
  width: 28,
  height: 28,
  padding: 0,
  border: 'none',
  borderRadius: 6,
  background: 'transparent',
  color: 'var(--text-tertiary, #7C818C)',
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  cursor: 'pointer',
  flexShrink: 0,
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
  display: 'inline-flex',
  alignItems: 'center',
  gap: 4,
};

const chipStyle: React.CSSProperties = {
  height: 24,
  padding: '0 8px',
  borderRadius: 6,
  border: '1px solid var(--border, #262A33)',
  backgroundColor: 'var(--surface, #17191E)',
  color: 'var(--text, #ECEDEF)',
  fontSize: 11,
  cursor: 'pointer',
  fontFamily: 'var(--font-mono, monospace)',
};

const emptyLineStyle: React.CSSProperties = {
  padding: '4px 14px 8px',
  fontSize: 11,
  color: 'var(--text-tertiary, #7C818C)',
  display: 'flex',
  alignItems: 'center',
  gap: 6,
  minHeight: 28,
};

const panelErrorStyle: React.CSSProperties = {
  margin: '4px 12px 2px',
  padding: '6px 8px',
  borderRadius: 6,
  border: '1px solid var(--error, #E5646A)',
  backgroundColor: 'rgba(229, 100, 106, 0.12)',
  color: 'var(--error, #E5646A)',
  fontSize: 11,
  lineHeight: 1.4,
  wordBreak: 'break-word',
};

const linkRowStyle: React.CSSProperties = {
  width: 'calc(100% - 16px)',
  minHeight: 28,
  margin: '2px 8px 4px',
  padding: '0 6px',
  boxSizing: 'border-box',
  display: 'flex',
  alignItems: 'center',
  border: 'none',
  background: 'transparent',
  color: 'var(--primary, #7FA8FF)',
  fontSize: 11,
  textAlign: 'left',
  cursor: 'pointer',
};

const panelInputStyle: React.CSSProperties = {
  flex: 1,
  minWidth: 0,
  height: 28,
  padding: '0 6px',
  fontSize: 11,
  borderRadius: 6,
  border: '1px solid var(--input-border, #2A2F39)',
  backgroundColor: 'var(--input, #121418)',
  color: 'var(--text, #ECEDEF)',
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
