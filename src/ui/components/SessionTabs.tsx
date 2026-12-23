/**
 * SessionTabs — cross-protocol session tab bar for the Omni shell (N1)
 *
 * height 40/36; each tab: 20px protocol badge + title + status/unread dot +
 * 24px close button (`aria-label="关闭 <title>"`), `data-session-key` kept.
 */
import React, { useMemo } from 'react';
import {
  X, Plus, Columns, PanelRight, Monitor, Cable, Network, Smartphone,
  Folder, Tv, HardDrive, Globe,
  type LucideIcon,
} from 'lucide-react';
import { useTheme } from '../themes';
import { getUiMetrics } from '../platform';
import type { WorkSession } from '../store/workspaceStore';
import {
  buildSessionTabs,
  sessionStatusLabel,
  type SessionTabStatus,
} from './sessionTabsModel';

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

export interface SessionTabsProps {
  sessions: WorkSession[];
  activeKey: string | null;
  netSerialStatuses?: Record<string, { state?: string } | undefined> | null;
  unread?: Record<string, boolean> | null;
  onActivate: (sess: WorkSession) => void;
  onClose: (sess: WorkSession) => void;
  onNewConnection: () => void;
  onToggleSplit?: () => void;
  onToggleInspector?: () => void;
  inspectorOpen?: boolean;
  platform?: string;
}

function statusDotClass(status: SessionTabStatus): string {
  switch (status) {
    case 'connected': return 'status-dot status-dot--ok';
    case 'reconnecting': return 'status-dot status-dot--warn';
    case 'error': return 'status-dot status-dot--err';
    default: return 'status-dot status-dot--idle';
  }
}

export function SessionTabs({
  sessions,
  activeKey,
  netSerialStatuses,
  unread,
  onActivate,
  onClose,
  onNewConnection,
  onToggleSplit,
  onToggleInspector,
  inspectorOpen,
  platform,
}: SessionTabsProps) {
  const { theme } = useTheme();
  const colors = theme.colors;
  const ui = getUiMetrics(platform);

  const tabs = useMemo(() => buildSessionTabs({
    sessions,
    activeKey,
    netSerialStatuses,
    unread,
  }), [sessions, activeKey, netSerialStatuses, unread]);

  const byKey = useMemo(() => new Map(sessions.map(s => [s.key, s])), [sessions]);

  return (
    <div
      data-testid="session-tabs"
      role="tablist"
      aria-label="会话标签"
      style={{
        height: ui.sessionTabBarHeight,
        minHeight: ui.sessionTabBarHeight,
        display: 'flex',
        alignItems: 'stretch',
        backgroundColor: 'var(--bg-secondary, #131418)',
        borderBottom: '1px solid var(--border, #262A33)',
        flexShrink: 0,
        minWidth: 0,
      }}
    >
      <div style={{
        flex: 1,
        minWidth: 0,
        display: 'flex',
        alignItems: 'stretch',
        gap: 2,
        padding: '0 6px',
        overflowX: 'auto',
        overflowY: 'hidden',
      }}>
        {tabs.length === 0 && (
          <span style={{
            display: 'inline-flex', alignItems: 'center', padding: '0 8px',
            fontSize: 11, color: 'var(--text-tertiary, #7C818C)',
          }}>
            暂无打开的会话
          </span>
        )}
        {tabs.map(tab => {
          const Icon = ICONS[tab.icon] || Monitor;
          const sess = byKey.get(tab.key);
          return (
            <div
              key={tab.key}
              role="tab"
              data-session-tab={tab.key}
              data-session-key={tab.key}
              aria-selected={tab.active ? 'true' : 'false'}
              title={`${tab.title}${tab.endpoint ? ' · ' + tab.endpoint : ''} · ${sessionStatusLabel(tab.status)}`}
              onClick={() => { if (sess) onActivate(sess); }}
              onAuxClick={(e) => { if (e.button === 1 && sess) { e.preventDefault(); onClose(sess); } }}
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
                padding: '0 8px 0 8px',
                height: '100%',
                maxWidth: 200,
                minWidth: 0,
                flexShrink: 0,
                cursor: 'pointer',
                boxSizing: 'border-box',
                backgroundColor: tab.active ? 'var(--bg, #0E0F12)' : 'transparent',
                borderLeft: '1px solid ' + (tab.active ? 'var(--border, #262A33)' : 'transparent'),
                borderRight: '1px solid ' + (tab.active ? 'var(--border, #262A33)' : 'transparent'),
                borderTop: '2px solid ' + (tab.active ? 'var(--primary, #7FA8FF)' : 'transparent'),
                color: tab.active ? 'var(--text, #ECEDEF)' : 'var(--text-secondary, #A6AAB3)',
              }}
            >
              <span
                className={`pbadge pbadge--${tab.badge}`}
                style={{
                  width: 20, height: 20, borderRadius: 5, display: 'inline-flex',
                  alignItems: 'center', justifyContent: 'center', flexShrink: 0,
                }}
              >
                <Icon size={12} />
              </span>
              <span style={{
                fontSize: 12,
                fontWeight: 500,
                overflow: 'hidden',
                textOverflow: 'ellipsis',
                whiteSpace: 'nowrap',
                minWidth: 0,
              }}>
                {tab.title}
              </span>
              {tab.unread ? (
                <span
                  data-unread="1"
                  title="有未读输出"
                  style={{
                    width: 6, height: 6, borderRadius: 999, flexShrink: 0,
                    backgroundColor: 'var(--primary, #7FA8FF)',
                  }}
                />
              ) : (
                <span
                  className={statusDotClass(tab.status)}
                  title={sessionStatusLabel(tab.status)}
                  style={{ flexShrink: 0 }}
                />
              )}
              <button
                type="button"
                role="button"
                aria-label={`关闭 ${tab.title}`}
                title={`关闭 ${tab.title}`}
                onClick={(e) => { e.stopPropagation(); if (sess) onClose(sess); }}
                style={{
                  width: 24, height: 24, padding: 0, flexShrink: 0,
                  display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
                  border: 'none', borderRadius: 5, background: 'transparent',
                  color: 'var(--text-tertiary, #7C818C)', cursor: 'pointer',
                }}
              >
                <X size={13} />
              </button>
            </div>
          );
        })}
      </div>

      {/* Right fixed tools */}
      <div style={{
        display: 'flex',
        alignItems: 'center',
        gap: 2,
        padding: '0 8px',
        borderLeft: '1px solid var(--border, #262A33)',
        flexShrink: 0,
      }}>
        <button
          type="button"
          data-testid="session-tabs-split"
          aria-label="切换分屏"
          title="切换分屏（N2）"
          onClick={onToggleSplit}
          style={tabToolBtnStyle}
        >
          <Columns size={14} />
        </button>
        <button
          type="button"
          data-testid="session-tabs-inspector"
          aria-label="切换检查器"
          aria-pressed={inspectorOpen ? 'true' : 'false'}
          title="切换检查器（⌘I）"
          onClick={onToggleInspector}
          style={{
            ...tabToolBtnStyle,
            color: inspectorOpen ? 'var(--primary, #7FA8FF)' : 'var(--text-secondary, #A6AAB3)',
          }}
        >
          <PanelRight size={14} />
        </button>
        <button
          type="button"
          data-testid="session-tabs-new"
          aria-label="新建连接"
          title="新建连接（⌘N）"
          onClick={onNewConnection}
          style={{ ...tabToolBtnStyle, color: colors.textSecondary || 'var(--text-secondary, #A6AAB3)' }}
        >
          <Plus size={15} />
        </button>
      </div>
    </div>
  );
}

const tabToolBtnStyle: React.CSSProperties = {
  width: 28,
  height: 28,
  padding: 0,
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  borderRadius: 6,
  border: 'none',
  background: 'transparent',
  color: 'var(--text-secondary, #A6AAB3)',
  cursor: 'pointer',
};

export default SessionTabs;
