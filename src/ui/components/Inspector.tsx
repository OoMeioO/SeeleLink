/**
 * Inspector — right-side collapsible session inspector (N2)
 *
 * Width 304/288, bg-secondary, left border. Capability-driven tabs
 * (详情 / 文件 / 会话日志 / 传输 / 控制 / 发送记录). Tailnet serial status,
 * structured error, reconnect controls and status logs are embedded via
 * NetSerialStatusBar (same logic as the Classic status bar; no standalone
 * top status bar in Omni).
 */
import React, { useEffect, useMemo, useState } from 'react';
import {
  X, Copy, Power, RefreshCw, RotateCcw, Folder, FileText, AlertTriangle,
  Terminal as TerminalIcon, ArrowUp, Play,
} from 'lucide-react';
import { getUiMetrics } from '../platform';
import type {
  SerialConnectionStatus, NetSerialConfig,
} from '../types';
import type { SshFileEntry } from '../electronAPI';
import type { WorkSession } from '../store/workspaceStore';
import type { ConnectionMeta, ConnectionGroup } from '../store/connectionMeta';
import { useTransferStore } from '../store/transferStore';
import { useNetSerialStore } from '../store/netSerialStore';
import { useSessionStatusStore } from '../store/sessionStatusStore';
import { useIrLogStore, type IrLogEntry } from '../store/irLogStore';
import { NetSerialStatusBar } from './NetSerialStatusBar';
import {
  getInspectorTabs,
  buildInspectorDetailRows,
  inspectorStatusSummary,
  type InspectorTabId,
} from './inspectorModel';
import { connectionBadgeKey, connectionIconKey } from '../connectionFormat';

export interface InspectorProps {
  session: WorkSession;
  meta?: Record<string, ConnectionMeta> | null;
  groups?: ConnectionGroup[] | null;
  netSerialStatuses?: Record<string, SerialConnectionStatus | undefined> | null;
  netSerialConfig?: NetSerialConfig | null;
  activeTab?: InspectorTabId;
  onTabChange?: (tab: InspectorTabId) => void;
  onClose?: () => void;
  onDisconnect?: () => void;
  onReconnect?: () => void;
  onCopyEndpoint?: () => void;
  onCopySshCommand?: () => void;
  // SSH path-follow ("文件" tab)
  followEnabled?: boolean;
  followPath?: string;
  followEntries?: SshFileEntry[] | null;
  followError?: string;
  onToggleFollow?: () => void;
  onRefreshFollow?: () => void;
  onFollowUp?: () => void;
  onFollowCd?: (dir: string) => void;
  // Session log ("会话日志" tab)
  logEnabled?: boolean;
  logPath?: string;
  onToggleSessionLog?: () => void;
  onOpenLogFolder?: () => void;
  recentActivity?: Array<{ time: string; text: string }>;
}

const EMPTY_NET_LOGS: never[] = [];
const EMPTY_IR_LOGS: IrLogEntry[] = [];

const smallBtn: React.CSSProperties = {
  height: 28,
  padding: '0 8px',
  display: 'inline-flex',
  alignItems: 'center',
  gap: 5,
  borderRadius: 6,
  border: '1px solid var(--border, #262A33)',
  backgroundColor: 'var(--surface, #17191E)',
  color: 'var(--text, #ECEDEF)',
  fontSize: 11,
  cursor: 'pointer',
  whiteSpace: 'nowrap',
};

const sectionTitle: React.CSSProperties = {
  fontSize: 10.5,
  fontWeight: 600,
  letterSpacing: '0.06em',
  textTransform: 'uppercase',
  color: 'var(--text-tertiary, #7C818C)',
  margin: '12px 0 6px',
};

export function Inspector({
  session,
  meta,
  groups,
  netSerialStatuses,
  netSerialConfig,
  activeTab,
  onTabChange,
  onClose,
  onDisconnect,
  onReconnect,
  onCopyEndpoint,
  onCopySshCommand,
  followEnabled,
  followPath,
  followEntries,
  followError,
  onToggleFollow,
  onRefreshFollow,
  onFollowUp,
  onFollowCd,
  logEnabled,
  logPath,
  onToggleSessionLog,
  onOpenLogFolder,
  recentActivity,
}: InspectorProps) {
  const ui = getUiMetrics(typeof window !== 'undefined' ? window.electronAPI?.platform : '');
  const tabs = useMemo(() => getInspectorTabs(session.kind), [session.kind]);
  const [tab, setTab] = useState<InspectorTabId>(activeTab || 'details');

  useEffect(() => {
    setTab(activeTab || 'details');
  }, [session.key, activeTab]);

  const active: InspectorTabId = tabs.some(t => t.id === tab) ? tab : 'details';

  const netLogs = useNetSerialStore(s => (
    session.kind === 'netserial' ? (s.logs[session.connId] || EMPTY_NET_LOGS) : EMPTY_NET_LOGS
  ));
  const irLogs = useIrLogStore(s => s.logs[session.connId] || EMPTY_IR_LOGS);
  // Select the stable store array reference and filter in useMemo. Returning a
  // fresh array directly from a Zustand v5 selector breaks useSyncExternalStore
  // snapshot caching and triggers "Maximum update depth exceeded" (#185).
  const activeTransfers = useTransferStore(s => s.active);
  const transfers = useMemo(
    () => activeTransfers.filter(t => t.connId === session.connId),
    [activeTransfers, session.connId],
  );

  const sessionStatuses = useSessionStatusStore(s => s.statuses);
  const statusSummary = inspectorStatusSummary(session, netSerialStatuses, sessionStatuses);
  const detailRows = useMemo(() => buildInspectorDetailRows({
    session,
    meta,
    groups,
    netSerialConfig,
    netSerialStatus: session.kind === 'netserial' ? (netSerialStatuses?.[session.connId] || null) : null,
  }), [session, meta, groups, netSerialConfig, netSerialStatuses]);

  const activity = session.kind === 'netserial'
    ? netLogs.slice(-8).map(l => ({ time: l.time, text: l.text }))
    : (recentActivity || []);

  const endpoint = detailRows.find(r => r.label === '端点')?.value || session.title;
  const badge = connectionBadgeKey(session.kind);
  const iconKey = connectionIconKey(session.kind);

  const selectTab = (next: InspectorTabId) => {
    setTab(next);
    onTabChange?.(next);
  };

  const statusDotClass = statusSummary.tone === 'ok'
    ? 'status-dot status-dot--ok'
    : statusSummary.tone === 'warn'
      ? 'status-dot status-dot--warn'
      : statusSummary.tone === 'err'
        ? 'status-dot status-dot--err'
        : 'status-dot status-dot--idle';
  const statusColor = statusSummary.tone === 'ok'
    ? 'var(--success, #5BC98B)'
    : statusSummary.tone === 'warn'
      ? 'var(--warning, #E0A458)'
      : statusSummary.tone === 'err'
        ? 'var(--error, #E5646A)'
        : 'var(--text-tertiary, #7C818C)';

  return (
    <aside
      data-testid="inspector"
      data-session-key={session.key}
      aria-label="检查器"
      style={{
        width: ui.inspectorWidth,
        minWidth: ui.inspectorWidth,
        maxWidth: ui.inspectorWidth,
        height: '100%',
        flexShrink: 0,
        display: 'flex',
        flexDirection: 'column',
        backgroundColor: 'var(--bg-secondary, #131418)',
        borderLeft: '1px solid var(--border, #262A33)',
        boxSizing: 'border-box',
        minHeight: 0,
      }}
    >
      {/* 40px tab bar */}
      <div style={{
        height: 40,
        minHeight: 40,
        display: 'flex',
        alignItems: 'stretch',
        borderBottom: '1px solid var(--border, #262A33)',
        flexShrink: 0,
      }}>
        <div role="tablist" aria-label="检查器页签" style={{ display: 'flex', alignItems: 'stretch', flex: 1, minWidth: 0, overflowX: 'auto' }}>
          {tabs.map(t => {
            const on = active === t.id;
            return (
              <button
                key={t.id}
                type="button"
                role="tab"
                data-testid={`inspector-tab-${t.id}`}
                data-inspector-tab={t.id}
                aria-selected={on ? 'true' : 'false'}
                onClick={() => selectTab(t.id)}
                style={{
                  height: '100%',
                  padding: '0 10px',
                  border: 'none',
                  borderBottom: on ? '2px solid var(--primary, #7FA8FF)' : '2px solid transparent',
                  background: 'transparent',
                  color: on ? 'var(--primary, #7FA8FF)' : 'var(--text-secondary, #A6AAB3)',
                  fontSize: 12,
                  fontWeight: on ? 600 : 400,
                  cursor: 'pointer',
                  whiteSpace: 'nowrap',
                  flexShrink: 0,
                }}
              >
                {t.label}
              </button>
            );
          })}
        </div>
        {onClose && (
          <button
            type="button"
            data-testid="inspector-close"
            aria-label="关闭检查器"
            title="关闭检查器（⌘I）"
            onClick={onClose}
            style={{
              width: 32, height: 40, padding: 0, border: 'none', background: 'transparent',
              color: 'var(--text-tertiary, #7C818C)', cursor: 'pointer', flexShrink: 0,
              display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
            }}
          >
            <X size={14} />
          </button>
        )}
      </div>

      {/* Content */}
      <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', padding: '10px 12px 14px' }}>
        {active === 'details' && (
          <div data-inspector-panel="details">
            <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 8 }}>
              <span
                className={`pbadge pbadge--${badge}`}
                style={{ width: 24, height: 24, borderRadius: 6, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}
              >
                {iconKey === 'terminal' ? <TerminalIcon size={13} /> : <FileText size={13} />}
              </span>
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--text, #ECEDEF)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={session.title}>
                  {session.title}
                </div>
                <div className="mono" style={{ fontSize: 10.5, color: 'var(--text-tertiary, #7C818C)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={endpoint}>
                  {endpoint}
                </div>
              </div>
            </div>

            <div style={{
              display: 'flex', alignItems: 'center', gap: 6, padding: '6px 8px', marginBottom: 8,
              borderRadius: 6, border: '1px solid var(--border, #262A33)', backgroundColor: 'var(--surface, #17191E)',
              fontSize: 11.5, color: statusColor,
            }}>
              <span className={statusDotClass} />
              {statusSummary.label}
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
              {detailRows.map(row => (
                <div key={row.label} data-inspector-detail={row.label} style={{ display: 'flex', gap: 8, alignItems: 'flex-start', fontSize: 11.5, lineHeight: 1.5 }}>
                  <span style={{ width: 70, flexShrink: 0, color: 'var(--text-tertiary, #7C818C)' }}>{row.label}</span>
                  <span
                    className={row.mono ? 'mono' : undefined}
                    style={{ flex: 1, minWidth: 0, color: 'var(--text, #ECEDEF)', wordBreak: 'break-word' }}
                  >
                    {row.value}
                  </span>
                </div>
              ))}
            </div>

            <div style={sectionTitle}>快捷操作</div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
              {onCopyEndpoint && (
                <button type="button" data-testid="inspector-copy-endpoint" onClick={onCopyEndpoint} style={smallBtn}>
                  <Copy size={12} /> 复制端点
                </button>
              )}
              {session.kind === 'ssh' && onCopySshCommand && (
                <button type="button" data-testid="inspector-copy-ssh" onClick={onCopySshCommand} style={smallBtn}>
                  <Copy size={12} /> 复制 SSH 命令
                </button>
              )}
              {onReconnect && (
                <button type="button" data-testid="inspector-reconnect" onClick={onReconnect} style={smallBtn}>
                  <RotateCcw size={12} /> 重连
                </button>
              )}
              {onDisconnect && (
                <button type="button" data-testid="inspector-disconnect" onClick={onDisconnect} style={{ ...smallBtn, color: 'var(--warning, #E0A458)' }}>
                  <Power size={12} /> 断开
                </button>
              )}
            </div>

            <div style={sectionTitle}>最近活动</div>
            {activity.length === 0 ? (
              <div style={{ fontSize: 11, color: 'var(--text-tertiary, #7C818C)' }}>暂无最近活动</div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                {activity.map((item, idx) => (
                  <div key={idx} style={{ display: 'flex', gap: 6, fontSize: 11, lineHeight: 1.45 }}>
                    <span className="mono" style={{ color: 'var(--text-tertiary, #7C818C)', flexShrink: 0 }}>{item.time}</span>
                    <span style={{ color: 'var(--text-secondary, #A6AAB3)', wordBreak: 'break-word' }}>{item.text}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {active === 'files' && (
          <div data-inspector-panel="files">
            {session.kind === 'ssh' ? (
              <>
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginBottom: 8 }}>
                  <Folder size={13} style={{ color: 'var(--primary, #7FA8FF)' }} />
                  <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--text, #ECEDEF)', flex: 1 }}>SSH 路径跟随</span>
                  {onToggleFollow && (
                    <button
                      type="button"
                      data-testid="inspector-follow-toggle"
                      onClick={onToggleFollow}
                      style={{ ...smallBtn, color: followEnabled ? 'var(--primary, #7FA8FF)' : 'var(--text-secondary, #A6AAB3)' }}
                    >
                      {followEnabled ? '跟随已开启' : '启用跟随'}
                    </button>
                  )}
                </div>
                {!followEnabled ? (
                  <div style={{ fontSize: 11, color: 'var(--text-tertiary, #7C818C)', lineHeight: 1.55 }}>
                    开启后，终端里执行 cd 切换目录时，这里会跟随显示远端目录内容。
                  </div>
                ) : (
                  <>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 4, marginBottom: 6 }}>
                      <span data-testid="inspector-follow-path" className="mono" style={{ flex: 1, minWidth: 0, fontSize: 10.5, color: 'var(--text-secondary, #A6AAB3)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={followPath || '/'}>
                        {followPath || '/'}
                      </span>
                      {onRefreshFollow && (
                        <button type="button" data-testid="inspector-follow-refresh" title="刷新" onClick={onRefreshFollow} style={{ ...smallBtn, padding: '0 6px' }}>
                          <RefreshCw size={11} />
                        </button>
                      )}
                      {onFollowUp && (
                        <button type="button" data-testid="inspector-follow-up" title="上层目录" onClick={onFollowUp} style={{ ...smallBtn, padding: '0 6px' }}>
                          <ArrowUp size={11} />
                        </button>
                      )}
                    </div>
                    {followError ? (
                      <div style={{ fontSize: 11, color: 'var(--error, #E5646A)', lineHeight: 1.5 }}>{followError}</div>
                    ) : !followEntries ? (
                      <div style={{ fontSize: 11, color: 'var(--text-tertiary, #7C818C)', lineHeight: 1.5 }}>在终端里 cd 切换目录会跟随显示；或点刷新立即加载当前目录</div>
                    ) : followEntries.length === 0 ? (
                      <div style={{ fontSize: 11, color: 'var(--text-tertiary, #7C818C)' }}>目录为空</div>
                    ) : (
                      <div style={{ display: 'flex', flexDirection: 'column' }}>
                        {followEntries.map(it => (
                          <button
                            key={it.name}
                            type="button"
                            data-testid={`inspector-follow-item-${it.name}`}
                            onClick={() => { if (it.type === 'dir') onFollowCd?.(it.name); }}
                            style={{
                              display: 'flex', alignItems: 'center', gap: 6, padding: '5px 4px', width: '100%',
                              border: 'none', borderBottom: '1px solid var(--border-hairline, #1C1F26)',
                              background: 'transparent', color: 'var(--text, #ECEDEF)', fontSize: 11.5,
                              textAlign: 'left', cursor: it.type === 'dir' ? 'pointer' : 'default',
                            }}
                          >
                            {it.type === 'dir'
                              ? <Folder size={12} style={{ color: 'var(--primary, #7FA8FF)', flexShrink: 0 }} />
                              : <FileText size={12} style={{ color: 'var(--text-secondary, #A6AAB3)', flexShrink: 0 }} />}
                            <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={it.name}>{it.name}</span>
                            {it.type === 'file' && (
                              <span style={{ fontSize: 10, color: 'var(--text-tertiary, #7C818C)', flexShrink: 0 }}>
                                {it.size >= 1048576 ? (it.size / 1048576).toFixed(1) + 'M' : Math.max(1, Math.round(it.size / 1024)) + 'K'}
                              </span>
                            )}
                          </button>
                        ))}
                      </div>
                    )}
                  </>
                )}
              </>
            ) : (
              <div style={{ fontSize: 11, color: 'var(--text-tertiary, #7C818C)', lineHeight: 1.55 }}>
                {session.kind === 'ftp'
                  ? 'FTP 远端目录在会话页中浏览；当前传输进度见「传输」页签。'
                  : '当前会话类型没有文件页签。'}
              </div>
            )}
          </div>
        )}

        {active === 'logs' && (
          <div data-inspector-panel="logs">
            <div style={sectionTitle}>会话日志</div>
            <div style={{
              display: 'flex', alignItems: 'center', gap: 8, padding: '6px 8px', marginBottom: 8,
              borderRadius: 6, border: '1px solid var(--border, #262A33)', backgroundColor: 'var(--surface, #17191E)',
            }}>
              <button
                type="button"
                data-testid="inspector-session-log-toggle"
                onClick={onToggleSessionLog}
                disabled={!onToggleSessionLog}
                style={{
                  ...smallBtn,
                  color: logEnabled ? 'var(--success, #5BC98B)' : 'var(--text-secondary, #A6AAB3)',
                  opacity: onToggleSessionLog ? 1 : 0.55,
                }}
              >
                {logEnabled ? '会话日志：开启' : '会话日志：关闭'}
              </button>
              <span className="mono" style={{ flex: 1, minWidth: 0, fontSize: 10, color: 'var(--text-tertiary, #7C818C)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={logPath || ''}>
                {logPath || '默认工作区 logs 目录'}
              </span>
              {onOpenLogFolder && (
                <button type="button" data-testid="inspector-open-log-folder" onClick={onOpenLogFolder} style={{ ...smallBtn, padding: '0 6px' }} title="打开会话日志目录">
                  <Folder size={12} />
                </button>
              )}
            </div>

            {session.kind === 'netserial' && (
              <>
                <div style={sectionTitle}>Tailnet 串口状态 / 重连 / 状态日志</div>
                <NetSerialStatusBar
                  session={{ key: session.key, connId: session.connId, title: session.title, conn: session.conn }}
                  embedded
                />
              </>
            )}

            {session.kind !== 'netserial' && (
              <>
                <div style={sectionTitle}>最近活动</div>
                {activity.length === 0 ? (
                  <div style={{ fontSize: 11, color: 'var(--text-tertiary, #7C818C)' }}>暂无日志条目</div>
                ) : (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                    {activity.map((item, idx) => (
                      <div key={idx} style={{ display: 'flex', gap: 6, fontSize: 11, lineHeight: 1.45 }}>
                        <span className="mono" style={{ color: 'var(--text-tertiary, #7C818C)', flexShrink: 0 }}>{item.time}</span>
                        <span style={{ color: 'var(--text-secondary, #A6AAB3)', wordBreak: 'break-word' }}>{item.text}</span>
                      </div>
                    ))}
                  </div>
                )}
              </>
            )}
          </div>
        )}

        {active === 'transfer' && (
          <div data-inspector-panel="transfer">
            <div style={sectionTitle}>传输队列</div>
            {transfers.length === 0 ? (
              <div style={{ fontSize: 11, color: 'var(--text-tertiary, #7C818C)' }}>当前没有进行中的传输</div>
            ) : transfers.map(t => {
              const pct = t.total ? Math.round((t.sent / t.total) * 100) : 0;
              return (
                <div key={t.id} style={{ padding: '6px 0', borderBottom: '1px solid var(--border-hairline, #1C1F26)' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 11.5, color: 'var(--text, #ECEDEF)' }}>
                    <Play size={11} style={{ color: 'var(--primary, #7FA8FF)' }} />
                    <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{t.file}</span>
                    <span style={{ color: 'var(--text-tertiary, #7C818C)' }}>{t.op === 'download' ? '下载' : '上传'} {pct}%</span>
                  </div>
                  <div style={{ height: 3, marginTop: 4, borderRadius: 2, backgroundColor: 'var(--bg, #0E0F12)', overflow: 'hidden' }}>
                    <div style={{ width: `${pct}%`, height: '100%', backgroundColor: 'var(--primary, #7FA8FF)' }} />
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {active === 'control' && (
          <div data-inspector-panel="control">
            <div style={sectionTitle}>控制</div>
            <div style={{ fontSize: 11, color: 'var(--text-tertiary, #7C818C)', lineHeight: 1.55 }}>
              {session.kind === 'android'
                ? 'Android 投屏与控制坞位于会话页；此处显示设备会话信息。'
                : '设备 Agent 的能力切换条位于会话页；此处显示设备会话信息。'}
            </div>
            <div style={{ marginTop: 8, fontSize: 11.5, color: 'var(--text-secondary, #A6AAB3)' }}>
              会话：{session.title}
            </div>
          </div>
        )}

        {active === 'ir-log' && (
          <div data-inspector-panel="ir-log">
            <div style={sectionTitle}>发送记录</div>
            {irLogs.length === 0 ? (
              <div style={{ fontSize: 11, color: 'var(--text-tertiary, #7C818C)' }}>暂无 IR 发送记录</div>
            ) : irLogs.slice(-20).map((item, idx) => (
              <div key={idx} style={{ display: 'flex', gap: 6, fontSize: 11, lineHeight: 1.45 }}>
                <span className="mono" style={{ color: 'var(--text-tertiary, #7C818C)', flexShrink: 0 }}>{item.time}</span>
                <span style={{ color: 'var(--text-secondary, #A6AAB3)', wordBreak: 'break-word' }}>{item.text}</span>
              </div>
            ))}
          </div>
        )}
      </div>
    </aside>
  );
}

export default Inspector;
