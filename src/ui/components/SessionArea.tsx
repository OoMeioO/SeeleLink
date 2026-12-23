/**
 * SessionArea — Omni session area layout (N2)
 *
 * Renders 1 pane (single) or 2 side-by-side panes (split) with a 34px
 * PaneHeader per pane above the shared content slot. Terminal sessions keep
 * using the single TerminalPanel instance inside `children` (visibleTabIds is
 * passed by App so both panes stay mounted and no session is duplicated).
 *
 * The wrapper structure is ALWAYS rendered (Classic, Home, tool views and
 * session views, with headers hidden when there are zero panes) so the
 * keep-alive children inside (TerminalPanel, Android/FTP/Device/IR pages)
 * never unmount/remount when activeView/layout switches — no duplicate
 * connects and terminal scrollback is preserved (MED-R1).
 */
import React from 'react';
import { PaneHeader } from './PaneHeader';
import type { SessionPaneModel } from './sessionAreaModel';
import type { WorkSession } from '../store/workspaceStore';

export interface SessionAreaProps {
  panes?: SessionPaneModel[];
  sessionsByKey?: Map<string, WorkSession> | null;
  activeKey?: string | null;
  split?: boolean;
  followEnabled?: boolean;
  inspectorOpen?: boolean;
  onActivatePane?: (key: string) => void;
  onClosePane?: (key: string) => void;
  onToggleSplit?: () => void;
  onToggleInspector?: () => void;
  onToggleFollow?: () => void;
  onDisconnectPane?: (key: string) => void;
  onReconnectPane?: (key: string) => void;
  onOpenIrLibrary?: () => void;
  style?: React.CSSProperties;
  children?: React.ReactNode;
}

export function SessionArea({
  panes = [],
  sessionsByKey,
  activeKey,
  split,
  followEnabled,
  inspectorOpen,
  onActivatePane,
  onClosePane,
  onToggleSplit,
  onToggleInspector,
  onToggleFollow,
  onDisconnectPane,
  onReconnectPane,
  onOpenIrLibrary,
  style,
  children,
}: SessionAreaProps) {
  const isSplit = split ?? panes.length > 1;
  const hasPanes = panes.length > 0;

  return (
    <div
      data-testid="session-area"
      data-pane-count={panes.length}
      data-split={isSplit ? 'true' : 'false'}
      style={{
        flex: 1,
        minHeight: 0,
        minWidth: 0,
        display: 'flex',
        flexDirection: 'column',
        ...style,
      }}
    >
      <div
        data-testid="session-area-headers"
        style={{
          display: hasPanes ? 'flex' : 'none',
          alignItems: 'stretch',
          flexShrink: 0,
          minWidth: 0,
        }}
      >
        {panes.map((pane, idx) => (
          <div
            key={pane.key}
            data-pane-cell={idx}
            style={{
              flex: 1,
              minWidth: 0,
              display: 'flex',
              flexDirection: 'column',
              borderLeft: idx > 0 ? '1px solid var(--border, #262A33)' : 'none',
            }}
          >
            <PaneHeader
              pane={pane}
              session={sessionsByKey?.get(pane.key) || null}
              active={pane.key === activeKey || pane.active}
              splitActive={isSplit}
              inspectorOpen={inspectorOpen}
              followEnabled={followEnabled}
              onActivate={() => onActivatePane?.(pane.key)}
              onClose={() => onClosePane?.(pane.key)}
              onToggleSplit={onToggleSplit}
              onToggleInspector={onToggleInspector}
              onToggleFollow={pane.kind === 'ssh' ? onToggleFollow : undefined}
              onDisconnect={() => onDisconnectPane?.(pane.key)}
              onReconnect={() => onReconnectPane?.(pane.key)}
              onOpenIrLibrary={pane.kind === 'ir' ? onOpenIrLibrary : undefined}
            />
          </div>
        ))}
      </div>

      <div
        data-testid="session-area-content"
        style={{
          flex: 1,
          minHeight: 0,
          minWidth: 0,
          display: 'flex',
          flexDirection: 'column',
        }}
      >
        {children}
      </div>
    </div>
  );
}

export default SessionArea;
