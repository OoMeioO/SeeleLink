/**
 * NetSerialStatusBar — 活动 Tailnet 串口会话顶部状态栏。
 *
 * 显示状态机（idle → connecting → ready → reconnecting → closed/error）、
 * 传输/端点/设备/波特率（8N1）、重连尝试与下次重试倒计时、结构化错误提示、
 * 重连开关与状态日志；提供连接/断开/重连/关闭标签操作。
 */
import React, { useEffect, useRef, useState } from 'react';
import { useTheme } from '../themes';
import {
  Network, Power, Plug, RotateCcw, X, AlertTriangle, Loader, Trash2,
} from 'lucide-react';
import { useNetSerialStore } from '../store/netSerialStore';
import { useWorkspaceStore } from '../store/workspaceStore';
import {
  NET_SERIAL_TRANSPORT_LABELS,
  NET_SERIAL_RECONNECT_NOTE,
  computeRetryRemainingMs,
  describeNetSerialError,
  describeNetSerialState,
  formatNetSerialEndpoint,
  formatRetryDelay,
} from '../netSerialLogic';
import {
  connectNetSerialSession,
  disconnectNetSerialSession,
  reconnectNetSerialSession,
} from '../netSerialClient';
import type { NetSerialSidebarSession } from './NetSerialSidebar';

interface NetSerialStatusBarProps {
  session: NetSerialSidebarSession;
  onClose?: () => void;
  /** Embedded inside Inspector (no outer border/background, no close button). */
  embedded?: boolean;
}

type Tone = 'idle' | 'info' | 'success' | 'warning' | 'error';

const EMPTY_LOGS: never[] = [];

export function NetSerialStatusBar({ session, onClose, embedded = false }: NetSerialStatusBarProps) {
  const { theme } = useTheme();
  const c = theme.colors;

  const status = useNetSerialStore(s => s.statuses[session.connId]);
  const statusAt = useNetSerialStore(s => s.statusAt[session.connId]) || 0;
  const logs = useNetSerialStore(s => s.logs[session.connId]) || EMPTY_LOGS;
  const token = useNetSerialStore(s => s.tokens[session.connId]) || '';
  const clearLogs = useNetSerialStore(s => s.clearLogs);
  const appendLog = useNetSerialStore(s => s.appendLog);
  const updateConn = useWorkspaceStore(s => s.updateConn);

  const [busy, setBusy] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const logRef = useRef<HTMLDivElement>(null);

  const state = status?.state || 'idle';
  const stateDisplay = describeNetSerialState(state);
  const waitingRetry = state === 'reconnecting' && status?.nextRetryMs != null;

  useEffect(() => {
    if (!waitingRetry) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(timer);
  }, [waitingRetry]);

  useEffect(() => {
    const el = logRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [logs.length]);

  const toneColor = (tone: Tone): string => {
    switch (tone) {
      case 'success': return c.success;
      case 'info': return c.primary;
      case 'warning': return c.warning || '#f59e0b';
      case 'error': return c.error;
      default: return c.textTertiary;
    }
  };

  const conn = session.conn;
  const transport = conn?.serialTransport === 'tcp' ? 'tcp' : 'agent';
  const host = conn?.serialHost || conn?.host || status?.host || '';
  const port = conn?.serialTcpPort ?? status?.tcpPort ?? null;
  const endpoint = status?.endpoint || formatNetSerialEndpoint(host, port ?? '');
  const device = (transport === 'agent' && (conn?.serialDevice || status?.device)) || '';
  const baud = status?.baudRate ?? conn?.baudRate ?? '—';
  const reconnectEnabled = conn?.serialReconnect !== false;
  const errHint = status?.lastError ? describeNetSerialError(status.lastError, token ? [token] : []) : '';
  const remainingMs = computeRetryRemainingMs(status?.nextRetryMs, now - statusAt);
  const active = state === 'ready' || state === 'connecting' || state === 'reconnecting';
  const canConnect = state === 'closed' || state === 'error' || state === 'idle';

  const doDisconnect = async () => {
    if (busy) return;
    setBusy(true);
    try { await disconnectNetSerialSession(session.connId); } finally { setBusy(false); }
  };
  const doConnect = async () => {
    if (busy) return;
    setBusy(true);
    try { await connectNetSerialSession(session.connId, conn); } finally { setBusy(false); }
  };
  const doReconnect = async () => {
    if (busy) return;
    setBusy(true);
    try { await reconnectNetSerialSession(session.connId, conn); } finally { setBusy(false); }
  };
  const toggleReconnect = async () => {
    if (busy) return;
    const next = !reconnectEnabled;
    updateConn(session.key, { serialReconnect: next });
    const updated = conn ? { ...conn, serialReconnect: next } : conn;
    if (active) {
      setBusy(true);
      try {
        appendLog(session.connId, 'info', `自动重连已${next ? '开启' : '关闭'}，重新建立连接…`);
        await reconnectNetSerialSession(session.connId, updated);
      } finally {
        setBusy(false);
      }
    } else {
      appendLog(session.connId, 'info', `自动重连已${next ? '开启' : '关闭'}（下次连接生效）`);
    }
  };

  const smallBtn: React.CSSProperties = {
    display: 'inline-flex',
    alignItems: 'center',
    gap: 4,
    padding: '3px 8px',
    fontSize: 11,
    borderRadius: 5,
    border: `1px solid ${c.border}`,
    background: c.bgTertiary,
    color: c.text,
    cursor: 'pointer',
    whiteSpace: 'nowrap',
  };
  const chipStyle = (color?: string): React.CSSProperties => ({
    fontSize: 10,
    padding: '1px 6px',
    borderRadius: 999,
    border: `1px solid ${(color || c.border)}55`,
    color: color || c.textSecondary,
    background: (color || c.textSecondary) + '12',
    whiteSpace: 'nowrap',
  });

  return (
    <div
      data-testid={embedded ? 'net-serial-status-embedded' : 'net-serial-status-bar'}
      style={{
        flexShrink: 0,
        background: embedded ? 'transparent' : c.bgSecondary,
        borderBottom: embedded ? 'none' : `1px solid ${c.border}`,
        padding: embedded ? 0 : '6px 12px',
        display: 'flex',
        flexDirection: 'column',
        gap: 5,
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 7, flexWrap: 'wrap' }}>
        <Network size={13} color={c.primary} />
        <span style={{ fontSize: 12, fontWeight: 600, color: c.text, maxWidth: 200, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={session.title}>
          {session.title}
        </span>
        <span
          style={{
            display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 11,
            color: toneColor(stateDisplay.tone),
            padding: '1px 7px', borderRadius: 999,
            border: `1px solid ${toneColor(stateDisplay.tone)}66`,
            background: toneColor(stateDisplay.tone) + '14',
          }}
        >
          <span style={{ width: 6, height: 6, borderRadius: '50%', background: toneColor(stateDisplay.tone) }} />
          {stateDisplay.label}
        </span>
        <span style={chipStyle(c.primary)}>{NET_SERIAL_TRANSPORT_LABELS[transport]}</span>
        {endpoint && <span style={{ ...chipStyle(), fontFamily: 'Consolas, monospace' }} title="tailnet 端点">{endpoint}</span>}
        {device && <span style={{ ...chipStyle(), fontFamily: 'Consolas, monospace' }} title="远端串口设备">{device}</span>}
        <span style={chipStyle()}>{baud} · 8N1</span>

        {state === 'reconnecting' && (
          <span style={{ ...chipStyle(c.warning || '#f59e0b'), display: 'inline-flex', alignItems: 'center', gap: 4 }}>
            <Loader size={10} style={{ animation: 'spin 1s linear infinite' }} />
            第 {status?.reconnectAttempt || 1} 次重试
            {remainingMs != null ? ` · 下次重试 ${formatRetryDelay(remainingMs)} 后` : ' · 等待重试'}
          </span>
        )}

        <label
          title={`${NET_SERIAL_RECONNECT_NOTE}（切换会重新建立当前连接）`}
          style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 11, color: c.textSecondary, cursor: 'pointer', marginLeft: 4 }}
        >
          <input type="checkbox" checked={reconnectEnabled} onChange={() => { void toggleReconnect(); }} disabled={busy} />
          自动重连
        </label>

        <div style={{ flex: 1 }} />

        {active ? (
          <button type="button" onClick={() => { void doDisconnect(); }} disabled={busy} style={{ ...smallBtn, color: c.warning || '#f59e0b', opacity: busy ? 0.6 : 1 }} title="手动断开（不触发自动重连，标签保留）">
            {busy ? <Loader size={11} /> : <Power size={11} />} 断开
          </button>
        ) : (
          <button type="button" onClick={() => { void doConnect(); }} disabled={busy || !canConnect} style={{ ...smallBtn, color: c.primary, opacity: busy ? 0.6 : 1 }} title="重新连接当前会话">
            {busy ? <Loader size={11} /> : <Plug size={11} />} 连接
          </button>
        )}
        <button type="button" onClick={() => { void doReconnect(); }} disabled={busy || state === 'connecting'} style={{ ...smallBtn, color: c.textSecondary, opacity: busy || state === 'connecting' ? 0.5 : 1 }} title="断开并用当前参数重新连接">
          <RotateCcw size={11} /> 重连
        </button>
        {onClose && (
          <button type="button" onClick={onClose} style={{ ...smallBtn, color: c.textSecondary }} title="关闭会话标签（会断开后端连接）">
            <X size={11} /> 关闭
          </button>
        )}
      </div>

      {errHint && (
        <div
          style={{
            display: 'flex', alignItems: 'flex-start', gap: 6,
            padding: '5px 8px', borderRadius: 5,
            border: `1px solid ${c.error}55`, background: c.error + '14',
            fontSize: 11, lineHeight: 1.5, color: c.text,
          }}
        >
          <AlertTriangle size={12} style={{ color: c.error, marginTop: 2, flexShrink: 0 }} />
          <div style={{ flex: 1, minWidth: 0, wordBreak: 'break-word' }}>
            {errHint}
            {status?.lastError && (
              <span style={{ marginLeft: 6, fontSize: 10, color: c.textTertiary }}>
                {status.lastError.code}
                {status.lastError.retryable ? ' · 可重试' : ' · 不可重试'}
              </span>
            )}
          </div>
        </div>
      )}

      <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 10, color: c.textTertiary }}>
          <span>状态日志 ({logs.length})</span>
          <div style={{ flex: 1 }} />
          {logs.length > 0 && (
            <button
              type="button"
              onClick={() => clearLogs(session.connId)}
              style={{ display: 'inline-flex', alignItems: 'center', gap: 3, background: 'none', border: 'none', color: c.textTertiary, cursor: 'pointer', fontSize: 10, padding: 0 }}
              title="清空当前会话的状态日志"
            >
              <Trash2 size={10} /> 清空
            </button>
          )}
        </div>
        <div
          ref={logRef}
          style={{
            maxHeight: 86,
            overflow: 'auto',
            background: c.bg,
            border: `1px solid ${c.border}`,
            borderRadius: 4,
            padding: '4px 6px',
            fontFamily: 'Consolas, monospace',
            fontSize: 10.5,
            lineHeight: 1.55,
          }}
        >
          {logs.length === 0 ? (
            <div style={{ color: c.textTertiary }}>暂无状态日志</div>
          ) : logs.map(entry => (
            <div key={entry.id} style={{ display: 'flex', gap: 6, wordBreak: 'break-word' }}>
              <span style={{ color: c.textTertiary, flexShrink: 0 }}>{entry.time}</span>
              <span style={{ color: entry.level === 'error' ? c.error : entry.level === 'warn' ? (c.warning || '#f59e0b') : c.textSecondary, flex: 1 }}>
                {entry.text}
              </span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
