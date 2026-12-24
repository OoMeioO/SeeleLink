/**
 * sessionTabsModel.ts — pure data model for SessionTabs (N1)
 */
import type { WorkSession } from '../store/workspaceStore';
import {
  connectionBadgeKey,
  connectionIconKey,
  connectionKindLabel,
  sessionEndpoint,
} from '../connectionFormat';

export type SessionTabStatus = 'connected' | 'connecting' | 'reconnecting' | 'idle' | 'error' | 'closed';

export interface SessionTabItem {
  key: string;
  kind: WorkSession['kind'];
  title: string;
  endpoint: string;
  kindLabel: string;
  badge: string;
  icon: string;
  status: SessionTabStatus;
  unread: boolean;
  active: boolean;
}

export interface BuildSessionTabsInput {
  sessions: WorkSession[];
  activeKey?: string | null;
  netSerialStatuses?: Record<string, { state?: string } | undefined> | null;
  /** Connection lifecycle status for SSH/Serial/WebSocket/FTP/local shells. */
  sessionStatuses?: Record<string, { state?: string } | undefined> | null;
  unread?: Record<string, boolean> | null;
}

export function sessionTabStatus(
  sess: WorkSession,
  netSerialStatuses?: Record<string, { state?: string } | undefined> | null,
  sessionStatuses?: Record<string, { state?: string } | undefined> | null,
): SessionTabStatus {
  if (sess.kind === 'netserial') {
    const state = netSerialStatuses?.[sess.connId]?.state;
    if (state === 'ready') return 'connected';
    if (state === 'connecting' || state === 'reconnecting') return 'reconnecting';
    if (state === 'error') return 'error';
    if (state === 'closed') return 'closed';
    return 'idle';
  }
  if (sess.kind === 'device' || sess.kind === 'android' || sess.kind === 'ir') return 'connected';
  if (sess.kind === 'powershell' || sess.kind === 'cmd') {
    const localState = sessionStatuses?.[sess.connId]?.state;
    if (!localState) return 'connected';
    if (localState === 'connected') return 'connected';
    if (localState === 'connecting') return 'connecting';
    if (localState === 'error') return 'error';
    if (localState === 'closed') return 'closed';
    return 'idle';
  }
  // SSH / Serial / WebSocket / FTP: only report connected after the backend
  // connect call actually succeeds (M-1: never default to green).
  const state = sessionStatuses?.[sess.connId]?.state;
  switch (state) {
    case 'connected': return 'connected';
    case 'connecting': return 'connecting';
    case 'reconnecting': return 'reconnecting';
    case 'error': return 'error';
    case 'closed': return 'closed';
    default: return 'idle';
  }
}

export function buildSessionTabs(input: BuildSessionTabsInput): SessionTabItem[] {
  const sessions = Array.isArray(input.sessions) ? input.sessions : [];
  const activeKey = input.activeKey || null;
  return sessions.map((sess) => {
    const active = sess.key === activeKey;
    return {
      key: sess.key,
      kind: sess.kind,
      title: sess.title || sess.conn?.name || sess.key,
      endpoint: sessionEndpoint(sess),
      kindLabel: connectionKindLabel(sess.kind),
      badge: connectionBadgeKey(sess.kind),
      icon: connectionIconKey(sess.kind),
      status: sessionTabStatus(sess, input.netSerialStatuses, input.sessionStatuses),
      unread: !active && !!input.unread?.[sess.key],
      active,
    };
  });
}

export function sessionStatusLabel(status: SessionTabStatus): string {
  switch (status) {
    case 'connected': return '已连接';
    case 'connecting': return '正在连接…';
    case 'reconnecting': return '重连中';
    case 'idle': return '未连接';
    case 'error': return '连接失败';
    case 'closed': return '已断开';
  }
}
