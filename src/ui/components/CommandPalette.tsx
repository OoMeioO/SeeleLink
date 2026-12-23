/**
 * CommandPalette — ⌘K command palette (N0)
 *
 * 640px panel on an overlay, grouped results (最近连接 / 收藏 / 连接 / 会话 /
 * 预设 / 动作 / 设置), 38px rows with icon badge + title + hint + shortcut,
 * keyboard ↑↓ / ↵ / ⌘↵ / esc, and `data-palette-row` hooks for tests.
 *
 * All search/grouping logic lives in `commandPaletteModel.ts` (unit-tested).
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Search, Settings, Palette, LayoutTemplate, Keyboard, PanelRight, Plus,
  Terminal, Cable, Network, Smartphone, FileText, Play, Folder, Tv, Globe,
  Power, RefreshCw, Copy, Columns, Clock, Star, Monitor, Wrench,
  type LucideIcon,
} from 'lucide-react';
import { Modal } from './ui';
import { useTheme } from '../themes';
import type { SavedConn, LayoutPreset } from '../types';
import type { WorkSession } from '../store/workspaceStore';
import type { ShortcutPlatform } from '../shortcuts';
import {
  COMMAND_ACTIONS,
  type CommandActionContext,
  type CommandActionDef,
} from '../commandActions';
import {
  buildPaletteModel,
  moveActiveIndex,
  type PalettePresetLite,
  type PaletteRow,
} from './commandPaletteModel';

const ICON_MAP: Record<string, LucideIcon> = {
  settings: Settings,
  palette: Palette,
  layout: LayoutTemplate,
  keyboard: Keyboard,
  panel: PanelRight,
  plus: Plus,
  terminal: Terminal,
  cable: Cable,
  network: Network,
  smartphone: Smartphone,
  file: FileText,
  play: Play,
  folder: Folder,
  tv: Tv,
  globe: Globe,
  power: Power,
  refresh: RefreshCw,
  copy: Copy,
  split: Columns,
  clock: Clock,
  star: Star,
  monitor: Monitor,
  device: Monitor,
};

function renderIcon(key: string, size = 13): React.ReactNode {
  const Icon = ICON_MAP[key] || Wrench;
  return <Icon size={size} />;
}

const kbdStyle: React.CSSProperties = {
  flexShrink: 0,
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  minWidth: 20,
  height: 20,
  padding: '0 6px',
  borderRadius: 5,
  border: '1px solid var(--border, #262A33)',
  backgroundColor: 'var(--bg, #0E0F12)',
  color: 'var(--text-tertiary, #7C818C)',
  fontSize: 10.5,
  fontFamily: 'var(--font-mono, monospace)',
  lineHeight: 1,
};

export interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  connections: SavedConn[];
  sessions: WorkSession[];
  activeKey?: string | null;
  recentConnectionIds?: string[];
  favoriteConnectionIds?: string[];
  presets?: PalettePresetLite[];
  actions?: CommandActionDef[];
  actionContext: CommandActionContext;
  platform?: ShortcutPlatform;
  themeName?: string;
  nextThemeName?: string;
  layoutPreset?: LayoutPreset;
  onOpenConnection: (conn: SavedConn) => void;
  onActivateSession: (session: WorkSession) => void;
  onRunPreset?: (preset: PalettePresetLite) => void;
  onOpenInSplit?: (row: PaletteRow) => void;
}

export function CommandPalette({
  open,
  onClose,
  connections,
  sessions,
  activeKey,
  recentConnectionIds,
  favoriteConnectionIds,
  presets,
  actions = COMMAND_ACTIONS,
  actionContext,
  platform = '',
  themeName,
  nextThemeName,
  layoutPreset,
  onOpenConnection,
  onActivateSession,
  onRunPreset,
  onOpenInSplit,
}: CommandPaletteProps) {
  const { theme } = useTheme();
  const colors = theme.colors;

  const [query, setQuery] = useState('');
  const [pagesMode, setPagesMode] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  // Reset the palette each time it opens.
  useEffect(() => {
    if (!open) return;
    setQuery('');
    setPagesMode(false);
    setActiveIndex(0);
    const t = window.setTimeout(() => {
      try { inputRef.current?.focus(); } catch { /* ignore */ }
    }, 0);
    return () => window.clearTimeout(t);
  }, [open]);

  // Reset selection when the query/mode changes.
  useEffect(() => {
    setActiveIndex(0);
  }, [query, pagesMode]);

  const model = useMemo(() => buildPaletteModel({
    query,
    connections,
    sessions,
    activeKey,
    recentConnectionIds,
    favoriteConnectionIds,
    presets,
    actions,
    actionContext,
    platform,
    themeName,
    nextThemeName,
    layoutPreset,
    pagesMode,
  }), [
    query, connections, sessions, activeKey, recentConnectionIds, favoriteConnectionIds,
    presets, actions, actionContext, platform, themeName, nextThemeName, layoutPreset, pagesMode,
  ]);

  const activeIndexSafe = model.selectable.length > 0
    ? Math.min(Math.max(activeIndex, 0), model.selectable.length - 1)
    : -1;
  const activeRow = activeIndexSafe >= 0 ? model.selectable[activeIndexSafe] : null;

  const selectableIndexById = useMemo(() => {
    const map = new Map<string, number>();
    model.selectable.forEach((row, i) => map.set(row.id, i));
    return map;
  }, [model.selectable]);

  const executeRow = useCallback(async (row: PaletteRow, opts?: { split?: boolean }) => {
    if (!row || row.disabled || row.kind === 'hint') return;
    if (opts?.split) {
      onOpenInSplit?.(row);
      onClose();
      return;
    }
    if (row.kind === 'connection') {
      const conn = connections.find((c) => c.id === row.data?.connectionId);
      if (conn) {
        onOpenConnection(conn);
        onClose();
      }
      return;
    }
    if (row.kind === 'session') {
      const sess = sessions.find((s) => s.key === row.data?.sessionKey);
      if (sess) {
        onActivateSession(sess);
        onClose();
      }
      return;
    }
    if (row.kind === 'preset') {
      const preset = (presets || []).find((p) => p.id === row.data?.presetId);
      if (preset) {
        onRunPreset?.(preset);
        onClose();
      }
      return;
    }
    if (row.kind === 'page' && row.tab) {
      actionContext.switchTab(row.tab);
      onClose();
      return;
    }
    if (row.kind === 'action' && row.actionId) {
      if (row.actionId === 'window:switchTab') {
        // Enter the page picker sub-mode instead of closing.
        setPagesMode(true);
        setQuery('');
        setActiveIndex(0);
        return;
      }
      const def = actions.find((a) => a.id === row.actionId);
      if (def) {
        await def.run(actionContext);
        onClose();
      }
    }
  }, [actions, actionContext, connections, sessions, presets, onOpenConnection, onActivateSession, onRunPreset, onOpenInSplit, onClose]);

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveIndex((i) => moveActiveIndex(model.selectable, i, 1));
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveIndex((i) => moveActiveIndex(model.selectable, i, -1));
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (activeRow) void executeRow(activeRow, { split: e.metaKey || e.ctrlKey });
    } else if (e.key === 'k' && (e.metaKey || e.ctrlKey)) {
      e.preventDefault();
      onClose();
    } else if (e.key === 'Backspace' && pagesMode && !query) {
      e.preventDefault();
      setPagesMode(false);
    }
  };

  const isMac = platform === 'darwin';
  const renderRow = (row: PaletteRow, opts?: { suggestion?: boolean }) => {
    const selectableIndex = selectableIndexById.get(row.id) ?? -1;
    const active = !opts?.suggestion && selectableIndex >= 0 && selectableIndex === activeIndexSafe;
    const isHint = row.kind === 'hint';
    const isSelectable = !row.disabled && !isHint;
    const rowDataProps = isHint
      ? { 'data-palette-hint': '1' }
      : { 'data-palette-row': row.id, 'data-palette-kind': row.kind };

    return (
      <button
        key={row.id}
        type="button"
        {...rowDataProps}
        data-active={active ? 'true' : 'false'}
        disabled={row.disabled}
        onMouseEnter={() => {
          if (selectableIndex >= 0) setActiveIndex(selectableIndex);
        }}
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => { if (isSelectable) void executeRow(row); }}
        style={{
          width: '100%',
          height: 38,
          display: 'flex',
          alignItems: 'center',
          gap: 10,
          padding: '0 10px',
          borderRadius: 'var(--radius-md, 8px)',
          border: 'none',
          backgroundColor: active ? 'var(--primary-subtle, #7FA8FF1F)' : 'transparent',
          color: active ? 'var(--primary, #7FA8FF)' : row.disabled ? 'var(--text-disabled, #4A4F59)' : 'var(--text, #ECEDEF)',
          cursor: isSelectable ? 'pointer' : 'default',
          textAlign: 'left',
          opacity: isHint ? 0.72 : 1,
          fontFamily: 'inherit',
          flexShrink: 0,
        }}
      >
        <span
          className={row.badge ? `pbadge pbadge--${row.badge}` : undefined}
          style={{
            width: 22,
            height: 22,
            borderRadius: 'var(--radius-sm, 6px)',
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            flexShrink: 0,
            ...(row.badge
              ? {}
              : {
                  color: active ? 'var(--primary, #7FA8FF)' : 'var(--text-secondary, #A6AAB3)',
                  backgroundColor: active ? 'var(--primary-subtle, #7FA8FF1F)' : 'var(--bg-hover, #1F232B)',
                }),
          }}
        >
          {renderIcon(row.icon, 13)}
        </span>
        <span style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', justifyContent: 'center', gap: 1 }}>
          <span style={{
            fontSize: 12.5,
            fontWeight: 500,
            lineHeight: 1.25,
            whiteSpace: 'nowrap',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
          }}>
            {row.title}
          </span>
          {row.hint && (
            <span style={{
              fontSize: 10.5,
              lineHeight: 1.25,
              fontFamily: row.kind === 'connection' || row.kind === 'session' ? 'var(--font-mono, monospace)' : undefined,
              color: active ? 'var(--primary, #7FA8FF)' : 'var(--text-tertiary, #7C818C)',
              whiteSpace: 'nowrap',
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              opacity: active ? 0.85 : 1,
            }}>
              {row.hint}
            </span>
          )}
        </span>
        {row.shortcut && <kbd style={kbdStyle}>{row.shortcut}</kbd>}
      </button>
    );
  };

  return (
    <Modal
      open={open}
      onClose={onClose}
      hideHeader
      closeButton={false}
      closeOnBackdrop
      closeOnEscape
      size="md"
      ariaLabel="命令面板"
      initialFocusRef={inputRef}
      overlayStyle={{
        backgroundColor: colors.overlay || 'rgba(6, 7, 9, 0.6)',
        backdropFilter: 'blur(3px)',
        WebkitBackdropFilter: 'blur(3px)',
      }}
      contentStyle={{
        width: 'min(640px, calc(100vw - 32px))',
        maxWidth: 640,
        maxHeight: '70vh',
        backgroundColor: 'var(--bg-elevated, #1D2026)',
        borderColor: 'var(--border-strong, #333843)',
        borderRadius: 'var(--radius-lg, 12px)',
        boxShadow: 'var(--shadow-lg)',
        padding: 0,
        overflow: 'hidden',
      }}
    >
      <div
        data-command-palette="1"
        data-palette-mode={pagesMode ? 'pages' : 'search'}
        onKeyDown={handleKeyDown}
        style={{ display: 'flex', flexDirection: 'column', maxHeight: '70vh', minHeight: 0 }}
      >
        {/* 52px input row */}
        <div style={{
          height: 52,
          display: 'flex',
          alignItems: 'center',
          gap: 10,
          padding: '0 16px',
          borderBottom: '1px solid var(--border, #262A33)',
          flexShrink: 0,
        }}>
          <Search size={16} style={{ color: 'var(--text-tertiary, #7C818C)', flexShrink: 0 }} />
          {pagesMode && (
            <span style={{
              fontSize: 11,
              padding: '2px 6px',
              borderRadius: 5,
              backgroundColor: 'var(--primary-subtle, #7FA8FF1F)',
              color: 'var(--primary, #7FA8FF)',
              flexShrink: 0,
            }}>
              切换页面
            </span>
          )}
          <input
            ref={inputRef}
            data-palette-input="1"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder={pagesMode ? '切换到页面…（Backspace 返回）' : '搜索连接、主机、串口、预设或输入命令…'}
            aria-label="命令面板搜索"
            autoComplete="off"
            spellCheck={false}
            style={{
              flex: 1,
              minWidth: 0,
              height: '100%',
              border: 'none',
              outline: 'none',
              background: 'transparent',
              color: 'var(--text, #ECEDEF)',
              fontSize: 14,
              fontFamily: 'inherit',
              boxShadow: 'none',
            }}
          />
          <kbd style={kbdStyle}>esc</kbd>
        </div>

        {/* Scrollable grouped results */}
        <div style={{ flex: 1, minHeight: 0, overflowY: 'auto', padding: '6px 8px 8px' }}>
          {model.emptyMessage ? (
            <div data-palette-empty="1" style={{ padding: '16px 10px' }}>
              <div style={{ fontSize: 13, fontWeight: 500, color: 'var(--text-secondary, #A6AAB3)', marginBottom: 4 }}>
                {model.emptyMessage}
              </div>
              <div style={{ fontSize: 11, color: 'var(--text-tertiary, #7C818C)', marginBottom: 12 }}>
                {pagesMode ? '没有匹配的页面，试试直接选择：' : '试试常用动作，或输入连接名 / 协议 / 动作名称'}
              </div>
              {model.suggestions.length > 0 && (
                <div data-palette-suggestions="1">
                  <div style={{
                    padding: '4px 10px 4px',
                    fontSize: 10.5,
                    fontWeight: 600,
                    letterSpacing: '0.06em',
                    color: 'var(--text-tertiary, #7C818C)',
                  }}>
                    {pagesMode ? '全部页面' : '常用动作'}
                  </div>
                  {model.suggestions.map((row) => renderRow(row, { suggestion: true }))}
                </div>
              )}
            </div>
          ) : (
            model.sections.map((section) => (
              <div key={section.id} data-palette-section={section.id} style={{ marginBottom: 2 }}>
                <div style={{
                  padding: '6px 10px 4px',
                  fontSize: 10.5,
                  fontWeight: 600,
                  letterSpacing: '0.06em',
                  textTransform: 'uppercase',
                  color: 'var(--text-tertiary, #7C818C)',
                }}>
                  {section.title}
                </div>
                {section.rows.map((row) => renderRow(row))}
              </div>
            ))
          )}
        </div>

        {/* Footer hints */}
        <div style={{
          height: 34,
          display: 'flex',
          alignItems: 'center',
          gap: 12,
          padding: '0 14px',
          borderTop: '1px solid var(--border-light, #1C1F26)',
          color: 'var(--text-tertiary, #7C818C)',
          fontSize: 11,
          flexShrink: 0,
        }}>
          <span>↑↓ 选择</span>
          <span>↵ 打开</span>
          <span>{isMac ? '⌘↵' : 'Ctrl+↵'} 新分屏</span>
          <span>esc 关闭</span>
          <span style={{ marginLeft: 'auto', color: 'var(--text-disabled, #4A4F59)' }}>SeeleLink</span>
        </div>
      </div>
    </Modal>
  );
}

export default CommandPalette;
