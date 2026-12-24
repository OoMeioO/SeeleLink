/**
 * sessionAreaModel.ts — pure pane / split-layout logic for SessionArea (N2)
 */
import type { WorkSession, SessionKind } from '../store/workspaceStore';
import {
  connectionBadgeKey,
  connectionIconKey,
  connectionKindLabel,
  sessionEndpoint,
} from '../connectionFormat';
import {
  sessionTabStatus,
  sessionStatusLabel,
  type SessionTabStatus,
} from './sessionTabsModel';

/** Terminal-kind sessions can be placed in split panes (single TerminalPanel instance). */
export const TERMINAL_SESSION_KINDS: SessionKind[] = [
  'ssh', 'serial', 'netserial', 'powershell', 'cmd', 'websocket',
];

export function isTerminalSessionKind(kind: string | null | undefined): boolean {
  return !!kind && TERMINAL_SESSION_KINDS.includes(kind as SessionKind);
}

export interface SessionPaneModel {
  key: string;
  connId: string;
  kind: SessionKind;
  title: string;
  endpoint: string;
  kindLabel: string;
  badge: string;
  icon: string;
  terminal: boolean;
  status: SessionTabStatus;
  statusLabel: string;
  active: boolean;
}

export function buildSessionPane(
  sess: WorkSession,
  activeKey?: string | null,
  netSerialStatuses?: Record<string, { state?: string } | undefined> | null,
  sessionStatuses?: Record<string, { state?: string } | undefined> | null,
): SessionPaneModel {
  const status = sessionTabStatus(sess, netSerialStatuses, sessionStatuses);
  return {
    key: sess.key,
    connId: sess.connId,
    kind: sess.kind,
    title: sess.title || sess.conn?.name || sess.key,
    endpoint: sessionEndpoint(sess),
    kindLabel: connectionKindLabel(sess.kind),
    badge: connectionBadgeKey(sess.kind),
    icon: connectionIconKey(sess.kind),
    terminal: isTerminalSessionKind(sess.kind),
    status,
    statusLabel: sessionStatusLabel(status),
    active: !!activeKey && activeKey === sess.key,
  };
}

export interface ResolveSplitInput {
  sessions: WorkSession[];
  splitLayout?: string[] | null;
  activeKey?: string | null;
  /** N2 UI renders up to 2 side-by-side panes. */
  maxPanes?: number;
}

/**
 * Resolve the active split pane keys (in session-tab order).
 *
 * - matching persisted keys → use them (up to maxPanes);
 * - stale persisted keys (e.g. after restart when session keys are regenerated)
 *   → restore a 2-pane split from the latest terminal sessions when at least
 *   two exist, so the split preference survives restarts.
 */
export function resolveSplitPaneKeys(input: ResolveSplitInput): string[] {
  const maxPanes = Math.max(2, Math.min(3, input.maxPanes ?? 2));
  const sessions = Array.isArray(input.sessions) ? input.sessions : [];
  const terminal = sessions.filter((s) => isTerminalSessionKind(s.kind));
  const terminalByKey = new Map(terminal.map((s) => [s.key, s]));
  const requested = Array.isArray(input.splitLayout) ? input.splitLayout : [];
  const valid = requested.filter((k) => terminalByKey.has(k));
  if (valid.length >= 2) {
    // Keep session order so pane headers align with TerminalPanel columns.
    const wanted = new Set(valid.slice(0, maxPanes));
    return terminal.filter((s) => wanted.has(s.key)).map((s) => s.key).slice(0, maxPanes);
  }
  if (requested.length >= 2 && valid.length === 0 && terminal.length >= 2) {
    return terminal.slice(-maxPanes).map((s) => s.key);
  }
  return [];
}

export interface ToggleSplitResult {
  next: string[] | null;
  reason?: string;
}

/** ⌘\ behavior: close an active split, or split the active terminal + another one. */
export function toggleSplitPaneKeys(input: ResolveSplitInput): ToggleSplitResult {
  const current = resolveSplitPaneKeys(input);
  if (current.length >= 2) {
    return { next: null };
  }
  const sessions = Array.isArray(input.sessions) ? input.sessions : [];
  const terminal = sessions.filter((s) => isTerminalSessionKind(s.kind));
  if (terminal.length < 2) {
    return { next: null, reason: '需要至少两个终端会话才能分屏（例如 SSH + 串口）' };
  }
  const active = input.activeKey && terminal.some((s) => s.key === input.activeKey)
    ? input.activeKey
    : terminal[terminal.length - 1].key;
  const other = [...terminal].reverse().find((s) => s.key !== active)?.key;
  if (!active || !other) {
    return { next: null, reason: '需要至少两个终端会话才能分屏（例如 SSH + 串口）' };
  }
  const pair = new Set([active, other]);
  const ordered = terminal.filter((s) => pair.has(s.key)).map((s) => s.key);
  return { next: ordered.slice(0, 2) };
}
