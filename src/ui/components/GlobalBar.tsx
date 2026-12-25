/**
 * GlobalBar — Omni global bar (v4.3)
 *
 * Only 5 controls remain: [≡ sidebar toggle] [view name → home]
 * [Omnibar ⌘K] [+ 新建] [设置齿轮]. Layout switch, theme button, service
 * capsule and ADB capsule moved out of the top bar (Settings → 外观 / 集成,
 * Android domain).
 */
import React from 'react';
import { PanelLeft, Search, Plus, Settings } from 'lucide-react';
import { getUiMetrics } from '../platform';
import type { SidebarMode } from '../store/uiStore';
import { omnibarShortcutLabel } from './globalBarModel';

export interface GlobalBarProps {
  viewName: string;
  onGoHome: () => void;
  sidebarMode: SidebarMode;
  onToggleSidebar: () => void;
  onOpenPalette: () => void;
  onNewConnection: () => void;
  /** Hidden on the Settings view (avoid an unrelated primary button there). */
  showNewConnection?: boolean;
  onOpenSettings: () => void;
  platform?: string;
  /** Narrow window (<960px): Omnibar shrinks to a search icon but stays visible. */
  compact?: boolean;
}

const SIDEBAR_TITLE: Record<SidebarMode, string> = {
  expanded: '折叠为图标栏（⌘B）',
  icons: '展开侧栏（⌘B）',
};

const SIDEBAR_LABEL: Record<SidebarMode, string> = {
  expanded: '折叠侧栏',
  icons: '展开侧栏',
};

export function GlobalBar({
  viewName,
  onGoHome,
  sidebarMode,
  onToggleSidebar,
  onOpenPalette,
  onNewConnection,
  showNewConnection = true,
  onOpenSettings,
  platform,
  compact = false,
}: GlobalBarProps) {
  const ui = getUiMetrics(platform);
  const sidebarTitle = SIDEBAR_TITLE[sidebarMode] || SIDEBAR_TITLE.expanded;
  const sidebarLabel = SIDEBAR_LABEL[sidebarMode] || SIDEBAR_LABEL.expanded;

  return (
    <div
      data-testid="global-bar"
      data-omni-global-bar="1"
      data-sidebar-mode={sidebarMode}
      style={{
        height: ui.globalBarHeight,
        minHeight: ui.globalBarHeight,
        display: 'flex',
        alignItems: 'center',
        gap: 10,
        padding: '0 12px',
        backgroundColor: 'var(--bg-secondary, #131418)',
        borderBottom: '1px solid var(--border, #262A33)',
        boxSizing: 'border-box',
        flexShrink: 0,
      }}
    >
      {/* 1. Sidebar toggle (the only visible sidebar toggle, + ⌘B) */}
      <button
        type="button"
        data-testid="global-sidebar-toggle"
        aria-label={sidebarLabel}
        aria-expanded={sidebarMode === 'expanded' ? 'true' : 'false'}
        aria-controls="library-sidebar"
        title={sidebarTitle}
        onClick={onToggleSidebar}
        style={{
          width: 28,
          height: 28,
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          borderRadius: 6,
          border: 'none',
          background: 'transparent',
          color: sidebarMode === 'icons' ? 'var(--text-secondary, #A6AAB3)' : 'var(--text, #ECEDEF)',
          cursor: 'pointer',
          flexShrink: 0,
        }}
      >
        <PanelLeft size={16} />
      </button>

      {/* 2. Current view name — clicking returns to Home */}
      <button
        type="button"
        data-testid="global-view-name"
        onClick={onGoHome}
        title="返回首页"
        style={{
          height: 28,
          maxWidth: 180,
          padding: '0 6px',
          display: 'inline-flex',
          alignItems: 'center',
          borderRadius: 6,
          border: 'none',
          background: 'transparent',
          color: 'var(--text, #ECEDEF)',
          fontSize: 12.5,
          fontWeight: 600,
          cursor: 'pointer',
          overflow: 'hidden',
          textOverflow: 'ellipsis',
          whiteSpace: 'nowrap',
          flexShrink: 0,
        }}
      >
        {viewName}
      </button>

      {/* 3. Omnibar (⌘K) — narrow windows shrink it to a search icon (still visible) */}
      {compact ? (
        <button
          type="button"
          data-testid="omnibar"
          onClick={onOpenPalette}
          aria-label="搜索连接、主机、串口或输入命令"
          title={`搜索或输入命令（${omnibarShortcutLabel(platform)}）`}
          style={{
            width: 28,
            height: 28,
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            borderRadius: 6,
            border: '1px solid var(--border, #262A33)',
            background: 'var(--input, #121418)',
            color: 'var(--text-tertiary, #7C818C)',
            cursor: 'pointer',
            flexShrink: 0,
          }}
        >
          <Search size={15} />
        </button>
      ) : (
      <div style={{
        flex: '1 1 520px',
        maxWidth: 520,
        minWidth: 160,
        height: ui.controlHeight,
        display: 'flex',
        alignItems: 'center',
        gap: 8,
        padding: '0 10px',
        borderRadius: 'var(--radius-md, 8px)',
        border: '1px solid var(--input-border, #2A2F39)',
        backgroundColor: 'var(--input, #121418)',
      }}>
        <Search size={14} style={{ color: 'var(--text-tertiary, #7C818C)', flexShrink: 0 }} />
        <button
          type="button"
          data-testid="omnibar"
          onClick={onOpenPalette}
          aria-label="搜索连接、主机、串口或输入命令"
          style={{
            flex: 1,
            minWidth: 0,
            height: '100%',
            border: 'none',
            outline: 'none',
            background: 'transparent',
            color: 'var(--text-tertiary, #7C818C)',
            fontSize: 12,
            cursor: 'text',
            boxShadow: 'none',
            textAlign: 'left',
            padding: 0,
            fontFamily: 'inherit',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
          }}
        >
          搜索连接、主机、串口，或输入命令…
        </button>
        <kbd style={{
          flexShrink: 0,
          fontSize: 10.5,
          color: 'var(--text-tertiary, #7C818C)',
          border: '1px solid var(--border, #262A33)',
          borderRadius: 5,
          padding: '1px 6px',
          fontFamily: 'var(--font-mono, monospace)',
        }}>
          {omnibarShortcutLabel(platform)}
        </kbd>
      </div>
      )}

      <div style={{ flex: 1 }} />

      {/* 4. New connection (the only visible new-connection entry, + ⌘N) */}
      {showNewConnection && (
        <button
          type="button"
          data-testid="global-new-connection"
          onClick={onNewConnection}
          title="新建连接（⌘N）"
          style={{
            height: ui.controlHeight,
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
            whiteSpace: 'nowrap',
          }}
        >
          <Plus size={14} /> 新建
        </button>
      )}

      {/* 5. Settings gear (the only visible settings entry, + ⌘,) */}
      <button
        type="button"
        data-testid="global-settings-button"
        aria-label="打开设置"
        title="设置（⌘,）"
        onClick={onOpenSettings}
        style={{
          width: 28,
          height: 28,
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          borderRadius: 6,
          border: 'none',
          background: 'transparent',
          color: 'var(--text-secondary, #A6AAB3)',
          cursor: 'pointer',
          flexShrink: 0,
        }}
      >
        <Settings size={16} />
      </button>
    </div>
  );
}

export default GlobalBar;
