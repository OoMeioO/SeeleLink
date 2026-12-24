/**
 * PaneHeader — 34px pane header for Omni session panes (N2)
 *
 * 协议徽标 20px + 名称 + 端点 mono + 状态 chip + 右侧工具（跟随文件 / 分屏 /
 * 检查器 / 关闭）。Tailnet 串口的连接状态/重试/错误与重连按钮并入这里
 * （完整状态日志与自动重连开关在 Inspector 内嵌的 NetSerialStatusBar）。
 */
import React, { useEffect, useMemo, useState } from 'react';
import {
  Monitor, Cable, Network, Smartphone, Folder, Tv, HardDrive, Globe,
  Columns, PanelRight, X, RotateCcw, Power, Plug, Loader, AlertTriangle, MoreHorizontal,
  type LucideIcon,
} from 'lucide-react';
import type { WorkSession } from '../store/workspaceStore';
import { useNetSerialStore } from '../store/netSerialStore';
import {
  connectNetSerialSession,
  disconnectNetSerialSession,
  reconnectNetSerialSession,
} from '../netSerialClient';
import { buildNetSerialPaneSummary } from './netSerialSessionModel';
import type { SessionPaneModel } from './sessionAreaModel';

const ICONS: Record<string, LucideIcon> = {
  terminal: Monitor,
  cable: Cable,
  network: Network,
  folder: Folder,
  globe: Globe,
  smartphone: Smartphone,
  tv: Tv,
  monitor: HardDrive,
};

export interface PaneHeaderProps {
  pane: SessionPaneModel;
  session?: WorkSession | null;
  active?: boolean;
  splitActive?: boolean;
  inspectorOpen?: boolean;
  followEnabled?: boolean;
  onActivate?: () => void;
  onClose?: () => void;
  onToggleSplit?: () => void;
  onToggleInspector?: () => void;
  onToggleFollow?: () => void;
  onDisconnect?: () => void;
  onReconnect?: () => void;
  /** v4.3 light entry: IR session "更多" → IR 指令库 (Settings → 工具). */
  onOpenIrLibrary?: () => void;
}

const iconBtnStyle: React.CSSProperties = {
  width: 28,
  height: 28,
  padding: 0,
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  borderRadius: 5,
  border: 'none',
  background: 'transparent',
  color: 'var(--text-tertiary, #7C818C)',
  cursor: 'pointer',
  flexShrink: 0,
};

function dotClassForStatus(status: string): string {
  if (status === 'connected') return 'status-dot status-dot--ok';
  if (status === 'connecting' || status === 'reconnecting') return 'status-dot status-dot--warn';
  if (status === 'error') return 'status-dot status-dot--err';
  return 'status-dot status-dot--idle';
}

function toneColor(tone: string): string {
  switch (tone) {
    case 'success': return 'var(--success, #5BC98B)';
    case 'info': return 'var(--primary, #7FA8FF)';
    case 'warning': return 'var(--warning, #E0A458)';
    case 'error': return 'var(--error, #E5646A)';
    default: return 'var(--text-tertiary, #7C818C)';
  }
}

export function PaneHeader({
  pane,
  session,
  active,
  splitActive,
  inspectorOpen,
  followEnabled,
  onActivate,
  onClose,
  onToggleSplit,
  onToggleInspector,
  onToggleFollow,
  onDisconnect,
  onReconnect,
  onOpenIrLibrary,
}: PaneHeaderProps) {
  const Icon = ICONS[pane.icon] || Monitor;
  const isNetSerial = pane.kind === 'netserial';

  // Tailnet serial live status (hooks are unconditional; selectors no-op for other kinds)
  const netStatus = useNetSerialStore(s => (isNetSerial ? s.statuses[pane.connId] : undefined));
  const netStatusAt = useNetSerialStore(s => (isNetSerial ? s.statusAt[pane.connId] : 0)) || 0;
  const netToken = useNetSerialStore(s => (isNetSerial ? s.tokens[pane.connId] : '')) || '';
  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState(() => Date.now());

  const netSummary = useMemo(() => (isNetSerial
    ? buildNetSerialPaneSummary({
        conn: session?.conn || null,
        status: netStatus || null,
        statusAt: netStatusAt,
        token: netToken,
        now,
      })
    : null), [isNetSerial, session?.conn, netStatus, netStatusAt, netToken, now]);

  useEffect(() => {
    if (!netSummary?.waitingRetry) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(timer);
  }, [netSummary?.waitingRetry]);

  const doConnect = async () => {
    if (busy || !session?.conn) return;
    setBusy(true);
    try { await connectNetSerialSession(pane.connId, session.conn); } finally { setBusy(false); }
  };
  const doDisconnect = async () => {
    if (busy) return;
    setBusy(true);
    try { await disconnectNetSerialSession(pane.connId); } finally { setBusy(false); }
  };
  const doReconnect = async () => {
    if (busy) return;
    setBusy(true);
    try { await reconnectNetSerialSession(pane.connId, session?.conn || null); } finally { setBusy(false); }
  };

  const statusLabel = netSummary ? netSummary.stateLabel : pane.statusLabel;
  const statusTone = netSummary ? netSummary.tone : (pane.status === 'connected' ? 'success' : (pane.status === 'connecting' || pane.status === 'reconnecting') ? 'warning' : pane.status === 'error' ? 'error' : 'idle');
  const statusColor = toneColor(statusTone);
  const errorHint = netSummary?.errorHint || '';

  return (
    <div
      data-testid="pane-header"
      data-pane-key={pane.key}
      data-pane-active={active || pane.active ? 'true' : 'false'}
      onClick={onActivate}
      style={{
        height: 34,
        minHeight: 34,
        display: 'flex',
        alignItems: 'center',
        gap: 8,
        padding: '0 10px',
        backgroundColor: 'var(--bg-secondary, #131418)',
        borderBottom: '1px solid var(--border, #262A33)',
        borderLeft: active || pane.active ? '2px solid var(--primary, #7FA8FF)' : '2px solid transparent',
        boxSizing: 'border-box',
        minWidth: 0,
        flexShrink: 0,
        cursor: 'pointer',
      }}
    >
      <span
        className={`pbadge pbadge--${pane.badge}`}
        style={{ width: 20, height: 20, borderRadius: 5, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}
      >
        <Icon size={12} />
      </span>
      <span style={{
        fontSize: 12.5,
        fontWeight: 500,
        color: 'var(--text, #ECEDEF)',
        maxWidth: 180,
        overflow: 'hidden',
        textOverflow: 'ellipsis',
        whiteSpace: 'nowrap',
        flexShrink: 0,
      }} title={pane.title}>
        {pane.title}
      </span>
      {pane.endpoint && (
        <span className="mono" style={{
          fontSize: 10.5,
          color: 'var(--text-tertiary, #7C818C)',
          overflow: 'hidden',
          textOverflow: 'ellipsis',
          whiteSpace: 'nowrap',
          minWidth: 0,
          flex: 1,
        }} title={pane.endpoint}>
          {pane.endpoint}
        </span>
      )}
      <span style={{ flex: pane.endpoint ? 0 : 1 }} />

      {/* Status chip */}
      <span
        data-pane-status={netSummary ? netSummary.state : pane.status}
        title={netSummary?.retryText || statusLabel}
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          gap: 4,
          height: 20,
          padding: '0 7px',
          borderRadius: 999,
          border: `1px solid ${statusColor}66`,
          backgroundColor: `color-mix(in srgb, ${statusColor} 12%, transparent)`,
          color: statusColor,
          fontSize: 10.5,
          whiteSpace: 'nowrap',
          flexShrink: 0,
        }}
      >
        <span className={dotClassForStatus(netSummary ? (netSummary.state === 'ready' ? 'connected' : netSummary.state === 'error' ? 'error' : netSummary.state === 'connecting' || netSummary.state === 'reconnecting' ? 'reconnecting' : 'idle') : pane.status)} />
        {statusLabel}
        {netSummary?.waitingRetry && (
          <span style={{ opacity: 0.85 }}>· {netSummary.retryAttempt} 次</span>
        )}
      </span>

      {errorHint && (
        <span
          data-testid="pane-error"
          title={errorHint}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 3,
            maxWidth: 150,
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
            fontSize: 10.5,
            color: 'var(--error, #E5646A)',
            flexShrink: 1,
          }}
        >
          <AlertTriangle size={11} /> {errorHint}
        </span>
      )}

      {/* Right tools */}
      {isNetSerial && (
        <>
          {netSummary?.active ? (
            <button
              type="button"
              data-testid="pane-disconnect"
              title="断开连接（不关闭会话）"
              disabled={busy}
              onClick={(e) => { e.stopPropagation(); void doDisconnect(); }}
              style={{ ...iconBtnStyle, color: 'var(--warning, #E0A458)', opacity: busy ? 0.5 : 1 }}
            >
              {busy ? <Loader size={12} /> : <Power size={13} />}
            </button>
          ) : (
            <button
              type="button"
              data-testid="pane-connect"
              title="连接"
              disabled={busy || !netSummary?.canConnect}
              onClick={(e) => { e.stopPropagation(); void doConnect(); }}
              style={{ ...iconBtnStyle, color: 'var(--primary, #7FA8FF)', opacity: busy ? 0.5 : 1 }}
            >
              {busy ? <Loader size={12} /> : <Plug size={13} />}
            </button>
          )}
          <button
            type="button"
            data-testid="pane-reconnect"
            title="断开并用当前参数重新连接"
            disabled={busy || netSummary?.state === 'connecting'}
            onClick={(e) => { e.stopPropagation(); void doReconnect(); }}
            style={{ ...iconBtnStyle, opacity: busy || netSummary?.state === 'connecting' ? 0.45 : 1 }}
          >
            <RotateCcw size={13} />
          </button>
        </>
      )}

      {pane.kind === 'ir' && onOpenIrLibrary && (
        <button
          type="button"
          data-testid="pane-ir-library"
          title="更多：IR 指令库"
          aria-label="IR 指令库"
          onClick={(e) => { e.stopPropagation(); onOpenIrLibrary(); }}
          style={{ ...iconBtnStyle }}
        >
          <MoreHorizontal size={14} />
        </button>
      )}

      {pane.kind === 'ssh' && onToggleFollow && (
        <button
          type="button"
          data-testid="pane-follow"
          aria-pressed={followEnabled ? 'true' : 'false'}
          title={followEnabled ? '关闭文件跟随' : '开启文件跟随'}
          onClick={(e) => { e.stopPropagation(); onToggleFollow(); }}
          style={{ ...iconBtnStyle, color: followEnabled ? 'var(--primary, #7FA8FF)' : 'var(--text-tertiary, #7C818C)' }}
        >
          <Folder size={13} />
        </button>
      )}

      {onToggleSplit && (
        <button
          type="button"
          data-testid="pane-split"
          aria-pressed={splitActive ? 'true' : 'false'}
          title={splitActive ? '关闭分屏（⌘\\）' : '左右分屏（⌘\\）'}
          onClick={(e) => { e.stopPropagation(); onToggleSplit(); }}
          style={{ ...iconBtnStyle, color: splitActive ? 'var(--primary, #7FA8FF)' : 'var(--text-tertiary, #7C818C)' }}
        >
          <Columns size={13} />
        </button>
      )}

      {onToggleInspector && (
        <button
          type="button"
          data-testid="pane-inspector"
          aria-pressed={inspectorOpen ? 'true' : 'false'}
          title="切换检查器（⌘I）"
          onClick={(e) => { e.stopPropagation(); onToggleInspector(); }}
          style={{ ...iconBtnStyle, color: inspectorOpen ? 'var(--primary, #7FA8FF)' : 'var(--text-tertiary, #7C818C)' }}
        >
          <PanelRight size={13} />
        </button>
      )}

      {onClose && (
        <button
          type="button"
          data-testid="pane-close"
          aria-label={`关闭 ${pane.title}`}
          title={`关闭 ${pane.title}`}
          onClick={(e) => { e.stopPropagation(); onClose(); }}
          style={{ ...iconBtnStyle }}
        >
          <X size={13} />
        </button>
      )}
    </div>
  );
}

export default PaneHeader;
