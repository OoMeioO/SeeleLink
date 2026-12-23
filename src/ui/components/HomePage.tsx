/**
 * HomePage — Omni home view (N1)
 *
 * 标题「开始连接」 + 快速开始卡片（SSH / Serial / Tailnet / Android / FTP / IR）
 * + 最近会话 2×2 卡片（协议徽标 + 名称 + 端点 mono + 时间）。
 */
import React, { useMemo } from 'react';
import {
  Monitor, Cable, Network, Smartphone, Folder, Tv, ArrowRight,
  type LucideIcon,
} from 'lucide-react';
import { useTheme } from '../themes';
import type { SavedConn } from '../types';
import type { WorkSession } from '../store/workspaceStore';
import type { ConnectionMeta } from '../store/connectionMeta';
import {
  HOME_QUICK_ACTIONS,
  buildHomeRecentItems,
  type HomeQuickActionId,
} from './homeModel';

const ICONS: Record<string, LucideIcon> = {
  terminal: Monitor,
  cable: Cable,
  network: Network,
  smartphone: Smartphone,
  folder: Folder,
  tv: Tv,
};

export interface HomePageProps {
  connections: SavedConn[];
  sessions: WorkSession[];
  recentConnectionIds?: string[];
  meta?: Record<string, ConnectionMeta> | null;
  onQuickAction: (id: HomeQuickActionId) => void;
  onOpenConnection: (conn: SavedConn) => void;
  onActivateSession: (sess: WorkSession) => void;
  showOmniHint?: boolean;
  onDismissOmniHint?: () => void;
  onSwitchClassic?: () => void;
}

export function HomePage({
  connections,
  sessions,
  recentConnectionIds,
  meta,
  onQuickAction,
  onOpenConnection,
  onActivateSession,
  showOmniHint,
  onDismissOmniHint,
  onSwitchClassic,
}: HomePageProps) {
  const { theme } = useTheme();
  const colors = theme.colors;
  const recent = useMemo(() => buildHomeRecentItems({
    connections,
    sessions,
    recentConnectionIds,
    meta,
  }), [connections, sessions, recentConnectionIds, meta]);

  const connById = useMemo(() => new Map(connections.map(c => [c.id, c])), [connections]);
  const sessByKey = useMemo(() => new Map(sessions.map(s => [s.key, s])), [sessions]);

  return (
    <div
      data-testid="home-page"
      style={{
        flex: 1,
        minHeight: 0,
        overflowY: 'auto',
        padding: '28px 32px',
        backgroundColor: 'var(--bg, #0E0F12)',
        color: 'var(--text, #ECEDEF)',
        boxSizing: 'border-box',
      }}
    >
      <div style={{ maxWidth: 920, margin: '0 auto' }}>
        {showOmniHint && (
          <div
            data-testid="omni-first-run-hint"
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 10,
              padding: '10px 12px',
              marginBottom: 18,
              borderRadius: 'var(--radius-md, 8px)',
              border: '1px solid var(--primary-border, #7FA8FF55)',
              backgroundColor: 'var(--primary-subtle, #7FA8FF1F)',
              fontSize: 12,
              color: 'var(--text, #ECEDEF)',
            }}
          >
            <span style={{ flex: 1, minWidth: 0 }}>
              已启用新布局 Omni；主题保持你原来的设置，可在 设置 → 外观 切换 Atelier。
            </span>
            {onSwitchClassic && (
              <button type="button" onClick={onSwitchClassic} style={hintBtnStyle}>
                切回经典布局
              </button>
            )}
            {onDismissOmniHint && (
              <button type="button" onClick={onDismissOmniHint} style={hintBtnStyle}>
                知道了
              </button>
            )}
          </div>
        )}

        <h1 style={{ fontSize: 20, fontWeight: 600, margin: '0 0 6px', lineHeight: 1.25 }}>
          开始连接
        </h1>
        <p style={{ fontSize: 12, color: 'var(--text-secondary, #A6AAB3)', margin: '0 0 22px', lineHeight: 1.5 }}>
          从统一连接库选择已保存的连接，或使用下方快速开始。协议只是连接的属性，不再是一级导航。
        </p>

        <div style={{ fontSize: 10.5, fontWeight: 600, letterSpacing: '0.06em', textTransform: 'uppercase', color: 'var(--text-tertiary, #7C818C)', marginBottom: 8 }}>
          快速开始
        </div>
        <div
          data-testid="home-quick-actions"
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fill, minmax(250px, 1fr))',
            gap: 12,
            marginBottom: 28,
          }}
        >
          {HOME_QUICK_ACTIONS.map(action => {
            const Icon = ICONS[action.icon] || Monitor;
            return (
              <button
                key={action.id}
                type="button"
                data-testid={`home-quick-${action.id}`}
                onClick={() => onQuickAction(action.id)}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 12,
                  padding: '14px 16px',
                  borderRadius: 'var(--radius-lg, 12px)',
                  border: '1px solid var(--border, #262A33)',
                  backgroundColor: 'var(--surface, #17191E)',
                  color: 'var(--text, #ECEDEF)',
                  cursor: 'pointer',
                  textAlign: 'left',
                  boxShadow: 'var(--shadow-xs)',
                }}
              >
                <span
                  className={`pbadge pbadge--${action.badge}`}
                  style={{ width: 28, height: 28, borderRadius: 'var(--radius-sm, 6px)', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}
                >
                  <Icon size={15} />
                </span>
                <span style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 2 }}>
                  <span style={{ fontSize: 12.5, fontWeight: 500 }}>{action.title}</span>
                  <span style={{ fontSize: 11, color: 'var(--text-secondary, #A6AAB3)', lineHeight: 1.4 }}>{action.description}</span>
                </span>
                <ArrowRight size={14} style={{ color: 'var(--text-tertiary, #7C818C)', flexShrink: 0 }} />
              </button>
            );
          })}
        </div>

        <div style={{ display: 'flex', alignItems: 'center', marginBottom: 8 }}>
          <div style={{ fontSize: 10.5, fontWeight: 600, letterSpacing: '0.06em', textTransform: 'uppercase', color: 'var(--text-tertiary, #7C818C)' }}>
            最近会话
          </div>
        </div>
        {recent.length === 0 ? (
          <div
            data-testid="home-recent-empty"
            style={{
              padding: '18px 16px',
              borderRadius: 'var(--radius-lg, 12px)',
              border: '1px dashed var(--border, #262A33)',
              fontSize: 12,
              color: 'var(--text-tertiary, #7C818C)',
            }}
          >
            还没有最近会话；打开一个连接后，会在这里显示最近使用记录。
          </div>
        ) : (
          <div
            data-testid="home-recent-grid"
            style={{
              display: 'grid',
              gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
              gap: 12,
            }}
          >
            {recent.map(item => {
              const Icon = ICONS[item.icon] || Monitor;
              const conn = item.connId ? connById.get(item.connId) : undefined;
              const sess = item.sessionKey ? sessByKey.get(item.sessionKey) : undefined;
              return (
                <button
                  key={item.id}
                  type="button"
                  data-testid={`home-recent-${item.id}`}
                  onClick={() => {
                    if (sess) onActivateSession(sess);
                    else if (conn) onOpenConnection(conn);
                  }}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 10,
                    padding: '12px 14px',
                    borderRadius: 'var(--radius-lg, 12px)',
                    border: '1px solid var(--border, #262A33)',
                    backgroundColor: 'var(--surface, #17191E)',
                    color: 'var(--text, #ECEDEF)',
                    cursor: 'pointer',
                    textAlign: 'left',
                    minWidth: 0,
                    boxShadow: 'var(--shadow-xs)',
                  }}
                >
                  <span
                    className={`pbadge pbadge--${item.badge}`}
                    style={{ width: 26, height: 26, borderRadius: 'var(--radius-sm, 6px)', display: 'inline-flex', alignItems: 'center', justifyContent: 'center', flexShrink: 0 }}
                  >
                    <Icon size={14} />
                  </span>
                  <span style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 2 }}>
                    <span style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                      <span style={{ fontSize: 12.5, fontWeight: 500, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', flex: 1, minWidth: 0 }}>{item.title}</span>
                      <span style={{ fontSize: 10, color: 'var(--text-tertiary, #7C818C)', flexShrink: 0 }}>{item.timeLabel}</span>
                    </span>
                    <span className="mono" style={{ fontSize: 10.5, color: 'var(--text-tertiary, #7C818C)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {item.endpoint || item.kindLabel}
                    </span>
                  </span>
                </button>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

const hintBtnStyle: React.CSSProperties = {
  height: 28,
  padding: '0 10px',
  borderRadius: 6,
  border: '1px solid var(--border, #262A33)',
  backgroundColor: 'var(--surface, #17191E)',
  color: 'var(--text, #ECEDEF)',
  fontSize: 11,
  cursor: 'pointer',
  flexShrink: 0,
};

export default HomePage;
