/**
 * HomePage — Omni home view (v4.3)
 *
 * 标题「开始连接」 + 一句说明 + 最近会话（2×2 卡片；空态一行 +「新建连接」
 * 主按钮）。6 张快捷卡已收进 `+ 新建` 协议选择器；首启蓝色横幅改为
 * 一次性 toast；设计说明长句与首页工具区已移除。
 */
import React, { useMemo } from 'react';
import {
  Monitor, Cable, Network, Smartphone, Folder, Tv, Globe, HardDrive, Plus,
  type LucideIcon,
} from 'lucide-react';
import type { SavedConn } from '../types';
import type { WorkSession } from '../store/workspaceStore';
import type { ConnectionMeta } from '../store/connectionMeta';
import { buildHomeRecentItems } from './homeModel';

const ICONS: Record<string, LucideIcon> = {
  terminal: Monitor,
  cable: Cable,
  network: Network,
  smartphone: Smartphone,
  folder: Folder,
  tv: Tv,
  globe: Globe,
  monitor: HardDrive,
};

export interface HomePageProps {
  connections: SavedConn[];
  sessions: WorkSession[];
  recentConnectionIds?: string[];
  meta?: Record<string, ConnectionMeta> | null;
  onOpenConnection: (conn: SavedConn) => void;
  onActivateSession: (sess: WorkSession) => void;
  onNewConnection: () => void;
}

export function HomePage({
  connections,
  sessions,
  recentConnectionIds,
  meta,
  onOpenConnection,
  onActivateSession,
  onNewConnection,
}: HomePageProps) {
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
        <h1 style={{ fontSize: 20, fontWeight: 600, margin: '0 0 6px', lineHeight: 1.25 }}>
          开始连接
        </h1>
        <p style={{ fontSize: 12, color: 'var(--text-secondary, #A6AAB3)', margin: '0 0 22px', lineHeight: 1.5 }}>
          从左侧选择功能，或新建连接。
        </p>

        <div style={{ display: 'flex', alignItems: 'center', marginBottom: 8 }}>
          <div style={{ fontSize: 10.5, fontWeight: 600, letterSpacing: '0.06em', textTransform: 'uppercase', color: 'var(--text-tertiary, #7C818C)' }}>
            最近会话
          </div>
        </div>
        {recent.length === 0 ? (
          <div
            data-testid="home-recent-empty"
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: 12,
              padding: '14px 16px',
              borderRadius: 'var(--radius-lg, 12px)',
              border: '1px dashed var(--border, #262A33)',
              fontSize: 12,
              color: 'var(--text-tertiary, #7C818C)',
            }}
          >
            <span style={{ flex: 1, minWidth: 0 }}>还没有最近会话</span>
            <button
              type="button"
              data-testid="home-new-connection"
              onClick={onNewConnection}
              style={{
                height: 30,
                padding: '0 12px',
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
                borderRadius: 'var(--radius-sm, 6px)',
                border: '1px solid transparent',
                backgroundColor: 'var(--primary, #7FA8FF)',
                color: 'var(--on-primary, #0B1020)',
                fontSize: 12,
                fontWeight: 500,
                cursor: 'pointer',
                flexShrink: 0,
              }}
            >
              <Plus size={14} /> 新建连接
            </button>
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

export default HomePage;
